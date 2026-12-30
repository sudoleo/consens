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


LONG = ("**Dein Gruß ist gerade bei mir angekommen, die Reaktionen funktionieren also bei dir.** Ich schaue noch kurz, ob der Test "
        "einen Fall findet, in dem die Leiste fehlt, und räume dann auf.")
SHORT = "Kurz."
# Where the first line's last letter ends and where the mark is drawn.
MARK = """node => { const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), range = document.createRange(); let top = null, end = 0;
  while (texts.nextNode()) for (let i = 0; i < texts.currentNode.length; i++) {
    if (!texts.currentNode.data[i].trim()) continue;
    range.setStart(texts.currentNode, i); range.setEnd(texts.currentNode, i + 1);
    const box = range.getBoundingClientRect(); top ??= box.top;
    if (Math.abs(box.top - top) < 8) end = Math.max(end, box.right); }
  const box = node.getBoundingClientRect(), style = getComputedStyle(node, '::after');
  const x = box.left + parseFloat(style.left);
  return { gap: x - end, above: top - (box.top + parseFloat(style.top)), right: x + parseFloat(style.width), room: innerWidth }; }"""
WATCH = """node => { const seen = window.__marks = []; const look = () => { if (seen !== window.__marks) return;
    const style = getComputedStyle(node, '::after');
    seen.push([node.isConnected, style.content, style.visibility, style.opacity, style.transform, style.left, style.top].join('|'));
    requestAnimationFrame(look); }; look(); }"""


@pytest.mark.parametrize("width,dark", [(1280, True), (390, True)])
def test_the_mark_stays_at_the_end_of_the_first_line_and_never_flickers(browser, phase4_server, width, dark):
    context, page = _start(browser, phase4_server, width, dark)
    try:
        for step, words in enumerate((LONG, SHORT)):
            _run(page, "say", step, words)
            _run(page, "step", step, "vm_exec", "succeeded", {"command": f"npm test {step}"})
        lines = page.locator("#agentAnswerActivity .agent-progress > .agent-progress-update")
        expect(lines).to_have_count(2)
        page.evaluate("""words => { for (const text of words) App.agentChat.react(text, '🤔'); }""", [LONG, SHORT])
        for index in range(2):
            expect(lines.nth(index)).to_have_attribute("data-reaction", "🤔")
        page.wait_for_timeout(700)

        def at_the_words():
            for index in range(2):
                mark = lines.nth(index).evaluate(MARK)
                assert -8 <= mark["gap"] <= 8, mark
                assert 4 <= mark["above"] <= 14, mark
                assert mark["right"] <= mark["room"], mark

        at_the_words()
        _snapshot(page, f"reaction-lines-{width}")

        # The run goes on, its lines are put in anew, the mouse passes over them.
        first = lines.first
        first.evaluate(WATCH)
        for step in range(2, 5):
            _run(page, "say", step, f"Schritt {step} von vier.")
            _run(page, "step", step, "vm_exec", "succeeded", {"command": f"npm test {step}"})
            first.evaluate("node => node.parentNode.insertBefore(node, node.nextSibling)")
            if width > 600:
                first.hover(position={"x": 30, "y": 10})
                page.wait_for_timeout(200)
                page.mouse.move(5, 5)
            page.wait_for_timeout(200)
        seen = page.evaluate("() => { const seen = window.__marks; window.__marks = null; return seen; }")
        assert len(seen) > 20 and len(set(seen)) == 1, set(seen)

        # Other line breaks, same place.
        page.set_viewport_size({"width": width - 60, "height": 900})
        page.wait_for_timeout(300)
        at_the_words()
    finally:
        context.close()


def test_the_bar_waits_for_the_mouse_and_can_be_reached(browser, phase4_server):
    context, page = _start(browser, phase4_server, 1280, False)
    try:
        _run(page, "say", 0, LONG)
        _run(page, "step", 0, "vm_exec", "succeeded", {"command": "npm test"})
        words = page.locator("#agentAnswerActivity .agent-progress > .agent-progress-update")
        expect(words).to_have_count(1)
        page.wait_for_function("() => App.later.ready('reaction-bar')")
        page.wait_for_timeout(700)
        bar, box = page.locator(".agent-reactions"), words.bounding_box()
        # On its way across.
        page.mouse.move(box["x"] + 40, box["y"] - 30)
        page.mouse.move(box["x"] + 40, box["y"] + 10)
        page.mouse.move(box["x"] + 40, box["y"] + box["height"] + 60)
        page.wait_for_timeout(250)
        expect(bar).to_have_count(0)
        # Resting: it comes, waits for the slow way over and stays.
        page.mouse.move(box["x"] + 40, box["y"] + 10)
        expect(bar).to_be_visible()
        page.wait_for_timeout(200)
        _snapshot(page, "reaction-bar-lines-1280")
        there = bar.bounding_box()
        page.mouse.move(there["x"] + there["width"] / 2, there["y"] + there["height"] / 2, steps=25)
        page.wait_for_timeout(400)
        expect(bar).to_be_visible()
        page.mouse.click(there["x"] + 20, there["y"] + there["height"] / 2)
        expect(words).to_have_attribute("data-reaction", "👍")
        expect(bar).to_have_count(0)
        page.mouse.move(5, 5)
        page.mouse.move(box["x"] + 40, box["y"] + 10)
        expect(bar.get_by_role("button", name="Looks right")).to_have_attribute("aria-pressed", "true")
        page.mouse.move(5, 5)
        expect(bar).to_have_count(0)
    finally:
        context.close()


def test_the_time_stands_beside_the_reactions(browser, phase4_server):
    context, page = _start(browser, phase4_server, 1440, False)
    try:
        _run(page, "say", 0, LONG, "2026-09-20T10:00:24Z")
        _run(page, "step", 0, "vm_exec", "succeeded", {"command": "npm test"})
        words = page.locator("#agentAnswerActivity .agent-progress > .agent-progress-update")
        bar, time = page.locator(".agent-reactions"), page.locator(".global-tooltip.is-answer-time.visible")
        page.wait_for_function("() => App.later.ready('reaction-bar')")
        page.wait_for_timeout(700)
        for marked in (False, True):
            words.hover(position={"x": 40, "y": 10})
            expect(bar).to_be_visible()
            expect(time).to_be_visible()
            page.wait_for_timeout(200)
            _snapshot(page, f"reaction-time-{'marked' if marked else 'open'}")
            field, at = bar.bounding_box(), time.bounding_box()
            assert at["x"] >= field["x"] + field["width"]
            assert at["x"] + at["width"] <= 1440
            page.evaluate("text => App.agentChat.react(text, '👍')", LONG) if not marked else None
            page.mouse.move(5, 5)
            expect(bar).to_have_count(0)
            expect(time).to_have_count(0)
    finally:
        context.close()


ANSWER = "Die Sitzung bleibt jetzt bestehen. Du wirst nicht mehr abgemeldet."


@pytest.mark.parametrize("width", [1280, 390])
def test_a_finished_answer_is_marked_or_asked_about(browser, phase4_server, width):
    context, page = _start(browser, phase4_server, width, width < 600)
    phone = width < 600
    try:
        _run(page, "write", ANSWER)
        _run(page, "end", ANSWER)
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        pill = page.locator("#agentAnswer .agent-react-pill")
        expect(pill).to_have_count(1)
        page.wait_for_timeout(900)
        page.evaluate("""() => { window.__asked = []; const before = window.fetch; window.fetch = async (url, options) => {
          if (url === '/agent') window.__asked.push(JSON.parse(options.body)); return before(url, options); }; }""")
        page.locator("#questionInput").fill("Mein Entwurf")

        def choose(name):
            page.mouse.move(5, 5)
            if phone and not pill.is_visible():
                page.locator("#agentAnswer .agent-more-pill").click()
                page.wait_for_timeout(400)
                _snapshot(page, f"reaction-menu-{width}")
                page.locator(".agent-reactions-row").get_by_role("menuitem", name=name).click()
                return
            page.locator("#agentAnswerBody").hover()
            pill.hover()
            bar = page.locator(".agent-reactions")
            expect(bar).to_be_in_viewport(ratio=1)
            page.wait_for_timeout(350)
            _snapshot(page, f"reaction-answer-{width}")
            bar.get_by_role("button", name=name).click()
            expect(bar).to_have_count(0)

        choose("Looks right")
        expect(pill).to_have_attribute("data-mark", "👍")
        expect(pill).to_be_visible()
        page.mouse.move(5, 5)
        page.wait_for_timeout(300)
        _snapshot(page, f"reaction-answer-stands-{width}")
        assert page.evaluate("window.__asked.length") == 0
        assert "👍" in page.evaluate("localStorage.getItem('consensio.answerReactions.v1')")

        choose("Explain this")
        page.wait_for_function("() => window.__asked.length === 1")
        asked = page.evaluate("window.__asked[0]")
        assert asked["question"] == "🤔 Please explain this again, briefly and in plain words."
        assert asked["chat_id"] == "a" * 32
        moved = page.locator("#threadHistory .agent-react-pill")
        expect(moved).to_have_attribute("data-mark", "🤔")
        # In one line with the other actions.
        assert abs(moved.bounding_box()["y"] - page.locator("#threadHistory .agent-copy-pill").bounding_box()["y"]) <= 2
        expect(page.locator("#questionInput")).to_have_value("Mein Entwurf")
        page.wait_for_timeout(500)
        _snapshot(page, f"reaction-answer-asked-{width}")
    finally:
        context.close()
