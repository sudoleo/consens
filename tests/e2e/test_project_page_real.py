"""The page of a project and its project chat: the built page, the app with its
Firestore emulator and the program (docs/connect.md, "Koordinierender Chat").
Only the words of the two plans (tests/connect/scripted.mjs) are written down
here.
"""
import json

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, Computer, ask, empty_account, snap
from test_connect_frontend import DARK, DESKTOP, PHONE, PHONE_DARK, suffix
from test_connect_git_real import begin, ended
from test_connect_real import serving, until

from tests.e2e_worker import port

PORT = port(8048)
LOOKED = "Wie ist der Shop aufgebaut?"
WISH = "Bitte bau die Versandkosten in den Warenkorb ein, prüf die Datenschutzseite und reparier die Newsletter-Anmeldung. Gib jede Aufgabe an einen eigenen Chat."
COST = "Zeige die Versandkosten schon im Warenkorb an."
PRIVACY = "Prüfe die Datenschutzseite auf veraltete Angaben."
NEWS = "Repariere die Anmeldung zum Newsletter."
PHOTOS = "Verkleinere die Produktfotos auf der Startseite."
STARTED = "Ich habe drei Chats gestartet. Die Versandkosten entstehen in einer eigenen Kopie, damit sich die Änderungen nicht in die Quere kommen. Ich melde mich, sobald etwas fertig ist."
SUMMARY = "Die Versandkosten stehen jetzt im Warenkorb, ab 50 € ist der Versand frei. Die Änderung liegt in einer eigenen Kopie und wartet darauf, dass du sie übernimmst."
DONE = "Damit sind alle vier Aufgaben fertig. Die Versandkosten liegen noch in einer eigenen Kopie: Übernimm sie dort, wenn sie dir so gefallen."


@pytest.fixture()
def served(tmp_path):
    empty_account()
    script, shop = tmp_path / "script", tmp_path / "Projekte" / "roesterei-shop"
    script.mkdir()
    shop.mkdir(parents=True)
    (shop / "warenkorb.html").write_text("<h1>Warenkorb</h1>\n", encoding="utf-8")
    (script / "script.json").write_text(json.dumps({"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
        {"ask": LOOKED, "answer": "Der Shop besteht aus dem Warenkorb und den Produktseiten."},
        {"ask": WISH, "answer": STARTED, "uses": [
            ["start_chat", {"title": "Versandkosten im Warenkorb", "task": COST, "own_copy": True, "model": "plan:claude:claude-opus-5.6"}],
            ["start_chat", {"title": "Newsletter-Anmeldung reparieren", "task": NEWS}],
            ["start_chat", {"title": "Datenschutzseite prüfen", "task": PRIVACY, "own_copy": True}],
            ["start_chat", {"title": "Produktfotos verkleinern", "task": PHOTOS}]]},
        {"ask": COST, "answer": "Die Versandkosten stehen im Warenkorb. Ab 50 € ist der Versand frei.", "files": {"warenkorb.html": "<h1>Warenkorb</h1>\n<p>Versand: 4,90 €</p>\n"}},
        {"ask": NEWS, "answer": "Die Anmeldung zum Newsletter geht wieder.", "steps": [{"command": "npm test -- newsletter", "prints": "12 von 40 Tests…\n", "output": "✓ 40 Tests\n"}]},
        {"ask": PRIVACY, "answer": "Die Datenschutzseite ist auf dem neuesten Stand.", "asks": {"question": "Auf der Seite steht noch Google Analytics. Nutzt ihr das noch?", "options": ["Ja, stehen lassen", "Nein, entfernen"]}},
        {"ask": PHOTOS, "answer": "Die Fotos auf der Startseite sind jetzt 70 % kleiner."},
        # What the project chat says to each result that comes back to it.
        {"ask": "Ab 50 € ist der Versand frei.", "answer": SUMMARY},
        {"ask": "Die Datenschutzseite ist auf dem neuesten Stand.", "answer": "Auch die Datenschutzseite ist fertig: Google Analytics steht dort nicht mehr."},
        {"ask": "Die Anmeldung zum Newsletter geht wieder.", "answer": "Die Anmeldung zum Newsletter geht wieder, alle 40 Tests laufen durch."},
        {"ask": "sind jetzt 70 % kleiner.", "answer": DONE},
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


def to_project(page, name):
    """By the menu of the sidebar, which is a drawer on a phone."""
    if not page.locator("#sidebarProjects").is_visible() or page.viewport_size["width"] < 1100:
        page.locator("#toggleSidebarButton").click()
    page.locator("#sidebarProjects").click()
    page.locator('.bookmark-menu [role="menuitemradio"]', has_text=name).click()
    expect(page.locator("#projectPageTitle")).to_have_text(name)
    expect(page.locator("#projectPage")).to_be_visible()


def group(page, key):
    return page.locator(f'#projectPage [data-group="{key}"] .tasks-row')


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_the_project_chat_gives_tasks_to_chats_of_their_own(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    ask(page, LOOKED)
    ended(page, "Warenkorb und den Produktseiten")
    to_project(page, "roesterei-shop")
    expect(group(page, "done")).to_have_count(1)
    expect(page.locator("#projectPageAsk")).to_contain_text("Was soll in roesterei-shop passieren?")
    snap(page, f"projekt-1-anfang-{tag}")

    # The field leads to a new chat of the project, and the first message makes it the project chat.
    page.locator("#projectPageAsk").click()
    expect(page.locator("#projectPage")).to_be_hidden()
    expect(page.locator("#heroProjectName")).to_have_text("Was soll in roesterei-shop passieren?")
    snap(page, f"projekt-2-aufgabe-{tag}")
    ask(page, WISH)
    ended(page, "Ich habe drei Chats gestartet")
    snap(page, f"projekt-3-verteilt-{tag}")

    to_project(page, "roesterei-shop")
    expect(group(page, "lead")).to_have_count(1)
    expect(group(page, "you")).to_contain_text("Datenschutzseite prüfen")
    expect(group(page, "you")).to_contain_text("Nutzt ihr das noch?")
    expect(group(page, "running")).to_contain_text("Newsletter-Anmeldung reparieren")
    expect(group(page, "queued")).to_contain_text("Produktfotos verkleinern")
    expect(group(page, "done").filter(has_text="Versandkosten im Warenkorb")).to_have_count(1)
    # What came of the first task has woken the project chat by itself.
    expect(group(page, "lead")).to_contain_text("Die Versandkosten stehen jetzt im Warenkorb", timeout=20_000)
    page.wait_for_timeout(400)
    snap(page, f"projekt-4-uebersicht-{tag}")

    # The question is answered in its own chat.
    group(page, "you").locator(".tasks-open").click()
    page.get_by_role("button", name="Nein, entfernen").click()
    ended(page, "auf dem neuesten Stand")
    computer.let("step")
    to_project(page, "roesterei-shop")
    expect(group(page, "running")).to_have_count(0, timeout=20_000)
    expect(group(page, "queued")).to_have_count(0)
    expect(group(page, "done")).to_have_count(5)
    until(lambda: not [turn for turn in computer.turns() if turn.get("status") == "pending"])
    snap(page, f"projekt-5-fertig-{tag}")

    page.locator("#projectPageAsk").click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Damit sind alle vier Aufgaben fertig")
    expect(page.locator(".chat-letter-link:visible").first).to_contain_text("ist fertig")
    snap(page, f"projekt-6-projektchat-{tag}")
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_project_of_ones_own_starts_from_nothing_and_stops_as_a_whole(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    if view[0] < 1100:
        page.locator("#toggleSidebarButton").click()
    page.locator("#sidebarProjects").click()
    page.locator(".bookmark-menu .bookmark-menu-item").last.click()
    page.locator(".bookmark-menu input").fill("Rösterei")
    page.keyboard.press("Enter")
    expect(page.locator("#projectPageTitle")).to_have_text("Rösterei")
    expect(page.locator("#projectPageNone")).to_be_visible()
    snap(page, f"eigenes-1-leer-{tag}")

    page.locator("#projectPageAsk").click()
    expect(page.locator("#heroProjectName")).to_have_text("Was soll in Rösterei passieren?")
    ask(page, WISH)
    ended(page, "Ich habe drei Chats gestartet")
    to_project(page, "Rösterei")
    # consens hears from the computer where the new chats belong.
    expect(group(page, "you")).to_contain_text("Datenschutzseite prüfen", timeout=20_000)
    expect(group(page, "running")).to_have_count(1)
    snap(page, f"eigenes-2-uebersicht-{tag}")
    page.get_by_role("button", name="Alle anhalten").click()
    expect(group(page, "running")).to_have_count(0, timeout=20_000)
    expect(group(page, "queued")).to_have_count(0)
    expect(group(page, "you")).to_have_count(0)
    until(lambda: not [turn for turn in computer.turns() if turn.get("status") == "pending"])
    snap(page, f"eigenes-3-angehalten-{tag}")

    # The address leads back to it.
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#projectPageTitle")).to_have_text("Rösterei", timeout=30_000)
    expect(group(page, "lead")).to_have_count(1, timeout=30_000)
    assert page.failures == []
    page.context.close()
