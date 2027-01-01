"""Setup links and the normal download → local program → second browser tab."""
import re
from collections import Counter

import pytest
from playwright.sync_api import expect

from test_connect_frontend import APPS, CALL, Computer, desktop_reply, device, open_app, open_setup, provider, serve_download, shot
from test_phase4_frontend import _route_account_settings, phase4_server  # noqa: F401


@pytest.mark.parametrize("leave", ["wait", "close_dialog", "close_tab", "reload"])
def test_download_return_in_another_tab_counts_one_setup(browser, phase4_server, leave):
    computer = Computer(apps=APPS)
    events = []
    before = """
        window.umami = {track(name, data) {
          if (name.startsWith("app_connect_")) window.recordStep(name === "app_connect_exit" ? "exit" : data.step);
        }};
    """
    context, source = open_app(browser, phase4_server, computer, before=before)
    try:
        context.expose_function("recordStep", lambda step: events.append(step))
        serve_download(source)
        first = open_setup(source, "{plan:'chatgpt'}")
        with source.expect_download():
            first.locator("a[data-main]").click()
        expect(first).to_have_attribute("data-view", "wait")

        if leave == "close_dialog":
            first.locator(".connect-close").click()
        elif leave == "close_tab":
            source.close()
        elif leave == "reload":
            source.reload()
            source.wait_for_function("() => App.connect?.fresh()")
            assert source.evaluate("App.planOffer.row()?.label") == "Continue setup"

        def program(route):
            if route.request.method == "POST":
                computer.devices.append(device())
                computer.pairing = "connected"
            desktop_reply(route, [])

        second = context.new_page()
        _route_account_settings(second)
        for pattern, handler in computer.routes().items():
            second.route(pattern, handler)
        second.route(re.compile(r"^http://127\.0\.0\.1:52431/"), program)
        second.goto(f"{phase4_server}/app?connect=desktop&port=52431&state={CALL}", wait_until="commit")
        dialog = second.locator("#connectDialog")
        expect(dialog).to_have_attribute("data-view", "ask")
        expect(dialog).to_contain_text("account-a@example.invalid")
        assert ("POST", "/agent/connect/pairings") not in computer.calls
        assert second.evaluate("!!localStorage.getItem('consensio.connectStart.v1')")
        dialog.get_by_role("button", name="Konto bestätigen").click()
        expect(dialog).to_have_attribute("data-step", "4", timeout=12000)
        expect(dialog).to_contain_text("ChatGPT")
        shot(second, "uebergabe")
        second.get_by_role("button", name="Loslegen").click()
        expect(dialog).to_be_hidden()
        if not source.is_closed():
            source.evaluate("App.connect.load({force:true})")
            expect(first).to_be_hidden()
            assert source.evaluate("App.planOffer.row()") is None
        assert Counter(events) == Counter(["opened", "plan_chosen", "download", "computer_connected",
                                           "access_decided", "provider_ready", "setup_done"])
        assert computer.calls.count(("POST", "/agent/connect/pairings")) == 1
    finally:
        context.close()


def test_link_in_an_open_app_requires_a_computer_choice(browser, phase4_server):
    computer = Computer(device(chatgpt=provider("chatgpt", "signed_out")))
    context, page = open_app(browser, phase4_server, computer)
    try:
        dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'chatgpt'}")
        dialog.locator(".connect-close").click()
        page.evaluate("location.hash = 'connect'")
        expect(dialog).to_have_attribute("data-step", "1")
        dialog.locator("input[value=chatgpt]").check()
        dialog.get_by_role("button", name="Weitermachen").click()
        expect(dialog).to_have_attribute("data-view", "computers")
        shot(page, "rechnerwahl")
        assert all(method == "GET" and "/pairings" not in path for method, path in computer.calls)
    finally:
        context.close()


def test_signed_in_desktop_link_never_reuses_terminal_or_creates_a_code(browser, phase4_server):
    before = """sessionStorage.setItem('consensio.connectSetup.v1', JSON.stringify({
        uid:'account-a',scope:'claude',plan:'claude',platform:'mac',view:'line'}));"""
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer, before=before, path="/app?connect=desktop")
    try:
        expect(page.locator("#connectDialog")).to_have_attribute("data-step", "1")
        assert not computer.calls
    finally:
        context.close()


def test_unfinished_setup_in_the_model_menu_after_reload(browser, phase4_server):
    from test_connect_frontend import open_models
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer)
    try:
        dialog = open_setup(page, "{plan:'chatgpt'}")
        expect(dialog).to_have_attribute("data-step", "4")
        page.reload()
        page.wait_for_function("() => App.connect?.fresh()")
        open_models(page)
        resume = page.locator(".model-picker-menu.is-open .model-picker-connect-row")
        expect(resume).to_have_text("Einrichtung fortsetzen")
        shot(page, "fortsetzen")
        resume.click()
        expect(dialog).to_have_attribute("data-step", "4")
        expect(dialog).to_contain_text("ChatGPT")
        dialog.get_by_role("button", name="Loslegen").click()
        expect(page.locator("#questionInput")).to_be_focused()
        open_models(page)
        expect(resume).to_have_count(0)
    finally:
        context.close()


def test_switch_result_and_start_from_settings(browser, phase4_server):
    computer = Computer({**device(), "installs": 3})
    context, page = open_app(browser, phase4_server, computer)
    try:
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        page.locator("#ownPlansSettings").get_by_role("button", name=re.compile("ChatGPT")).click()
        page.get_by_role("button", name="Anderes Konto verwenden").click()
        page.locator("#appConfirmDialog .confirm-accept").click()
        dialog = page.locator("#connectDialog")
        expect(dialog).to_contain_text("Anmeldung am Mac offen")
        page.wait_for_function("() => App.connect.devices()[0].providers.chatgpt.state === 'signing_in'")
        computer.devices[0]["providers"]["chatgpt"] = {**provider("chatgpt"), "detail": "browser_failed"}
        page.evaluate("App.connect.load({force:true})")
        expect(dialog).to_contain_text("Du bist weiterhin mit")
        expect(dialog.get_by_role("button", name="Loslegen")).to_have_count(0)
        expect(page.locator("#ownPlansSettings")).to_contain_text("Du bist weiterhin mit")
        shot(page, "wechsel-fehler")
        dialog.get_by_role("button", name="Dieses Konto weiter nutzen").click()
        dialog.get_by_role("button", name="Loslegen").click()
        expect(page.locator("#systemPromptModal")).to_be_hidden()
        expect(page.locator("#questionInput")).to_be_focused()
    finally:
        context.close()


def test_phone_and_terminal_only_windows(browser, phase4_server):
    from test_connect_frontend import PHONE, WINDOWS
    laptop = device(id="1" * 24)
    context, page = open_app(browser, phase4_server, Computer(laptop), PHONE, handheld=True, path="/app#connect")
    try:
        page.locator("#connectDialog input[value=both]").check()
        page.get_by_role("button", name="Weitermachen", exact=True).click()
        more = page.get_by_role("button", name="Weiteren Computer verbinden")
        expect(more).to_be_visible()
        shot(page, "handy-rechner")
        more.click()
        expect(page.locator("#connectDialog")).to_have_attribute("data-view", "phone")
    finally:
        context.close()
    context, page = open_app(browser, phase4_server, Computer(access=("chatgpt",)), agent=WINDOWS, path="/app#connect")
    try:
        dialog = page.locator("#connectDialog")
        expect(dialog).to_have_attribute("data-step", "2")
        expect(dialog).not_to_contain_text("Store")
        dialog.locator("[data-main]").focus()
        page.keyboard.press("Enter")
        expect(dialog.locator("[data-focus=copy]:visible")).to_be_focused()
        shot(page, "windows-zeile")
    finally:
        context.close()
