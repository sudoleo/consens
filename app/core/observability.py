"""PII-free correlation context and bounded in-process operational metrics."""

from __future__ import annotations

import contextvars
import json
import logging
import os
import re
import secrets
import threading
import time
import traceback
from contextlib import contextmanager

from app.core.site import OAUTH_CALLBACK_PATHS


_CORRELATION_ID = contextvars.ContextVar("correlation_id", default="-")
_SAFE_LABEL = re.compile(r"[^a-zA-Z0-9_.:-]")
_LOCK = threading.Lock()
_METRICS: dict[str, dict] = {}
# h11 accepts any token as a method, and each key stays for the life of the
# process: an invented method counts as OTHER, not as a metric of its own.
_HTTP_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})


def _oauth_target(value) -> bool:
    """Whether ``value`` is a request target to an OAuth callback with a
    query. Also with a trailing slash or a language prefix: the redirect to
    the route (307, 302) logs the first request with its code and state."""
    if not isinstance(value, str) or "?" not in value:
        return False
    return value.split("?", 1)[0].rstrip("/").lower().endswith(OAUTH_CALLBACK_PATHS)


def correlation_id() -> str:
    return _CORRELATION_ID.get()


def new_correlation_id(prefix: str = "req") -> str:
    return f"{prefix}-{secrets.token_hex(8)}"


@contextmanager
def correlation_scope(value: str | None = None, *, prefix: str = "job"):
    token = _CORRELATION_ID.set(value or new_correlation_id(prefix))
    try:
        yield correlation_id()
    finally:
        _CORRELATION_ID.reset(token)


def _access_value(value):
    """One part of uvicorn's access record as it may be logged."""
    if _oauth_target(value):
        return value.split("?", 1)[0] + "?[redacted]"
    if isinstance(value, str) and "/connect/d/" in value.lower():
        # Names the user's chats and files on their own computer.
        # routers/connect.py logs these requests without them.
        return "/connect/d/[redacted]"
    return value


class CorrelationFilter(logging.Filter):
    def filter(self, record):
        record.correlation_id = correlation_id()
        return True


class OAuthAccessFilter(logging.Filter):
    def filter(self, record):
        # Uvicorn's access tuple contains the complete request target. Keep
        # authorization codes/state out of access logs, even at debug level.
        if isinstance(record.args, tuple):
            record.args = tuple(_access_value(value) for value in record.args)
        return True


def configure_logging() -> None:
    logging.getLogger("uvicorn.access").addFilter(OAuthAccessFilter())
    # httpx logs every request URL at INFO. Google API URLs carry calendar
    # IDs, mail queries and page tokens, so keep them out of app logs.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    root = logging.getLogger()
    formatter = logging.Formatter(
        "%(asctime)s %(levelname)s [corr=%(correlation_id)s] %(name)s: %(message)s"
    )
    for handler in root.handlers:
        handler.addFilter(CorrelationFilter())
        handler.setFormatter(formatter)


def _label(value: str) -> str:
    return _SAFE_LABEL.sub("_", str(value or "unknown"))[:80]


def record_metric(
    family: str,
    name: str,
    *,
    duration_ms: float = 0,
    outcome: str = "success",
    processed: int = 0,
    retries: int = 0,
) -> None:
    key = f"{_label(family)}:{_label(name)}"
    with _LOCK:
        item = _METRICS.setdefault(key, {
            "count": 0,
            "failures": 0,
            "timeouts": 0,
            "cancellations": 0,
            "retries": 0,
            "processed": 0,
            "duration_ms_total": 0,
            "duration_ms_max": 0,
        })
        item["count"] += 1
        item["failures"] += int(outcome == "failure")
        item["timeouts"] += int(outcome == "timeout")
        item["cancellations"] += int(outcome == "cancelled")
        item["retries"] += max(0, int(retries))
        item["processed"] += max(0, int(processed))
        duration = max(0, int(duration_ms))
        item["duration_ms_total"] += duration
        item["duration_ms_max"] = max(item["duration_ms_max"], duration)


def metrics_snapshot() -> dict:
    with _LOCK:
        return {key: dict(value) for key, value in sorted(_METRICS.items())}


def safe_exception(exc: BaseException) -> str:
    """Stable error category without exception messages or response bodies."""
    status = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    if not isinstance(status, (int, str)):
        status = getattr(getattr(exc, "response", None), "status_code", None)
    # Numeric HTTP/gRPC status values are operational metadata. Arbitrary
    # string ``code`` attributes are not: SDKs (and application exceptions)
    # may populate them with upstream text or identifiers.
    suffix = f":{status}" if isinstance(status, int) else ""
    return f"{type(exc).__name__}{suffix}"


# Upstream failure classes recognised in an OpenRouter error. Only the class
# name on the left ever reaches a log, never the matched provider text.
_PROVIDER_REASONS = (
    # OpenRouter's own 400 when encrypted reasoning in the conversation can
    # only go back to the endpoint that wrote it, and the request excludes it.
    ("reasoning_pinned", ("can only be processed by the provider that created it", "encrypted payload")),
    ("thought_signature", ("thought signature", "thought_signature", "thoughtsignature")),
    ("reasoning_replay", ("thinking block", "reasoning_details", "reasoning item", "encrypted_content", "signature")),
    ("context_length", ("context length", "context window", "context_length", "maximum context",
                        "too many tokens", "token limit", "input is too long", "prompt is too long")),
    ("tool_protocol", ("function call", "function response", "function_call", "functioncall",
                       "tool_call", "tool call", "tool_use", "tool result", "tool_result")),
    ("tool_schema", ("function declaration", "function_declaration", "functiondeclaration", "tools[", "schema")),
    ("content_policy", ("safety", "content policy", "moderation", "prohibited")),
    ("provider_routing", ("no endpoints", "no allowed providers", "zero data retention", "data policy")),
    ("image_input", ("image", "media_type", "media type")),
    ("empty_content", ("non-empty", "must not be empty", "cannot be empty", "empty content", "empty text")),
    ("message_order", ("alternate", "prefill", "must end with a user", "first message")),
)
# Where in the request a validation error points (Anthropic
# "messages.2.content.0.image.source.base64: …", OpenRouter
# "messages[1].content[0].image_url …"). A refusal whose message matches no
# class above still says which message and block it was about. Only indices
# and these schema field names pass: the first other part ends the path.
_REQUEST_PATH = re.compile(r"\b(?:messages|system|tools)(?:\.[a-z0-9_]+){1,8}")
_REQUEST_FIELDS = frozenset({
    "content", "type", "text", "image", "image_url", "source", "base64", "data", "media_type", "url", "file",
    "document", "role", "tool_use", "tool_result", "tool_use_id", "tool_calls", "tool_call_id", "function",
    "arguments", "thinking", "redacted_thinking", "signature", "cache_control", "citations", "input", "name", "id"})
_PROVIDER_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9 .()_-]{0,39}")
_UPSTREAM_STATUS = re.compile(r"[A-Z][A-Z_]{2,39}")
_DIAGNOSTIC = re.compile(r"[A-Za-z0-9 =._()-]{1,200}")


def _upstream_error(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw[:16_000])
        except ValueError:
            return None
    if isinstance(raw, list) and raw:
        raw = raw[0]
    error = raw.get("error") if isinstance(raw, dict) else None
    return error if isinstance(error, dict) else None


def _request_path(haystack):
    match = _REQUEST_PATH.search(re.sub(r"\[(\d{1,4})\]", r".\1", haystack))
    if not match:
        return None
    head, *parts = match.group(0).split(".")
    kept = [head]
    for part in parts:
        if not ((part.isdigit() and len(part) <= 4) or part in _REQUEST_FIELDS):
            break
        kept.append(part)
    return ".".join(kept) if len(kept) > 1 else None


def provider_error_diagnostic(error) -> str | None:
    """Content-free summary of an OpenRouter error object.

    Emits only allowlisted tokens: the routing provider's name, the upstream
    status enum (e.g. ``INVALID_ARGUMENT``), a fixed failure class and where
    in the request the error points (indices and schema field names). The
    provider's message is matched against known classes but never copied, so
    question text, model output or tool arguments cannot leak into logs.
    """
    if not isinstance(error, dict):
        return None
    metadata = error.get("metadata") if isinstance(error.get("metadata"), dict) else {}
    parts = []
    name = metadata.get("provider_name")
    if isinstance(name, str) and _PROVIDER_NAME.fullmatch(name):
        parts.append("provider=" + name.replace(" ", "_"))
    upstream = _upstream_error(metadata.get("raw"))
    status = upstream.get("status") if upstream else None
    if isinstance(status, str) and _UPSTREAM_STATUS.fullmatch(status):
        parts.append("upstream=" + status)
    raw = metadata.get("raw")
    haystack = " ".join(value for value in (error.get("message"), raw if isinstance(raw, str) else None,
                                            upstream.get("message") if upstream else None)
                        if isinstance(value, str))[:16_000].lower()
    reason = next((label for label, needles in _PROVIDER_REASONS if any(n in haystack for n in needles)), None)
    parts.append("reason=" + (reason or ("unclassified" if haystack else "none")))
    path = _request_path(haystack)
    if path:
        parts.append("at=" + path[:60])
    return " ".join(parts)


def provider_diagnostic(exc: BaseException) -> str:
    """Log projection of ``safe_diagnostic``; revalidated so no text slips through."""
    value = getattr(exc, "safe_diagnostic", None)
    return value if isinstance(value, str) and _DIAGNOSTIC.fullmatch(value) else "-"


SAFE_TRACEBACK_FRAMES = 12


def safe_traceback(exc: BaseException, *, limit: int = SAFE_TRACEBACK_FRAMES) -> str:
    """Where an exception came from, without ever saying what it said.

    ``safe_exception`` gives the category but not the location, which makes an
    unexpected internal error (an IndexError somewhere in the consensus
    pipeline) undiagnosable from production logs. This adds exactly the missing
    half: the innermost call frames as ``file:line:function``.

    Deliberately NOT the standard traceback: that renders the exception message
    and the offending source lines, both of which can carry question text,
    model output, or provider response bodies. Frame coordinates carry none of
    that -- they are positions in our own code.
    """
    frames = traceback.extract_tb(exc.__traceback__)
    if not frames:
        return "-"
    rendered = [
        f"{os.path.basename(frame.filename)}:{frame.lineno}:{frame.name}"
        for frame in frames[-limit:]
    ]
    return ">".join(rendered)


# Der globale Exception-Handler laeuft in Starlettes ServerErrorMiddleware,
# also AUSSERHALB dieser Middleware: deren Kontextvariable ist dann schon
# zurueckgesetzt und ihr send-Wrapper umgangen. Die ID liegt deshalb zusaetzlich
# im (geteilten) ASGI-Scope, damit Handler, Log-Zeile, 500er-Header und Alert
# dieselbe Kennung tragen.
CORRELATION_SCOPE_KEY = "consensio.correlation_id"


async def call_on_path(app, scope, path: str, receive, send) -> None:
    """Hand the request to ``app`` as if ``path`` had been asked for.

    uvicorn's own scope keeps the address the browser asked for (its access
    log reads it there). Starlette's 500 handler sees that scope too, not the
    copy: what the app wrote into the copy (route, request ID) is carried
    over when it raises, so the error names its route and request.
    """
    inner = {**scope, "path": path, "raw_path": path.encode("utf-8")}
    try:
        await app(inner, receive, send)
    except BaseException:
        for key, value in inner.items():
            scope.setdefault(key, value)
        raise


class CorrelationMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        started = time.monotonic()
        status_code = 500
        with correlation_scope(prefix="req") as current:
            scope[CORRELATION_SCOPE_KEY] = current
            async def send_with_correlation(message):
                nonlocal status_code
                if message.get("type") == "http.response.start":
                    status_code = int(message.get("status") or 500)
                    headers = list(message.get("headers") or [])
                    headers.append((b"x-correlation-id", current.encode("ascii")))
                    message["headers"] = headers
                await send(message)

            try:
                await self.app(scope, receive, send_with_correlation)
            finally:
                method = scope.get("method", "GET")
                record_metric(
                    "http",
                    f"{method if method in _HTTP_METHODS else 'OTHER'}:{status_code // 100}xx",
                    duration_ms=(time.monotonic() - started) * 1000,
                    outcome="failure" if status_code >= 500 else "success",
                )
