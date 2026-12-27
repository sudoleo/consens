"""Only synthetic paste events. Never read or change the system clipboard."""
import pytest
from playwright.sync_api import expect

from tests.e2e.test_auth_dialog import _guest_page
from tests.e2e.test_phase4_frontend import phase4_server  # noqa: F401


def test_paste_warning_in_a_guest_draft(browser, phase4_server):
    context, page = _guest_page(browser, phase4_server, path="/app?lang=de")
    marker = "sk-" + "synthetic-test-only-" * 2
    leaked = []
    page.on("request", lambda r: leaked.append(r.method) if marker in (r.post_data or "") + r.url else None)
    page.on("console", lambda m: leaked.append(m.type) if marker in m.text else None)
    try:
        page.evaluate("() => App.openSettings('agentSettingsSection')")
        switch = page.locator("#warnOnPaste")
        expect(switch).not_to_be_checked()
        label = page.locator('label[for="warnOnPaste"] strong')
        expect(label).to_have_text("Beim Einfügen von API-Schlüsseln warnen")
        label.click()
        expect(switch).to_be_checked()
        page.locator("#closeSystemPromptModal").click()
        field = page.locator("#questionInput")
        field.fill("Draft")
        dialog = page.locator('dialog[aria-labelledby="pasteTitle"]')

        def paste():
            return field.evaluate("""(field, text) => {
                const clipboardData = new DataTransfer();
                clipboardData.setData('text/plain', text);
                return field.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles: true, cancelable: true}));
            }""", "\n" + marker + "\nEnd")

        assert not paste()
        expect(dialog).to_be_visible()
        expect(dialog).not_to_contain_text(marker)
        expect(dialog.locator('[value="keep"]')).to_have_text("Unverändert einfügen")
        expect(dialog.locator('[value="cancel"]')).to_be_focused()
        expect(field).to_have_value("Draft")
        context.set_offline(True)
        context.set_offline(False)
        assert marker not in page.evaluate("() => JSON.stringify([localStorage, sessionStorage])")
        page.reload(wait_until="domcontentloaded")
        expect(field).to_have_value("Draft")
        expect(dialog).not_to_be_visible()
        field.focus()
        field.press("End")
        assert not paste()
        dialog.locator('[value="remove"]').click()
        expect(field).to_have_value("Draft\nEnd")
        page.reload(wait_until="domcontentloaded")
        expect(field).to_have_value("Draft\nEnd")
        assert marker not in page.evaluate("() => JSON.stringify([localStorage, sessionStorage])")
        # Browsers without insertText still need to save an accepted guest edit.
        page.evaluate("document.execCommand = () => false")
        field.select_text()
        assert not paste()
        dialog.locator('[value="remove"]').click()
        expect(field).to_have_value("\nEnd")
        assert page.evaluate("JSON.parse(localStorage.getItem('consensio.questionDraft.v1')).text") == "\nEnd"
        page.reload(wait_until="domcontentloaded")
        expect(field).to_have_value("\nEnd")
        assert not leaked
    finally:
        context.close()


@pytest.mark.parametrize("choice", ["escape", "remove", "keep"])
def test_paste_is_held_even_before_the_guest_composer_finishes_loading(browser, phase4_server, choice):
    context, page = _guest_page(browser, phase4_server)
    try:
        page.evaluate("localStorage.setItem('consensio.warnOnPaste', '1')")
        pending = []
        page.route("**/static/dist/auth.*.js", lambda route: pending.append(route))
        page.reload(wait_until="commit")
        field = page.locator("#questionInput")
        expect(field).to_be_visible()
        page.wait_for_function("() => document.readyState !== 'loading'")
        assert pending and page.evaluate("() => !App.modalDialog")
        field.fill("Original")
        marker = "ghp_" + "synthetic" * 4
        pasted = "\n" + marker + "\nEnd"
        assert not field.evaluate("""(field, text) => {
            const clipboardData = new DataTransfer();
            clipboardData.setData('text/plain', text);
            return field.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles: true, cancelable: true}));
        }""", pasted)
        assert page.evaluate("JSON.parse(localStorage.getItem('consensio.questionDraft.v1')).text") == "Original"
        pending[0].continue_()
        dialog = page.locator('dialog[aria-labelledby="pasteTitle"]')
        expect(dialog).to_be_visible()
        # A visible dialog alone does not prove that the first guest confirmation
        # kept the pending edit until the user made a decision.
        page.wait_for_function("() => App.authState.known && !App.authState.uid")
        assert marker not in page.evaluate("() => JSON.stringify([localStorage, sessionStorage])")
        if choice == "escape":
            page.keyboard.press("Escape")
        else:
            dialog.locator(f'[value="{choice}"]').click()
        expect(dialog).not_to_be_visible()
        expected = "Original" + {"escape": "", "remove": "\nEnd", "keep": pasted}[choice]
        expect(field).to_have_value(expected)
        assert page.evaluate("JSON.parse(localStorage.getItem('consensio.questionDraft.v1')).text") == expected
    finally:
        context.close()
