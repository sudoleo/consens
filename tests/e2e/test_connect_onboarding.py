"""A guest reaches a first answer through the page, pairing, relay and program. Only identity, download and providers are played."""
from contextlib import ExitStack
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
from playwright.sync_api import expect

from test_auth_dialog import LINK_PERSISTENCE, RECORDING_AUTH_STUB
from test_connect_checks_real import CLAUDE, GPT, Computer, ROOT, UID, account, ask  # noqa: F401
from test_connect_frontend import APPS, DARK, DESKTOP, MAC_BROWSER, ON_A_MAC, PHONE, serve_download, shot
from test_connect_real import Device, serving
from test_phase4_frontend import FIREBASE_APP_STUB


def test_diagnosis_reopens_the_complete_installer_lines(browser, tmp_path, account):
    with serving(tmp_path, CONNECT_CHATGPT="all") as (base, _):
        options = {"viewport": {"width": 1280, "height": 800}, "user_agent": MAC_BROWSER}
        device = Device(browser, base, options, tmp_path, "desk")
        page = device.page
        try:
            page.evaluate("""() => {
                Object.defineProperty(navigator, "clipboard", {value: {writeText: async line => window.line = line}});
                App.connectDoctor.open({device: "removed"});
            }""")
            doctor = page.locator("#connectDoctorDialog")
            with page.expect_response("**/agent/connect/pairings") as received:
                doctor.get_by_role("button", name="Neue Verbindung erstellen").click()
            expect(doctor).to_be_hidden()
            commands = received.value.json()["commands"]
            dialog = page.locator("#connectDialog")
            for system in ("Mac", "Windows"):
                dialog.get_by_role("radio", name=system, exact=True).click()
                code = dialog.get_by_role("code")
                expect(code).to_have_text(commands[system.lower()])
                copy = dialog.get_by_role("button", name="Zeile kopieren")
                expect(copy).to_be_in_viewport(ratio=1)
                copy.click()
                page.wait_for_function("value => window.line === value", arg=commands[system.lower()])
                assert code.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
            assert not device.errors
        finally:
            device.context.close()


def changed_installation(page, dialog):
    for action in ("install", "update"):
        label = "Installieren" if action == "install" else "Aktualisieren"
        button = dialog.get_by_role("button", name=f"Claude: {label}", exact=True)
        expect(button).to_be_visible(timeout=14000)
        if action == "update":
            result = page.evaluate("""async () => {
              const {id} = App.connect.devices()[0];
              try { await App.connect.ask(id, "POST", "/providers/claude/install", {}, {sign:true}); }
              catch (error) { return [error.status, error.code]; }
            }""")
            assert result == [409, "program_changed"]
        with page.expect_response("**/providers/claude/install") as received:
            button.click()
        response = received.value
        body = response.request.post_data_json
        assert body.pop("proof")["sign"]
        if action == "update":
            assert re.fullmatch(r"[a-f0-9]{32}", body.pop("target"))
        assert body == {"action": action}
        assert response.status == 409 and response.json()["code"] == "program_changed"
        expect(dialog).to_contain_text("Die Installation hat sich geändert")


def failed_switch(page, dialog):
    page.locator("#editSystemPromptBtn").click()
    page.locator("#settingsTabConnections").click()
    settings = page.locator("#ownPlansSettings")
    settings.get_by_role("button", name=re.compile("ChatGPT")).click()
    settings.get_by_role("button", name="Anderes Konto verwenden").click()
    page.locator("#appConfirmDialog .confirm-accept").click()
    expect(dialog).to_have_attribute("data-view", "switchFailed", timeout=14000)
    expect(dialog).to_contain_text("Du bist weiterhin mit")
    expect(settings).to_contain_text("Du bist weiterhin mit")
    expect(dialog.get_by_role("button", name="Loslegen")).to_have_count(0)
    provider = page.evaluate("App.connect.devices()[0].providers.chatgpt")
    assert provider["state"] == "ready" and provider["attempt"]["detail"] == "browser_failed"
    assert provider["account"] in dialog.inner_text()
    shot(page, "wechsel-programm")


@pytest.mark.parametrize("plan", ["chatgpt", "claude", "both"])
@pytest.mark.parametrize("second", [False, True])
def test_guest_through_first_answer(browser, tmp_path, account, plan, second):
    view = {"chatgpt": DESKTOP, "claude": DARK, "both": PHONE}[plan]
    question = "Wie viele Minuten hat eine Stunde?"
    answer = "Eine Stunde hat 60 Minuten."
    changing = plan == "claude" and not second
    script = {"changingProgram": changing, "models": {"claude": CLAUDE, "chatgpt": GPT}, "says": [{"ask": question, "answer": answer}]}
    with ExitStack() as stack:
        home = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="setup-"))).resolve()
        (home / "script.json").write_text(json.dumps(script), encoding="utf-8")
        base, log = stack.enter_context(serving(tmp_path, CONNECT_CHATGPT="all", CONNECT_APP_MAC_URL=APPS["mac"]))
        context = browser.new_context(viewport={"width": view[0], "height": view[1]}, color_scheme=view[2],
                                      user_agent=MAC_BROWSER, locale="de-DE")
        stack.callback(context.close)
        context.add_cookies([{"name": "consens_lang", "value": "de", "url": base}])
        context.add_init_script(ON_A_MAC + LINK_PERSISTENCE + """
            window.steps = [];
            window.umami = {track(name, data) {
              if (name.startsWith("app_connect_")) window.steps.push(data.step);
            }};
            Object.defineProperty(navigator, "clipboard", {value: {writeText: async line => window.line = line}});
        """)
        sdk = RECORDING_AUTH_STUB.replace('error.code = "auth/popup-closed-by-user";',
                f'sessionStorage.setItem("e2e.uid","{UID}"); return {{user: makeUser("{UID}")}};')
        for part, source in [("app", FIREBASE_APP_STUB), ("auth", sdk)]:
            context.route(f"https://www.gstatic.com/firebasejs/9.22.0/firebase-{part}.js",
                          lambda route, _request, source=source: route.fulfill(content_type="application/javascript", body=source))
        context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
        page = context.new_page()
        page.set_default_timeout(12000)
        serve_download(page)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base + "/?home=1", wait_until="domcontentloaded")
        page.get_by_role("link", name="Abo verbinden", exact=True).click()
        expect(page.locator("#loginModal")).to_be_visible()
        shot(page, f"{plan}-login")
        page.click("#googleLoginButton")
        dialog = page.locator("#connectDialog")
        expect(dialog).to_have_attribute("data-step", "1", timeout=15000)
        dialog.locator(f'input[value="{plan}"]').check()
        shot(page, f"{plan}-wahl")
        dialog.get_by_role("button", name="Weitermachen", exact=True).click()
        expect(dialog).to_have_attribute("data-step", "2")
        shot(page, f"{plan}-laden")
        with page.expect_download():
            dialog.get_by_role("link", name="Programm für den Mac laden").click()
        dialog.get_by_role("button", name="Lieber im Terminal").click()
        dialog.get_by_role("button", name="Zeile kopieren").click()
        page.wait_for_function("() => !!window.line")
        expect(dialog.get_by_role("button", name="Zeile kopieren")).to_be_in_viewport(ratio=1)
        shot(page, f"{plan}-zeile")
        code = re.search(r"\b[0-9A-Z]{5}-[0-9A-Z]{5}\b", page.evaluate("window.line"))[0]
        out = stack.enter_context((tmp_path / "terminal.log").open("w", encoding="utf-8"))
        process = subprocess.Popen([shutil.which("node"), "tests/connect/onboarding_computer.mjs", base, code, str(home)],
                                   cwd=ROOT, stdout=out, stderr=out)
        try:
            expect(dialog).to_contain_text("Zugriff am Computer festlegen", timeout=14000)
            expect(dialog).to_have_attribute("data-step", "3")
            shot(page, f"{plan}-zugriff")
            if second:
                # A second device comes online while the first is still answering its access question.
                other = Computer(base, home, CONSENS_TEST_REAL="")
                stack.callback(other.close)
            (home / "access").touch()
            if changing:
                changed_installation(page, dialog)
            if plan != "claude":
                dialog.get_by_role("button", name="Weiter mit ChatGPT").click()
            expect(dialog).to_have_attribute("data-step", "4", timeout=18000)
            expect(dialog).to_contain_text("Studio")
            choose_claude = plan == "claude" or (plan == "both" and second)
            if plan == "both":
                alternate = dialog.get_by_role("button", name="Claude nutzen")
                expect(alternate).to_be_visible()
                if second:
                    alternate.click()
                    expect(dialog.get_by_role("button", name="ChatGPT nutzen")).to_be_visible()
            shot(page, f"{plan}-bereit")
            dialog.get_by_role("button", name="Loslegen").click()
            ask(page, question)
            expect(page.locator("#agentAnswerBody")).to_contain_text(answer, timeout=18000)
            page.wait_for_function("() => steps.includes('first_answer')")
            shot(page, f"{plan}-antwort")
            assert page.evaluate("steps") == ["opened", "plan_chosen", "download", "line", "computer_connected",
                                              "access_decided", "provider_ready", "setup_done", "first_answer"]
            devices = page.evaluate("App.connect.devices().map(({name}) => name)")
            assert len(devices) == 1 + second
            assert "Studio" in devices
            assert page.evaluate("App.connect.devices().find(d => d.name === 'Studio').installs") == 4
            if plan != "claude":
                registration = page.evaluate("App.connect.devices().find(d => d.name === 'Studio').providers.chatgpt.signIn")
                assert re.fullmatch(r"[a-f0-9]{24}", registration)
            selected = "claude" if choose_claude else "chatgpt"
            assert page.evaluate("App.agentChat.pick().model_id").startswith(f"plan:{selected}:")
            assert list(home.glob("accounts/*/chats/*/turns/*.json"))
            if plan == "chatgpt" and not second:
                failed_switch(page, dialog)
            assert not errors
        finally:
            process.terminate()
            process.wait(timeout=10)
            print((tmp_path / "terminal.log").read_text(encoding="utf-8")[-1000:], log.read_text(encoding="utf-8")[-700:])
