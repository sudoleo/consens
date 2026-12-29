"""Layers under a finger: what covers the page holds it
still, and the phone menu follows a swipe to close. Chromium has no real
finger here; CDP touch events stand in for one (pointerType "touch")."""
import re

import pytest
from playwright.sync_api import expect

from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401
from test_mobile_navigation import seed_long_answer

STATE = """() => ({
  open: document.querySelector('.sidebar').classList.contains('active'),
  x: new DOMMatrix(getComputedStyle(document.querySelector('.sidebar')).transform).m41,
  dim: Number(getComputedStyle(document.body, '::after').opacity),
  locked: getComputedStyle(document.documentElement).overflowY === 'hidden',
  focus: document.activeElement?.id || '',
  y: Math.round(scrollY),
})"""


def swipe(cdp, page, start, end, steps=8):
    (x0, y0), (x1, y1) = start, end
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x0, "y": y0, "id": 1}]})
    for i in range(1, steps + 1):
        x = x0 + (x1 - x0) * i / steps
        y = y0 + (y1 - y0) * i / steps
        cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y, "id": 1}]})
        page.wait_for_timeout(16)
    # The finger comes to rest before it lifts: no fling, whose stopping tap
    # Chromium would swallow (it is the travelled distance that decides here).
    page.wait_for_timeout(120)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x1, "y": y1, "id": 1}]})


def lift(cdp):
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})


def _reading_page(browser, server):
    context, page = _real_firebase_page(browser, server, has_touch=True)
    page.set_viewport_size({"width": 390, "height": 780})
    seed_long_answer(page)
    # Reading mode hides the menu button on the way down and shows it after
    # some travel up. On a busy machine the long answer still lays out while
    # the test scrolls (scroll anchoring moves the page down again), so wait
    # until the page stands, then go up in steps until the button is back.
    frames = "() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))"
    page.wait_for_function("""() => new Promise(done => {
      const h = document.documentElement.scrollHeight;
      requestAnimationFrame(() => requestAnimationFrame(() => done(document.documentElement.scrollHeight === h)));
    })""", timeout=5000)
    page.evaluate("window.scrollTo(0, 400)")
    page.evaluate(frames)
    page.wait_for_timeout(200)
    toggle = page.locator("#toggleSidebarButton")
    for _ in range(4):
        page.evaluate("window.scrollBy(0, -80)")
        page.evaluate(frames)
        page.wait_for_timeout(100)
        if toggle.is_visible():
            break
    expect(toggle).to_be_visible()
    return context, page, context.new_cdp_session(page)


def _open_menu(page):
    # A menu on its way out still lies over the menu button.
    page.wait_for_function("""() => { const menu = document.getElementById('appSidebar');
      return menu.getBoundingClientRect().right <= 0 || getComputedStyle(menu).visibility === 'hidden'; }""")
    page.locator("#toggleSidebarButton").tap()
    expect(page.locator("#appSidebar")).to_have_class(re.compile(r"\bactive\b"))
    page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().left >= -.5")


def test_open_menu_holds_the_page_and_follows_the_finger(browser, phase4_server):
    context, page, cdp = _reading_page(browser, phase4_server)
    try:
        before = page.evaluate(STATE)["y"]
        _open_menu(page)
        state = page.evaluate(STATE)
        assert state["locked"] and state["focus"] == "sidebarToggleInner"
        width = page.locator("#appSidebar").bounding_box()["width"]

        # Up and down in the menu is the list's own; the thread does not move.
        swipe(cdp, page, (150, 520), (150, 260))
        lift(cdp)
        page.wait_for_timeout(300)
        state = page.evaluate(STATE)
        assert state["open"] and state["y"] == before

        # A short swipe to the left: the menu and its dim follow, then settle back.
        swipe(cdp, page, (250, 400), (250 - 0.2 * width, 404))
        held = page.evaluate(STATE)
        assert held["x"] < -0.1 * width and 0.6 < held["dim"] < 1
        lift(cdp)
        settling = page.evaluate(STATE)
        # From where the finger left it, not from a jump.
        assert settling["dim"] < 0.95 and settling["x"] < -10
        page.wait_for_function("() => new DOMMatrix(getComputedStyle(document.getElementById('appSidebar')).transform).m41 === 0")
        assert page.evaluate(STATE)["open"]

        # Past a third: it closes from where it is, focus goes back to the menu button.
        swipe(cdp, page, (250, 400), (250 - 0.45 * width, 400))
        lift(cdp)
        closing = page.evaluate(STATE)
        assert not closing["open"] and closing["x"] < -0.3 * width and closing["dim"] > 0.3
        expect(page.locator("#toggleSidebarButton")).to_be_focused()
        state = page.evaluate(STATE)
        assert not state["locked"] and state["y"] == before

        # The dimmed page takes the same swipe.
        _open_menu(page)
        swipe(cdp, page, (370, 420), (190, 420))
        lift(cdp)
        expect(page.locator("#appSidebar")).not_to_have_class(re.compile(r"\bactive\b"))

        # "Reduce motion": the menu does not travel with the finger (it fades,
        # motion.css), the swipe still closes it.
        page.emulate_media(reduced_motion="reduce")
        _open_menu(page)
        swipe(cdp, page, (250, 400), (250 - 0.45 * width, 400))
        assert page.evaluate(STATE)["x"] == 0
        lift(cdp)
        expect(page.locator("#appSidebar")).not_to_have_class(re.compile(r"\bactive\b"))
    finally:
        context.close()


def test_releasing_a_held_drawer_starts_at_rest_with_its_dim(browser, phase4_server):
    context, page, _ = _reading_page(browser, phase4_server)
    try:
        sample = page.evaluate("""async () => {
          const touch = (type, x, time) => {
            const event = new PointerEvent('pointer' + type, {pointerType: 'touch', isPrimary: true,
              pointerId: 7, clientX: x, clientY: 400, bubbles: true});
            Object.defineProperty(event, 'timeStamp', {value: time});
            document.body.dispatchEvent(event);
          };
          const drawer = document.getElementById('appSidebar');
          const box = () => drawer.getBoundingClientRect();
          touch('down', 5, 0);
          touch('move', 147, 150);
          await new Promise(requestAnimationFrame);
          const start = box().right;
          touch('up', 147, 420);
          // The state of the dim follows the drawer in a mutation observer.
          await Promise.resolve();
          const slide = drawer.getAnimations().find(a => a.transitionProperty === 'transform');
          const dim = document.getAnimations().find(a => a.effect.target === document.body &&
            a.effect.pseudoElement === '::after' && a.transitionProperty === 'opacity');
          for (const animation of [slide, dim]) {
            animation.pause();
            animation.currentTime = 1000 / 120;
          }
          return {step: box().right - start, edge: box().right / box().width,
            dim: Number(getComputedStyle(document.body, '::after').opacity)};
        }""")
        assert 0 < sample["step"] < 5
        assert sample["dim"] == pytest.approx(sample["edge"], abs=.005)
    finally:
        context.close()


def test_the_menu_opens_by_hand_from_the_edge_or_across_the_thread(browser, phase4_server):
    """On a phone the menu also opens by hand (app-init.js bindDrawerSwipe):
    from the left edge it follows the finger with its dim, a clearly sideways
    drag across the thread opens it too; reading up and down does not, and a
    row that scrolls sideways keeps its own drag."""
    context, page, cdp = _reading_page(browser, phase4_server)
    try:
        width = page.locator("#appSidebar").bounding_box()["width"]
        before = page.evaluate(STATE)["y"]

        # From the edge: the menu and its dim follow the finger, then it opens.
        swipe(cdp, page, (6, 400), (6 + 0.5 * width, 402))
        held = page.evaluate(STATE)
        assert not held["open"] and -0.65 * width < held["x"] < -0.35 * width and 0.2 < held["dim"] < 0.8, held
        assert page.evaluate("getComputedStyle(document.getElementById('appSidebar')).visibility") == "visible"
        lift(cdp)
        expect(page.locator("#appSidebar")).to_have_class(re.compile(r"\bactive\b"))
        expect(page.locator("#sidebarToggleInner")).to_be_focused()
        page.wait_for_function("() => new DOMMatrix(getComputedStyle(document.getElementById('appSidebar')).transform).m41 === 0")
        assert page.evaluate(STATE)["y"] == before
        page.keyboard.press("Escape")
        expect(page.locator("#appSidebar")).not_to_have_class(re.compile(r"\bactive\b"))

        # Across the thread: a clearly sideways drag opens it as well.
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().right <= 0")
        swipe(cdp, page, (120, 420), (120 + 0.5 * width, 426))
        lift(cdp)
        expect(page.locator("#appSidebar")).to_have_class(re.compile(r"\bactive\b"))
        page.keyboard.press("Escape")
        expect(page.locator("#appSidebar")).not_to_have_class(re.compile(r"\bactive\b"))

        # Up and down is reading: the page moves, the menu stays shut.
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().right <= 0")
        start = page.evaluate(STATE)["y"]
        swipe(cdp, page, (200, 600), (230, 300))
        lift(cdp)
        page.wait_for_timeout(300)
        state = page.evaluate(STATE)
        assert not state["open"] and state["y"] != start

        # A row that scrolls sideways (a wide table, code) keeps the drag.
        page.evaluate("""() => {
          const row = document.createElement('div');
          row.id = 'wideRow';
          row.style.cssText = 'overflow-x:auto;width:300px;height:80px;margin:0 auto';
          row.innerHTML = '<div style="width:1200px;height:80px"></div>';
          const turn = [...document.querySelectorAll('.thread-history-turn')].find(node => {
            const box = node.getBoundingClientRect(); return box.top < innerHeight / 2 && box.bottom > innerHeight / 2; })
            || document.querySelector('.thread-history-turn');
          turn.append(row);
          row.scrollIntoView({ block: 'center' });
          row.scrollLeft = 400;
        }""")
        page.wait_for_timeout(200)
        box = page.locator("#wideRow").bounding_box()
        y = box["y"] + box["height"] / 2
        swipe(cdp, page, (box["x"] + 40, y), (box["x"] + 40 + 0.5 * width, y + 2))
        lift(cdp)
        page.wait_for_timeout(300)
        assert not page.evaluate(STATE)["open"]
        assert page.evaluate("document.getElementById('wideRow').scrollLeft") < 400
    finally:
        context.close()


def test_landscape_arrow_clears_all_three_actions_while_reading(browser, phase4_server):
    context, page, _ = _reading_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": 568, "height": 320})
        page.evaluate("window.scrollTo(0, 0)")
        latest = page.locator(".chat-scroll-latest")
        expect(latest).to_be_visible()
        expect(latest).to_have_css("opacity", "1")
        actions = page.locator(".thread-history-tabs").first.locator(".consensus-evidence-action")
        expect(actions).to_have_count(3)
        arrow = latest.bounding_box()
        page.evaluate("y => window.scrollBy(0, y)", actions.first.bounding_box()["y"] - arrow["y"] + 8)
        for action in actions.all():
            box = action.bounding_box()
            assert box["y"] < arrow["y"] + 20 < box["y"] + box["height"]
            assert box["x"] + box["width"] <= arrow["x"] - 2
    finally:
        context.close()


def test_latest_leaves_the_first_answers_sources_tappable_in_landscape(browser, phase4_server):
    context, page, _ = _reading_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": 667, "height": 375})
        page.evaluate("window.scrollTo(0, 0)")
        latest = page.locator(".chat-scroll-latest")
        expect(latest).to_be_visible()
        expect(latest).to_have_css("opacity", "1")
        sources = page.locator('.consensus-evidence-action:has([data-tab="sources"])').first
        box = sources.bounding_box()
        # Locator.tap scrolls the target out from under a floating control.
        # A finger on the screen needs to reach it right where it is.
        page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        expect(page.locator("#answerReaderTitle")).to_have_text("Sources")
        expect(page.locator("#answerReaderInspector")).to_contain_text("First turn source")
    finally:
        context.close()


def test_rotation_cancels_the_edge_swipe_without_blocking_the_chat(browser, phase4_server):
    context, page, cdp = _reading_page(browser, phase4_server)
    try:
        swipe(cdp, page, (6, 300), (215, 302))
        assert 0 < page.evaluate(STATE)["dim"] < 1
        page.set_viewport_size({"width": 844, "height": 390})
        cdp.send("Input.dispatchTouchEvent", {"type": "touchCancel", "touchPoints": []})
        page.wait_for_function(f"""() => {{
            const s = ({STATE})();
            return !s.open && !s.locked && !s.dim && appSidebar.getBoundingClientRect().right <= 0;
        }}""")
        _open_menu(page)
    finally:
        context.close()


def test_a_second_finger_never_leaves_the_menu_hanging(browser, phase4_server):
    """A second finger during the swipe dropped it; the menu hung
    half way out, dimmed, with no finger left to end it."""
    context, page, cdp = _reading_page(browser, phase4_server)
    try:
        _open_menu(page)
        width = page.locator("#appSidebar").bounding_box()["width"]
        x = 250 - 0.2 * width
        swipe(cdp, page, (250, 400), (x, 404))
        assert page.evaluate(STATE)["x"] < -0.1 * width
        # A second finger touches the page and lifts again.
        first = {"x": x, "y": 404, "id": 1}
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [first, {"x": 120, "y": 640, "id": 2}]})
        page.wait_for_timeout(50)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": [first]})
        page.wait_for_timeout(50)
        # The first finger goes on to the left and lifts.
        far = 250 - 0.6 * width
        for step in range(1, 5):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x + (far - x) * step / 4, "y": 404, "id": 1}]})
            page.wait_for_timeout(16)
        page.wait_for_timeout(120)
        lift(cdp)
        # Wherever the gesture ended, the menu is not left between open and closed.
        page.wait_for_function("""() => { const menu = document.getElementById('appSidebar');
          return !menu.classList.contains('is-dragging') && !menu.style.transform; }""", timeout=3000)
        page.wait_for_timeout(500)
        state = page.evaluate(STATE)
        assert (state["open"] and state["x"] == 0 and state["dim"] == 1) or (not state["open"] and state["dim"] == 0), state
    finally:
        context.close()


def test_every_covering_layer_holds_the_page(browser, phase4_server):
    context, page, cdp = _reading_page(browser, phase4_server)
    try:
        locked = "() => getComputedStyle(document.documentElement).overflowY === 'hidden'"
        assert not page.evaluate(locked)
        # The dialog of the memory comes with the menu that opens it.
        assert page.evaluate("App.later.load('selection')")
        layers = {
            "dialog": ("App.modalDialog.open(document.getElementById('helpModal'))",
                       "App.modalDialog.close(document.getElementById('helpModal'))"),
            "sentence card": ("document.getElementById('claimSheetBackdrop').hidden = false",
                              "document.getElementById('claimSheetBackdrop').hidden = true"),
            "activity sheet": ("document.body.classList.add('agent-sidebar-sheet')",
                               "document.body.classList.remove('agent-sidebar-sheet')"),
            "memory": ("document.getElementById('memoryEditBackdrop').hidden = false",
                       "document.getElementById('memoryEditBackdrop').hidden = true"),
        }
        for name, (show, hide) in layers.items():
            page.evaluate(f"() => {{ {show}; }}")
            assert page.evaluate(locked), name
            page.evaluate(f"() => {{ {hide}; }}")
            assert not page.evaluate(locked), name
        # A finger on an open dialog's dim does not scroll the thread behind it.
        before = page.evaluate("Math.round(scrollY)")
        page.evaluate("App.modalDialog.open(document.getElementById('helpModal'))")
        swipe(cdp, page, (20, 700), (20, 300))
        lift(cdp)
        page.wait_for_timeout(300)
        assert page.evaluate("Math.round(scrollY)") == before
    finally:
        context.close()


def test_a_dialog_holds_the_desktop_page_without_moving_its_composer(browser, phase4_server):
    """The lock is on the root only. With body locked too, body
    became a scroll box and the sticky composer left the window's bottom edge
    for the end of the thread behind the dialog (y 806 -> 1882) and came back
    when it closed."""
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": 1400, "height": 900})
        seed_long_answer(page)
        page.evaluate("window.scrollTo(0, 600)")
        # The column settles first (the composer's room under the thread can
        # still land by a pixel); the dialog is measured against that.
        read = """() => ({y: Math.round(scrollY),
          top: Math.round(document.querySelector('.input-section').getBoundingClientRect().top)})"""
        before = page.evaluate(read)
        for _ in range(20):
            page.wait_for_timeout(250)
            now = page.evaluate(read)
            if now == before:
                break
            before = now
        assert before["top"] < 900
        page.evaluate("""() => {
          window.__tops = new Set();
          const composer = document.querySelector('.input-section');
          const tick = () => { window.__tops.add(Math.round(composer.getBoundingClientRect().top));
            if (window.__sampling) requestAnimationFrame(tick); };
          window.__sampling = true; requestAnimationFrame(tick);
        }""")
        page.evaluate("App.modalDialog.open(document.getElementById('helpModal'))")
        page.wait_for_timeout(500)
        assert page.evaluate("getComputedStyle(document.documentElement).overflowY") == "hidden"
        # The wheel does not move the page behind the dialog.
        page.mouse.move(40, 450)
        page.mouse.wheel(0, 600)
        page.wait_for_timeout(300)
        assert page.evaluate("Math.round(scrollY)") == before["y"]
        page.evaluate("App.modalDialog.close(document.getElementById('helpModal'))")
        page.wait_for_timeout(500)
        tops = page.evaluate("window.__sampling = false, [...window.__tops]")
        assert tops == [before["top"]]
        assert page.evaluate("Math.round(scrollY)") == before["y"]
    finally:
        context.close()
