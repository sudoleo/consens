"""A finger selects without a mouseup. WebKit can place its own menu
on either side, outside the page's DOM."""
import pytest
from playwright.sync_api import expect

from test_agent_chat_frontend import _snapshot

from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401
from test_touch_targets import _agent_answer_with_sources, _pro_account

# What a finger leaves behind: a selection, no mouseup, no Shift.
SELECT_WORDS = """([selector, first, last]) => {
  const node = [...document.querySelector(selector).querySelectorAll('p')].map(p => p.firstChild).find(n => n && n.nodeType === 3);
  const range = document.createRange();
  range.setStart(node, node.data.indexOf(first));
  range.setEnd(node, node.data.indexOf(last) + last.length);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  const r = range.getBoundingClientRect();
  return {top: r.top, bottom: r.bottom};
}"""


def _press_and_select(page, first, last):
    """In one go: the finished answer is still drawn anew, and a paragraph
    taken out in between would get a press nobody hears."""
    return page.evaluate(f"""args => {{
      document.querySelector("#agentAnswerBody p").dispatchEvent(new PointerEvent("pointerdown",
        {{ bubbles: true, pointerType: "touch", isPrimary: true }}));
      return ({SELECT_WORDS})(args);
    }}""", ["#agentAnswerBody", first, last])


def test_a_touch_selection_brings_the_menu_and_asks_about_it(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True)
    try:
        page.set_viewport_size({"width": 390, "height": 800})
        _pro_account(page)
        _agent_answer_with_sources(page)
        menu = page.locator("#memorySelectionMenu")
        # The finger lands in the answer and holds: a long press, which sends
        # no mouse events at all (a tap's compatibility mouseup would hide
        # what is being tested here).
        _press_and_select(page, "race", "Monaco")
        expect(menu).to_be_visible()
        expect(menu.get_by_role("button", name="Ask about this")).to_be_visible()
        page.wait_for_function("() => getComputedStyle(document.getElementById('memorySelectionMenu')).visibility === 'visible'")
        page.wait_for_timeout(100)
        box = menu.bounding_box()
        rect = page.evaluate("() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(); return {top: r.top, bottom: r.bottom}; }")
        assert box["y"] >= rect["bottom"] + 80, (box, rect)
        menu.get_by_role("button", name="Ask about this").tap()
        expect(page.locator("#composerQuote")).to_be_visible()
        expect(page.locator("#composerQuote")).to_contain_text("race starts in Monaco")
        expect(menu).to_be_hidden()

        # Near the editor the toolbar needs the same clearance above.
        page.locator("#agentAnswerBody").evaluate(
            "el => el.style.transform = 'translateY(' + (innerHeight - 210 - el.getBoundingClientRect().top) + 'px)'")
        rect = _press_and_select(page, "climbs", "Turbie")
        expect(menu).to_be_visible()
        box = menu.bounding_box()
        assert box["y"] + box["height"] <= rect["top"] - 80, (box, rect)
        page.evaluate("() => getSelection().removeAllRanges()")
        expect(menu).to_be_hidden()
    finally:
        context.close()


@pytest.mark.parametrize("width", [320, 369])
def test_german_selection_actions_fit_on_a_phone(browser, phase4_server, width):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, before_goto=lambda page:
        page.context.add_cookies([{"name": "consens_lang", "value": "de", "url": phase4_server}]))
    try:
        page.set_viewport_size({"width": width, "height": 800})
        _pro_account(page)
        _agent_answer_with_sources(page)
        _press_and_select(page, "race", "Monaco")
        menu = page.locator("#memorySelectionMenu")
        # The bar is drawn lower than a finger; what counts is where it hears one.
        fits = '''el => { const reach = b => { const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
              const hit = step => { let n = 0; while (n < 40 && b.contains(document.elementFromPoint(x, y + step * n))) n += 0.5; return n; };
              return hit(1) + hit(-1); };
            return el.scrollWidth <= el.clientWidth + 1
            && [...el.querySelectorAll('button:not([hidden])')].every(b => reach(b) >= 44 && b.scrollWidth <= b.clientWidth + 1); }'''
        correct = menu.get_by_role("button", name="Gedächtnis korrigieren")
        more = menu.get_by_role("button", name="Weitere Aktionen")
        expect(more).to_be_visible()
        expect(correct).to_be_hidden()
        assert menu.evaluate(fits)
        _snapshot(page, f"selection-de-{width}-closed")
        more.tap()
        expect(correct).to_be_visible()
        # Past the settle time of the selection the tap may have ended.
        page.wait_for_timeout(450)
        expect(correct).to_be_visible()
        assert menu.evaluate(fits)
        assert menu.get_by_role("button", name="Merken").locator("span").bounding_box()["height"] < 20
        _snapshot(page, f"selection-de-{width}")
        correct.tap()
        expect(page.locator("#memoryEditBackdrop")).to_be_visible()
    finally:
        context.close()
