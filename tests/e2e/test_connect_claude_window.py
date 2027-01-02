"""Claude Code owns the sign-in. Only the fact that its terminal opened reaches the dialog."""
import pytest
from playwright.sync_api import expect

from test_connect_access import Station, start
from test_connect_frontend import CHATS, MAC, SOL, VIEWS, device, open_setup, provider, shot, suffix
from test_phase4_frontend import _json, phase4_server  # noqa: F401


class ClaudeWindow(Station):
    result = "open"

    def reach(self, route):
        if route.request.url.endswith("/providers/claude/login"):
            body = route.request.post_data_json
            assert list(body) == ["proof"]
            refused = self.check("POST /providers/claude/login", body)
            if refused:
                return _json(route, refused, 403)
            return _json(route, {"window": self.result})
        if route.request.url.endswith("/providers/claude/check"):
            return _json(route, {"state": self.devices[0]["providers"]["claude"]["state"]})
        return super().reach(route)


def window(platform="mac"):
    claude = provider("claude", "signed_out", "signed_out")
    device_name = "MacBook Pro" if platform == "mac" else "Büro"
    return ClaudeWindow({**device(name=device_name, platform=platform, claude=claude), "installs": 5}, chats=CHATS)


def test_windows_consent_and_retry(browser, phase4_server):
    pc = window("windows")
    pc.known = ""
    context, page, pc = start(browser, phase4_server, station=pc, model=SOL)
    try:
        dialog = open_setup(page, "{device:'" + MAC + "',plan:'claude'}")
        dialog.get_by_role("button", name="Bei Claude anmelden", exact=True).click(timeout=4000)
        expect(page.locator("#approveDialog .approve-code")).to_be_visible()
        assert not pc.signed.count("POST /providers/claude/login")
        pc.known = "allowed"
        expect(dialog).to_contain_text("Browser auf Büro", timeout=10000)
        dialog.get_by_role("button", name="Erneut prüfen").click()
        expect(dialog).to_contain_text("Claude ist auf diesem Computer noch nicht angemeldet")
        expect(dialog).not_to_contain_text("Schlüsselbund")
        shot(page, "windows-hilfe")
        pc.devices[0]["providers"]["claude"]["attempt"] = {"at": 1800000000000, "window": "closed"}
        page.evaluate("App.connect.load({force:true})")
        pc.result = "unavailable"
        dialog.get_by_role("button", name="Erneut öffnen").click()
        expect(dialog).to_contain_text("ließ sich nicht öffnen")
        dialog.locator("summary").first.click()
        expect(dialog.locator("code")).to_contain_text("claude.exe")
        shot(page, "windows-zeile")
    finally:
        context.close()


@VIEWS
@pytest.mark.parametrize("language", ["de", "en"])
def test_open_claude_window(browser, phase4_server, view, language):
    context, page, pc = start(browser, phase4_server, view, window(), model=SOL, language=language)
    de = language == "de"
    try:
        dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'claude'}")
        # The previous view is inert during the crossfade.
        current = dialog.locator(".connect-view:not([inert])")
        primary = current.locator("button[data-main]")

        def state(name, german, english):
            expect(primary).to_have_count(1)
            expect(primary).to_have_text(german if de else english)
            expect(primary).to_be_in_viewport(ratio=0.98)
            expect(dialog).to_contain_text("MacBook Pro")
            expect(dialog.locator(".connect-logo, input, textarea")).to_have_count(0)
            shot(page, f"{name}-{language}-{suffix(view)}")

        expect(dialog.locator("code, details, [data-focus=check-claude]")).to_have_count(0)
        expect(dialog).to_contain_text("direkt bei Anthropic" if de else "directly with Anthropic")
        assert "POST /providers/claude/login" not in pc.signed
        state("start", "Bei Claude anmelden", "Sign in to Claude")
        primary.evaluate("button => { button.click(); button.click() }")
        expect(dialog).to_contain_text("Browser auf MacBook Pro" if de else "browser on MacBook Pro")
        assert pc.signed.count("POST /providers/claude/login") == 1
        state("offen", "Erneut prüfen", "Check again")
        dialog.locator("summary").click()
        expect(dialog).to_contain_text("Code im Browser" if de else "Copy the code")
        state("code", "Erneut prüfen", "Check again")
        primary.click()
        expect(dialog).to_contain_text("Claude ist auf diesem Computer noch nicht angemeldet" if de else "Claude isn’t signed in")
        expect(dialog).to_contain_text("Schlüsselbund" if de else "keychain")
        expect(dialog.locator("code")).to_have_count(0)
        state("hilfe", "Erneut prüfen", "Check again")
        for i, status in enumerate(["open", "locked"]):
            pc.devices[0]["providers"]["claude"]["attempt"] = {"at": 1800000000000 + i, "window": "closed"}
            page.evaluate("App.connect.load({force:true})")
            expect(dialog).to_contain_text("Die Anmeldung wurde nicht bestätigt" if de else "Sign-in wasn’t confirmed")
            state("beendet", "Erneut öffnen", "Open again")
            pc.result = status
            primary.click()
            if status == "open":
                expect(primary).to_have_text("Erneut prüfen" if de else "Check again")
        expect(dialog).to_contain_text("Entsperre" if de else "Unlock")
        state("gesperrt", "Erneut versuchen", "Retry")
        pc.result = "computer_busy"
        primary.click()
        expect(dialog).to_contain_text("verwendet" if de else "already using")
        state("bedienung", "Erneut versuchen", "Retry")
        pc.result = "unavailable"
        primary.click()
        expect(dialog).to_contain_text("ließ sich nicht öffnen" if de else "couldn’t open")
        expect(dialog.locator("code")).to_be_hidden()
        state("fehler", "Erneut versuchen", "Retry")
        dialog.locator("summary").first.click()
        expect(dialog.locator("code")).to_be_visible()
        expect(dialog.locator("code")).to_contain_text("claude auth login")
        shot(page, f"befehl-{language}-{suffix(view)}")
        pc.devices[0]["providers"]["claude"] = provider("claude", "signed_out", "claude_free")
        page.evaluate("App.connect.load({force:true})")
        expect(primary).to_have_count(1)
        expect(primary).to_have_text("Anderes Konto verwenden" if de else "Use another account")
        shot(page, f"abo-{language}-{suffix(view)}")
        primary.click()
        expect(current.locator("code")).to_be_visible()
        pc.devices[0]["providers"]["claude"] = provider("claude")
        expect(dialog).to_have_attribute("data-step", "4", timeout=8000)
    finally:
        context.close()


@VIEWS
def test_a_second_tab_and_a_reload_go_on_with_the_same_window(browser, phase4_server, view):
    pc = window()
    claude, name = pc.devices[0]["providers"]["claude"], suffix(view)
    pc.devices[0]["instance"] = "a" * 24
    claude["attempt"] = {"at": 1800000000000, "window": "opening"}
    context, page, pc = start(browser, phase4_server, view, pc, model=SOL)
    try:
        def there():
            dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'claude'}")
            return dialog, dialog.locator(".connect-view:not([inert])").locator("button[data-main]")

        def tells(**change):
            claude["attempt"] = {**claude["attempt"], **change}
            page.evaluate("App.connect.load({force:true})")

        dialog, primary = there()
        expect(dialog).to_contain_text("Wird geöffnet")
        shot(page, f"zweiter-oeffnet-{name}")
        tells(window="locked")
        expect(dialog).to_contain_text("Entsperre MacBook Pro")
        expect(primary).to_have_text("Erneut versuchen")
        shot(page, f"zweiter-gesperrt-{name}")
        tells(at=1800000000001, window="open")
        expect(primary).to_have_text("Erneut prüfen")
        page.reload()
        page.wait_for_function("() => window.App?.connect?.devices?.().length")
        dialog, primary = there()
        expect(dialog).to_contain_text("Browser auf MacBook Pro")
        expect(primary).to_have_text("Erneut prüfen")
        shot(page, f"neu-geladen-{name}")
        # The program restarted, and its window with it.
        pc.devices[0]["instance"] = "b" * 24
        claude.pop("attempt")
        page.evaluate("App.connect.load({force:true})")
        expect(primary).to_have_text("Erneut öffnen")
        shot(page, f"neustart-{name}")
        assert "POST /providers/claude/login" not in pc.signed
    finally:
        context.close()
