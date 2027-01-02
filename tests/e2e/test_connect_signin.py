"""One computer, a terminal and a browser which need not finish signing in."""
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect

from test_connect_frontend import (
    CHATS, MAC, VIEWS, Computer, device, open_app, open_setup, provider, shot, suffix, turn,
)
from test_connect_gemini_frontend import open_plans
from test_phase4_frontend import _json, phase4_server  # noqa: F401


class SignIns(Computer):
    def reach(self, route):
        path = urlsplit(route.request.url).path
        plans = self.devices[0]["providers"]
        if path.endswith("/providers/chatgpt/login"):
            self.calls.append(("POST", path))
            data = route.request.post_data_json
            current = plans["chatgpt"]
            if data["action"] == "start":
                current.pop("attempt", None)
                if current["state"] == "signed_out":
                    current.update(provider("chatgpt", "signing_in"))
                current["pending"] = data["id"]
            elif data["action"] == "cancel" and current.get("pending") == data["id"]:
                current.pop("pending")
                current["attempt"] = {"result": "canceled", "detail": "cancelled", "at": 1800000000000}
                if current["state"] == "signing_in":
                    current.update(provider("chatgpt", "signed_out"))
            return _json(route, {})
        if path.endswith("/providers/claude/check"):
            self.calls.append(("POST", path))
            return _json(route, {"state": plans["claude"]["state"]})
        return super().reach(route)


def switch(page):
    group = open_plans(page)
    group.get_by_role("button", name=re.compile("ChatGPT")).click()
    group.get_by_role("button", name="Anderes Konto verwenden").click()
    page.locator("#appConfirmDialog .confirm-accept").click()
    dialog = page.locator("#connectDialog")
    page.wait_for_function("() => App.connect.devices()[0].providers.chatgpt.pending", timeout=6000)
    expect(dialog).to_contain_text("Melde dich auf MacBook Pro bei OpenAI an.")
    return dialog


@VIEWS
def test_existing_chat_during_switch(browser, phase4_server, view):
    row = CHATS[1]["id"]
    computer = SignIns({**device(), "installs": 4, "sign_in_check": 1}, chats=CHATS, turns={
        row: [turn(1, "Was war im November am teuersten?", "Die Miete mit 920 Euro.")]})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
        page.locator("#questionInput").fill("Und wie viel habe ich im Oktober bezahlt?")
        expect(page.locator("#sendButton")).to_be_enabled()
        dialog = switch(page)
        expect(page.locator("#sendButton")).to_be_enabled()
        expect(dialog).to_contain_text("m…k@g…l.com")
        expect(dialog.get_by_role("button", name="Erneut öffnen")).to_be_visible()
        expect(dialog.locator(".connect-account button")).to_have_text("consens-Konto wechseln")
        shot(page, f"wechsel-{suffix(view)}")
        dialog.get_by_role("button", name="Wechsel abbrechen", exact=True).click()
        expect(dialog).to_be_hidden()
        expect(page.locator("#questionInput")).to_have_value("Und wie viel habe ich im Oktober bezahlt?")
        expect(page.locator("#sendButton")).to_be_enabled()
        expect(page.get_by_text("Du bist weiterhin mit m…k@g…l.com angemeldet.", exact=True).last).to_be_visible()
        shot(page, f"abbruch-{suffix(view)}")
        page.wait_for_function("() => !App.connect.devices()[0].providers.chatgpt.pending")
        assert "pending" not in computer.devices[0]["providers"]["chatgpt"]
        assert not any(path.endswith("/logout") for _, path in computer.calls)
    finally:
        context.close()


@VIEWS
def test_claude_after_browser_success(browser, phase4_server, view):
    computer = SignIns({**device(claude=provider("claude", "signed_out", "signed_out")), "installs": 4, "sign_in_check": 1})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'claude'}")
        expect(dialog.locator("code")).to_contain_text("claude auth login")
        dialog.get_by_role("button", name="Erneut prüfen").click(timeout=3000)
        expect(dialog).to_contain_text("Claude ist auf diesem Computer noch nicht angemeldet")
        expect(dialog).to_contain_text("Schlüsselbund")
        assert any(path.endswith("/providers/claude/check") for _, path in computer.calls)
        expect(dialog.get_by_text(re.compile("^Falsches Konto"))).to_be_in_viewport(ratio=0.99)
        shot(page, f"claude-{suffix(view)}")
        computer.devices[0]["providers"]["claude"] = provider("claude")
        expect(dialog).to_have_attribute("data-step", "4", timeout=8000)
    finally:
        context.close()


@VIEWS
def test_chat_on_another_screen_uses_the_active_account(browser, phase4_server, view):
    row = CHATS[1]["id"]
    current = {**provider("chatgpt"), "pending": "a" * 32}
    computer = SignIns({**device(chatgpt=current), "installs": 4, "sign_in_check": 1}, chats=CHATS, turns={
        row: [turn(1, "Was war im November am teuersten?", "Die Miete mit 920 Euro.")]})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
        page.locator("#questionInput").fill("Und wie viel habe ich im Oktober bezahlt?")
        expect(page.locator("#sendButton")).to_be_enabled()
        expect(page.locator("#connectSignInNotice")).to_contain_text(current["account"])
        shot(page, f"chat-{suffix(view)}")
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        assert len(page.evaluate("window.__asked")) == 1
        current.pop("pending")
        page.evaluate("App.connect.load({force:true})")
        expect(page.locator("#connectSignInNotice")).to_have_count(0)
    finally:
        context.close()


def test_closing_and_reloading_during_a_switch(browser, phase4_server):
    computer = SignIns({**device(), "installs": 4, "sign_in_check": 1})
    context, page = open_app(browser, phase4_server, computer)
    try:
        dialog = switch(page)
        dialog.get_by_role("button", name="Erneut öffnen").click()
        dialog.locator(".connect-close").click()
        page.wait_for_function("() => !App.connect.devices()[0].providers.chatgpt.pending", timeout=5000)
        assert "pending" not in computer.devices[0]["providers"]["chatgpt"]
        page.reload()
        page.wait_for_function("() => App.connect?.fresh()")
        switch(page)
        assert "pending" in computer.devices[0]["providers"]["chatgpt"]
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() && !App.connect.devices()[0].providers.chatgpt.pending", timeout=8000)
        assert computer.devices[0]["providers"]["chatgpt"]["state"] == "ready"
        assert not any(path.endswith("/logout") for _, path in computer.calls)
    finally:
        context.close()


def test_cancel_first_login_and_start_again(browser, phase4_server):
    computer = SignIns({**device(chatgpt=provider("chatgpt", "signed_out")), "installs": 4, "sign_in_check": 1})
    context, page = open_app(browser, phase4_server, computer)
    try:
        dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'chatgpt'}")
        start = dialog.get_by_role("button", name="Weiter mit ChatGPT")
        start.click(timeout=5000)
        cancel = dialog.get_by_role("button", name="Anmeldung abbrechen", exact=True)
        expect(cancel).to_be_visible()
        page.wait_for_function("() => App.connect.devices()[0].providers.chatgpt.pending", timeout=5000)
        first = computer.devices[0]["providers"]["chatgpt"]["pending"]
        cancel.click()
        start.click(timeout=5000)
        expect(cancel).to_be_visible()
        page.wait_for_function("() => App.connect.devices()[0].providers.chatgpt.pending", timeout=5000)
        assert computer.devices[0]["providers"]["chatgpt"]["pending"] != first
    finally:
        context.close()


def test_claude_windows_and_legacy_connect(browser, phase4_server):
    for installs in (2, 4):
        computer = SignIns({**device(name="Büro", platform="windows", claude=provider("claude", "signed_out")), "installs": installs})
        context, page = open_app(browser, phase4_server, computer)
        try:
            dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'claude'}")
            dialog.get_by_role("button", name="Erneut prüfen").click()
            expect(dialog).to_contain_text("Schau in PowerShell")
            expect(dialog).not_to_contain_text("Schlüsselbund")
            assert any(path.endswith("/providers/claude/check") for _, path in computer.calls) == (installs == 4)
            shot(page, f"windows-{installs}")
        finally:
            context.close()


@VIEWS
def test_send_after_minimizing_switch(browser, phase4_server, view):
    row = CHATS[1]["id"]
    computer = SignIns({**device(), "installs": 4, "sign_in_check": 1}, chats=CHATS, turns={
        row: [turn(1, "Was war im November am teuersten?", "Die Miete.")]})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
        dialog = switch(page)
        dialog.get_by_role("button", name="Im Chat weiterschreiben").click(timeout=3000)
        expect(dialog).to_be_hidden()
        page.locator("#questionInput").fill("Und im Oktober?")
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        notice = page.locator("#connectSignInNotice")
        expect(notice).to_contain_text("m…k@g…l.com")
        page.mouse.move(1, 1)
        shot(page, f"weiterschreiben-{suffix(view)}")
        notice.get_by_role("button", name="Wechsel abbrechen").click()
        expect(notice).to_have_count(0)
        assert "pending" not in computer.devices[0]["providers"]["chatgpt"]
    finally:
        context.close()


def test_sent_account_through_connect(browser, phase4_server):
    import json
    import subprocess

    with subprocess.Popen(["node", "tests/connect/signin_browser.mjs"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, encoding="utf-8") as program:
        first = json.loads(program.stdout.readline())
        row = first["chat"]
        current = first["provider"]
        computer = SignIns({**device(chatgpt=current, claude=first["claude"]), "installs": 4, "sign_in_check": 1}, chats=[{**CHATS[1], "id": row}], turns={
            row: [turn(1, "Erste Frage", "Antwort")]})
        context, page = open_app(browser, phase4_server, computer)
        try:
            def deliver(body):
                program.stdin.write(json.dumps(body) + "\n")
                program.stdin.flush()
                answer = json.loads(program.stdout.readline())
                computer.devices[0]["providers"]["chatgpt"] = answer["provider"]
                return answer

            page.expose_function("deliver", deliver)
            page.evaluate("""() => {
              const send = window.fetch;
              window.fetch = async (url, init) => {
                if (!String(url).endsWith('/agent') || init?.method !== 'POST') return send(url, init);
                const result = await window.deliver(JSON.parse(init.body));
                window.delivered = result;
                if (result.status === 200) return send(url, init);
                return Response.json(result.data, { status: result.status });
              };
            }""")
            page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
            field = page.locator("#questionInput")
            words = "Diese Frage war für das erste Konto."
            field.fill(words)
            page.locator("#sendButton").click()
            page.wait_for_function("() => !!window.delivered", timeout=8000)
            assert page.evaluate("window.delivered.turns") == 0
            expect(field).to_have_value(words)
            expect(page.locator("#agentPlanCard")).to_contain_text("b…b@example.org")
            shot(page, "zurueckgehalten")
            # The same words within 450 ms are the second click of a double click (run-registry.js claimStartAction).
            page.wait_for_timeout(500)
            page.locator("#sendButton").click()
            page.wait_for_function("() => window.delivered.turns === 1", timeout=8000)
        finally:
            context.close()
            program.stdin.write("null\n")
            program.stdin.flush()


@VIEWS
@pytest.mark.parametrize("language", ["de", "en"])
def test_claude_confirmed_without_models(browser, phase4_server, view, language):
    current = {**provider("claude", detail="claude_models_unconfirmed"), "models": []}
    computer = SignIns({**device(claude=current), "installs": 4, "sign_in_check": 1})
    context, page = open_app(browser, phase4_server, computer, view, language=language)
    try:
        dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'claude'}")
        expect(dialog).to_contain_text("Du bist bei Claude Code angemeldet" if language == "de" else "You’re signed in to Claude Code")
        expect(dialog.locator("code")).to_have_count(0)
        shot(page, f"modelle-{language}-{suffix(view)}")
        # The previous view is inert during the crossfade.
        reload = dialog.locator('.connect-view:not([inert]) [data-focus="reload-claude"]')
        reload.click()
        expect(dialog).to_contain_text("Noch nicht bestätigt." if language == "de" else "Still not confirmed.")
        shot(page, f"modelle-einmal-{language}-{suffix(view)}")
        reload.click()
        expect(dialog.locator("code")).to_contain_text("auth login")
        expect(dialog).not_to_contain_text("false")
        assert dialog.evaluate("one => one.scrollWidth <= one.clientWidth")
        shot(page, f"modelle-zweimal-{language}-{suffix(view)}")
        current.update(provider("claude"))
        reload.click()
        expect(dialog).to_have_attribute("data-step", "4")
        assert any(path.endswith("/providers/claude/check") for _, path in computer.calls)
    finally:
        context.close()


@VIEWS
def test_a_plan_still_no_good_says_what_the_check_found(browser, phase4_server, view):
    computer = SignIns({**device(claude=provider("claude", "signed_out", "claude_free")), "installs": 4, "sign_in_check": 1})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        dialog = open_setup(page, "{device:App.connect.devices()[0].id,plan:'claude'}")
        result = dialog.get_by_role("status").filter(has_text="Gerade auf MacBook Pro geprüft. Es hat sich nichts geändert.")
        expect(result).to_have_count(0)
        dialog.locator('[data-focus="check-claude"]').click()
        expect(result).to_have_count(1)
        expect(result).to_be_visible()
        shot(page, f"abo-geprueft-{suffix(view)}")
    finally:
        context.close()
