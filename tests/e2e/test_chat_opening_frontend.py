"""A long chat opens on its newest answer; the turns above it are built in the
frames after. What is on screen must not move by a pixel while that happens,
nor when the empty stretch above them goes (thread-history.js)."""
import os
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_commands_frontend import app  # noqa: F401
from test_phase4_frontend import phase4_server  # noqa: F401

# Real layout with odd heights: where the last turn starts, in every frame.
WATCH = """count => new Promise(done => {
  const words = n => Array.from({ length: 9 }, (_, i) => `Paragraph ${n}.${i} ` + "and some more words ".repeat(9 + (n * 7 + i * 5) % 11)).join("\\n\\n");
  const turns = Array.from({ length: count }, (_, i) => ({ turn_id: `t${i}`, question: `Question ${i}`,
    consensus: words(i), status: "completed", position: i + 1 }));
  const history = document.getElementById("threadHistory");
  document.body.classList.remove("is-hero");
  App.followup.renderStoredTurns(turns);
  const atOnce = history.querySelectorAll(".thread-history-turn").length;
  // Room for the last turn to stand at the top, as an opened chat has it.
  history.after(Object.assign(document.createElement("div"), { style: "height: 2000px" }));
  const last = history.querySelector(".thread-history-turn:last-child");
  scrollTo(0, scrollY + last.getBoundingClientRect().top - 100);
  const tops = [], start = performance.now();
  const look = () => {
    tops.push(Math.round(last.getBoundingClientRect().top * 10) / 10);
    const built = history.querySelectorAll(".thread-history-turn").length;
    const over = built >= Math.min(count, 10) && (count > 10 || !history.querySelector(".thread-earlier"));
    if (over || performance.now() - start > 15000) done({ atOnce, built, over, tops: [...new Set(tops)] });
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})"""


@pytest.mark.parametrize("count", [6, 7, 60])
def test_the_answer_on_screen_stands_still_while_the_turns_above_are_built(app, count):  # noqa: F811
    page, errors, _ = app()
    page.wait_for_timeout(600)
    seen = page.evaluate(WATCH, count)
    assert seen["atOnce"] < 5
    assert seen["over"], seen
    assert len(seen["tops"]) == 1, seen
    assert not errors


def test_outline_opens_only_on_intent_and_keyboard_focus_is_immediate(app):  # noqa: F811
    page, errors, _ = app(dark=True)
    page.wait_for_timeout(600)
    page.evaluate(WATCH, 18)
    outline = page.locator(".chat-outline-list")
    label = outline.locator("button span").first
    outline.hover()
    page.mouse.move(600, 300)
    page.wait_for_timeout(220)
    expect(label).to_be_hidden()
    page.emulate_media(reduced_motion="no-preference")
    outline.evaluate("""el => {
        const animate = el.animate.bind(el);
        el.animate = (...args) => {
            const motion = animate(...args);
            window.outlineDuration = motion.effect.getTiming().duration;
            return motion;
        };
    }""")
    outline.hover()
    expect(label).to_be_visible()
    assert page.evaluate("window.outlineDuration") == 140
    outline.evaluate("el => Promise.all(el.getAnimations().map(anim => anim.finished))")
    if folder := os.environ.get("AGENT_SCREENSHOTS"):
        page.screenshot(path=str(Path(folder) / "chat-outline.png"))
    page.mouse.move(600, 300)
    expect(label).to_be_hidden()
    page.emulate_media(reduced_motion="reduce")
    outline.locator("button").first.focus()
    assert label.is_visible()
    outline.locator("button").first.blur()
    page.evaluate("window.outlineDuration = null")
    outline.hover()
    expect(label).to_be_visible()
    assert page.evaluate("window.outlineDuration") is None
    page.mouse.move(600, 300)
    expect(label).to_be_hidden()
    assert not errors


def test_a_line_beside_a_long_chat_leads_to_its_question(app):  # noqa: F811
    """Also to one whose turn is not built yet: it stands at the top and stays
    there while the turns above it are built (chat-outline.js)."""
    page, errors, _ = app()
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(600)
    page.evaluate(WATCH, 60)
    lines = page.locator(".chat-outline-list button")
    assert page.evaluate("document.querySelector('[data-turn-id=t30]')") is None
    lines.last.hover()
    at = page.evaluate("[...document.querySelectorAll('.chat-outline-list button')].findIndex(line => line.textContent === 'Question 30')")
    assert at >= 0, lines.count()
    lines.nth(at).click()
    top = "document.querySelector('[data-turn-id=t30] > .thread-history-question')?.getBoundingClientRect().top"
    page.wait_for_function(f"Math.abs({top} - 72) < 3")
    page.mouse.move(400, 300)
    page.wait_for_timeout(800)
    assert abs(page.evaluate(top) - 72) < 3
    assert page.locator(".chat-outline [aria-current]").get_attribute("aria-label") == "Question 30"
    assert not errors


def test_going_to_the_field_leaves_the_reader_in_place(app):  # noqa: F811
    """The page keeps a strip clear for the field (scroll-padding). The field
    itself stands in it and can never come out: the browser scrolled for it."""
    page, errors, _ = app()
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(600)
    page.evaluate(WATCH, 6)
    page.evaluate("document.activeElement.blur()")
    page.evaluate("scrollTo(0, document.documentElement.scrollHeight / 3)")
    page.wait_for_timeout(300)
    at = page.evaluate("scrollY")
    assert at > 200 and page.evaluate("document.documentElement.style.scrollPaddingBottom")
    for keys in ["Shift+Escape", "Tab", "Shift+Tab", "ControlOrMeta+k", "Escape"]:
        page.keyboard.press(keys)
        page.wait_for_timeout(350)
        assert page.evaluate("scrollY") == at, keys
    assert page.evaluate("document.activeElement.id") == "questionInput"
    # Somewhere else the strip is back.
    page.evaluate("document.activeElement.blur()")
    assert page.evaluate("document.documentElement.style.scrollPaddingBottom")
    assert not errors
