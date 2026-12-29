"""A reaction to what the agent says while it works (static/js/reactions.js):
one tap, a message for the agent, a mark at the words and no bubble in the chat.
Built /app and real Firebase UI with isolated HTTP fixtures; no paid calls.
"""
import pytest
from playwright.sync_api import expect
from test_agent_chat_frontend import _snapshot
from test_agent_told_run_frontend import _run, _start
from test_phase4_frontend import phase4_server  # noqa: F401  (fixture)

FIRST = "Gefunden: Die Sitzung läuft nach 15 Minuten ab, ohne dass die Seite es merkt."
SECOND = "Ich verlängere sie jetzt im Hintergrund, dann bleibst du angemeldet."
PRESS = """node => { const box = node.getBoundingClientRect();
  node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: box.left + 20, clientY: box.top + 8 })); }"""


@pytest.mark.parametrize("width,dark", [(1280, False), (390, True)])
def test_a_reaction_reaches_the_agent_and_stands_at_the_words(browser, phase4_server, width, dark):
    context, page = _start(browser, phase4_server, width, dark)
    phone = width < 600
    try:
        page.evaluate("""() => { window.__back = []; window.__status = 200; const before = window.fetch;
          window.fetch = async (url, options) => { if (options?.method === 'DELETE' && String(url).includes('/notes/')) {
            window.__back.push(String(url).split('/').pop()); return Response.json({}, { status: window.__status }); } return before(url, options); }; }""")
        for step, words in enumerate((FIRST, SECOND)):
            _run(page, "say", step, words)
            _run(page, "step", step, "vm_exec", "succeeded", {"command": f"npm test {step}"})
        lines = page.locator("#agentAnswerActivity .agent-progress > .agent-progress-update")
        expect(lines).to_have_count(2)
        words = lines.first
        page.wait_for_timeout(700)
        top = lines.nth(1).bounding_box()["y"]

        def choose(name):
            if phone:
                words.evaluate(PRESS)
                expect(page.locator(".agent-reactions").get_by_role("button", name="Copy")).to_be_visible()
            else:
                page.mouse.move(5, 5)
                words.hover()
            expect(page.locator(".agent-reactions")).to_be_in_viewport(ratio=1)
            page.wait_for_timeout(250)
            _snapshot(page, f"reactions-{width}")
            page.locator(".agent-reactions").get_by_role("button", name=name).click()
            expect(page.locator(".agent-reactions")).to_have_count(0)

        choose("Looks right")
        expect(words).to_have_attribute("data-reaction", "👍")
        page.wait_for_function("() => window.__notes.length === 1")
        note = page.evaluate("window.__notes[0]")
        assert note["text"].startswith(f"👍 “{FIRST}”\n[") and "now" not in note
        # Nothing moves for the mark, and it stays on the screen.
        assert abs(lines.nth(1).bounding_box()["y"] - top) < 1
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.mouse.move(5, 5)
        page.wait_for_timeout(300)
        _snapshot(page, f"reaction-stands-{width}")

        # Pressed again before the agent read it: taken back.
        choose("Looks right")
        expect(words).not_to_have_attribute("data-reaction", "👍")
        page.wait_for_function("() => window.__back.length === 1")
        assert page.evaluate("window.__back[0]") == note["note_id"]

        choose("Wrong direction")
        page.wait_for_function("() => window.__notes.length === 2")
        _run(page, "read", 2, page.evaluate("window.__notes[1]"))
        expect(words).to_have_attribute("data-reaction", "👎")
        expect(page.locator(".agent-user-message")).to_have_count(0)
        # Read is read.
        page.evaluate("window.__status = 409")
        choose("Wrong direction")
        expect(page.get_by_text("The agent has already read your reaction.")).to_be_visible()
        expect(words).to_have_attribute("data-reaction", "👎")
    finally:
        context.close()
