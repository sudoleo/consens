"""Steering a running Agent response, as in Claude Code: a message typed
while the agent works goes into the run before its next step, "Send now"
(or Ctrl+Enter) breaks off what runs for it, and the turn shows it as the
user's message once the agent read it. Built /app and real Firebase UI with
isolated HTTP fixtures; no paid calls. The run's side is covered in
tests/test_agent_notes.py.
"""
import os
import re

import pytest
from playwright.sync_api import expect
from test_agent_chat_frontend import CATALOG, _choose_mode, _snapshot
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401  (fixture)

# Every picture between the click and the message's rest: its top, how much of it
# shows, the top of the line under it, and the width of what stands under it.
MOTION = """() => { const seen = window.__motion = []; const began = performance.now();
  const box = node => node?.getClientRects().length ? node.getBoundingClientRect() : null;
  const look = () => { const bubble = document.querySelector('.agent-progress > .agent-user-message');
    const lines = document.querySelectorAll('.agent-progress > :is(.agent-progress-step, .agent-current-status)');
    seen.push({ at: performance.now() - began, top: box(bubble)?.top ?? null, seen: bubble ? Number(getComputedStyle(bubble).opacity) : 0,
      line: box(lines[lines.length - 1])?.top ?? null, was: document.querySelectorAll('.agent-user-message-was').length });
    if (seen === window.__motion) requestAnimationFrame(look); }; look(); }"""


def moving(frames, key):
    """The times between which it moved."""
    steps = [(before, after) for before, after in zip(frames, frames[1:])
             if None not in (before[key], after[key]) and abs(after[key] - before[key]) >= .5]
    return (steps[0][0]["at"], steps[-1][1]["at"]) if steps else None


@pytest.mark.parametrize("width,dark", [(1280, False), (390, True)])
@pytest.mark.parametrize("already_read", [False, True])
def test_steering_a_running_response(browser, phase4_server, width, dark, already_read):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/user_status", lambda route: _json(route, {"tier": "free", "agent_access": True}))
        page.route("**/agent/models", lambda route: _json(route, CATALOG))
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, "agent")
        # A response that stays open; the run's endpoints answer as the server does.
        page.evaluate("""() => {
          const original = window.fetch;
          window.__notes = [];
          window.__asked = [];
          window.__withdrawals = [];
          window.fetch = async (url, options) => {
            if (String(url).endsWith('/notes')) {
              window.__notes.push({ url, body: JSON.parse(options.body), at: Date.now() });
              return new Response(JSON.stringify({ status: 'added', id: JSON.parse(options.body).note_id }),
                { headers: { 'Content-Type': 'application/json' } });
            }
            if (options?.method === 'DELETE' && String(url).includes('/notes/')) {
              window.__withdrawals.push(url);
              if (window.__alreadyRead) return Response.json({ code: 'note_read' }, { status: 409 });
              return Response.json({ status: 'withdrawn' });
            }
            if (String(url).endsWith('/now')) {
              window.__notes.push({ url, now: true });
              return new Response(JSON.stringify({ status: 'now' }), { headers: { 'Content-Type': 'application/json' } });
            }
            if (String(url).endsWith('/stop')) return Response.json({ status: 'stopping' });
            if (url !== '/agent') return original(url, options);
            window.__asked.push(JSON.parse(options.body).question);
            const encoder = new TextEncoder();
            return new Response(new ReadableStream({ start(controller) {
              window.__emitAgent = event => controller.enqueue(encoder.encode('event: activity\\ndata: ' + JSON.stringify(event) + '\\n\\n'));
              window.__emitAgent({version:1, step_id:'completion:0', kind:'tool', id:'completion:0:call/tool', name:'web_search', status:'running'});
              options.signal.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError')));
            }}), {headers:{'Content-Type':'text/event-stream'}});
          };
        }""")
        field = page.locator("#questionInput")
        field.fill("Compare the mortgage rates")
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerActivity .agent-progress")).to_be_visible()
        if width < 700:
            # Sending collapses mobile controls; focus opens the actual composer.
            field.click()
        # Explicit queueing keeps a draft for the next answer on either screen.
        field.fill("Save this for later")
        page.locator("#attachTrigger").click()
        queue = page.locator("#attachQueueOption")
        expect(queue).to_be_visible()
        if os.environ.get("AGENT_SCREENSHOTS"):
            page.locator("#attachMenu").evaluate("el => Promise.allSettled(el.getAnimations().map(anim => anim.finished))")
            _snapshot(page, f"queue-option-{width}")
        queue.click()
        expect(field).to_have_value("")
        waiting = page.locator("#agentQueue .agent-queue-item")
        expect(waiting).to_contain_text("Save this for later")
        expect(waiting.locator(".agent-queue-state")).to_have_text("Sends after this response")
        assert page.evaluate("window.__notes") == []
        waiting.locator(".agent-queue-remove").click()
        expect(page.locator("#agentQueue")).to_be_hidden()
        # Enter while it works: into the run, before its next step, not after it.
        field.fill("Only the 2026 figures")
        expect(page.locator("#sendButton")).to_have_attribute("title", "Send into the running response")
        # The first line has come to rest.
        page.wait_for_timeout(600)
        page.evaluate(MOTION)
        field.press("Enter")
        # It stands in the turn at once, as the user's message, and nowhere else.
        message = page.locator("#agentAnswerActivity .agent-user-message")
        expect(message.locator(".agent-user-message-text")).to_have_text("Only the 2026 figures")
        state = message.locator(".agent-user-message-state")
        expect(state.locator(".agent-user-message-label")).to_have_text("Read before the next step")
        expect(page.locator("#agentQueue")).to_be_hidden()
        now = state.locator(".agent-queue-now")
        expect(now).to_have_text("Send now")
        sent = page.evaluate("() => window.__notes[0].body")
        note_id = sent.pop("note_id")
        assert re.fullmatch(r"[0-9a-f]{12}", note_id)
        assert sent == {"text": "Only the 2026 figures"}
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        page.wait_for_timeout(700)
        frames = page.evaluate("() => { const seen = window.__motion; window.__motion = []; return seen; }")
        tops = [frame["top"] for frame in frames if frame["top"] is not None]
        lines = [frame["line"] for frame in frames if frame["line"] is not None]
        for way, name, direction in ((tops, "message", -1), (lines, "line", 1)):
            assert all((after - before) * direction >= -.5 for before, after in zip(way, way[1:])), f"the {name} never turns back: {way}"
        assert tops[0] - tops[-1] <= 25, "it rises the last bit, not across the window"
        assert frames[[frame["top"] is not None for frame in frames].index(True)]["seen"] == 0 and frames[-1]["seen"] == 1
        rose, made_room = moving(frames, "top"), moving(frames, "line")
        # Both decelerate, so the last half pixel of the shorter way comes a little sooner.
        assert abs(rose[0] - made_room[0]) <= 50 and rose[1] <= made_room[1] + 50, f"one motion: {rose}, {made_room}"
        _snapshot(page, f"agent-steer-waiting-{width}-{'dark' if dark else 'light'}")
        now.click()
        expect(state.locator(".agent-user-message-label")).to_have_text("Sending now…")
        expect(now).to_be_hidden()
        page.wait_for_timeout(300)
        page.evaluate(MOTION)
        page.evaluate("() => { window.__bubble = document.querySelector('.agent-user-message'); }")
        assert page.evaluate("() => window.__notes[1].url").endswith(f"/notes/{note_id}/now")
        # The run read it: the same bubble goes on, without the line under it.
        page.evaluate(f"""() => window.__emitAgent({{version:1, step_id:'completion:1', id:'completion:1/note-{note_id}',
          kind:'progress', text:'Only the 2026 figures', from_user:true}})""")
        page.evaluate("""() => window.__emitAgent({version:1, step_id:'completion:1', kind:'tool',
          id:'completion:1:call/tool', name:'web_search', status:'running'})""")
        expect(state).to_have_count(0)
        expect(message).to_have_text("Only the 2026 figures")
        # Read, its words go in place: nothing around it moves.
        page.wait_for_timeout(300)
        frames = page.evaluate("() => { const seen = window.__motion; window.__motion = []; return seen; }")
        assert (moving(frames, "top"), moving(frames, "line")) == (None, None)
        assert any(frame["was"] for frame in frames) and not frames[-1]["was"], "the words fade, they do not vanish"
        assert page.evaluate("() => document.querySelector('.agent-user-message') === window.__bubble")
        expect(page.locator("#agentAnswerActivity .agent-progress .agent-user-note")).to_have_count(0)
        # The user's side, as their question: on the right.
        bubble = page.locator("#agentAnswerActivity .agent-user-message").bounding_box()
        activity = page.locator("#agentAnswerActivity").bounding_box()
        assert abs((bubble["x"] + bubble["width"]) - (activity["x"] + activity["width"])) < 2
        _snapshot(page, f"agent-steer-read-{width}-{'dark' if dark else 'light'}")
        # A provider summary is not the reply to the live message.
        page.evaluate("""() => window.__emitAgent({version:1, step_id:'completion:2', kind:'progress',
          id:'completion:2/thinking', text:'I will wait for the command to finish.', summary_source:'provider_summary'})""")
        live = page.locator("#agentAnswerActivity .agent-progress")
        expect(live).to_contain_text("Searching the web")
        expect(live).not_to_contain_text("I will wait for the command")
        page.evaluate("""() => window.__emitAgent({version:1, step_id:'completion:2', kind:'progress',
          id:'completion:2/note', text:'For 2026 I found three entries.'})""")
        expect(live).to_contain_text("For 2026 I found three entries.")
        # Opened, the activity shows it at its place among the steps instead.
        page.locator("#agentAnswerActivity > details > summary").click()
        expect(page.locator("#agentAnswerActivity .agent-activity-content .agent-user-note-text")).to_have_text(
            "Only the 2026 figures")
        expect(message).to_be_hidden()
        page.locator("#agentAnswerActivity > details > summary").click()
        if width >= 700:
            # Ctrl+Enter sends now in one go.
            field.fill("In German, please")
            field.press("Control+Enter")
            expect(page.locator(".agent-user-message-label")).to_have_text("Sending now…")
            second = page.evaluate("() => window.__notes[2].body")
            assert second.pop("note_id") != note_id
            assert second == {"text": "In German, please", "now": True}
        else:
            field.fill("In German, please")
            field.press("Enter")
        field.fill("Then make a table")
        field.press("Enter")
        # A double tap on Send must not count as Stop.
        page.wait_for_function("""() => window.__notes.at(-1)?.body?.text === 'Then make a table'
          && Date.now() - window.__notes.at(-1).at > 450""")
        field.fill("")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'canceled'")
        expect(field).to_have_value("")
        waiting = page.locator('#agentQueue [data-state="paused"]')
        words = ["In German, please", "Then make a table"]
        expect(waiting.locator(".agent-queue-text")).to_have_text(words)
        if width >= 700:
            waiting.get_by_role("button", name="Move up").click()
            expect(waiting.locator(".agent-queue-text")).to_have_text(list(reversed(words)))
        expect(page.locator("#agentQueue").get_by_role("button", name="Resume all")).to_be_visible()
        chosen = waiting.filter(has_text="Then make a table")
        # A receipt may have been lost before Stop. Only an unread note needs another turn.
        page.evaluate("read => { window.__alreadyRead = read; }", already_read)
        chosen.get_by_role("button", name="Send only this").click()
        expect(waiting.locator(".agent-queue-text")).to_have_text(["In German, please"])
        note = page.evaluate("window.__notes.at(-1)")
        assert page.evaluate("window.__withdrawals") == [f"{note['url']}/{note['body']['note_id']}?bookmark_id={note['body']['bookmark_id']}"]
        if already_read:
            assert page.evaluate("window.__asked") == ["Compare the mortgage rates"]
        else:
            page.wait_for_function("() => window.__asked.length >= 2")
            assert page.evaluate("window.__asked") == ["Compare the mortgage rates", "Then make a table"]
        expect(waiting.locator(".agent-queue-state")).to_have_text("Paused")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    finally:
        context.close()
