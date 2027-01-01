"""Claude Code owns the sign-in. Only the fact that its terminal opened reaches the dialog."""
from playwright.sync_api import expect

from test_connect_access import Station, start
from test_connect_frontend import CHATS, MAC, SOL, VIEWS, device, open_setup, provider, shot, suffix
from test_phase4_frontend import _json, phase4_server  # noqa: F401


class ClaudeWindow(Station):
    result = "opened"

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


@VIEWS
def test_open_claude_window(browser, phase4_server, view):
    context, page, pc = start(browser, phase4_server, view, window(), model=SOL)
    try:
        dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'claude'}")
        login = dialog.get_by_role("button", name="Bei Claude anmelden", exact=True)
        expect(login).to_be_visible(timeout=3000)
        expect(dialog.locator("code")).to_be_hidden()
        expect(dialog).to_contain_text("direkt bei Anthropic")
        expect(dialog).not_to_contain_text("Code im Browser")
        assert "POST /providers/claude/login" not in pc.signed
        shot(page, f"start-{suffix(view)}")
        login.evaluate("button => { button.click(); button.click() }")
        expect(dialog).to_contain_text("Terminalfenster ist offen")
        expect(dialog.get_by_role("button", name="Erneut öffnen")).to_be_visible()
        assert pc.signed.count("POST /providers/claude/login") == 1
        expect(dialog).to_contain_text("öffnet sich von selbst")
        shot(page, f"offen-{suffix(view)}")
        dialog.get_by_text("Kein Tab oder nur ein Code?", exact=True).click()
        expect(dialog).to_contain_text("Code im Browser")
        expect(dialog.locator("input, textarea")).to_have_count(0)
        shot(page, f"code-{suffix(view)}")
        dialog.get_by_role("button", name="Erneut prüfen").click()
        expect(dialog).to_contain_text("Claude ist auf diesem Computer noch nicht angemeldet")
        expect(dialog).to_contain_text("Schlüsselbund")
        expect(dialog.locator("code")).to_be_hidden()
        shot(page, f"hilfe-{suffix(view)}")
        pc.devices[0]["providers"]["claude"]["attempt"] = {"at": 1800000000000}
        page.evaluate("App.connect.load({force:true})")
        expect(dialog).to_contain_text("Die Anmeldung wurde nicht bestätigt")
        expect(dialog).to_contain_text("Schlüsselbund")
        shot(page, f"beendet-{suffix(view)}")
        pc.result = "busy"
        dialog.get_by_role("button", name="Erneut öffnen").click()
        expect(dialog).to_contain_text("Schließe")
        pc.result = "unavailable"
        dialog.get_by_role("button", name="Erneut öffnen").click()
        expect(dialog).to_contain_text("Fenster ließ sich nicht öffnen")
        expect(dialog.locator("code")).to_contain_text("claude auth login")
        shot(page, f"fehler-{suffix(view)}")
        pc.devices[0]["providers"]["claude"] = provider("claude")
        expect(dialog).to_have_attribute("data-step", "4", timeout=8000)
    finally:
        context.close()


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
        expect(dialog).to_contain_text("Terminalfenster ist offen", timeout=10000)
        dialog.get_by_role("button", name="Erneut prüfen").click()
        expect(dialog).to_contain_text("Claude ist auf diesem Computer noch nicht angemeldet")
        expect(dialog).not_to_contain_text("Schlüsselbund")
        shot(page, "windows-hilfe")
        pc.result = "unavailable"
        dialog.get_by_role("button", name="Erneut öffnen").click()
        expect(dialog).to_contain_text("Fenster ließ sich nicht öffnen")
        expect(dialog.locator("code")).to_contain_text("claude.exe")
        shot(page, "windows-zeile")
    finally:
        context.close()
