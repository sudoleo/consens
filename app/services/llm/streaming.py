"""Unified OpenRouter streaming plus the app's stable SSE response contract."""

from __future__ import annotations

import json
from contextvars import copy_context
import logging
import queue
import re
import threading
import time
from typing import Any, Dict, Generator, Iterator, Optional, Tuple

import requests
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from starlette.requests import ClientDisconnect

import app.core.config as cfg
from app.core import storage_patience
from app.core.observability import record_metric, safe_exception
from app.services.llm.citations import (
    coerce_text,
    is_search_result,
    parse_openrouter_response,
    presearch_end,
    shift_citation,
    source_response,
)
from app.services.llm import completion, usage_meter
from app.services.llm.provider_dispatch import never_reached_provider
from app.services.llm.engines import (
    OPENROUTER_CHAT_COMPLETIONS_URL,
    _ProviderHTTPStatusError,
    _ProviderResponseError,
    _error,
    _log_model_selection,
    _raise_provider_http_status,
    build_provider_payload,
    lighter_reasoning_payload,
    openrouter_headers,
)
from app.services.llm.provider_runtime import (
    analysis_http_timeout,
    current_analysis_budget,
    cancellable_sse_lines,
    ProviderCancellation,
    ProviderCancelled,
    bind_provider_cancellation,
    managed_provider_resource,
    raise_if_provider_cancelled,
)

logger = logging.getLogger(__name__)

StreamEvent = Dict[str, Any]

# no-transform: proxies and TLS-inspecting scanners may not re-encode or
# hold back the stream (RFC 9111 5.2.2.6); nginx-style buffers honour
# X-Accel-Buffering.
SSE_HEADERS = {
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
    "Connection": "keep-alive",
}

# First frame of every app SSE response: a 2 KiB comment. Some proxies and
# virus scanners release a response only after its first few KiB; the padding
# fills that window so the real frames pass at once. Clients ignore comments.
SSE_PADDING = ":" + " " * 2045 + "\n\n"


def sse_pack(event: str, data: Dict[str, Any]) -> str:
    encoded = jsonable_encoder(data)
    return f"event: {event}\ndata: {json.dumps(encoded, ensure_ascii=False)}\n\n"


SSE_KEEPALIVE_INTERVAL_SECONDS = 15.0
SSE_QUEUE_SIZE = 64
SSE_BACKPRESSURE_TIMEOUT_SECONDS = 30.0


class ProviderStreamingResponse(StreamingResponse):
    """StreamingResponse that propagates disconnects to the provider request."""

    def __init__(self, *args, cancellation: ProviderCancellation, **kwargs):
        self.provider_cancellation = cancellation
        super().__init__(*args, **kwargs)

    async def listen_for_disconnect(self, receive) -> None:
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                self.provider_cancellation.cancel()
                return

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except ClientDisconnect:
            self.provider_cancellation.cancel()
            raise
        finally:
            self.provider_cancellation.cancel()


def iter_sse_with_keepalive(
    source,
    interval_seconds: float = SSE_KEEPALIVE_INTERVAL_SECONDS,
    cancellation: ProviderCancellation | None = None,
    lead: str | None = None,
):
    """Yield ``source`` from its own pump thread, with keepalive comments.

    ``lead`` (the SSE padding) is yielded before the producer's first frame,
    unless the response was already cancelled before it was entered.
    """
    events: queue.Queue = queue.Queue(maxsize=SSE_QUEUE_SIZE)
    done = object()
    cancellation = cancellation or ProviderCancellation()
    stopped = threading.Event()

    def enqueue(item):
        deadline = time.monotonic() + SSE_BACKPRESSURE_TIMEOUT_SECONDS
        while True:
            cancellation.raise_if_cancelled()
            try:
                events.put(item, timeout=0.05)
                return
            except queue.Full:
                if time.monotonic() >= deadline:
                    cancellation.cancel()
                    cancellation.raise_if_cancelled()

    def pump():
        try:
            # What it saves at the end was paid for: it outlasts a short outage.
            with bind_provider_cancellation(cancellation), storage_patience.awaited(False):
                for item in source:
                    cancellation.raise_if_cancelled()
                    enqueue(item)
            enqueue(done)
        except ProviderCancelled:
            pass
        except BaseException as exc:  # noqa: BLE001
            try:
                enqueue(exc)
            except ProviderCancelled:
                pass
        finally:
            # A disconnect can occur between the producer's yield and the
            # queue write. Close it explicitly so receipts/resources settle
            # now, rather than depending on generator garbage collection.
            close = getattr(source, "close", None)
            try:
                if callable(close):
                    close()
            finally:
                stopped.set()

    # The producer runs on its own thread; carry the request's ContextVars
    # (correlation id for logs and alerts) over to it.
    producer_context = copy_context()
    threading.Thread(
        target=producer_context.run,
        args=(pump,),
        daemon=True,
        name="sse-keepalive-pump",
    ).start()

    next_keepalive = time.monotonic() + interval_seconds
    try:
        if lead and not cancellation.cancelled:
            yield lead
        while True:
            try:
                item = events.get(timeout=min(interval_seconds, 0.1))
            except queue.Empty:
                if stopped.is_set():
                    return
                try:
                    cancellation.raise_if_cancelled()
                except ProviderCancelled:
                    return
                if time.monotonic() >= next_keepalive:
                    yield ": keepalive\n\n"
                    next_keepalive = time.monotonic() + interval_seconds
                continue
            if item is done:
                return
            if isinstance(item, BaseException):
                raise item
            yield item
            next_keepalive = time.monotonic() + interval_seconds
    finally:
        cancellation.cancel()


def iter_sse_events(response: requests.Response) -> Iterator[Tuple[Optional[str], str]]:
    """Read standard event/data pairs, ignoring OpenRouter heartbeat comments."""
    with managed_provider_resource(response):
        yield from _sse_pairs(response.iter_lines())


def _sse_pairs(lines):
    event_name: Optional[str] = None
    data_lines: list[str] = []
    for raw_line in lines:
        line = raw_line.decode("utf-8", "replace") if isinstance(raw_line, bytes) else (raw_line or "")
        if line == "":
            if data_lines:
                yield event_name, "\n".join(data_lines)
            event_name = None
            data_lines = []
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            event_name = line[len("event:"):].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:"):].lstrip())
    if data_lines:
        yield event_name, "\n".join(data_lines)


_HALF = re.compile(r"\\u[dD][89a-fA-F]")
_SURROGATE = re.compile("[\ud800-\udfff]")


def whole_text(value):
    """``value`` with U+FFFD for each half of a character in its texts: what a
    model wrote as JSON may hold one, and no database takes it."""
    if isinstance(value, str):
        return value.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace") if _SURROGATE.search(value) else value
    if isinstance(value, dict):
        return {name: whole_text(item) for name, item in value.items()}
    if isinstance(value, list):
        return [whole_text(item) for item in value]
    return value


class WholeText:
    """The events of one stream with whole characters only.

    A gateway may cut its text inside an emoji: each half then arrives as an
    escape of its own, a lone surrogate. That has no UTF-8, so nothing that
    holds one can be saved, and the finished answer was lost with it. The first
    half waits here for its second; one that stays alone becomes U+FFFD."""

    STREAMED = frozenset({"content", "reasoning", "reasoning_content", "text", "summary", "arguments"})

    def __init__(self):
        self._held: dict[tuple, str] = {}

    def of(self, raw: str, data):
        """``data``, the event read from the JSON ``raw``."""
        return self._whole(data, ()) if self._held or _HALF.search(raw) else data

    def _whole(self, value, path):
        if isinstance(value, dict):
            return {name: self._whole(item, (*path, name)) for name, item in value.items()}
        if isinstance(value, list):
            # Pieces of the same call or block name it by their index.
            return [self._whole(item, (*path, item.get("index", at) if isinstance(item, dict) else at))
                    for at, item in enumerate(value)]
        if not isinstance(value, str):
            return value
        if "delta" in path and path[-1] in self.STREAMED:
            value = self._held.pop(path, "") + value
            if "\ud800" <= value[-1:] <= "\udbff":
                self._held[path], value = value[-1], value[:-1]
        return whole_text(value)


def _parse_json(data_str: str) -> Optional[dict]:
    try:
        parsed = json.loads(data_str)
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _content_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if not isinstance(value, list):
        return ""
    return "".join(
        coerce_text(item.get("text") or item.get("content"))
        if isinstance(item, dict) else coerce_text(item)
        for item in value
    )


def _openrouter_sse(*, api_key, request_payload):
    if current_analysis_budget() is not None:
        lines = cancellable_sse_lines(
            OPENROUTER_CHAT_COMPLETIONS_URL, headers=openrouter_headers(api_key), json=request_payload,
        )
        try:
            yield from _sse_pairs(lines)
        finally:
            lines.close()
        return
    response = requests.post(
        OPENROUTER_CHAT_COMPLETIONS_URL,
        headers=openrouter_headers(api_key),
        json=request_payload,
        timeout=analysis_http_timeout(),
        stream=True,
    )
    if response.status_code >= 400:
        with managed_provider_resource(response):
            _raise_provider_http_status(response)

    yield from iter_sse_events(response)


def _iter_openrouter_chunks(*, api_key: str, payload: dict) -> Iterator[StreamEvent]:
    raise_if_provider_cancelled()
    request_payload = dict(payload)
    request_payload["stream"] = True
    # The final chunk then carries the provider's token usage, which the bound
    # usage meter (if any) books for this request.
    request_payload["stream_options"] = {"include_usage": True}
    metered = usage_meter.start_call(request_payload)
    try:
        yield from _metered_openrouter_chunks(api_key, request_payload, metered)
    except _ProviderHTTPStatusError:
        metered.rejected()
        raise
    except BaseException as exc:
        # Connect failures and pre-dispatch stops never reached the provider;
        # a cut or timed-out body settles as started in ``finally``.
        if never_reached_provider(exc):
            metered.rejected()
        raise
    finally:
        metered.finish()


def _metered_openrouter_chunks(api_key, request_payload, metered) -> Iterator[StreamEvent]:
    whole = WholeText()
    usage = {}
    finished = False
    for _, data_str in _openrouter_sse(api_key=api_key, request_payload=request_payload):
        raise_if_provider_cancelled()
        if data_str.strip() == "[DONE]":
            # The only transport-level confirmation that the stream ended on
            # purpose. A plain EOF (socket closed, proxy cut) yields nothing.
            if usage:
                metered.observe(usage)
            yield {"type": "done"}
            return
        data = whole.of(data_str, _parse_json(data_str))
        if not data:
            continue
        if data.get("error"):
            raise _ProviderResponseError(data["error"])
        choices = [choice for choice in data.get("choices") or [] if isinstance(choice, dict)]
        # OpenRouter can send the price and the counts in separate trailing
        # chunks. A running count before more output is no final measurement.
        if usage:
            for choice in choices:
                output = choice.get("delta") or choice.get("message") or {}
                if isinstance(output, dict) and any(output.get(key) for key in (
                    "content", "reasoning", "reasoning_content", "reasoning_details", "tool_calls"
                )):
                    usage.clear()
                    break
        if isinstance(data.get("usage"), dict):
            usage.update((key, value) for key, value in data["usage"].items() if value is not None)
        finished = finished or any(choice.get("finish_reason") for choice in choices)
        if finished and usage:
            metered.observe(usage)
        for choice in choices:
            delta = choice.get("delta") or choice.get("message") or {}
            if not isinstance(delta, dict):
                continue
            text = _content_text(delta.get("content"))
            if text:
                yield {"type": "delta", "text": text}
            if any(delta.get(key) for key in ("reasoning", "reasoning_content", "reasoning_details")):
                yield {"type": "reasoning"}
            annotations = delta.get("annotations") or delta.get("citations")
            if annotations:
                # chunk_chars: the text of the same chunk, yielded just before.
                yield {"type": "annotations", "annotations": annotations, "chunk_chars": len(text)}
            if choice.get("finish_reason"):
                yield {"type": "finish", "reason": choice["finish_reason"]}


def _stream_openrouter_chat_completion(
    *,
    api_key: str,
    payload: dict,
    provider: str,
) -> Generator[StreamEvent, None, None]:
    text_parts: list[str] = []
    text_length = 0
    annotations: list = []
    annotation_keys: set[tuple] = set()
    # Text length when the first search results arrived (see presearch_end).
    results_at = None
    finish_reason = None
    terminated = False
    for event in _iter_openrouter_chunks(api_key=api_key, payload=payload):
        event_type = event.get("type")
        if event_type == "done":
            terminated = True
        elif event_type == "delta":
            text_parts.append(event["text"])
            text_length += len(event["text"])
            yield event
        elif event_type == "reasoning":
            yield event
        elif event_type == "annotations":
            value = event.get("annotations")
            for annotation in value if isinstance(value, list) else [value]:
                if not isinstance(annotation, dict):
                    continue
                annotation = dict(annotation)
                citation = annotation.get("url_citation")
                if isinstance(citation, dict):
                    citation = dict(citation)
                    if results_at is None and citation.get("url") and is_search_result(citation):
                        results_at = text_length - int(event.get("chunk_chars") or 0)
                    # Native-search providers do not all return trustworthy
                    # offsets.  Preserve the amount of text seen when the
                    # annotation arrived so citations with a 0/0 range can be
                    # placed after the supported claim instead of at byte 0.
                    citation["_stream_text_end_index"] = text_length
                    annotation["url_citation"] = citation
                    key = (
                        str(citation.get("url") or ""),
                        str(citation.get("start_index")),
                        str(citation.get("end_index")),
                    )
                    # Some streams repeat the accumulated annotation snapshot
                    # in later chunks.  Keep the first occurrence: it is the
                    # one closest to the claim that caused it.
                    if key in annotation_keys:
                        continue
                    annotation_keys.add(key)
                annotations.append(annotation)
        elif event_type == "finish":
            finish_reason = event.get("reason")

    state = completion.completion_state(finish_reason, terminated=terminated)
    answer = "".join(text_parts)
    # What the model wrote before its search results arrived is no part of
    # the answer; the final result replaces the streamed text in the card.
    cut = presearch_end(answer, results_at)
    if cut:
        answer = answer[cut:]
        annotations = [
            {**item, "url_citation": shift_citation(item["url_citation"], cut, "_stream_text_end_index")}
            if isinstance(item.get("url_citation"), dict) else item
            for item in annotations
        ]
        record_metric("presearch_text", str(payload.get("model") or provider), processed=cut)
    if not answer.strip():
        message = (
            "The model ran out of output tokens while reasoning and never produced an answer. "
            "Please try again or simplify the question."
            if finish_reason == "length"
            else "The model returned no answer. Please try again."
        )
        yield {"type": "final", "result": {
            "text": "",
            "sources": [],
            "error": message,
            "error_code": "empty_reasoning_response",
            "completion": state if state != completion.COMPLETE else completion.ERROR,
        }}
        return
    result = parse_openrouter_response(answer, annotations, provider)
    # Partial text stays visible, but it is never a normal success: the typed
    # state travels with the answer to storage and the UI.
    result["completion"] = state
    if state != completion.COMPLETE:
        result["finish_reason"] = str(finish_reason or "")[:40]
    yield {"type": "final", "result": result}


def _reasoned_to_the_limit(event: StreamEvent) -> bool:
    result = event.get("result") if event.get("type") == "final" else None
    return (isinstance(result, dict) and result.get("error_code") == "empty_reasoning_response"
            and result.get("completion") == completion.TOKEN_LIMIT)


def stream_model_query(
    provider: str,
    question: str,
    api_key: str,
    system_prompt: str | None = None,
    deep_search: bool = False,
    model_override: str | None = None,
    max_output_tokens: int | None = None,
    attachments: list[dict] | None = None,
) -> Generator[StreamEvent, None, None]:
    label = cfg.provider_label(provider)
    try:
        request_data = build_provider_payload(
            provider,
            question=question,
            system_prompt=system_prompt,
            model_override=model_override,
            deep_search=deep_search,
            max_output_tokens=max_output_tokens,
            attachments=attachments,
        )
        _log_model_selection(label, request_data["api_model"], deep_search, model_override)
        payload = request_data["payload"]
        retry = lighter_reasoning_payload(payload)
        for event in _stream_openrouter_chat_completion(api_key=api_key, payload=payload, provider=provider):
            if retry and _reasoned_to_the_limit(event):
                # The thinking is paid for either way; a second request at a
                # lighter level still gets the user an answer.
                logger.info("Answer only reasoned to max_tokens, one retry model=%s effort=%s",
                            payload.get("model"), retry["reasoning"]["effort"])
                record_metric("reasoning_retry", str(payload.get("model") or provider))
                yield from _stream_openrouter_chat_completion(api_key=api_key, payload=retry, provider=provider)
                return
            yield event
    except ProviderCancelled:
        raise
    except Exception as exc:
        raise_if_provider_cancelled()
        yield {"type": "final", "result": _error(label, exc)}


def streaming_model_response(
    stream_gen: Generator[StreamEvent, None, None],
    provider_label: str,
    extra_fields: Optional[dict] = None,
) -> StreamingResponse:
    """Wrap engine events in the app's existing delta/final SSE contract."""
    extras = dict(extra_fields or {})
    cancellation = ProviderCancellation()

    def event_source():
        last_reasoning_at = None
        try:
            with bind_provider_cancellation(cancellation):
                for item in stream_gen:
                    cancellation.raise_if_cancelled()
                    if item.get("type") == "delta":
                        text = coerce_text(item.get("text"))
                        if text:
                            yield sse_pack("delta", {"text": text})
                    elif item.get("type") == "reasoning":
                        now = time.monotonic()
                        if last_reasoning_at is None or now - last_reasoning_at >= 2.0:
                            last_reasoning_at = now
                            yield sse_pack("reasoning", {"text": ""})
                    elif item.get("type") == "final":
                        # Late extras (the booked token account) ride on the event.
                        yield sse_pack("final", source_response(
                            item.get("result"), **{**extras, **(item.get("extras") or {})}))
                        return
        except ProviderCancelled:
            return
        except Exception as exc:
            logger.error(
                "Provider stream failed provider=%s category=%s",
                provider_label,
                safe_exception(exc),
            )
            payload = {
                "error": f"{provider_label} could not complete this request. Please try again later.",
                "error_code": "provider_stream_failed",
                "response": "",
                "sources": [],
            }
            payload.update(extras)
            yield sse_pack("final", payload)
        finally:
            cancellation.cancel()
            # Close the engine generator on this (pump) thread, not later in
            # garbage collection: metered streams settle their usage here.
            close = getattr(stream_gen, "close", None)
            if callable(close):
                close()

    # Der Provider-Generator laeuft bewusst im eigenen Pump-Thread von
    # iter_sse_with_keepalive. Das ist keine Kosmetik: Starlette zieht einen
    # synchronen Iterator ueber iterate_in_threadpool, und jedes next() darf auf
    # einem anderen Worker-Thread landen. Die Cancellation haengt aber an einem
    # threading.local -- ohne festen Thread liest ein laufender Stream die
    # Cancellation eines fremden, laengst beendeten Laufs, bricht als
    # ProviderCancelled ab und schickt nie ein final-Event.
    return ProviderStreamingResponse(
        iter_sse_with_keepalive(event_source(), cancellation=cancellation, lead=SSE_PADDING),
        media_type="text/event-stream",
        headers=dict(SSE_HEADERS),
        cancellation=cancellation,
    )
