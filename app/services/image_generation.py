"""One picture from an image model, made or changed (create_image in
agent_images.py, and the same tool of a chat on the user's own computer,
connect_images.py).

One model for everybody, IMAGE_MODEL, exchanged by IMAGE_GENERATION_MODEL.
Google's Nano Banana 3: the current one of the cheapest price ($30 per million
output tokens, 1,120 tokens for a picture of about one megapixel, with the
words and one given picture $0.038 to $0.042),
it changes a given picture as well as it makes one, takes every shape of
SHAPES, and has two endpoints that keep nothing for training, which our routing
asks for (provider_routing). Its pictures carry SynthID, a mark in the pixels:
encoded anew at their own size they keep it.

OpenRouter's image endpoint bills a finished picture and nothing else: a
request that fails, is refused or loses its reader costs nothing
(openrouter.ai/docs/guides/overview/multimodal/image-generation, "Billing and
Cancellation"). So whoever asks books ``cost_nanos`` of a result and nothing
for an ImageError.

What comes back is foreign data: only bytes that are a picture of about the
size asked for go on, encoded anew as a JPEG without any metadata. What goes out
is encoded anew as well: a photo leaves without its place and camera.

The process has 512 MB. AT_ONCE requests are open at a time, each reads at most
ANSWER_BYTES, and one picture is decoded at a time (_decoding).
"""
from __future__ import annotations

import base64
import binascii
from contextlib import contextmanager
from dataclasses import dataclass
import io
import json
import logging
import os
import threading
import time

import httpx
from PIL import Image, ImageOps

from app.core.openrouter_contract import OPENROUTER_BASE_URL, openrouter_headers, provider_routing
from app.services import image_decode
from app.services.agent_costs import provider_cost_nanos
from app.services.llm.mock_llm import mock_llm_enabled

URL = f"{OPENROUTER_BASE_URL}/images"
IMAGE_MODEL = "google/gemini-nano-banana-3"
# Of a picture whose answer names no cost: 1,120 output tokens and the words.
PRICE_NANOS = 38_000_000
# What must be left of the day for one more: the price and what templates and
# a long description add.
NEEDED_NANOS = 50_000_000
RESOLUTION = "1K"
# Shape -> the size the model draws it in, so that the app can hold its place
# before the picture is there.
SHAPES = {"1:1": (1024, 1024), "3:2": (1264, 848), "2:3": (848, 1264), "4:3": (1200, 896), "3:4": (896, 1200),
          "16:9": (1344, 756), "9:16": (756, 1344)}
PROMPT_CHARS = 4_000
TEMPLATES = 4
# A template as it goes out: enough for a picture of this size.
TEMPLATE_SIDE = 1536
TEMPLATE_FORMATS = ("JPEG", "PNG", "WEBP", "GIF")
TEMPLATE_MIMES = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})
MAX_TEMPLATE_PIXELS = 50_000_000
# Only a JPEG is decoded smaller than it is.
MAX_PIXELS_WHOLE = 16_000_000
ANSWER_BYTES = 16_000_000
ANSWER_PIXELS = 5_000_000
STORED_BYTES = 2_500_000
SECONDS = 120.0
AT_ONCE = 4
WAIT_SECONDS = 45.0

_places = threading.BoundedSemaphore(AT_ONCE)
_decoding = threading.Lock()


class ImageError(Exception):
    """No picture, and nothing to pay: ``code`` is refused (the provider
    declined the description or a template), template (it cannot be read),
    busy, timeout, unavailable (no key, no endpoint, no credit) or failed."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Picture:
    data: bytes
    mime: str
    width: int
    height: int
    cost_nanos: int


def model() -> str:
    return os.environ.get("IMAGE_GENERATION_MODEL", "").strip() or IMAGE_MODEL


def enabled() -> bool:
    """On unless IMAGE_GENERATION=0."""
    return os.environ.get("IMAGE_GENERATION", "1").strip() != "0"


def shape_of(shape, templates=()) -> str:
    """The shape asked for, else the one of SHAPES nearest to the first template's."""
    if shape in SHAPES:
        return shape
    for raw in templates[:1]:
        try:
            with Image.open(io.BytesIO(raw), formats=TEMPLATE_FORMATS) as image:
                width, height = image.size
                if image.getexif().get(0x0112) in {5, 6, 7, 8}:
                    width, height = height, width
        except Exception:
            break
        return min(SHAPES, key=lambda name: abs(SHAPES[name][0] / SHAPES[name][1] / (width / height) - 1))
    return "1:1"


def template(raw) -> bytes:
    """A picture of the user's as it goes to the provider: smaller, upright,
    without metadata. ImageError where the bytes are none."""
    try:
        with _decoding, Image.open(io.BytesIO(raw), formats=TEMPLATE_FORMATS) as source:
            jpeg = image_decode.is_jpeg(source)
            if not image_decode.fits(source, MAX_TEMPLATE_PIXELS, MAX_PIXELS_WHOLE):
                raise ImageError("template")
            if jpeg:
                image_decode.load(source, (TEMPLATE_SIDE, TEMPLATE_SIDE))
            # A palette has no colours between its own: it is shrunk as what it shows.
            image = source.convert("RGBA") if source.mode in ("P", "1") else source
            image.thumbnail((TEMPLATE_SIDE, TEMPLATE_SIDE), Image.Resampling.LANCZOS)
            return _jpeg(ImageOps.exif_transpose(image), 92)
    except ImageError:
        raise
    except Exception:
        raise ImageError("template") from None


def _jpeg(image, quality) -> bytes:
    if image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info:
        image = image.convert("RGBA")
        ground = Image.new("RGB", image.size, "white")
        ground.paste(image, mask=image.getchannel("A"))
        image = ground
    # A copy of the pixels alone: Pillow hands on EXIF, XMP and profiles it finds in ``info``.
    clean = Image.new("RGB", image.size)
    clean.paste(image.convert("RGB"))
    buffer = io.BytesIO()
    clean.save(buffer, "JPEG", quality=quality, subsampling=0, optimize=True)
    return buffer.getvalue()


def _made(raw) -> tuple[bytes, int, int]:
    """The provider's picture, encoded anew at its own size."""
    try:
        with _decoding, Image.open(io.BytesIO(raw), formats=("PNG", "JPEG", "WEBP")) as source:
            width, height = source.size
            if width * height > ANSWER_PIXELS:
                raise ImageError("failed")
            for quality in (93, 85, 75):
                data = _jpeg(source, quality)
                if len(data) <= STORED_BYTES:
                    return data, width, height
    except ImageError:
        raise
    except Exception:
        raise ImageError("failed") from None
    raise ImageError("failed")


def _code(status, body) -> str:
    """What a refused request means (OpenRouter's docs, "Typed Error Codes")."""
    error = body.get("error") if isinstance(body, dict) else None
    error = error if isinstance(error, dict) else {}
    metadata = error.get("metadata") if isinstance(error.get("metadata"), dict) else {}
    kind = metadata.get("error_type") or error.get("error_type") or (body.get("error_type") if isinstance(body, dict) else "")
    if kind in {"content_policy_violation", "refusal"} or (status == 403 and metadata.get("reasons")):
        return "refused"
    if isinstance(kind, str) and (kind in {"invalid_image", "unsupported_image_format"} or kind.startswith("image_")):
        return "template"
    if status in {408, 504, 524}:
        return "timeout"
    if status in {429, 503, 529} or metadata.get("limit_source") == "openrouter_in_flight_budget":
        return "busy"
    return "unavailable" if status in {401, 402, 403, 404} else "failed"


@contextmanager
def _place(check):
    until = time.monotonic() + WAIT_SECONDS
    while not _places.acquire(timeout=0.25):
        check()
        if time.monotonic() >= until:
            raise ImageError("busy")
    try:
        yield
    finally:
        _places.release()


def create(prompt, *, shape, templates=(), api_key, cancellation, transport=None) -> Picture:
    """One picture of ``shape`` (shape_of) after ``prompt``, from the
    ``templates`` (template) where there are any. ImageError otherwise, and
    ProviderCancelled once ``cancellation`` ends it: the open request is
    closed, which costs nothing. ``transport`` stands in for the network in
    tests."""
    if mock_llm_enabled():
        return _mock(prompt, shape, cancellation)
    if not api_key:
        raise ImageError("unavailable")
    with _place(cancellation.raise_if_cancelled):
        began = time.monotonic()
        code = "ok"
        try:
            raw, cost = _ask(prompt, shape, templates, api_key, cancellation, transport)
            data, width, height = _made(raw)
            return Picture(data, "image/jpeg", width, height, cost)
        except ImageError as exc:
            code = exc.code
            raise
        except Exception as exc:
            code = type(exc).__name__
            raise
        finally:
            logging.info("Image model=%s templates=%d code=%s ms=%d", model(), len(templates), code,
                         (time.monotonic() - began) * 1000)


def _ask(prompt, shape, templates, api_key, cancellation, transport) -> tuple[bytes, int]:
    body = {"model": model(), "prompt": prompt, "resolution": RESOLUTION, "aspect_ratio": shape, "n": 1,
            "response_format": "b64_json", "provider": provider_routing()}
    if templates:
        body["input_references"] = [
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")}}
            for raw in templates]
    until = time.monotonic() + SECONDS
    client = httpx.Client(timeout=httpx.Timeout(SECONDS, connect=10), trust_env=False, follow_redirects=False,
                          transport=transport)
    unregister = cancellation.register(client)
    parts, size = [], 0
    try:
        cancellation.raise_if_cancelled()
        with client.stream("POST", URL, headers=openrouter_headers(api_key), json=body) as response:
            del body
            unhook = cancellation.register(response)
            try:
                for part in response.iter_bytes():
                    size += len(part)
                    if size > ANSWER_BYTES:
                        raise ImageError("failed")
                    if time.monotonic() > until:
                        raise ImageError("timeout")
                    parts.append(part)
            finally:
                unhook()
            status = response.status_code
        said = json.loads(b"".join(parts))
    except ImageError:
        raise
    except Exception as exc:
        # Closed under the reader by a stop: whatever that looked like here.
        cancellation.raise_if_cancelled()
        raise ImageError("timeout" if isinstance(exc, httpx.TimeoutException) else "failed") from None
    finally:
        unregister()
        client.close()
    cancellation.raise_if_cancelled()
    if status != 200 or not isinstance(said, dict) or said.get("error"):
        raise ImageError(_code(status, said))
    pictures = said.get("data")
    first = pictures[0] if isinstance(pictures, list) and pictures else None
    if not isinstance(first, dict) or not isinstance(first.get("b64_json"), str):
        raise ImageError("failed")
    try:
        raw = base64.b64decode(first["b64_json"], validate=True)
    except (ValueError, binascii.Error):
        raise ImageError("failed") from None
    usage = said.get("usage") if isinstance(said.get("usage"), dict) else {}
    cost = provider_cost_nanos(usage.get("cost"))
    return raw, PRICE_NANOS if cost is None else cost


def _mock(prompt, shape, cancellation) -> Picture:
    """MOCK_LLM: a picture of the right size after IMAGE_MOCK_MS. A description
    that begins with a code of ImageError in brackets, "[refused]", ends in it."""
    until = time.monotonic() + max(0, int(os.environ.get("IMAGE_MOCK_MS", "") or 600)) / 1000
    while time.monotonic() < until:
        cancellation.raise_if_cancelled()
        time.sleep(0.02)
    for code in ("refused", "timeout", "busy", "failed"):
        if prompt.startswith(f"[{code}]"):
            raise ImageError(code)
    width, height = SHAPES[shape]
    tone = sum(prompt.encode("utf-8")) % 120
    down = Image.linear_gradient("L").resize((width, height))
    picture = Image.merge("RGB", (down.point(lambda v: 60 + v // 3), down.point(lambda v: 90 + tone - v // 4),
                                  down.point(lambda v: 170 - v // 3)))
    return Picture(_jpeg(picture, 90), "image/jpeg", width, height, PRICE_NANOS)
