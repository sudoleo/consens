"""The app sidebar's width follows a drag on its right edge (sidebar-resize.js).

Real mouse input in Chromium: the handle sits on the edge, everything beside
the sidebar (reading column, toggle, fixed footer) follows, the width is
remembered across a reload, and the narrow overlay sidebar keeps its own width.
"""

from playwright.sync_api import expect

from test_model_answer_reader import seed_insights
from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401


def _geometry(page):
    return page.evaluate(
        """() => {
          const box = el => document.querySelector(el).getBoundingClientRect();
          const sidebar = box('.sidebar'), container = box('.container');
          const handle = document.getElementById('sidebarResizer');
          return {
            sidebar: sidebar.width,
            handleLeft: handle.getBoundingClientRect().left,
            handleWidth: handle.getBoundingClientRect().width,
            handleShown: getComputedStyle(handle).display !== 'none',
            // Reading column centred in the canvas beside the sidebar.
            gapLeft: container.left - sidebar.right,
            gapRight: document.documentElement.clientWidth - container.right,
            toggleRight: box('#sidebarToggleInner').right,
            settingsRight: box('.sidebar-settings').right,
            valuenow: Number(handle.getAttribute('aria-valuenow')),
            stored: localStorage.getItem('sidebar_width'),
          };
        }"""
    )


def _open_sidebar(page):
    if page.evaluate("() => document.querySelector('.sidebar').classList.contains('collapsed')"):
        page.locator(".app-nav-float .sidebar-toggle").click()
    page.wait_for_function("() => getComputedStyle(document.getElementById('sidebarResizer')).display !== 'none'")
    # Let the open transition settle before measuring.
    page.wait_for_timeout(400)


def _drag(page, dx):
    handle = page.locator("#sidebarResizer").bounding_box()
    x, y = handle["x"] + handle["width"] / 2, handle["y"] + 300
    page.mouse.move(x, y)
    page.mouse.down()
    # Several steps, like a real hand: every move is applied at once.
    for step in range(1, 6):
        page.mouse.move(x + dx * step / 5, y)
    assert page.evaluate("() => document.body.classList.contains('is-resizing-sidebar')")
    page.mouse.up()


def test_dragging_the_edge_resizes_the_sidebar_and_everything_beside_it(app_page, get_console_errors):
    page = app_page
    _open_sidebar(page)
    handle = page.locator("#sidebarResizer")
    handle.hover()
    assert handle.get_attribute("title") is None
    assert handle.get_attribute("aria-label")
    before = _geometry(page)
    assert before["sidebar"] == 260 and before["handleShown"]
    # The handle ends at the edge, over the sidebar only: a half over the
    # page kept the old theme's colour after a light/dark switch.
    assert before["handleLeft"] < 260 == before["handleLeft"] + before["handleWidth"]
    expect(page.locator("#sidebarResizer")).to_have_attribute("role", "separator")

    # The column's offset from the canvas centre before the drag (a reserved
    # scrollbar gutter makes it slightly asymmetric); it must stay the same.
    skew = before["gapLeft"] - before["gapRight"]
    _drag(page, 120)
    after = _geometry(page)
    assert after["sidebar"] == 380 and after["valuenow"] == 380 and after["stored"] == "380"
    assert not page.evaluate("() => document.body.classList.contains('is-resizing-sidebar')")
    # The column stays centred beside the wider sidebar; the toggle and the
    # footer follow the edge.
    page.wait_for_timeout(400)
    after = _geometry(page)
    assert abs((after["gapLeft"] - after["gapRight"]) - skew) <= 2
    assert 380 - 20 <= after["toggleRight"] <= 380
    assert 380 - 20 <= after["settingsRight"] <= 380

    # Remembered across a reload, already on the first paint.
    page.reload(wait_until="domcontentloaded")
    assert page.evaluate("() => document.querySelector('.sidebar').getBoundingClientRect().width") == 380

    # Limits: never wider than 480 px (40 % of a 1440 px window is more),
    # never narrower than 240 px: the head's one row (New chat, search, panel
    # glyph) still holds its word there, in German too.
    _open_sidebar(page)
    _drag(page, 600)
    assert _geometry(page)["sidebar"] == 480
    _drag(page, -800)
    assert _geometry(page)["sidebar"] == 240
    fits = page.evaluate("""() => { const word = document.querySelector('#newRunButton span');
      return word.scrollWidth <= word.clientWidth
        && word.getBoundingClientRect().right <= document.getElementById('bookmarkSearchTrigger').getBoundingClientRect().left; }""")
    assert fits

    # Double-click restores the default and forgets the stored width.
    page.locator("#sidebarResizer").dblclick()
    reset = _geometry(page)
    assert reset["sidebar"] == 260 and reset["stored"] is None
    assert get_console_errors() == []


def test_keyboard_resizing_and_collapsed_or_narrow_sidebars(app_page):
    page = app_page
    _open_sidebar(page)
    handle = page.locator("#sidebarResizer")
    handle.focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("Shift+ArrowRight")
    assert _geometry(page)["sidebar"] == 310
    page.keyboard.press("ArrowLeft")
    assert _geometry(page)["sidebar"] == 300
    page.keyboard.press("End")
    assert _geometry(page)["sidebar"] == 480
    page.keyboard.press("Home")
    assert _geometry(page)["sidebar"] == 240
    page.keyboard.press("ArrowRight")
    assert _geometry(page)["stored"] == "250"

    # A collapsed sidebar has no handle.
    page.locator("#sidebarToggleInner").click()
    page.wait_for_function("() => document.querySelector('.sidebar').classList.contains('collapsed')")
    expect(handle).to_be_hidden()
    page.locator(".app-nav-float .sidebar-toggle").click()
    expect(handle).to_be_visible()
    assert _geometry(page)["sidebar"] == 250

    # A smaller window caps the chosen width without forgetting it; the
    # narrow overlay sidebar keeps its own width and has no handle.
    handle.focus()
    page.keyboard.press("End")
    assert _geometry(page)["stored"] == "480"
    page.set_viewport_size({"width": 1150, "height": 900})
    page.wait_for_timeout(300)
    assert _geometry(page)["sidebar"] == 460  # 40 % of 1150
    assert _geometry(page)["stored"] == "480"
    page.set_viewport_size({"width": 1000, "height": 900})
    page.wait_for_timeout(300)
    assert not _geometry(page)["handleShown"]
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(300)
    _open_sidebar(page)
    assert _geometry(page)["sidebar"] == 480


# Only one panel glyph may be visible during the handover. The reading
# column glides while the switch changes between a row and the top bar.
_FRAMES = """(ms) => new Promise(resolve => {
  const shown = el => { const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') return 0;
    let o = 1; for (let n = el; n && n.nodeType === 1; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; };
  const x = el => el.getBoundingClientRect().x;
  const out = [], t0 = performance.now();
  const step = () => {
    out.push({ columnX: x(document.querySelector('.container')),
      floatToggle: shown(document.querySelector('#toggleSidebarButton')), floatToggleX: x(document.querySelector('#toggleSidebarButton')),
      panelToggle: shown(document.querySelector('#sidebarToggleInner')), panelToggleX: x(document.querySelector('#sidebarToggleInner')) });
    if (performance.now() - t0 < ms) requestAnimationFrame(step); else resolve(out);
  };
  requestAnimationFrame(step);
})"""


def _assert_one_of_each(frames):
    steps = [abs(b["columnX"] - a["columnX"]) for a, b in zip(frames, frames[1:])]
    assert sum(1 for s in steps if s > 0.5) >= 4, steps
    assert max(steps) < 0.6 * sum(steps), steps
    assert not [f for f in frames if f["floatToggle"] > 0 and f["panelToggle"] > 0
                and abs(f["floatToggleX"] - f["panelToggleX"]) > 2]


def test_toggle_and_switch_move_with_the_sidebar(app_page, get_console_errors):
    page = app_page
    _open_sidebar(page)
    page.locator("#sidebarToggleInner").click()
    _assert_one_of_each(page.evaluate(_FRAMES, 700))
    expect(page.locator(".app-mobile-header #viewSwitchWatches")).to_be_visible()
    page.locator(".app-nav-float .sidebar-toggle").click()
    _assert_one_of_each(page.evaluate(_FRAMES, 700))
    expect(page.locator(".sidebar #viewSwitchWatches")).to_be_visible()
    expect(page.locator(".sidebar #viewSwitchConsensus")).to_be_hidden()
    assert page.evaluate("""() => getComputedStyle(document.querySelector('.sidebar')).backgroundColor
        === getComputedStyle(document.body).backgroundColor""")
    assert get_console_errors() == []


def test_toggle_hands_over_at_the_same_pixel(app_page):
    page = app_page
    _open_sidebar(page)
    for width in (240, 260, 440):
        delta = page.evaluate("""async width => {
          App.sidebarResize.set(width);
          const glyph = button => button.querySelector('svg').getBoundingClientRect();
          const floating = document.querySelector('.app-nav-float');
          await Promise.allSettled(floating.getAnimations().map(a => a.finished));
          const a = glyph(toggleSidebarButton), b = glyph(sidebarToggleInner);
          return [a.x - b.x, a.y - b.y];
        }""", width)
        assert delta == [0, 0], (width, delta)


def test_rewrapping_above_a_reader_keeps_the_same_word_in_view(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": 1100, "height": 870})
        _open_sidebar(page)
        page.evaluate("App.sidebarResize.set(440)")
        sentence = "An der Küste und im Landesinneren gibt es unterschiedliche Routen. "
        seed_insights(page, consensus="\n\n".join(sentence * 3 + sentence[:i * 11 % 61] for i in range(45)))
        result = page.evaluate("""async () => {
          const frame = () => new Promise(requestAnimationFrame);
          const column = document.querySelector('.container');
          const p = document.querySelectorAll('#consensusAnswerBody p')[28];
          dispatchEvent(new WheelEvent('wheel', {deltaY: -1}));
          scrollTo({top: scrollY + p.getBoundingClientRect().top - innerHeight * .3 + 12, behavior: 'instant'});
          await frame();
          await frame();
          const r = column.getBoundingClientRect();
          const at = document.caretPositionFromPoint(r.left + r.width / 2, innerHeight * .3);
          const word = new Range();
          word.setStart(at.offsetNode, at.offset);
          word.setEnd(at.offsetNode, at.offset + 1);
          const top = () => word.getClientRects()[0].top;
          const positions = [top()], widths = [r.width], y = scrollY;
          for (const button of [sidebarToggleInner, toggleSidebarButton]) {
            button.click();
            do {
              await frame();
              positions.push(top());
              widths.push(column.getBoundingClientRect().width);
            } while (column.getAnimations().some(a => a.transitionProperty === 'width'));
          }
          const holding = document.body.classList.contains('chat-scroll-holding');
          dispatchEvent(new WheelEvent('wheel', {deltaY: -1}));
          return {positions, widths, holding, released: !document.body.classList.contains('chat-scroll-holding'),
                  restored: Math.abs(y - scrollY)};
        }""")
        assert max(result["widths"]) - min(result["widths"]) > 80
        assert max(result["positions"]) - min(result["positions"]) <= 1, result
        assert result["holding"] and result["released"]
        assert result["restored"] <= 1
    finally:
        context.close()


def test_german_sidebar_labels_stay_whole_at_the_minimum_width(app_page, app_server):
    page = app_page
    page.goto(f"{app_server}/app?lang=de", wait_until="domcontentloaded")
    _open_sidebar(page)
    links = page.locator(".sidebar-footer-meta > .sidebar-footer-link")
    expect(links).to_have_text(["Impressum", "Datenschutz", "AGB"])
    page.evaluate("document.fonts.ready")
    for width in (260, 240):
        if width == 240:
            page.locator("#sidebarResizer").press("Home")
        assert _geometry(page)["sidebar"] == width
        word = page.locator("#newRunButton span")
        assert word.evaluate("label => label.scrollWidth <= label.clientWidth"), (
            width, word.evaluate("label => [label.scrollWidth, label.clientWidth]"))
        assert links.evaluate_all("""items => items.every(link =>
            link.scrollWidth <= link.clientWidth && link.offsetTop === items[0].offsetTop)"""), (
            width, links.evaluate_all("items => items.map(link => [link.scrollWidth, link.clientWidth, link.offsetTop])"))
