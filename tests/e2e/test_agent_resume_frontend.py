"""A long response that broke off (the server restarted, the provider left)
says what stands and goes on with one click, and its plan stays in view
(agent-chat.js failureNotice, agent_resume.py). Built /app with isolated HTTP
fixtures; no paid calls.
"""
import json

import pytest
from playwright.sync_api import expect
from test_agent_chat_frontend import _choose_mode, _snapshot
from test_agent_limit_notice_frontend import CHAT, _routes
from test_phase4_frontend import phase4_server, _real_firebase_page  # noqa: F401  (fixture)

QUESTION = "Build me an app for my reading list"
SAID = "The server restarted during this response. Everything done up to that point has been saved."
PLAN = [("Set up the project", "completed"), ("Save books", "completed"), ("Search by author", "in_progress"),
        ("Run the tests", "pending")]


def _activity():
    def tool(number, name, **fields):
        return {"version": 1, "step_id": f"completion:{number}", "id": f"completion:{number}:c/tool", "kind": "tool",
                "name": name, "status": "succeeded", "started_at": "2026-12-25T00:00:00Z", "duration_ms": 900, **fields}
    return [tool(0, "update_plan", items=[{"content": step, "status": state} for step, state in PLAN]),
            tool(1, "vm_write_file", path="app.py", bytes=4_100), tool(2, "vm_exec", command="pytest -q", exit_code=0)]


@pytest.mark.parametrize("width,dark", [(1440, False), (390, True)])
def test_a_response_that_broke_off_goes_on_with_one_click(browser, phase4_server, width, dark):  # noqa: F811
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    errors, calls, turns, bookmark, broken = [], [], [], {}, []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def breaks(route):
        if broken:
            return route.fallback()
        body = route.request.post_data_json
        broken.append(body)
        turn = {"id": "b" * 32, "turn_id": "b" * 32, "question": body["question"], "status": "failed", "position": 1, "mode": "Agent",
                "execution_mode": "agent", "consensus": "", "differences": "", "model_answers": {}, "sources": [],
                "agent_settings": {"model_id": body["model_id"], "label": "DeepSeek V4.1 Flash"}, "agent_activity": _activity(),
                "agent_failure": {"code": "run_interrupted", "error": SAID, "resumable": True}}
        turns.append(turn)
        bookmark.update(id=body["bookmark_id"], query=body["question"], title=body["question"], mode="Agent", execution_mode="agent",
                        chat_id=CHAT, turn_id="b" * 32, responses={"consensus": "", "differences": ""}, sources=[])
        meta = {"id": body["bookmark_id"], "title": body["question"], "query": body["question"], "mode": "Agent", "has_consensus": False}
        failure = {"error": SAID, "code": "run_interrupted", "recoverable": True, "recovery_state": "saved", "resumable": True,
                   "saved_answer": {"chat_id": CHAT, "turn_id": "b" * 32, "turn": turn, "response": "", "bookmark_meta": meta}}
        frames = [("started", {"type": "started", "chat_id": CHAT, "turn_id": "b" * 32}),
                  *(("activity", {"type": "activity", **event}) for event in _activity()), ("error", failure)]
        return route.fulfill(content_type="text/event-stream",
                             body="".join(f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in frames))
    try:
        page.set_viewport_size({"width": width, "height": 900 if width > 700 else 844})
        _routes(page, turns, bookmark, calls)
        page.route("**/agent", breaks)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, "agent")
        page.locator("#questionInput").fill(QUESTION)
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.consensus?.completedTurn?.status === 'failed'")
        expect(page.locator("#agentAnswerError")).to_have_text(SAID)
        actions = page.locator("#agentAnswerErrorActions button")
        expect(actions).to_have_text(["Continue"])
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        _snapshot(page, f"agent-resume-{width}")
        # Two sends within 450 ms count as one gesture (run-registry.js claimStartAction).
        page.wait_for_timeout(500)
        actions.click()
        page.wait_for_function("() => App.runRegistry.visible()?.question === 'Continue.'")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        assert calls[0]["question"] == "Continue." and calls[0]["resume_turn_id"] == "b" * 32
        assert calls[0]["chat_id"] == CHAT and not calls[0]["recover_only"]
        history = page.locator("#threadHistory")
        expect(history).to_contain_text(QUESTION)
        expect(history.locator("button[data-action='continue']")).to_have_count(0)
        assert not errors
    finally:
        context.close()
