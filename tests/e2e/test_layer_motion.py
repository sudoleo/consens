"""Check actual frames of the closing layer, including WebKit's display fallback."""
import pytest
from playwright.sync_api import expect

from test_mobile_navigation import with_agent_access
from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401


@pytest.fixture()
def phone(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, before_goto=with_agent_access)
    page.set_viewport_size({"width": 390, "height": 844})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        yield page
        assert not errors
    finally:
        context.close()


def settled(node):
    node.evaluate("el => Promise.allSettled(el.getAnimations().map(a => a.finished))")


def check_exit(surface, action, content):
    """Sample halfway through by seeking, independent of the test host's frame rate."""
    settled(surface)
    frame = surface.evaluate("""async (el, content) => {
      const start = el.getBoundingClientRect();
      """ + action + """
      await new Promise(resolve => requestAnimationFrame(resolve));
      const move = el.getAnimations().find(a => a.transitionProperty === 'translate');
      if (!move) return {missing: true, display: getComputedStyle(el).display};
      move.pause();
      move.currentTime = move.effect.getTiming().duration / 2;
      const rect = el.getBoundingClientRect();
      const sample = {middle: rect.top > start.top && rect.top < start.bottom,
        inert: !!el.closest('[inert]'), content: el.textContent.includes(content)};
      move.play();
      return sample;
    }""", content)
    assert frame == {"middle": True, "inert": True, "content": True}
    expect(surface).to_be_hidden()


def test_theme_keeps_the_drawer_in_motion_and_allows_an_immediate_return(phone):
    settled(phone.locator("#appSidebar"))
    sample = phone.evaluate("""async () => {
      const drawer = document.getElementById('appSidebar');
      const right = () => drawer.getBoundingClientRect().right;
      const slide = () => drawer.getAnimations().find(a => a.transitionProperty === 'transform');
      document.getElementById('toggleSidebarButton').click();
      const opening = slide();
      opening.pause();
      opening.currentTime = opening.effect.getTiming().duration / 4;
      const from = right();
      const theme = App.motion.switchTheme(() => document.body.classList.toggle('dark-mode'));
      await theme?.ready;
      const during = right();
      document.getElementById('sidebarToggleInner').click();
      const closing = slide();
      return {from, during, back: right(), width: drawer.offsetWidth,
        reversing: !!closing && closing !== opening};
    }""")
    assert 0 < sample["from"] < sample["width"]
    assert abs(sample["from"] - sample["during"]) < 1
    assert abs(sample["during"] - sample["back"]) < 1
    assert sample["reversing"]


def test_keyboard_ring_follows_navigation_after_touch_and_mouse(phone):
    field = phone.locator("#questionInput")
    field.tap()
    phone.keyboard.type("Hello")
    phone.evaluate("() => { App.confirm({title: 'Keep this file?'}); }")
    confirm = phone.locator("#appConfirmDialog")
    accept = confirm.locator(".confirm-accept")
    expect(accept).to_be_focused()
    expect(accept).to_have_css("outline-style", "none")
    phone.keyboard.press("Shift+Tab")
    cancel = confirm.locator(".confirm-cancel")
    expect(cancel).to_be_focused()
    expect(cancel).to_have_css("outline-style", "solid")
    cancel.click()
    expect(confirm).to_be_hidden()
    phone.evaluate("() => App.modalDialog.open(helpModal, {focus: document.getElementById('closeHelpModal')})")
    close = phone.locator("#closeHelpModal")
    expect(close).to_be_focused()
    expect(close).to_have_css("outline-style", "none")
    phone.keyboard.press("Escape")
    expect(phone.locator("#helpModal")).to_be_hidden()


def test_keyboard_keeps_menu_rows_in_view_on_a_short_phone(phone):
    phone.set_viewport_size({"width": 530, "height": 276})
    phone.locator("#attachTrigger").tap()
    menu = phone.locator('#attachMenu[data-sheet="in"]')
    expect(menu).to_be_visible()
    settled(menu)
    assert menu.evaluate("el => el.scrollHeight > el.clientHeight")
    for key in ("End", "Home", "Shift+Tab", "Tab"):
        phone.keyboard.press(key)
        assert menu.evaluate("""el => {
          const item = document.activeElement;
          const row = item.getBoundingClientRect();
          const grip = el.querySelector('.sheet-grip').getBoundingClientRect();
          return el.contains(item) && item !== el && row.top >= grip.bottom - 1
              && row.bottom <= el.getBoundingClientRect().bottom + 1;
        }"""), key


def test_confirmation_fits_filenames_and_restarts_at_the_new_instructions(phone):
    phone.set_viewport_size({"width": 320, "height": 568})
    phone.evaluate("""() => {
      App.confirm({title: 'Remove ' + 'Filename'.repeat(16) + '.txt?', body: 'First text '.repeat(200), danger: true});
    }""")
    dialog = phone.locator('#appConfirmDialog')
    surface = dialog.locator(".modal-content")
    expect(surface).to_be_visible()
    settled(surface)
    expect(dialog.locator("#appConfirmList")).to_have_css("display", "none")
    for width in (320, 720):
        phone.set_viewport_size({"width": width, "height": 568})
        assert surface.evaluate("el => el.scrollWidth <= el.clientWidth")
    body = dialog.locator("#appConfirmBody")
    assert body.evaluate("el => { el.scrollTop = 200; return el.scrollTop > 0; }")
    phone.evaluate("""() => {
      App.confirm({title: 'Send the instructions?', body: 'Other text '.repeat(200), danger: true});
    }""")
    assert body.evaluate("el => el.scrollTop") == 0
    cancel = dialog.locator(".confirm-cancel")
    expect(cancel).to_be_focused()
    assert body.evaluate("el => { el.scrollTop = 200; return el.scrollTop > 0; }")
    cancel.click()
    expect(dialog).to_be_hidden()
    phone.evaluate("""() => {
      App.confirm({title: 'Send the instructions?', body: 'More text '.repeat(200), danger: true});
    }""")
    assert body.evaluate("el => el.scrollTop") == 0


def test_phone_dialog_stack_faq_and_fast_reopen(phone):
    phone.evaluate("App.modalDialog.open(systemPromptModal)")
    phone.evaluate("App.modalDialog.open(helpModal)")
    surface = phone.locator("#helpModal > .modal-content")
    expect(surface).to_be_visible()
    question = surface.locator(".faq-question").first
    question.click()
    answer = phone.locator("#" + question.get_attribute("aria-controls"))
    settled(answer)
    reversal = answer.evaluate("""el => {
      const button = el.previousElementSibling.querySelector('button');
      const next = el.closest('.faq-item').nextElementSibling;
      const sample = () => [el.getBoundingClientRect().height, parseFloat(getComputedStyle(el).paddingBottom),
                            next.getBoundingClientRect().top];
      button.click();
      const fold = el.getAnimations()[0];
      fold.pause();
      fold.currentTime = fold.effect.getTiming().duration * .8;
      const before = sample();
      const folding = el.inert;
      button.click();
      return {folding, open: !el.inert, before, after: sample()};
    }""")
    assert reversal["folding"] and reversal["open"]
    assert reversal["after"] == pytest.approx(reversal["before"], abs=.1)
    settled(answer)
    expect(answer).to_be_visible()
    check_exit(surface, "document.getElementById('closeHelpModal').click();", "consens.io")
    assert phone.evaluate("systemPromptModal.open && !helpModal.open && !helpModal.inert")
    phone.evaluate("""() => {
      App.modalDialog.close(systemPromptModal);
      App.modalDialog.open(systemPromptModal);
    }""")
    settled(phone.locator("#systemPromptModal > .modal-content"))
    assert phone.evaluate("systemPromptModal.open && !systemPromptModal.inert")
    phone.keyboard.press("Escape")
    expect(phone.locator("#systemPromptModal")).to_be_hidden()


def test_phone_menu_and_confirmation_keep_their_contents(phone):
    phone.locator("#attachTrigger").tap()
    menu = phone.locator('#attachMenu')
    expect(menu).to_have_attribute("data-sheet", "in")
    check_exit(menu, "el.querySelector('.sheet-grip').click();", menu.inner_text().strip().splitlines()[0])
    expect(phone.locator(".sheet-scrim")).to_have_count(0)
    phone.evaluate("() => { window.answer = App.confirm({title: 'Keep this file?'}); }")
    check_exit(phone.locator("#appConfirmDialog > .modal-content"), "el.querySelector('.confirm-cancel').click();",
               "Keep this file?")
    assert phone.evaluate("window.answer") is False


def test_reader_and_preview_retain_text_through_exit(phone):
    assert phone.evaluate("App.later.load('answer-reader')")
    assert phone.evaluate("""() => {
      App.answerReader.openContext({key:'notes', question:'Review', sections:['sources'], answers:[],
        renderPanel: () => { const p = document.createElement('p'); p.dataset.i18nSkip=''; p.textContent='Review notes'; return p; }
      }, {section:'sources'});
      const reader = document.querySelector('.answer-reader-dialog');
      return getComputedStyle(reader).opacity === '1';
    }""")
    expect(phone.locator("#answerReaderInspector")).to_have_text("Review notes")
    check_exit(phone.locator(".answer-reader-dialog"), "App.answerReader.close();", "Review notes")
    assert phone.evaluate("!answerReaderInspector.childElementCount")
    phone.evaluate("""() => App.fileViewer.open({name:'notes.txt', key:'notes',
      load: async () => ({blob:new Blob(['Preview text']), mime:'text/plain'})})""")
    expect(phone.locator("#fileViewer")).to_contain_text("Preview text")
    check_exit(phone.locator("#fileViewer"), "App.fileViewer.close();", "Preview text")
    expect(phone.locator("#fileViewer")).not_to_contain_text("Preview text")


def test_reduced_motion_never_moves_the_page(phone):
    phone.emulate_media(reduced_motion="reduce")
    phone.evaluate("App.modalDialog.open(helpModal)")
    surface = phone.locator("#helpModal > .modal-content")
    assert surface.evaluate("""el => {
      App.modalDialog.close(helpModal);
      return !el.getAnimations().some(a => a.transitionProperty === 'translate');
    }""")
    expect(surface).to_be_hidden()


def test_reopening_a_moving_sheet_reverses_the_current_frame(phone):
    phone.locator("#attachTrigger").tap()
    menu = phone.locator("#attachMenu")
    expect(menu).to_have_attribute("data-sheet", "in")
    settled(menu)
    assert menu.evaluate("""async el => {
      el.querySelector('.sheet-grip').click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      const move = el.getAnimations().find(a => a.transitionProperty === 'translate');
      move.pause();
      move.currentTime = move.effect.getTiming().duration / 2;
      const before = el.getBoundingClientRect().top;
      document.getElementById('attachTrigger').click();
      await Promise.resolve();
      const after = el.getBoundingClientRect().top;
      return Math.abs(before - after) < 2 && !el.inert && el.dataset.sheet === "in";
    }""")
    settled(menu)
    expect(menu).to_be_visible()
    expect(phone.locator(".sheet-scrim")).to_have_count(1)


def test_desktop_watch_dialog_stays_centered_through_both_fades(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.route("**/agent/watches", lambda route: route.fulfill(json={
            "watches": [], "intervals": ["daily", "weekly"], "active_count": 0, "active_limit": 5,
        }))
        expect(page.locator(".sidebar #viewSwitchWatches")).to_be_visible()
        page.evaluate("document.fonts.ready")
        page.evaluate("() => Promise.all(document.querySelector('.container').getAnimations().map(motion => motion.finished))")
        assert page.evaluate("App.later.load('watches')")
        # Seek the scrim while the dialog is still painted, including after
        # close() removes [open]. A settled screenshot misses the jump.
        frames = page.evaluate("""async () => {
          App.watchSheet.open();
          const dialog = document.querySelector('dialog.watch-sheet');
          const box = dialog.querySelector('.watch-sheet-content');
          function sample() {
            const fade = dialog.getAnimations().find(a => a.transitionProperty === 'opacity');
            fade.pause();
            fade.currentTime = fade.effect.getTiming().duration / 2;
            const rect = box.getBoundingClientRect();
            const parent = dialog.getBoundingClientRect();
            const chat = document.querySelector('.input-section').getBoundingClientRect();
            const result = {
              dx: rect.left + rect.width / 2 - (chat.left + chat.width / 2),
              dy: rect.top + rect.height / 2 - (parent.top + parent.height / 2),
              width: rect.width, height: rect.height, opacity: Number(getComputedStyle(dialog).opacity)
            };
            fade.finish();
            return result;
          }
          const opening = sample();
          await new Promise(resolve => requestAnimationFrame(resolve));
          const {width, height} = box.getBoundingClientRect();
          dialog.querySelector('.watch-sheet-close').click();
          return {opening, closing: sample(), width, height};
        }""")
        for frame in (frames["opening"], frames["closing"]):
            assert 0 < frame["opacity"] < 1
            assert abs(frame["dx"]) < 1 and abs(frame["dy"]) < 1, frames
            assert frame["width"] == frames["width"] and frame["height"] == frames["height"], frames
        expect(page.locator("dialog.watch-sheet")).to_be_hidden()
    finally:
        context.close()


def test_desktop_popover_fades_back_to_the_button(phone):
    phone.set_viewport_size({"width": 1280, "height": 800})
    phone.locator("#attachTrigger").click()
    menu = phone.locator("#attachMenu")
    expect(menu).to_be_visible()
    settled(menu)
    assert menu.evaluate("""el => {
      document.getElementById('attachTrigger').click();
      const fade = el.getAnimations().find(a => a.transitionProperty === 'opacity');
      if (!fade) return false;
      fade.currentTime = fade.effect.getTiming().duration / 2;
      const alpha = parseFloat(getComputedStyle(el).opacity);
      return el.hidden && el.inert && el.offsetHeight > 0 && alpha > 0 && alpha < 1;
    }""")
    expect(menu).to_be_hidden()


def test_desktop_model_submenus_keep_the_keyboard_and_surface(browser, phase4_server):
    from test_mobile_navigation import with_agent_access

    context, page = _real_firebase_page(browser, phase4_server, before_goto=with_agent_access)
    try:
        page.set_viewport_size({"width": 1350, "height": 900})
        model = page.locator(".agent-model-picker .model-picker-display")
        expect(model).to_be_enabled()
        model.press("Enter")
        menu = page.locator("#agentModelDropdown-menu")
        expect(menu).to_be_visible()
        first = menu.locator(".model-picker-level-option").first
        expect(first).to_be_focused()
        surface = """node => {
            const style = getComputedStyle(node);
            return [style.backgroundColor, style.borderTopLeftRadius, style.backdropFilter];
        }"""
        initial = menu.evaluate(surface)
        assert initial[2] != "none"
        page.keyboard.press("ArrowRight")
        expect(menu.locator(".model-picker-back-option")).to_be_visible()
        assert menu.evaluate(surface) == initial
        assert menu.evaluate("node => node.contains(document.activeElement)")
        page.keyboard.press("ArrowLeft")
        expect(first).to_be_focused()
        page.keyboard.press("Escape")
        expect(model).to_be_focused()
        page.locator("#attachTrigger").click()
        plus = page.locator("#attachMenu")
        expect(plus).to_be_visible()
        assert plus.evaluate(surface) == initial
        page.emulate_media(contrast="more")
        expect(plus).to_have_css("backdrop-filter", "none")
        page.keyboard.press("Escape")
        expect(plus).to_be_hidden()
    finally:
        context.close()


def test_long_question_folds_back_to_its_first_lines(phone):
    phone.evaluate("""() => {
      App.setThreadQuestion('Line\\n'.repeat(16));
      window.exitHeroMode();
    }""")
    button = phone.locator("#threadAskMore")
    expect(button).to_be_visible()
    question = phone.locator("#threadAskText")
    folded = question.evaluate("el => el.offsetHeight")
    button.evaluate("el => el.click()")
    settled(question)
    assert question.evaluate("""(el, folded) => {
      const full = el.offsetHeight;
      document.getElementById('threadAskMore').click();
      const [move] = el.getAnimations();
      if (!move) return false;
      move.currentTime = move.effect.getTiming().duration / 2;
      return el.offsetHeight > folded && el.offsetHeight < full && !el.inert;
    }""", folded)
    settled(question)
    expect(button).to_have_attribute("aria-expanded", "false")
    assert question.evaluate("el => el.offsetHeight") == folded


@pytest.mark.parametrize("kind", ["menu", "dialog"])
def test_drag_catches_the_return_and_releases_at_the_last_touch(phone, kind):
    if kind == "menu":
        phone.locator("#attachTrigger").tap()
        sheet = phone.locator('#attachMenu[data-sheet="in"]')
    else:
        phone.evaluate("() => { window.answer = App.confirm({title: 'Close this?'}); }")
        sheet = phone.locator("#appConfirmDialog > .modal-content")
    expect(sheet).to_be_visible()
    settled(sheet)
    result = sheet.evaluate("""el => {
      const touch = (type, y, t) => {
        const e = new Event('touch' + type, {bubbles:true, cancelable:true});
        Object.defineProperties(e, {
          touches:{value:type === 'end' ? [] : [{clientX:100,clientY:y}]}, timeStamp:{value:t}
        });
        el.querySelector('.sheet-grip').dispatchEvent(e);
      };
      const top = () => el.getBoundingClientRect().top;
      const start = top(), height = el.offsetHeight;
      const move = () => el.getAnimations().find(a => a.transitionProperty === 'translate');
      touch('start', 100, 0);
      touch('move', 120, 300);
      touch('end', 120, 500);
      const back = move();
      back.pause();
      back.currentTime = back.effect.getTiming().duration * .15;
      const before = top();
      touch('start', 100, 700);
      touch('move', 115, 720);
      const caught = top();
      // The browser has not drawn the last move yet when the finger lifts.
      touch('move', 100 + height / 2, 780);
      touch('end', 100 + height / 2, 790);
      const released = top();
      const out = move();
      const duration = out.effect.getTiming().duration;
      out.currentTime = duration / 4;
      return {catch: before > start && Math.abs(caught - before - 15) < 1,
        release: Math.abs(released - before - height / 2) < 1,
        moving: top() > released + 1 && top() < start + height,
        quick: duration < App.motion.ms("sheet-out")};
    }""")
    assert result == {"catch": True, "release": True, "moving": True, "quick": True}
    expect(sheet).to_be_hidden()


@pytest.mark.parametrize("motion", ["no-preference", "reduce"])
def test_suggestions_fade_in_after_the_keyboard_stops(phone, motion):
    phone.emulate_media(reduced_motion=motion)
    rows = phone.locator("#composerStarters")
    expect(rows).to_be_visible()
    result = rows.evaluate("""el => {
      const body = document.body.classList;
      const field = document.querySelector('.chat-input-container');
      body.add('keyboard-open', 'keyboard-moving');
      const hidden = !el.offsetHeight;
      body.remove('keyboard-open');
      const waiting = !el.offsetHeight;
      body.remove('keyboard-moving');
      const y = field.getBoundingClientRect().top;
      const fade = el.getAnimations().find(a => a.transitionProperty === 'opacity');
      if (!fade) return {hidden, waiting, fade:false};
      const shifted = el.getAnimations().some(a => a.transitionProperty === 'translate');
      fade.currentTime = fade.effect.getTiming().duration / 2;
      const opacity = parseFloat(getComputedStyle(el).opacity);
      fade.finish();
      return {hidden, waiting, shifted, fade: opacity > 0 && opacity < 1,
        still: Math.abs(field.getBoundingClientRect().top - y) < 1};
    }""")
    assert result == {"hidden": True, "waiting": True, "shifted": motion == "no-preference",
                      "fade": True, "still": True}
    expect(rows).to_have_css("opacity", "1")
