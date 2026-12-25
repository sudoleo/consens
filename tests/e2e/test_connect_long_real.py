"""A long chat of an own plan and what the provider does beside its answer: the
built page, the app with its Firestore emulator and the program with its own
line to the server (connect/shorten.mjs, providers/retries.mjs). Only the plan
itself is written down here (tests/connect/scripted.mjs).
"""
import json
import os

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, PORT, Computer, ask, empty_account, open_page, snap
from test_connect_frontend import DESKTOP, MENU, PHONE_DARK, open_models, suffix
from test_connect_memory_real import choose_plan
from test_connect_real import serving, until

LONG = "Fass die drei Angebote für die Heizung zusammen."
QUIET = "Welches Angebot hat die längste Garantie?"
OTHER = "Und welches ist im Winter am sparsamsten?"
CUT = "Schreib mir alle Unterschiede als lange Liste."
SCRIPT = {"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
    {"ask": LONG, "full": 142000,
     "answer": "Alle drei ersetzen die Gasheizung durch eine Wärmepumpe. Zwei enthalten den Einbau, eines nur das Gerät. Der größte Unterschied liegt in der Wartung: Nur das zweite Angebot schließt sie für fünf Jahre ein."},
    {"ask": QUIET, "silent": True, "full": 12000, "answer": "Das zweite Angebot: zehn Jahre auf den Kompressor und fünf Jahre auf alle anderen Teile."},
    {"ask": OTHER, "full": 15000, "rerouted": {"from": "claude-opus-5-6", "to": "claude-opus-5-5", "why": "unavailable"},
     "answer": "Das erste. Es hat bei minus sieben Grad die höchste Leistungszahl und braucht deshalb am wenigsten Strom."},
    {"ask": CUT, "fails": "cut_short", "answer": "1. Gerät: Das erste Angebot nennt eine Wärmepumpe mit 8 kW, die beiden anderen eine mit 10 kW."}]}
MORE = [(1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light"), (320, 568, "light")] if os.environ.get("AGENT_SCREENSHOTS") else []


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


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK, *MORE], ids=lambda view: f"{suffix(view)}-{view[0]}")
def test_a_long_chat_is_summarized_and_every_silence_has_words(browser, served, view):
    base, computer = served
    tag = f"{view[0]}-{'dunkel' if view[2] == 'dark' else 'hell'}"
    page = open_page(browser, base, view)
    choose_plan(page, "claude:claude-opus-5.6")
    body, menu = page.locator("#agentAnswerBody"), page.locator(MENU)
    answered = "() => !document.querySelector('#agentAnswer .agent-activity[data-running=true]')"

    ask(page, LONG)
    expect(body).to_contain_text("fünf Jahre ein.", timeout=20000)
    page.wait_for_function(answered)
    if view[0] < 700:
        page.locator("#questionInput").click()
    open_models(page)
    row = menu.locator('[data-picker-level="context"]')
    expect(row).to_contain_text("71 %")
    snap(page, f"1-menue-{tag}")
    row.click()
    snap(page, f"2-fuellstand-{tag}")
    menu.get_by_role("button", name="Chat zusammenfassen").click()
    expect(menu.get_by_role("status")).to_contain_text("Fasst Älteres zusammen", timeout=10000)
    snap(page, f"3-laeuft-{tag}")
    computer.let("shorten")
    expect(menu).to_contain_text("füllt 4 %", timeout=15000)
    expect(menu.get_by_role("button", name="Chat zusammenfassen")).to_have_count(0)
    snap(page, f"4-fertig-{tag}")
    assert computer.turns()[0]["agent_context"]["shortened"] is True
    page.keyboard.press("Escape")
    page.mouse.click(200, 90 if view[0] < 700 else 700)

    ask(page, QUIET)
    line = page.locator("#agentAnswer .agent-progress .agent-current-status")
    expect(line).to_contain_text("Claude antwortet gerade nicht. Neuer Versuch", timeout=15000)
    snap(page, f"5-stille-{tag}")
    computer.let("answers")
    expect(body).to_contain_text("alle anderen Teile.", timeout=20000)
    page.wait_for_function(answered)

    ask(page, OTHER)
    expect(body).to_contain_text("am wenigsten Strom.", timeout=20000)
    head = page.locator("#agentAnswer .agent-activity-after").first
    expect(head).to_contain_text("Claude Opus 5.5", timeout=10000)
    snap(page, f"6-anderes-modell-{tag}")

    ask(page, CUT)
    expect(page.get_by_role("button", name="Weitermachen").first).to_be_visible(timeout=20000)
    expect(body).to_contain_text("eine mit 10 kW.")
    snap(page, f"7-zu-lang-{tag}")
    until(lambda: len(computer.turns()) == 4 and computer.turns()[3]["status"] == "failed")
    assert page.failures == []
    page.context.close()
