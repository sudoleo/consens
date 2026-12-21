"""Offline admission estimates. Only provider usage is charged to the ledger.

cl100k is a common baseline, not every provider's tokenizer. The 25% margin and
protocol allowance accommodate differences without treating every byte as a token.
The bundled vocabulary makes cold starts independent of network/cache state.
"""
import base64
from collections import OrderedDict
from functools import lru_cache
import gzip
import hashlib
import json
from pathlib import Path
import re
import threading

import tiktoken


# Conservative visual allowance for a native PDF. Scanned pages cost roughly
# 1.5k to 3k input tokens with the providers PDFs are routed to; the cap keeps a
# malformed page count from reserving more than a large model can hold.
PDF_TOKENS_PER_PAGE = 3_000
PDF_MAX_VISUAL_TOKENS = 200_000
IMAGE_VISUAL_TOKENS = 16_000


def pdf_visual_tokens(raw: bytes) -> int:
    pages = len(re.findall(rb"/Type\s*/Page(?![A-Za-z])", raw))
    return min(PDF_MAX_VISUAL_TOKENS, max(1, pages) * PDF_TOKENS_PER_PAGE)


def _data_url_tokens(value: str) -> int:
    if not value.startswith("data:application/pdf"):
        return IMAGE_VISUAL_TOKENS
    try:
        raw = base64.b64decode(value.split(";base64,", 1)[1], validate=False)
    except (ValueError, IndexError):
        return PDF_MAX_VISUAL_TOKENS
    return pdf_visual_tokens(raw)


# A run's messages are counted again in every step, by the agent and each
# reviewer, and most of them have not changed. Kept is a text's hash and its
# count, never the text: private conversations must not be retained.
_COUNTS_KEPT = 20_000
# Hashing and looking up costs more than counting a text this short.
_COUNT_AT_ONCE = 200
_counts = OrderedDict()
_counts_lock = threading.Lock()

_encoding_lock = threading.Lock()


@lru_cache(maxsize=1)
def _cached_encoding():
    data = gzip.decompress((Path(__file__).parent / "llm/tokenizer_data/cl100k_base.tiktoken.gz").read_bytes())
    if hashlib.sha256(data).hexdigest() != "223921b76ee99bde995b7ff738513eef100fb51d18c93597a113bcffe865b2a7":
        raise RuntimeError("Invalid bundled agent tokenizer vocabulary")
    ranks = {base64.b64decode(token): int(rank) for token, rank in (line.split() for line in data.splitlines())}
    return tiktoken.Encoding(name="agent_cl100k", mergeable_ranks=ranks, special_tokens={},
        pat_str=r"'(?i:[sdmt]|ll|ve|re)|[^\r\n\p{L}\p{N}]?+\p{L}++|\p{N}{1,3}+| ?[^\s\p{L}\p{N}]++[\r\n]*+|\s++$|\s*[\r\n]|\s+(?!\S)|\s")


def encoding():
    # lru_cache alone permits concurrent cold misses to build this vocabulary
    # repeatedly. Serialize the cache lookup as well as its initialization.
    with _encoding_lock:
        return _cached_encoding()


def _clear_encoding_cache():
    with _encoding_lock:
        _cached_encoding.cache_clear()
    with _counts_lock:
        _counts.clear()


encoding.cache_clear = _clear_encoding_cache


def _count(text):
    if len(text) < _COUNT_AT_ONCE:
        return len(encoding().encode_ordinary(text))
    key = hashlib.blake2b(text.encode("utf-8", "surrogatepass"), digest_size=16).digest()
    with _counts_lock:
        known = _counts.get(key)
        if known is not None:
            _counts.move_to_end(key)
            return known
    tokens = len(encoding().encode_ordinary(text))
    with _counts_lock:
        _counts[key] = tokens
        while len(_counts) > _COUNTS_KEPT:
            _counts.popitem(last=False)
    return tokens


def input_estimate(messages, tools=(), request_config=None):
    # Include signed reasoning, tool arguments/results and structured-output
    # schemas. Counted message by message (_count), with the comma or bracket
    # between two of them.
    visual_tokens = 0
    def without_binary(value):
        nonlocal visual_tokens
        if isinstance(value, dict):
            return {key: without_binary(item) for key, item in value.items()}
        if isinstance(value, list):
            return [without_binary(item) for item in value]
        if isinstance(value, str) and value.startswith("data:") and ";base64," in value:
            visual_tokens += _data_url_tokens(value)
            return "[private visual input]"
        return value
    def tokens(value):
        return _count(json.dumps(value, ensure_ascii=False, separators=(",", ":"))) + 1
    count = (1 + sum(tokens(without_binary(message)) for message in messages) + tokens(tools)
             + tokens((request_config or {}).get("response_format")))
    return (count * 5 + 3) // 4 + 256 + 16 * len(messages) + visual_tokens


def minimum_output(model):
    reasoning = model.request_config.get("reasoning") or {}
    explicit = reasoning.get("max_tokens")
    # Explicit thinking budgets need room for the visible response as well.
    return max(256, explicit + 256 if type(explicit) is int else 0)
