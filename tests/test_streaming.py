import json
import threading
import unittest
from unittest import mock

import anyio
from google.api_core.datetime_helpers import DatetimeWithNanoseconds

from app.services.llm.citations import make_llm_result
import app.core.config as cfg
from app.services.llm.engines import REASONING_HEADROOM, build_provider_payload
from app.services.llm.streaming import (
    _iter_openrouter_chunks,
    _stream_openrouter_chat_completion,
    iter_sse_events,
    iter_sse_with_keepalive,
    sse_pack,
    stream_model_query,
    streaming_model_response,
)
from app.services.llm.provider_runtime import (
    ProviderCancellation,
    ProviderCancelled,
    bind_provider_cancellation,
    current_provider_cancellation,
    managed_provider_resource,
)
from app.services.llm.consensus_engine import is_consensus_error_text


class FakeSSEResponse:
    """Minimaler Ersatz für requests.Response mit iter_lines()."""

    def __init__(self, raw: str):
        self._raw = raw

    def iter_lines(self):
        for line in self._raw.split("\n"):
            yield line.encode("utf-8")


def collect_sse_body(response) -> str:
    async def consume():
        chunks = []
        async for chunk in response.body_iterator:
            chunks.append(chunk if isinstance(chunk, str) else chunk.decode("utf-8"))
        return "".join(chunks)

    return anyio.run(consume)


def parse_sse_text(raw: str):
    events = []
    fake = FakeSSEResponse(raw)
    for event_name, data_str in iter_sse_events(fake):
        events.append((event_name, json.loads(data_str)))
    return events


class ProviderCancellationTests(unittest.TestCase):
    @staticmethod
    async def _disconnect_response(response, producer_entered):
        async def receive():
            await anyio.to_thread.run_sync(lambda: producer_entered.wait(timeout=1))
            return {"type": "http.disconnect"}

        async def send(_message):
            return None

        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "method": "GET",
            "path": "/stream",
            "headers": [],
            "query_string": b"",
            "http_version": "1.1",
            "scheme": "http",
            "server": ("test", 80),
            "client": ("test", 123),
        }
        await response(scope, receive, send)

    def test_disconnect_closes_active_provider_resource(self):
        closed = threading.Event()
        producer_stopped = threading.Event()

        class BlockingResponse:
            def close(self):
                closed.set()

        def source():
            try:
                with managed_provider_resource(BlockingResponse()):
                    yield "event: delta\ndata: {}\n\n"
                    closed.wait(timeout=2)
            finally:
                producer_stopped.set()

        downstream = iter_sse_with_keepalive(source(), interval_seconds=0.01)
        self.assertIn("event: delta", next(downstream))
        downstream.close()

        self.assertTrue(closed.wait(timeout=1))
        self.assertTrue(producer_stopped.wait(timeout=1))

    def test_sse_response_is_closed_after_normal_exhaustion(self):
        response = FakeSSEResponse("event: final\ndata: {}\n\n")
        response.closed = False
        response.close = lambda: setattr(response, "closed", True)

        self.assertEqual(list(iter_sse_events(response)), [("final", "{}")])
        self.assertTrue(response.closed)

    def test_real_asgi_disconnect_closes_model_provider_resource(self):
        entered = threading.Event()
        closed = threading.Event()
        released = threading.Event()
        producer_stopped = threading.Event()

        class BlockingResponse:
            def close(self):
                closed.set()
                released.set()

        def source():
            try:
                with managed_provider_resource(BlockingResponse()):
                    entered.set()
                    released.wait(timeout=2)
                    yield {"type": "delta", "text": "late"}
            finally:
                producer_stopped.set()

        response = streaming_model_response(source(), "OpenAI")
        anyio.run(self._disconnect_response, response, entered)

        self.assertTrue(closed.wait(timeout=1))
        self.assertTrue(producer_stopped.wait(timeout=1))

    def test_parallel_streams_keep_their_own_cancellation(self):
        """Sechs gleichzeitige /ask-Streams duerfen sich nicht vermischen.

        Starlette zieht synchrone Iteratoren ueber einen Worker-Pool: jedes
        next() kann auf einem anderen Thread landen. Sieht ein Producer dabei
        die (bereits beendete und damit gecancelte) Cancellation eines fremden
        Laufs, bricht er ohne final-Event ab -- im Browser: "Connection lost
        before the response was completed."
        """
        names = [f"stream-{index}" for index in range(6)]
        seen = {name: [] for name in names}

        def source(name):
            for index in range(4):
                seen[name].append(current_provider_cancellation())
                yield {"type": "delta", "text": str(index)}
            seen[name].append(current_provider_cancellation())
            yield {"type": "final", "result": make_llm_result("done")}

        responses = {
            name: streaming_model_response(source(name), "OpenAI") for name in names
        }
        bodies = {}

        async def drive(name):
            chunks = []
            async for chunk in responses[name].body_iterator:
                chunks.append(chunk if isinstance(chunk, str) else chunk.decode("utf-8"))
                await anyio.sleep(0)
            bodies[name] = "".join(chunks)

        async def drive_all():
            async with anyio.create_task_group() as task_group:
                for name in names:
                    task_group.start_soon(drive, name)

        anyio.run(drive_all)

        for name in names:
            own = responses[name].provider_cancellation
            self.assertEqual(
                [cancellation is own for cancellation in seen[name]],
                [True] * len(seen[name]),
                f"{name} hat eine fremde Cancellation gesehen",
            )
            self.assertIn("event: final", bodies[name])

    def test_cancelled_provider_wrapper_does_not_emit_a_failure_result(self):
        cancellation = ProviderCancellation()
        cancellation.cancel()

        with bind_provider_cancellation(cancellation):
            with self.assertRaises(ProviderCancelled):
                list(stream_model_query("openai", "question", "key"))


class SSEPackTests(unittest.TestCase):
    def test_pack_roundtrip(self):
        packed = sse_pack("delta", {"text": "Hällo\nWelt"})
        self.assertTrue(packed.startswith("event: delta\ndata: "))
        self.assertTrue(packed.endswith("\n\n"))
        events = parse_sse_text(packed)
        self.assertEqual(events, [("delta", {"text": "Hällo\nWelt"})])

    def test_pack_normalizes_firestore_timestamp_in_final_metadata(self):
        timestamp = DatetimeWithNanoseconds.from_rfc3339(
            "2026-08-26T11:12:39.123456789Z"
        )

        packed = sse_pack("final", {
            "bookmark_persisted": True,
            "bookmark_meta": {"id": "b_run", "timestamp": timestamp},
        })

        events = parse_sse_text(packed)
        self.assertEqual(events[0][0], "final")
        self.assertTrue(events[0][1]["bookmark_persisted"])
        self.assertEqual(events[0][1]["bookmark_meta"]["id"], "b_run")
        self.assertEqual(
            events[0][1]["bookmark_meta"]["timestamp"],
            "2026-08-26T11:12:39.123456+00:00",
        )

    def test_iter_sse_events_multiple(self):
        raw = (
            "event: delta\ndata: {\"text\": \"a\"}\n\n"
            ": keepalive comment\n\n"
            "event: final\ndata: {\"response\": \"ab\"}\n\n"
        )
        events = parse_sse_text(raw)
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0], ("delta", {"text": "a"}))
        self.assertEqual(events[1], ("final", {"response": "ab"}))


class StreamingModelResponseTests(unittest.TestCase):
    def test_delta_and_final_events(self):
        def gen():
            yield {"type": "delta", "text": "Hel"}
            yield {"type": "delta", "text": "lo"}
            yield {
                "type": "final",
                "result": make_llm_result("Hello [S1]", [{"id": "S1", "title": "T", "url": "https://example.com"}]),
            }

        response = streaming_model_response(gen(), "OpenAI", {"free_usage_remaining": 5, "is_pro_user": False})
        self.assertEqual(response.media_type, "text/event-stream")
        self.assertEqual(response.headers.get("x-accel-buffering"), "no")

        events = parse_sse_text(collect_sse_body(response))
        self.assertEqual([name for name, _ in events], ["delta", "delta", "final"])
        final = events[-1][1]
        self.assertEqual(final["response"], "Hello [S1]")
        self.assertEqual(final["free_usage_remaining"], 5)
        self.assertEqual(final["sources"][0]["id"], "S1")

    def test_error_result_final_event(self):
        def gen():
            yield {"type": "delta", "text": "partial"}
            yield {
                "type": "final",
                "result": {"text": "", "sources": [], "error": "OpenAI could not complete this request. Please try again later.", "error_code": "provider_request_failed"},
            }

        response = streaming_model_response(gen(), "OpenAI", {"free_usage_remaining": 1})
        events = parse_sse_text(collect_sse_body(response))
        final = events[-1][1]
        self.assertIn("error", final)
        self.assertEqual(final["response"], "")
        self.assertEqual(final["free_usage_remaining"], 1)

    def test_structured_content_blocks_never_serialize_as_object_object(self):
        def gen():
            yield {
                "type": "delta",
                "text": [{"type": "text", "text": "Structured answer"}],
            }
            yield {
                "type": "final",
                "result": {
                    "text": {"type": "text", "text": "Structured answer"},
                    "sources": [],
                },
            }

        response = streaming_model_response(gen(), "DeepSeek")
        events = parse_sse_text(collect_sse_body(response))
        self.assertEqual(events[0], ("delta", {"text": "Structured answer"}))
        self.assertEqual(events[-1][1]["response"], "Structured answer")
        self.assertNotIn("[object Object]", collect_sse_body(
            streaming_model_response(gen(), "DeepSeek")
        ))

    def test_generator_exception_yields_error_final(self):
        secret = "owner@example.test|provider-body-private"

        def gen():
            yield {"type": "delta", "text": "x"}
            raise RuntimeError(secret)

        response = streaming_model_response(gen(), "Mistral", {"key_used": "User API Key"})
        with self.assertLogs("app.services.llm.streaming", level="ERROR") as logs:
            raw = collect_sse_body(response)
        events = parse_sse_text(raw)
        self.assertEqual(events[-1][0], "final")
        final = events[-1][1]
        self.assertIn("Mistral could not complete this request", final["error"])
        self.assertEqual(final["error_code"], "provider_stream_failed")
        self.assertNotIn("error_detail", final)
        self.assertEqual(final["key_used"], "User API Key")
        self.assertNotIn(secret, raw)
        self.assertNotIn(secret, "\n".join(logs.output))
        self.assertIn("RuntimeError", "\n".join(logs.output))


def _openrouter_sse(events) -> str:
    return "".join(f"data: {json.dumps(event)}\n\n" for event in events) + "data: [DONE]\n\n"


class FakeOpenRouterHTTP(FakeSSEResponse):
    status_code = 200

    def __init__(self, events):
        super().__init__(_openrouter_sse(events))
        self.closed = False

    def close(self):
        self.closed = True


class OpenRouterStreamTests(unittest.TestCase):
    def _run(self, events, provider="openai"):
        fake = FakeOpenRouterHTTP(events)
        with mock.patch("app.services.llm.streaming.requests.post", return_value=fake) as post:
            result = list(_stream_openrouter_chat_completion(
                api_key="sk-or-test",
                payload={"model": "openai/gpt-5.4-mini", "provider": {"sort": "throughput", "data_collection": "deny"}},
                provider=provider,
            ))
        return result, fake, post

    def test_delta_final_and_url_citation_use_the_common_contract(self):
        annotations = [{
            "type": "url_citation",
            "url_citation": {
                "url": "https://example.com/a",
                "title": "Example",
                "content": "Hello",
                "start_index": 0,
                "end_index": 5,
            },
        }]
        events, fake, post = self._run([
            {"choices": [{"delta": {"content": "Hel"}}]},
            {"choices": [{"delta": {"content": "lo", "annotations": annotations}, "finish_reason": "stop"}]},
        ])
        self.assertEqual([event["type"] for event in events], ["delta", "delta", "final"])
        self.assertEqual(events[-1]["result"]["text"], "Hello [S1]")
        self.assertEqual(events[-1]["result"]["sources"][0]["provider"], "openai")
        self.assertTrue(fake.closed)
        payload = post.call_args.kwargs["json"]
        self.assertTrue(payload["stream"])
        self.assertEqual(payload["provider"], {"sort": "throughput", "data_collection": "deny"})

    def test_zero_width_citation_uses_its_stream_position(self):
        annotations = [{
            "type": "url_citation",
            "url_citation": {
                "url": "https://example.com/claim",
                "title": "Claim source",
                "start_index": 0,
                "end_index": 0,
            },
        }]
        events, _, _ = self._run([
            {"choices": [{"delta": {
                "content": "First supported claim.",
                "annotations": annotations,
            }}]},
            {"choices": [{"delta": {"content": " More context follows."}, "finish_reason": "stop"}]},
        ])

        self.assertEqual(
            events[-1]["result"]["text"],
            "First supported claim. [S1] More context follows.",
        )

    def test_repeated_zero_width_snapshot_does_not_duplicate_a_citation(self):
        annotation = {
            "type": "url_citation",
            "url_citation": {
                "url": "https://example.com/repeated",
                "start_index": 0,
                "end_index": 0,
            },
        }
        events, _, _ = self._run([
            {"choices": [{"delta": {"content": "Supported.", "annotations": [annotation]}}]},
            {"choices": [{"delta": {"content": " More.", "annotations": [annotation]}, "finish_reason": "stop"}]},
        ])

        self.assertEqual(events[-1]["result"]["text"].count("[S1]"), 1)

    def test_text_before_the_search_results_is_not_part_of_the_answer(self):
        # Recorded shape of Claude Haiku 4.5 with its own search (2026-10-10):
        # the announcement, then content-free chunks with every result at 0/0.
        def result(url):
            return {"type": "url_citation", "url_citation": {"url": url, "start_index": 0, "end_index": 0}}
        answer = "Basierend auf den Suchergebnissen: Der Einlagesatz beträgt 2,50 %."
        events, _, _ = self._run([
            {"choices": [{"delta": {"content": "Ich werde die aktuellen Informationen recherchieren."}}]},
            {"choices": [{"delta": {"content": "", "annotations": [result("https://example.com/a")]}}]},
            {"choices": [{"delta": {"content": "", "annotations": [result("https://example.com/b")]}}]},
            {"choices": [{"delta": {"content": answer}, "finish_reason": "stop"}]},
        ], provider="anthropic")

        # The live card showed it; the final answer replaces it, sources at its end.
        self.assertTrue(events[0]["text"].startswith("Ich werde"))
        self.assertEqual(events[-1]["result"]["text"], answer + " [S1, S2]")

    def test_reasoning_only_length_cutoff_is_a_structured_error(self):
        events, _, _ = self._run([
            {"choices": [{"delta": {"reasoning": "thinking"}}]},
            {"choices": [{"delta": {}, "finish_reason": "length"}]},
        ])
        self.assertEqual([event["type"] for event in events], ["reasoning", "final"])
        self.assertEqual(events[-1]["result"]["error_code"], "empty_reasoning_response")
        self.assertIn("ran out of output tokens", events[-1]["result"]["error"])

    def test_low_level_parser_accepts_content_blocks_and_done(self):
        fake = FakeOpenRouterHTTP([
            {"choices": [{"delta": {"content": [{"type": "text", "text": "Hi"}]}}]},
        ])
        with mock.patch("app.services.llm.streaming.requests.post", return_value=fake):
            events = list(_iter_openrouter_chunks(api_key="key", payload={"model": "m"}))
        # [DONE] is surfaced as the transport's end confirmation (R06).
        self.assertEqual(events, [{"type": "delta", "text": "Hi"}, {"type": "done"}])

    def _run_without_done(self, events):
        # Same events as FakeOpenRouterHTTP, but the body ends without [DONE].
        fake = FakeSSEResponse("".join(f"data: {json.dumps(event)}\n\n" for event in events))
        fake.status_code = 200
        with mock.patch("app.services.llm.streaming.requests.post", return_value=fake):
            return list(_stream_openrouter_chat_completion(
                api_key="sk-or-test", payload={"model": "m"}, provider="openai",
            ))

    def test_delta_then_eof_is_interrupted_not_complete(self):
        """R06a: a stream that just stops is never a normal success."""
        events = self._run_without_done([{"choices": [{"delta": {"content": "Unfinished"}}]}])
        result = events[-1]["result"]
        self.assertEqual(result["completion"], "interrupted")
        self.assertEqual(result["text"], "Unfinished")

    def test_delta_then_length_is_token_limit_not_complete(self):
        """R06b: finish_reason=length keeps the text but marks it incomplete."""
        events, _, _ = self._run([
            {"choices": [{"delta": {"content": "Unfinished"}}]},
            {"choices": [{"delta": {}, "finish_reason": "length"}]},
        ])
        result = events[-1]["result"]
        self.assertEqual(result["completion"], "token_limit")
        self.assertEqual(result["finish_reason"], "length")

    def test_stop_and_done_are_complete(self):
        events, _, _ = self._run([
            {"choices": [{"delta": {"content": "Done."}, "finish_reason": "stop"}]},
        ])
        self.assertEqual(events[-1]["result"]["completion"], "complete")
        # [DONE] alone (no finish_reason) also confirms a normal end.
        events, _, _ = self._run([{"choices": [{"delta": {"content": "Done."}}]}])
        self.assertEqual(events[-1]["result"]["completion"], "complete")


THOUGHT_ONLY = [
    {"choices": [{"delta": {"reasoning": "thinking"}}]},
    {"choices": [{"delta": {}, "finish_reason": "length"}]},
]


class ReasoningRoomTests(unittest.TestCase):
    """A model that reasons by default must not spend the answer's tokens on it.

    Recorded case: DeepSeek V4.1 Flash, no effort pin, so the model's own
    "high", spent all 8,192 tokens of a Pro answer thinking about an SVG."""

    def _payload(self, model, max_tokens=8192, **kwargs):
        provider = cfg.get_model_config(model).provider
        return build_provider_payload(provider, question="q", system_prompt="s", model_override=model,
                                      max_output_tokens=max_tokens, **kwargs)["payload"]

    def test_a_reasoning_model_gets_room_on_top_of_the_answer(self):
        payload = self._payload(cfg.DEEPSEEK_FLASH_MODEL)
        self.assertNotIn("reasoning", payload)
        self.assertEqual(payload["max_tokens"], 8192 + REASONING_HEADROOM)
        # Reasoning off in the registry (Kimi K2.6, MiMo): the answer's cap.
        for model in (cfg.KIMI_BASE_MODEL, cfg.MIMO_BASE_MODEL):
            self.assertEqual(self._payload(model)["max_tokens"], 8192)
        # A benchmark keeps the fixed cap its results are compared at.
        self.assertEqual(self._payload(cfg.DEEPSEEK_FLASH_MODEL, benchmark_mode=True)["max_tokens"], 8192)

    def test_the_room_never_exceeds_the_models_own_completion_limit(self):
        with mock.patch("app.services.llm.agent_model_metadata.snapshot", return_value={
            "deepseek/deepseek-v4.1-flash": {"reasoning": {"default_enabled": True},
                                             "top_provider": {"max_completion_tokens": 10_000}},
        }):
            self.assertEqual(self._payload(cfg.DEEPSEEK_FLASH_MODEL)["max_tokens"], 10_000)
            self.assertEqual(self._payload(cfg.DEEPSEEK_FLASH_MODEL, max_tokens=12_000)["max_tokens"], 12_000)

    def _query(self, *responses, model=cfg.DEEPSEEK_FLASH_MODEL):
        fakes = [FakeOpenRouterHTTP(events) for events in responses]
        with mock.patch("app.services.llm.streaming.requests.post", side_effect=fakes) as post:
            events = list(stream_model_query(cfg.get_model_config(model).provider, "Draw a pelican as SVG", "key",
                                             model_override=model, max_output_tokens=8192))
        return events, [call.kwargs["json"] for call in post.call_args_list]

    def test_an_answer_that_only_reasoned_is_asked_once_more_at_a_lighter_level(self):
        events, payloads = self._query(
            THOUGHT_ONLY,
            [{"choices": [{"delta": {"content": "<svg/>"}, "finish_reason": "stop"}]}],
        )
        self.assertEqual(len(payloads), 2)
        self.assertNotIn("reasoning", payloads[0])
        self.assertEqual(payloads[1]["reasoning"], {"effort": "low"})
        self.assertEqual(payloads[1]["max_tokens"], payloads[0]["max_tokens"])
        self.assertEqual(events[-1]["result"]["text"], "<svg/>")
        self.assertNotIn("error", events[-1]["result"])
        # The first request's empty final never reaches the card.
        self.assertEqual([event["type"] for event in events].count("final"), 1)

    def test_only_one_retry_and_none_for_other_endings_or_without_a_lighter_level(self):
        events, payloads = self._query(THOUGHT_ONLY, THOUGHT_ONLY)
        self.assertEqual(len(payloads), 2)
        self.assertEqual(events[-1]["result"]["error_code"], "empty_reasoning_response")
        # Ended normally without text: no output limit, no retry.
        events, payloads = self._query([{"choices": [{"delta": {"reasoning": "x"}, "finish_reason": "stop"}]}])
        self.assertEqual(len(payloads), 1)
        self.assertEqual(events[-1]["result"]["error"], "The model returned no answer. Please try again.")
        # GLM already runs at "low" and must reason: nothing lighter to try.
        events, payloads = self._query(THOUGHT_ONLY, model=cfg.GLM_BASE_MODEL)
        self.assertEqual(len(payloads), 1)
        self.assertIn("ran out of output tokens", events[-1]["result"]["error"])


class ConsensusErrorTextTests(unittest.TestCase):
    def test_error_and_empty_texts_are_detected(self):
        self.assertTrue(is_consensus_error_text("Consensus error: 503 - UNAVAILABLE"))
        self.assertTrue(is_consensus_error_text("Invalid consensus model selected: X"))
        self.assertTrue(is_consensus_error_text(""))
        self.assertTrue(is_consensus_error_text("   "))
        self.assertTrue(is_consensus_error_text(None))

    def test_normal_answers_are_not_errors(self):
        self.assertFalse(is_consensus_error_text("The capital of France is Paris."))
        # Ein Konsens, der das Wort "error" nur enthält, ist kein Fehler
        self.assertFalse(is_consensus_error_text("Common error sources include ..."))


if __name__ == "__main__":
    unittest.main()
