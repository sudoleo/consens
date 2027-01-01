"""What an answer leaves to the person (static/js/open-questions.js), all the way: the built page, the app with its
Firestore emulator and the program with its tasks. Only the words of the plan (tests/connect/scripted.mjs) are written
down here.
"""
import json
import re

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, Computer, empty_account, open_page, snap
from test_connect_frontend import DARK, PHONE, suffix
from test_connect_git_real import begin, ended
from test_connect_real import serving, until
from test_project_page_real import begin_project, comes, letters, to_projects

from tests.e2e_worker import port

PORT = port(8070)
WISH = "Mach den Schutz vor Datenverlust fertig und prüfe die Anzeigen."
SAID = "Der Schutz ist fertig und geprüft. Auf Windows geht er heute Abend live, zwei Aufgaben laufen weiter."
MAC = "Soll der Schutz auch für Mac und Linux live gehen?"
TEST = "Darf der Linux-Test repariert werden, der manchmal zufällig fehlschlägt?"
ELSE = "Welche Version ist gerade live?"
DOT, PIN = "#sidebarProjects .sidebar-tasks-sign", "#sidebarPins .sidebar-tasks-sign"


@pytest.fixture()
def served(tmp_path):
    empty_account()
    script, shop = tmp_path / "script", tmp_path / "Projekte" / "roesterei-shop"
    script.mkdir()
    shop.mkdir(parents=True)
    (script / "script.json").write_text(json.dumps({"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
        {"ask": WISH, "answer": SAID, "uses": [
            ["start_chat", {"title": "Anzeigen prüfen", "task": "Prüfe die Anzeigen."}],
            ["start_chat", {"title": "Anleitung schreiben", "task": "Schreibe die Anleitung."}],
            ["leave_questions", {"questions": [{"question": MAC, "options": ["Nein", "Ja"], "recommended": "Ja"},
                                               {"question": TEST, "options": ["Ja", "Nein, später"]}]}]]},
        {"ask": "Prüfe die Anzeigen.", "answer": "Die Anzeigen stimmen.", "steps": [{"command": "npm test", "prints": "läuft\n", "output": "ok\n"}]},
        {"ask": "Schreibe die Anleitung.", "answer": "Die Anleitung steht.", "steps": [{"command": "sleep 600", "output": "", "takes": 600000}]},
        {"ask": "Die Anzeigen stimmen.", "answer": "Die Anzeigen sind geprüft. Die Anleitung läuft noch."},
        {"ask": ELSE, "answer": "Der Stand ist Version 2.4."},
        {"ask": "→ Nur für Mac", "answer": "Gut, dann heute Abend nur Mac."},
    ]}), encoding="utf-8")
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all") as (base, log):
        computer = Computer(base, script, CONSENS_TEST_FOLDER=str(shop))
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


def asked(page):
    return page.locator(".open-questions .open-question-words").all_inner_texts()


def waits(page, at=PIN):
    """The white dot of the project's own row, or of the entry Projects."""
    return page.locator(at).count() == 1 and page.locator(at).evaluate("sign => sign.classList.contains('is-waiting')")


@pytest.mark.parametrize("view", [DARK, PHONE], ids=suffix)
def test_the_dot_stays_until_the_questions_are_answered(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    begin_project(page, WISH)
    page.locator("#sendButton").click()
    ended(page, "Auf Windows geht er heute Abend live")
    comes(lambda: asked(page), [MAC, TEST])
    # They stand there once: not in the text of the answer as well.
    expect(page.locator("#agentAnswerBody")).not_to_contain_text(MAC)
    first = page.locator(".open-question").first
    assert first.locator(".open-question-answer").all_inner_texts() == ["Ja\nempfohlen", "Nein", "Andere Antwort…"]
    # Its tasks are at work, and still it is the person's turn.
    assert len([turn for turn in computer.turns() if turn.get("status") == "pending"]) == 2
    until(lambda: waits(page, DOT))
    page.wait_for_timeout(400)
    snap(page, f"offene-fragen-1-{tag}")

    # Read, but not answered. The same on another device.
    tile = to_projects(page).first
    expect(tile).to_have_accessible_name(re.compile("Braucht dich$"))
    comes(lambda: [line.get_attribute("data-is") for line in tile.locator(".project-tile-line").all()], ["needs", "works", "works"])
    # Pinned, its own row says it, and the entry speaks for the others.
    page.locator("#projectsPageBody .project-options").first.click()
    page.locator(".bookmark-menu-item", has_text="In Seitenleiste anheften").click()
    until(lambda: waits(page) and not waits(page, DOT))
    snap(page, f"offene-fragen-2-kachel-{tag}")
    other = open_page(browser, base, DARK)
    until(lambda: waits(other))
    page.go_back()
    expect(page.locator("#agentAnswerBody")).to_contain_text("heute Abend live")

    # What a task reports comes as an answer of its own, and the questions stand under that one.
    computer.let("step")
    ended(page, "Die Anzeigen sind geprüft")
    comes(lambda: asked(page), [MAC, TEST])
    assert page.evaluate("() => document.querySelector('.open-questions').compareDocumentPosition(document.getElementById('agentAnswerBody')) & Node.DOCUMENT_POSITION_PRECEDING")
    assert waits(page) and len(letters(page)) == 1

    page.reload()
    ended(page, "Die Anzeigen sind geprüft")
    comes(lambda: asked(page), [MAC, TEST])
    until(lambda: waits(page))
    until(lambda: page.get_by_text(MAC).count() == 1)

    # Words about something else answer nothing: the questions stay, and go on under the next answer.
    page.locator("#questionInput").fill(ELSE)
    page.locator("#sendButton").click()
    ended(page, "Der Stand ist Version 2.4")
    comes(lambda: asked(page), [MAC, TEST])
    until(lambda: waits(page))
    assert waits(other)

    # One after the other, and both in one message. Words of one's own are always an answer.
    first = page.locator(".open-question").first
    first.get_by_role("button", name="Andere Antwort…").click()
    expect(first.get_by_role("textbox")).to_be_focused()
    first.get_by_role("textbox").fill("Nur für Mac")
    send = page.locator(".open-questions-send")
    expect(send).to_have_text("1 von 2 senden")
    page.locator(".open-question").nth(1).get_by_role("button", name="Nein, später").click()
    expect(send).to_have_text("Senden")
    snap(page, f"offene-fragen-3-gewaehlt-{tag}")
    send.click()
    expect(page.locator(".open-questions")).to_have_count(0)
    ended(page, "dann heute Abend nur Mac")
    said = f"{MAC}\n→ Nur für Mac\n\n{TEST}\n→ Nein, später"
    expect(page.locator("#threadAskText")).to_have_attribute("data-question", said)
    assert [line for line in page.locator("#threadAskText").inner_text().splitlines() if line] == [line for line in said.splitlines() if line]
    assert [turn["question"] for turn in computer.turns()].count(said) == 1
    until(lambda: not waits(page))
    until(lambda: not waits(other))
    page.wait_for_timeout(400)
    snap(page, f"offene-fragen-4-beantwortet-{tag}")
