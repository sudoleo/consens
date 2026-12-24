"""What the AI of a chat on the user's computer remembers, from the answer to
Undo on another device: the built page, the app with its Firestore emulator and
the program with its own line to the server (connect/memory.mjs). Only the
words of the plan are written down here (tests/connect/scripted.mjs).
"""
import json
import os

import httpx
import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, PORT, Computer, ask, empty_account, open_page, snap
from test_connect_frontend import DESKTOP, PHONE_DARK, suffix
from test_connect_real import UID, serving, until

PLAN = "Ich esse seit Januar kein Fleisch mehr. Was koche ich heute Abend?"
FACT = "Isst seit Januar kein Fleisch mehr"
MOVED = "Ich bin umgezogen und wohne jetzt in Bremen. Wo kaufe ich hier am besten ein?"
SCRIPT = {"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
    {"ask": PLAN, "remembers": [{"op": "add", "text": FACT}],
     "answer": "Heute passt ein Linsencurry: rote Linsen, Kokosmilch, Tomaten und Spinat, dazu Reis. Es steht nach 25 Minuten auf dem Tisch und schmeckt am nächsten Tag noch besser."},
    {"ask": MOVED, "remembers": [{"op": "add", "text": "Wohnt in Bremen"}], "answer": "Nichts davon darf erscheinen.",
     "without": "Auf dem Findorffmarkt gibt es dienstags, donnerstags und samstags frisches Gemüse aus der Region."}]}
# The sizes of the pictures for the eye; the test itself needs a computer and a phone.
MORE = [(1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light")] if os.environ.get("AGENT_SCREENSHOTS") else []


@pytest.fixture()
def served(tmp_path):
    empty_account()
    folder = tmp_path / "script"
    folder.mkdir()
    (folder / "script.json").write_text(json.dumps(SCRIPT), encoding="utf-8")
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all", CONSENS_TEST_SCRIPT=str(folder)) as (base, log):
        computer = Computer(base, folder)
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


class Account:
    def __init__(self, base):
        self.client = httpx.Client(base_url=base, headers={"Authorization": f"Bearer token-{UID}"})

    def lets_agent_remember(self, wanted):
        now = self.client.get("/api/my/memory").json()
        fields = {name: value for name, value in now["memory"].items() if name != "schema_version"}
        self.client.put("/api/my/memory", json={**fields, "enabled": True, "auto_memory": wanted, "expected_revision": now["revision"]}).raise_for_status()

    def texts(self):
        return [item["text"] for item in self.client.get("/api/my/memory").json()["items"]]

    def changes(self):
        return self.client.get("/api/my/memory/changes").json()["changes"]


def choose_plan(page, plan):
    page.evaluate("plan => App.agentChat.choosePlan(App.connect.entry(`plan:${plan}#${App.connect.devices()[0].id}`))", plan)


def open_chat(page):
    page.wait_for_function("() => window.App?.connect?.devices?.()[0]?.providers.claude?.state === 'ready'", timeout=30000)
    if not page.locator("#agentAnswerBody").inner_text().strip():
        if page.viewport_size["width"] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator(".sidebar .bookmark p:visible").first.click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("noch besser.", timeout=15000)


@pytest.mark.parametrize("view,plan", [(DESKTOP, "chatgpt:gpt-6.3-astra"), (PHONE_DARK, "claude:claude-opus-5.6"), *((view, "claude:claude-opus-5.6") for view in MORE)],
                         ids=lambda value: suffix(value) + f"-{value[0]}" if isinstance(value, tuple) else value.split(":")[0])
def test_a_memory_is_saved_under_the_answer_and_undone_on_another_device(browser, served, view, plan):
    base, computer = served
    account, tag = Account(base), f"{view[0]}-{'dunkel' if view[2] == 'dark' else 'hell'}"
    account.lets_agent_remember(True)
    page = open_page(browser, base, view)
    choose_plan(page, plan)
    note, body = page.locator("#agentAnswer .agent-memory-note"), page.locator("#agentAnswerBody")

    ask(page, PLAN)
    expect(note.locator("li")).to_have_text(f"Gemerkt: {FACT}", timeout=20000)
    expect(body).to_contain_text("noch besser.", timeout=20000)
    page.wait_for_function("() => !document.querySelector('#agentAnswer .agent-activity[data-running=true]')")
    page.wait_for_timeout(1500)
    expect(body).to_contain_text("Heute passt ein Linsencurry")
    expect(note).to_have_count(1)
    expect(note.locator("li")).to_have_text(f"Gemerkt: {FACT}")
    expect(note.locator(".agent-memory-title")).to_have_text("Gedächtnis aktualisiert")
    assert account.texts() == [FACT]
    [change] = account.changes()
    assert (change["source"], change["undoable"]) == ("agent", True)
    [turn] = computer.turns()
    assert [kept["change_id"] for kept in turn["agent_memory"]] == [change["id"]]
    assert FACT not in json.dumps({name: value for name, value in turn.items() if name not in ("question", "assistant_response")}, ensure_ascii=False)
    note.scroll_into_view_if_needed()
    snap(page, f"1-gemerkt-{tag}")

    page.reload(wait_until="domcontentloaded")
    open_chat(page)
    expect(note.locator("li")).to_have_text(f"Gemerkt: {FACT}", timeout=15000)
    # The other device: the same answer, the same change, and its Undo.
    other = open_page(browser, base, DESKTOP)
    open_chat(other)
    there = other.locator("#agentAnswer .agent-memory-note")
    expect(there.locator("li")).to_have_text(f"Gemerkt: {FACT}", timeout=15000)
    there.get_by_role("button", name="Rückgängig machen").click()
    expect(there.locator(".agent-memory-title")).to_have_text("Gedächtnisänderung rückgängig gemacht")
    assert account.texts() == [] and account.changes()[0]["undone"] is True

    page.reload(wait_until="domcontentloaded")
    open_chat(page)
    expect(note.locator(".agent-memory-title")).to_have_text("Gedächtnisänderung rückgängig gemacht", timeout=15000)
    expect(note.locator("li.is-undone")).to_contain_text(FACT)
    expect(note.get_by_role("button", name="Rückgängig machen")).to_have_count(0)
    note.scroll_into_view_if_needed()
    snap(page, f"2-rueckgaengig-{tag}")

    # Switched off: the next message of the same chat has no such tool.
    account.lets_agent_remember(False)
    ask(page, MOVED)
    expect(body).to_contain_text("Findorffmarkt", timeout=20000)
    expect(body).to_contain_text("aus der Region.", timeout=20000)
    until(lambda: len(computer.turns()) == 2 and computer.turns()[1]["status"] == "completed")
    assert account.texts() == [] and "agent_memory" not in computer.turns()[1]
    assert page.failures == [] and other.failures == []
    for one in (page, other):
        one.context.close()
