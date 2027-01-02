"""Recovery in the built dialog with the same simulated computer as the setup tests."""
import json
import os
from pathlib import Path
import re

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (
    DARK, WINDOWS, Computer, device, open_app, open_models, open_setup, phase4_server, place, provider, shot,  # noqa: F401
)
from test_connect_more_frontend import asked_for


def test_new_computer_from_another_browser(browser, phase4_server):
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer, agent=WINDOWS)
    try:
        dialog = open_setup(page, "{plan:'chatgpt'}")
        expect(dialog.get_by_role("button", name="Diesen PC verbinden")).to_be_visible()
        computer.devices.append(device(chatgpt=provider("chatgpt", "signed_out")))
        page.evaluate("App.connect.load({force:true})")
        place(page)
        shot(page, "1-1")
        expect(dialog).to_have_attribute("data-view", "computers")
        expect(dialog.get_by_role("button", name="MacBook Pro")).to_be_visible()
        dialog.get_by_role("button", name="Diesen PC verbinden").click()
        expect(dialog).to_have_attribute("data-view", "invite")
        assert not any(path.endswith("/login") for _, path in computer.calls)
    finally:
        context.close()


def test_switch_request_lost_before_reaching_computer(browser, phase4_server):
    computer = Computer({**device(), "installs": 3})
    context, page = open_app(browser, phase4_server, computer)
    try:
        page.route("**/providers/chatgpt/login", lambda route: route.abort())
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        settings = page.locator("#ownPlansSettings")
        settings.get_by_role("button", name=re.compile("ChatGPT")).click()
        settings.get_by_role("button", name="Anderes Konto verwenden").click()
        page.locator("dialog[open]").last.get_by_role("button", name="Bei OpenAI anmelden").click()
        dialog = page.locator("#connectDialog")
        expect(dialog).to_have_attribute("data-view", "switchFailed")
        page.reload()
        page.wait_for_function("() => App.connect?.fresh()")
        open_models(page)
        page.get_by_text("Einrichtung fortsetzen", exact=True).click()
        expect(dialog).to_be_visible()
        place(page)
        shot(page, "1-2")
        expect(dialog).to_have_attribute("data-view", "switchFailed")
        expect(dialog).not_to_contain_text("Alles bereit")
        dialog.get_by_role("button", name="Dieses Konto weiter nutzen").click()
        expect(dialog).to_have_attribute("data-step", "4")
    finally:
        context.close()


def test_access_question_retries_in_place(browser, phase4_server):
    failures = []

    def fail(route):
        if route.request.method == "GET":
            failures.append(route.request.url)
        route.abort()

    def routes(page):
        page.route("**/later-connect-more.*.js", fail)

    context, page, _ = asked_for(browser, phase4_server, DARK, extra_routes=routes)
    try:
        assert len(failures) == 2
        expect(page.get_by_text("Erlauben und weitermachen")).to_have_count(0)
        shot(page, "1-3")
        assert not page.evaluate("window.__asked?.length")
        page.unroute("**/later-connect-more.*.js", fail)
        page.locator(".access-wanted").get_by_role("button", name="Erneut versuchen").click()
        expect(page.locator(".access-wanted")).to_contain_text("Claude braucht Zugriff")
        assert not page.evaluate("window.__asked?.length")
    finally:
        context.close()


def focused_action(page, dialog):
    place(page)
    return dialog.evaluate("""dialog => {
      const button = document.activeElement;
      const r = button.getBoundingClientRect();
      const clip = dialog.querySelector('.connect-view').getBoundingClientRect();
      const inside = r.left >= Math.max(0, clip.left) && r.top >= Math.max(0, clip.top)
        && r.right <= Math.min(innerWidth, clip.right) && r.bottom <= Math.min(innerHeight, clip.bottom);
      const visible = [r.top+3, r.bottom-3].every(y => button.contains(document.elementFromPoint(r.left+r.width/2, y)));
      return {step: dialog.dataset.view, action: button.textContent, top:r.top, bottom:r.bottom,
              clip: [clip.top, clip.bottom], visible:inside && visible && button.hasAttribute("data-main")};
    }""")


@pytest.mark.parametrize("width,height", [(640, 400), (320, 568)])
def test_keyboard_action_above_account(browser, phase4_server, width, height):
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer, agent=WINDOWS)
    try:
        page.set_viewport_size({"width": width, "height": height})
        dialog = open_setup(page)
        dialog.locator("input[value=chatgpt]").check()
        page.keyboard.press("Tab")
        dialog.get_by_role("button", name="Weitermachen", exact=True).press("Enter")
        positions = [focused_action(page, dialog)]
        page.keyboard.press("Enter")
        expect(dialog.locator("code")).to_contain_text("install.ps1")
        copy = dialog.get_by_role("button", name="Zeile kopieren")
        expect(copy).to_be_focused()
        positions.append(focused_action(page, dialog))
        shot(page, f"1-4-{width}")
        computer.devices.append(device(platform="windows", chatgpt=provider("chatgpt", "signed_out")))
        computer.pairing = "connected"
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(dialog.get_by_role("button", name="Weiter mit ChatGPT")).to_be_visible()
        positions.append(focused_action(page, dialog))
        computer.devices[0]["providers"]["chatgpt"] = provider("chatgpt")
        page.evaluate("App.connect.load({force:true})")
        expect(dialog.get_by_role("button", name="Loslegen")).to_be_visible()
        positions.append(focused_action(page, dialog))
        assert all(item["visible"] for item in positions), str(positions)
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            (Path(folder) / f"positions-{width}.json").write_text(json.dumps(positions), encoding="utf-8")
    finally:
        context.close()


def test_expired_desktop_return(browser, phase4_server):
    computer = Computer(device())
    computer.pairing = "expired"
    before = "sessionStorage.setItem('consensio.desktopCall.v1', JSON.stringify({pairing:'p1', at:Date.now()}))"
    context, page = open_app(browser, phase4_server, computer, path="/app?connect=done", before=before)
    try:
        dialog = page.locator("#connectDialog")
        expect(dialog).to_contain_text("Verbindung")
        shot(page, "1-5")
        expect(dialog).not_to_contain_text("MacBook Pro")
        expect(dialog).to_have_attribute("data-view", "expired")
        expect(dialog).to_contain_text("Starte die Verbindung in der App von consens")
        expect(dialog.locator("code")).to_have_count(0)
        assert not any(method == "POST" for method, _ in computer.calls)
    finally:
        context.close()


def test_zoom_while_copy_has_focus(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(), agent=WINDOWS)
    try:
        dialog = open_setup(page, "{plan:'chatgpt'}")
        dialog.locator("[data-main]").press("Enter")
        expect(dialog.get_by_role("button", name="Zeile kopieren")).to_be_focused()
        page.set_viewport_size({"width": 640, "height": 400})
        page.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        assert focused_action(page, dialog)["visible"]
    finally:
        context.close()


def test_offline_final_check_and_recovery(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device()))
    try:
        dialog = open_setup(page, "{plan:'chatgpt'}")
        start = dialog.get_by_role("button", name="Loslegen")
        expect(start).to_be_visible()
        def offline(route):
            route.abort()

        context.set_offline(True)
        page.route("**/agent/connect", offline)
        start.press("Enter")
        check = dialog.get_by_role("button", name="Erneut prüfen", exact=True)
        expect(check).to_be_focused()
        expect(dialog.get_by_role("heading")).to_have_text("Verbindung prüfen")
        expect(dialog.get_by_role("status")).to_contain_text("Verbindung prüfen")
        expect(dialog).not_to_contain_text("Alles bereit")
        context.set_offline(False)
        page.unroute("**/agent/connect", offline)
        check.press("Enter")
        expect(start).to_be_focused()
    finally:
        context.close()
