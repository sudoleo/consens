"""The page follows a local question. Its only action is to replace the line."""
import re
import pytest
from playwright.sync_api import expect
from test_connect_frontend import Computer, DESKTOP, PHONE_DARK, WINDOWS, device, open_app, open_setup, provider, shot
from test_phase4_frontend import _json, phase4_server  # noqa: F401


@pytest.mark.parametrize("view,platform,reason,outcome", [
    (DESKTOP, "Mac", "mismatch", "Die Zahlen stimmten nicht überein"),
    (PHONE_DARK, "Windows", "timeout", "Die Zeit ist abgelaufen"),
    (DESKTOP, "Mac", "unavailable", "Dieser Computer war nicht erreichbar"),
    (DESKTOP, "Windows", "cancelled", "Verbindung abgebrochen"),
    (DESKTOP, "Mac", "deferred", "Aktualisierung zurückgestellt"),
    (PHONE_DARK, "Mac", "stopped", "consens läuft auf diesem Computer nicht"),
    (DESKTOP, "Windows", "update", "Aktualisierung erforderlich"),
    (DESKTOP, "Mac", "offline", "Dieser Computer erreicht consens.io nicht"),
    (DESKTOP, "Windows", "repair_failed", "Die Verbindung ließ sich nicht reparieren"),
])
def test_local_pairing_questions(browser, phase4_server, view, platform, reason, outcome):
    state = {"status": "waiting"}
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer, view,
                             extra=lambda page: page.route("**/agent/connect/pairings/p1", lambda route: _json(route, state)))
    opened = []
    context.on("page", lambda new_page: opened.append(new_page))
    try:
        dialog = open_setup(page, "{ terminal: true }")
        dialog.get_by_role("radio", name=platform).click()
        expect(dialog.get_by_role("button", name="Zeile kopieren")).to_be_enabled()
        number = dialog.locator(".connect-number strong")
        expect(number).to_have_text(re.compile(r"\d{4} \d{4}"))
        digits = number.inner_text()
        for step, words in [("checking", "Verbindung wird geprüft"), ("busy", "schließe Browser- und Simulatoransichten"),
                            ("answers", "stoppe sie im Chat deines bisherigen Kontos"),
                            ("updating", "consens wird aktualisiert"), ("window", "Auf deinem " + ("Mac" if platform == "Mac" else "PC")),
                            ("access_window", "Wähle im Fenster"), ("all_window", "Bestätige den Vollzugriff"),
                            ("all_terminal", "im Terminal" if platform == "Mac" else "in PowerShell")]:
            state["step"] = step
            page.evaluate("window.dispatchEvent(new Event('focus'))")
            expect(dialog).to_contain_text(words, timeout=8000)
            expect(dialog).to_have_attribute("data-step", "2" if step in ("checking", "busy", "answers", "updating", "window") else "3")
            expect(dialog.locator(".connect-command")).to_have_count(0)
            if step == "window":
                expect(number).to_have_text(digits)
                expect(number).to_be_in_viewport(ratio=1)
            else:
                expect(number).to_have_count(0)
            shot(page, f"pair-{platform}-{view[0]}-{step}")
        state.update(status="expired", reason=reason)
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(dialog.get_by_role("heading")).to_have_text(outcome)
        shot(page, f"pair-{platform}-{reason}")
        if reason == "deferred":
            expect(dialog).to_contain_text("Du kannst im bisherigen Konto weiterarbeiten.")
            expect(dialog.get_by_role("button", name="Neue Zeile holen")).to_have_count(0)
            expect(dialog.get_by_role("button", name="Aktualisierungsschritte anzeigen")).to_have_count(0)
            dialog.get_by_role("button", name="Schließen", exact=True).last.click()
            expect(dialog).not_to_be_visible()
            return
        if reason == "stopped":
            expect(dialog).to_contain_text("consens-connect repair")
            expect(dialog).to_contain_text("Danach kannst du im bisherigen Konto weiterarbeiten.")
            return
        if reason == "repair_failed":
            expect(dialog).to_contain_text("Prüfe, ob consens automatisch starten darf.")
            expect(dialog.get_by_role("link", name="Automatischen Start prüfen")).to_have_attribute("href", "/help/connect#background")
            return
        if reason == "update":
            expect(dialog.get_by_role("button", name="Neue Zeile holen")).to_have_count(0)
            dialog.get_by_role("button", name="Aktualisierungsschritte anzeigen").click()
            expect(dialog.get_by_role("heading")).to_have_text("Aktualisierung abschließen")
            shot(page, f"pair-{platform}-restart")
        dialog.get_by_role("button", name="Neue Zeile holen").click()
        expect(dialog.get_by_role("button", name="Zeile kopieren")).to_be_enabled()
        if reason == "update":
            computer.devices.append(device(platform="windows", claude=provider("claude", "signed_out", "signed_out"),
                                           chatgpt=provider("chatgpt", "signed_out", "signed_out")))
            computer.pairing = "connected"
            page.evaluate("window.dispatchEvent(new Event('focus'))")
            expect(dialog.get_by_role("heading")).to_have_text("Dein PC ist verbunden", timeout=9000)
            assert ("GET", "/agent/connect/pairings/p2") in computer.calls
        assert not opened
        assert ("DELETE", "/agent/connect/pairings/p1") not in computer.calls
    finally:
        context.close()


@pytest.mark.parametrize("system,own", [("mac", "Mac"), ("windows", "PC")])
def test_pairing_continues_in_the_original_tab(browser, phase4_server, system, own):
    state = {"status": "waiting", "step": "access_window"}
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer, DESKTOP, agent=WINDOWS if system == "windows" else "",
                             extra=lambda page: page.route("**/agent/connect/pairings/p1", lambda route: _json(route, state)))
    opened = []
    context.on("page", lambda new_page: opened.append(new_page))
    try:
        dialog = open_setup(page, "{ terminal: true }")
        expect(dialog).to_contain_text("Wähle im Fenster", timeout=9000)
        computer.devices.append(device(platform=system, claude=provider("claude", "signed_out", "signed_out"),
                                       chatgpt=provider("chatgpt", "signed_out", "signed_out")))
        state.update(status="connected", device_id=computer.devices[-1]["id"])
        expect(dialog.get_by_role("heading")).to_have_text(f"Dein {own} ist verbunden", timeout=9000)
        expect(dialog.get_by_role("button", name="Weiter mit ChatGPT")).to_be_visible()
        assert context.pages == [page] and not opened
        shot(page, f"pair-{own}-connected")
    finally:
        context.close()


@pytest.mark.parametrize("view,step,words", [
    (DESKTOP, "answers", "Es lief noch eine Antwort."),
    (PHONE_DARK, "answers", "Es lief noch eine Antwort."),
    (PHONE_DARK, "busy", "consens hat noch gearbeitet."),
])
def test_time_that_ran_out_while_waiting_names_the_wait(browser, phase4_server, view, step, words):
    state = {"status": "waiting", "step": step}
    context, page = open_app(browser, phase4_server, Computer(), view,
                              extra=lambda page: page.route("**/agent/connect/pairings/p1", lambda route: _json(route, state)))
    try:
        dialog = open_setup(page, "{ terminal: true }")
        expect(dialog.get_by_role("button", name="Zeile kopieren")).to_be_enabled()
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(dialog).to_contain_text("automatisch weiter", timeout=8000)
        shot(page, f"pair-wait-{view[0]}-{step}")
        state.clear()
        state["status"] = "expired"
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(dialog.get_by_role("heading")).to_have_text("Die Zeit ist abgelaufen")
        expect(dialog).to_contain_text(words)
        expect(dialog.get_by_role("button", name="Neue Zeile holen")).to_be_enabled()
        shot(page, f"pair-ran-out-{view[0]}-{step}")
    finally:
        context.close()
