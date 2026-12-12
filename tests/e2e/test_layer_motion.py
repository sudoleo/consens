"""Check actual frames of the closing layer, including WebKit's display fallback."""
import pytest
from playwright.sync_api import expect

from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401


@pytest.fixture()
def phone(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True)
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


def test_phone_dialog_stack_faq_and_fast_reopen(phone):
    phone.evaluate("App.modalDialog.open(systemPromptModal)")
    phone.evaluate("App.modalDialog.open(helpModal)")
    surface = phone.locator("#helpModal > .modal-content")
    expect(surface).to_be_visible()
    question = surface.locator(".faq-question").first
    question.click()
    answer = phone.locator("#" + question.get_attribute("aria-controls"))
    settled(answer)
    assert answer.evaluate("""el => {
      const button = el.previousElementSibling.querySelector('button');
      button.click();
      const folding = el.getAnimations().length > 0 && el.inert;
      button.click();
      return folding && !el.inert;
    }""")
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
