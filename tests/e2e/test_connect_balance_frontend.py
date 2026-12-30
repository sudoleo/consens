"""Automatic on a computer. The choice at the field and the model of an answer differ."""

import json
import os

import pytest
from playwright.sync_api import expect

from test_connect_access import Habits
from test_connect_frontend import (MAC, MENU, VIEWS, _in_the_app, _iso, ask, chat_row, frame, open_app, open_models, provider, shot, side,
                                   suffix, turn)
from test_ios_navigation import command, native_menu
from test_phase4_frontend import _json, phase4_server  # noqa: F401


@pytest.fixture(autouse=True)
def screenshots(monkeypatch):
    if folder := os.environ.get("BALANCE_SCREENSHOTS"):
        monkeypatch.setenv("AGENT_SCREENSHOTS", folder)


class Balanced(Habits):
    def __init__(self, on=False):
        super().__init__()
        self.devices[0]["balance"] = 1
        self.task, self.cancelled = None, False
        self.on, self.left, self.changes = on, [], []

    def list(self, key):
        return {**super().list(key), "balance": self.status()}

    def status(self):
        return {"on": self.on, "plans": [plan for plan in self.access if plan not in self.left] if self.on else [],
                "left_out": self.left}

    def reach(self, route):
        if self.task and route.request.url.endswith("/tasks"):
            body = json.dumps({"all": True, "tasks": [self.task]})
            return route.fulfill(content_type="text/event-stream", body=f"event: tasks\ndata: {body}\n\n")
        if self.task and route.request.url.endswith(f"/agent/chats/{self.task['id']}/later"):
            assert route.request.method == "DELETE"
            self.cancelled = True
            return _json(route, {"status": "success"})
        if route.request.url.endswith("/balance"):
            body = route.request.post_data_json
            if body["on"]:
                assert not self.check("POST /balance", body)
            else:
                assert "proof" not in body
            self.on = body["on"]
            self.left = []
            self.changes.append((self.on, body["lang"]))
            return _json(route, {"balance": self.status()})
        return super().reach(route)


def ready(page):
    page.wait_for_function("id => App.connectAccess.of(id)?.balance", arg=MAC)


@VIEWS
def test_choose_and_send(browser, phase4_server, view):
    computer = Balanced()
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        ready(page)
        open_models(page)
        menu = page.locator(MENU)
        auto = side(page, "Automatisch")
        expect(menu.get_by_role("tab").first).to_have_accessible_name("Automatisch")
        auto.click()
        expect(menu).to_contain_text("Claude")
        expect(menu).to_contain_text("ChatGPT")
        assert not computer.changes
        page.mouse.move(2, 2)
        shot(page, f"auswahl-{suffix(view)}")
        menu.get_by_role("button", name="Einschalten und nutzen").click()
        model = page.locator("#agentModelDropdown")
        expect(model).to_have_value(f"plan:auto#{MAC}")
        assert computer.changes == [(True, "de")]
        question = "Was passt am besten für eine Reise nach Wien?"
        ask(page, question)
        request = page.evaluate("window.__asked[0]")
        assert request["url"] == f"/connect/d/{MAC}/agent"
        body = request["body"]
        assert body["model_id"] == "plan:auto" and "models" not in body
        chat = body["chat_id"]
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        answer = "Mit dem Nachtzug kommst du morgens direkt in Wien an."
        reason = "Claude ist bis 14 Uhr am Limit. Dein ChatGPT-Abo hat noch genug übrig."
        done = turn(13, question, answer, id="d" * 32, client_request_id=body["client_request_id"])
        done["agent_settings"]["balance"] = {"kind": "moved", "reason": reason, "asked": "plan:auto"}
        computer.turns[chat] = [done]
        frame(page, "final", response=answer, turn=done, chat_id=chat, turn_id=done["id"],
              bookmark_meta=next(row for row in computer.chats if row["id"] == chat))
        page.evaluate("() => window.__end()")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Nachtzug")
        expect(page.locator("#agentAnswerError")).to_have_text(reason)
        expect(model).to_have_value(f"plan:auto#{MAC}")
        expect(page.locator("#agentAnswerActivity")).to_contain_text(done["agent_settings"]["label"])
        page.mouse.move(2, 2)
        shot(page, f"wechsel-{suffix(view)}")
        page.locator("#connectPanelButton").click()
        expect(page.locator("#connectPanel")).to_contain_text(reason)
        shot(page, f"grund-{suffix(view)}")
        assert not errors
    finally:
        context.close()


@VIEWS
def test_switch_off_falls_back_and_new_account_needs_a_choice(browser, phase4_server, view):
    computer = Balanced(on=True)
    computer.left = ["chatgpt"]
    computer.devices[0]["providers"]["claude"] = provider("claude", "limited", used=(1, 0.6))
    phone = view[0] < 700
    context, page = open_app(browser, phase4_server, computer, view, handheld=phone)
    try:
        ready(page)
        open_models(page)
        side(page, "Automatisch").click()
        expect(page.locator(MENU)).to_contain_text("ChatGPT dazunehmen")
        page.locator(MENU).get_by_role("button", name="Automatisch wählen").click()
        expect(page.locator("#agentModelDropdown")).to_have_value(f"plan:auto#{MAC}")
        assert not computer.changes
        if phone:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        if phone:
            page.locator('[data-settings-open-page="ownPlansSettings"]').click()
        switch = page.locator("#ownPlansSettings").get_by_role("switch", name="Abos von selbst ausgleichen")
        expect(switch).to_be_checked()
        switch.evaluate("node => node.scrollIntoView({block: 'center'})")
        shot(page, f"verbindungen-{suffix(view)}")
        include = page.locator("#ownPlansSettings").get_by_role("button", name="ChatGPT dazunehmen")
        include.click()
        expect(page.locator("#appConfirmBody")).to_contain_text("ChatGPT (OpenAI)")
        assert not computer.changes
        page.locator(".confirm-accept").click()
        expect(include).to_have_count(0)
        expect(switch).to_be_checked()
        switch.click()
        expect(switch).not_to_be_checked()
        expect(page.locator("#agentModelDropdown")).not_to_have_value(f"plan:auto#{MAC}")
        assert page.evaluate("App.agentChat.pick().device_id") == MAC
        assert computer.changes == [(True, "de"), (False, "de")]
    finally:
        context.close()


def test_one_empty_plan_still_offers_the_switch(browser, phase4_server):
    computer = Balanced()
    computer.devices[0]["providers"]["claude"] = provider("claude", "limited", used=(1, 0.6))
    context, page = open_app(browser, phase4_server, computer)
    try:
        ready(page)
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        switch = page.locator("#ownPlansSettings").get_by_role("switch", name="Abos von selbst ausgleichen")
        expect(switch).to_be_visible()
        expect(switch).not_to_be_checked()
    finally:
        context.close()


@VIEWS
def test_two_empty_plans_accept_the_message_and_wait(browser, phase4_server, view):
    computer = Balanced(on=True)
    computer.devices[0]["providers"] = {plan: provider(plan, "limited", used=(1, 1)) for plan in computer.access}
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    try:
        ready(page)
        open_models(page)
        side(page, "Automatisch").click()
        page.locator(MENU).get_by_role("button", name="Automatisch wählen").click()
        expect(page.locator("#agentModelDropdown")).to_have_value(f"plan:auto#{MAC}")
        question = "Plane eine Reise nach Wien für das Wochenende."
        ask(page, question)
        body = page.evaluate("window.__asked[0].body")
        assert body["model_id"] == "plan:auto"
        chat = body["chat_id"]
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        later = computer.devices[0]["providers"]["chatgpt"]["usage"][1]["resets_at"]
        failure = {"code": "limit_reached", "later": later, "balance": "waits"}
        ended = turn(13, question, "", id="d" * 32, client_request_id=body["client_request_id"], failure=failure)
        ended["agent_settings"]["balance"] = {"kind": "waits", "asked": "plan:auto", "until": later}
        computer.turns[chat] = [ended]
        frame(page, "error", **failure, recoverable=True, recovery_state="saved", saved_answer={
            "chat_id": chat, "turn_id": ended["id"], "turn": ended, "response": "", "temporary": False,
            "bookmark_meta": next(row for row in computer.chats if row["id"] == chat)})
        page.evaluate("() => window.__end()")
        expect(page.locator("#agentAnswerError")).to_contain_text("Alle Abos sind am Limit. Am ")
        expect(page.locator("#agentAnswerErrorActions [data-action=not-later]")).to_be_visible()
        expect(page.locator("#agentPlanCard")).to_be_hidden()
        expect(page.locator("#agentModelDropdown")).to_have_value(f"plan:auto#{MAC}")
        page.mouse.move(2, 2)
        shot(page, f"warten-{suffix(view)}")
    finally:
        context.close()


def test_automatic_message_waits_for_the_sleeping_computer(browser, phase4_server):
    computer = Balanced(on=True)
    chat = chat_row(12, "Reise nach Wien", provider="chatgpt")
    done = turn(13, "Reise nach Wien", "Mit dem Nachtzug")
    done["agent_settings"]["balance"] = {"kind": "started", "asked": "plan:auto"}
    computer.chats, computer.turns = [chat], {chat["id"]: [done]}
    context, page = open_app(browser, phase4_server, computer)
    try:
        ready(page)
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat['id']}")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Nachtzug")
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({force: true})")
        expect(page.locator("#agentModelDropdown")).to_have_value(f"plan:auto#{MAC}")
        page.locator("#questionInput").fill("Wann fährt er ab?")
        page.locator("#sendButton").click()
        expect(page.locator(".agent-queue-item.is-outbox")).to_contain_text("Wartet auf deinen Computer")
        assert not page.evaluate("window.__asked")
    finally:
        context.close()


def test_iphone_menu_uses_web_choice(browser, phase4_server):
    computer = Balanced(on=True)
    context, page = _in_the_app(browser, phase4_server, computer)
    try:
        ready(page)
        page.wait_for_function("() => snapshots.at(-1).menus")
        key, rows = native_menu(page, "model")
        choice = rows[0]["children"][0]
        assert choice["title"] == "Automatisch"
        assert command(page, "choice", key=key, index=choice["run"])
        expect(page.locator("#agentModelDropdown")).to_have_value(f"plan:auto#{MAC}")
        assert not computer.changes
    finally:
        context.close()


@pytest.mark.parametrize("kind", ["moves", "waits", "started", "stays", "refilled", "moved"])
def test_open_saved_chat(browser, phase4_server, kind):
    computer = Balanced(on=True)
    chat = chat_row(12, "Reise nach Wien", provider="chatgpt")
    reason = "Das <b>Reisebudget</b> reicht für die gewünschte Verbindung."
    pending = kind in ("moves", "waits")
    failure = None
    if pending:
        failure = {"code": "limit_reached", "later": _iso(minutes=20), "balance": kind}
        computer.task = {**failure, "id": chat["id"], "provider": "chatgpt", "state": "failed"}
    done = turn(13, "Reise nach Wien", "Mit dem Nachtzug", failure=failure)
    done["agent_settings"]["balance"] = {"kind": "started" if pending else kind, "reason": reason, "asked": "plan:auto"}
    if kind == "moved":
        # A specific model was picked before the limit, so there is no asked: plan:auto.
        del done["agent_settings"]["balance"]["asked"]
    if kind == "refilled":
        done["agent_settings"]["balance"].update(reason="", provider="chatgpt", by="kept", passed={"other": "unknown"})
    computer.chats, computer.turns = [chat], {chat["id"]: [done]}
    context, page = open_app(browser, phase4_server, computer)
    try:
        ready(page)
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat['id']}")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Nachtzug")
        expected = done["agent_settings"]["model_id"] if kind == "moved" else "plan:auto"
        expect(page.locator("#agentModelDropdown")).to_have_value(f"{expected}#{MAC}")
        line = page.locator("#agentAnswerError")
        if pending:
            expect(line).to_contain_text("mit einem anderen Abo" if kind == "moves" else "Alle Abos sind am Limit")
            expect(line).to_have_attribute("role", "status")
            actions = page.locator("#agentAnswerErrorActions")
            expect(actions.get_by_role("button")).to_have_count(1)
            shot(page, kind)
            with page.expect_response(lambda response: response.url.endswith("/later") and response.request.method == "DELETE"):
                actions.locator('[data-action="not-later"]').click()
            assert computer.cancelled
        elif kind == "moved":
            expect(line).to_have_text(reason)
            expect(line.locator("b")).to_have_count(0)
        elif kind == "refilled":
            expect(line).to_contain_text("ChatGPT ist wieder frei")
        else:
            expect(line).to_be_hidden()
            page.locator("#connectPanelButton").click()
            panel = page.locator("#connectPanel")
            expect(panel).to_contain_text(reason)
            expect(panel.locator("b")).to_have_count(0)
    finally:
        context.close()


def test_changed_account_keeps_the_message(browser, phase4_server):
    computer = Balanced(on=True)
    context, page = open_app(browser, phase4_server, computer)
    try:
        ready(page)
        open_models(page)
        side(page, "Automatisch").click()
        page.locator(MENU).get_by_role("button", name="Automatisch wählen").click()
        page.evaluate("() => { window.__refuse = { status: 409, code: 'account_changed', error: 'x' }; }")
        field = page.locator("#questionInput")
        field.fill("Bitte prüfe die Reiseroute.")
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerError")).to_contain_text("Das Konto für diesen Chat ist nicht verfügbar")
        expect(field).to_have_value("Bitte prüfe die Reiseroute.")
        expect(page.locator('#agentAnswerErrorActions [data-action="choose-model"]')).to_be_visible()
        assert len(page.evaluate("window.__asked")) == 1
    finally:
        context.close()
