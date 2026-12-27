"""A question whose chat model failed at its provider: it stays with its
sentence, one click asks again and one asks a named other model, and the chat
holds the question once. Built /app with isolated HTTP fixtures; no paid calls.
"""
import json

import pytest
from playwright.sync_api import expect
from test_agent_chat_frontend import CATALOG, _choose_mode, _snapshot
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401  (fixture)

CHAT = "a" * 32
QUESTION = "Which train leaves Hamburg for Berlin first tomorrow?"
MODELS = {**CATALOG, "fallback_model_id": next(model["id"] for model in CATALOG["models"]
                                               if model["id"] != CATALOG["default_model_id"] and not model.get("premium"))}


def _routes(page, turns, calls, failures):
    page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True}))
    page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
    page.route("**/agent/models", lambda r: _json(r, MODELS))
    page.route("**/agent/budget", lambda r: _json(r, {"token_budget": {"limit": 250000, "used": 1000, "remaining": 249000}}))
    page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
    page.route("**/chats", lambda r: _json(r, {"chat": {"id": CHAT, "execution_mode": "agent"}}))

    def answer(route):
        body = route.request.post_data_json
        calls.append(body)
        turn_id, code = str(len(calls)) * 32, failures.pop(0) if failures else None
        text = "" if code else "The first one leaves at 4:36."
        turn = {"id": turn_id, "turn_id": turn_id, "question": body["question"], "status": "failed" if code else "completed",
                "position": len(calls), "mode": "Agent", "execution_mode": "agent", "consensus": text, "differences": "",
                "model_answers": {}, "sources": [], "agent_settings": {"model_id": body["model_id"]}, "agent_activity": [],
                "completed_at": "2026-12-25T10:00:00Z",
                **({"replaceable": True, "agent_failure": {"code": code, "error": "The server’s own sentence."}} if code else {})}
        turns[:] = [item for item in turns if item["id"] != body.get("replaces")] + [turn]
        meta = {"id": body["bookmark_id"], "title": body["question"], "query": body["question"], "mode": "Agent"}
        saved = {"chat_id": CHAT, "turn_id": turn_id, "response": text, "turn": turn, "bookmark_meta": meta}
        if code == "run_interrupted":
            route.fulfill(status=503, json={"error": "Server restarting.", "recoverable": True,
                                           "recovery_state": "saved", "saved_answer": saved})
            return
        accepted = "event: accepted\ndata: " + json.dumps({"chat_id": CHAT, "turn_id": turn_id}) + "\n\n"
        end = ("event: error\ndata: " + json.dumps({"error": "The server’s own sentence.", "code": code, "recoverable": True,
                                                    "recovery_state": "saved", "saved_answer": saved}) if code
               else "event: final\ndata: " + json.dumps(saved))
        route.fulfill(content_type="text/event-stream", body=accepted + end + "\n\n")

    page.route("**/agent", answer)


def test_restart_after_the_question_was_saved_retries_in_place(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True)
    calls, turns = [], []
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        _routes(page, turns, calls, ["run_interrupted"])
        page.evaluate("() => window.__switchE2EUser('account-a')")
        _choose_mode(page, "agent")
        field = page.locator("#questionInput")
        field.fill(QUESTION)
        page.locator("#sendButton").click()
        retry = page.locator('#agentAnswerErrorActions [data-action="retry"]')
        expect(retry).to_be_visible()
        expect(field).to_have_value("")
        assert len(calls) == 1
        retry.click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("The first one leaves at 4:36.")
        assert [call.get("replaces") for call in calls] == [None, "1" * 32]
        assert len(turns) == 1
        expect(page.locator("#threadHistory .thread-history-turn")).to_have_count(0)
        expect(page.locator("#threadAskText")).to_have_text(QUESTION)
    finally:
        context.close()


@pytest.mark.parametrize("width,height,dark,code", [
    (1440, 900, False, "provider_rate_limited"), (1440, 900, True, "provider_unavailable"),
    (390, 844, True, "provider_rate_limited"), (390, 844, False, "provider_unavailable"),
    (320, 568, False, "provider_rate_limited")])
def test_a_failed_provider_leaves_two_ways_on_and_one_question(browser, phase4_server, width, height, dark, code):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    errors, calls, turns, failures = [], [], [], [code, "provider_unavailable"]
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": width, "height": height})
        _routes(page, turns, calls, failures)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, "agent")
        page.locator("#questionInput").fill(QUESTION)
        # How far up the question goes on its way into the chat, drawn frame by frame.
        page.evaluate("""() => { const ask = document.querySelector('#threadAsk'); window.__highest = Infinity;
            const look = () => { if (ask.getClientRects().length) window.__highest = Math.min(window.__highest, ask.getBoundingClientRect().top); window.__askFrame = requestAnimationFrame(look); }; look(); }""")
        page.locator("#sendButton").click()
        note, actions = page.locator("#agentAnswerError"), page.locator("#agentAnswerErrorActions button")
        expect(note).to_contain_text("its provider was busy" if code == "provider_rate_limited" else "its provider wasn’t reachable")
        expect(actions).to_have_count(2)
        expect(actions.nth(0)).to_have_text("Retry")
        expect(actions.nth(1)).to_contain_text("Send with ")
        for button in actions.all():
            expect(button).to_be_in_viewport()
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        _snapshot(page, f"provider-failure-{width}-{'dark' if dark else 'light'}")
        question = page.get_by_text(QUESTION, exact=True).locator("visible=true")
        # The first failure can arrive while the start field still glides down.
        # Retry must hold the question where it stands at the click, in every frame.
        actions.nth(0).evaluate("""button => {
          const measure = () => ({
            top: document.querySelector('#threadAsk').getBoundingClientRect().top,
            scrollY, height: document.documentElement.scrollHeight,
            composer: document.querySelector('.container').style.getPropertyValue('--thread-composer-height'),
            moving: document.body.matches('.composer-gliding, .composer-animating, .chat-scroll-following')
          });
          const trace = window.__retryPosition = { first: measure(), measure };
          button.addEventListener('click', () => {
            trace.before = trace.farthest = measure();
            trace.run = App.runRegistry.visible()?.runId;
            const tick = () => {
              const frame = measure();
              if (Math.abs(frame.top - trace.before.top) > Math.abs(trace.farthest.top - trace.before.top))
                trace.farthest = frame;
              trace.frame = requestAnimationFrame(tick);
            };
            trace.frame = requestAnimationFrame(tick);
          }, {capture: true, once: true});
        }""")
        # Two sends within 450 ms count as one gesture (run-registry.js claimStartAction).
        page.wait_for_timeout(700)
        top = page.locator("#threadAsk").bounding_box()["y"]
        assert page.evaluate("() => { cancelAnimationFrame(window.__askFrame); return window.__highest; }") >= top - 45, "the page does not ride past what it holds"
        actions.nth(0).click()
        page.wait_for_function("""() => App.runRegistry.visible()?.runId !== __retryPosition.run
          && App.runRegistry.visible()?.status !== 'running'
          && document.querySelectorAll('#agentAnswerErrorActions button').length === 2""")
        page.evaluate("() => { __retryPosition.arrived = __retryPosition.measure(); }")
        page.wait_for_timeout(500)
        positions = page.evaluate("""() => {
          const {first, before, farthest, arrived, measure, frame} = window.__retryPosition;
          cancelAnimationFrame(frame);
          delete window.__retryPosition;
          return {first, before, farthest, arrived, settled: measure()};
        }""")
        report = "\n".join(f"{stage} {reading}" for stage, reading in positions.items())
        assert len(calls) == 2, report
        for stage in ("farthest", "arrived", "settled"):
            assert abs(positions[stage]["top"] - positions["before"]["top"]) <= 1, report
        actions.nth(1).click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("The first one leaves at 4:36.")
        assert [call.get("replaces") for call in calls] == [None, "1" * 32, "2" * 32]
        assert [call["model_id"] for call in calls] == [MODELS["default_model_id"]] * 2 + [MODELS["fallback_model_id"]]
        assert len(turns) == 1 and page.locator("#threadHistory .thread-history-turn").count() == 0
        expect(page.locator("#threadAskText")).to_have_text(QUESTION)
        assert question.count() >= 1 and page.locator("#questionInput").input_value() == ""
        expect(actions).to_have_count(0)
        _snapshot(page, f"provider-failure-answered-{width}-{'dark' if dark else 'light'}")
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize("width,height,dark,lang", [
    (1440, 900, False, "en"), (390, 844, True, "de"), (320, 568, False, "de")])
def test_a_failed_run_that_comes_again_says_when(browser, phase4_server, width, height, dark, lang):
    """The saved chat of a one-time task whose first run met a busy provider."""
    from datetime import datetime, timedelta, timezone
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700, before_goto=lambda page: page.context.add_cookies(
        [{"name": "consens_lang", "value": lang, "url": phase4_server}]))
    errors, calls, turns = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": width, "height": height})
        _routes(page, turns, calls, ["provider_rate_limited"])
        now = datetime.now(timezone.utc)
        turn = {"id": "1" * 32, "turn_id": "1" * 32, "question": QUESTION, "status": "failed", "position": 1, "mode": "Agent",
                "execution_mode": "agent", "consensus": "", "differences": "", "model_answers": {}, "sources": [],
                "agent_settings": {"model_id": MODELS["default_model_id"]}, "agent_activity": [], "completed_at": now.isoformat(),
                "replaceable": True, "agent_failure": {"code": "provider_rate_limited", "error": "The server’s own sentence."},
                "agent_watch_again": (now + timedelta(minutes=10)).isoformat()}
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, "agent")
        page.locator("#questionInput").fill(QUESTION)
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerErrorActions button")).to_have_count(2)
        # The same chat as it is opened later, from what the server saved.
        page.evaluate("""turn => App.runRegistry.showSavedView({type: 'bookmark'}, {chatId: 'a'.repeat(32), turnId: turn.id,
            executionMode: 'agent', question: turn.question, consensus: '', currentTurn: turn})""", turn)
        note, actions = page.locator("#agentAnswerError"), page.locator("#agentAnswerErrorActions button")
        expect(note).to_contain_text("The next try starts by itself at " if lang == "en" else "Der nächste Versuch startet um ")
        expect(actions).to_have_count(2)
        for button in actions.all():
            expect(button).to_be_in_viewport()
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        _snapshot(page, f"run-comes-again-{width}-{'dark' if dark else 'light'}-{lang}")
        assert not errors
    finally:
        context.close()
