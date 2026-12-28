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


def menu(page):
    """The open menu once it stands: a phone's sheet comes up from below."""
    page.wait_for_function("""() => [...document.querySelectorAll('.bookmark-menu:not(.is-leaving)')].some(menu => {
      const { top, bottom } = menu.getBoundingClientRect();
      return top > 0 && bottom <= innerHeight + 1 && !menu.getAnimations().some(one => one.playState === 'running');
    })""")
    return page.locator(".bookmark-menu:not(.is-leaving)")


def drawer(page):
    """The sidebar, which slides in on a phone: a menu opened on its way closes again."""
    if page.viewport_size["width"] < 1100:
        page.locator("#toggleSidebarButton").click()
        page.wait_for_function("() => { const bar = document.getElementById('appSidebar'); return bar.getBoundingClientRect().x === 0 && !bar.getAnimations().length; }")
        page.wait_for_timeout(150)


def to_project(page, name):
    """By the menu of the sidebar."""
    drawer(page)
    page.locator("#sidebarProjects").click()
    menu(page).locator('[role="menuitemradio"]', has_text=name).click()
    expect(page.locator("#projectPageTitle")).to_have_text(name)
    expect(page.locator("#projectPage")).to_be_visible()


def lines(page):
    """Name and word of each open chat, as they stand below one another."""
    return page.locator("#projectPageBody .tasks-row").evaluate_all(
        "rows => rows.map(row => `${row.querySelector('.tasks-name').textContent}: ${row.querySelector('.tasks-time').textContent}`)")


def stands(page, wanted):
    """The list reads like this, and nothing of the chat behind the page moves it or makes it taller."""
    until(lambda: lines(page) == wanted, 20)
    top, height, room = page.evaluate("() => [document.getElementById('projectPageTitle').getBoundingClientRect().top, document.documentElement.scrollHeight, innerHeight]")
    assert 0 < top < room / 3
    assert height <= max(room, 60 * len(wanted) + 400), height


def seen(page, count):
    """Folded into one line until it is asked for."""
    done = page.locator("#projectPageDone")
    expect(done).to_have_text(f"{count} fertig", timeout=20_000)


def shown_beside(page):
    """Of the list beside the page (or the drawer): whether it looks into the project."""
    return page.evaluate("() => Boolean(window.App.chatProjects.viewed())")


def kept(page):
    """What the next new chat begins with, as the account and this browser keep it."""
    return page.evaluate("() => [App.userSettings.get('agent_model'), App.userSettings.get('run_mode'), Object.entries(localStorage).filter(([key]) => /access/i.test(key))]")


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_the_project_chat_gives_tasks_to_chats_of_their_own(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    ask(page, LOOKED)
    ended(page, "Warenkorb und den Produktseiten")
    before, address = kept(page), page.evaluate("() => location.hash")
    assert address.startswith("#chat=")
    to_project(page, "roesterei-shop")
    seen(page, 1)
    assert lines(page) == []
    assert not shown_beside(page)
    # Without a project chat yet there is no way to one.
    expect(page.locator("#projectPageChat")).to_be_hidden()
    expect(page.locator("#questionInput")).to_have_attribute("placeholder", "Was soll passieren?")
    snap(page, f"projekt-1-anfang-{tag}")
    # Looking at it has changed nothing: a step back leads to the chat before, and new chats begin as they did.
    assert kept(page) == before
    page.go_back()
    expect(page.locator("#projectPage")).to_be_hidden()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Warenkorb und den Produktseiten")
    assert page.url.endswith(address)
    # The page at its own address, with the computers still to be heard.
    page.go_forward()
    page.reload(wait_until="domcontentloaded")
    seen(page, 1)
    expect(page.locator("#questionInput")).to_have_attribute("placeholder", "Was soll passieren?", timeout=30_000)

    # The field below the list is that of a new chat of the project, and the first message makes it the project chat.
    ask(page, WISH)
    expect(page.locator("#projectPage")).to_be_hidden()
    ended(page, "Ich habe drei Chats gestartet")
    assert shown_beside(page)
    snap(page, f"projekt-2-verteilt-{tag}")

    to_project(page, "roesterei-shop")
    stands(page, ["Datenschutzseite prüfen: Braucht dich", "Newsletter-Anmeldung reparieren: Arbeitet", "Produktfotos verkleinern: Wartet"])
    seen(page, 2)
    assert not shown_beside(page)
    # What came of the first task has woken the project chat by itself: the chat behind the page.
    expect(page.locator("#agentAnswerBody")).to_contain_text("Die Versandkosten stehen jetzt im Warenkorb", timeout=20_000)
    snap(page, f"projekt-3-uebersicht-{tag}")
    page.locator("#projectPageDone").click()
    expect(page.locator("#projectPageOver .tasks-name")).to_have_text(["Versandkosten im Warenkorb", LOOKED])

    # The question is answered in its own chat.
    page.locator("#projectPageBody .tasks-open").first.click()
    page.get_by_role("button", name="Nein, entfernen").click()
    ended(page, "auf dem neuesten Stand")
    assert shown_beside(page)
    computer.let("step")
    to_project(page, "roesterei-shop")
    seen(page, 5)
    stands(page, [])
    until(lambda: not [turn for turn in computer.turns() if turn.get("status") == "pending"])
    snap(page, f"projekt-4-fertig-{tag}")

    page.locator("#projectPageChat").click()
    expect(page.locator("#projectPage")).to_be_hidden()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Damit sind alle vier Aufgaben fertig")
    expect(page.locator(".chat-letter-link:visible").first).to_contain_text("ist fertig")
    snap(page, f"projekt-5-projektchat-{tag}")
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_project_of_ones_own_starts_from_nothing_and_stops_as_a_whole(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    drawer(page)
    page.locator("#sidebarProjects").click()
    menu(page).locator(".bookmark-menu-item").last.click()
    menu(page).locator("input").fill("Rösterei")
    page.keyboard.press("Enter")
    # Nothing is in it yet: its name and the field.
    expect(page.locator("#heroProjectName")).to_have_text("Rösterei")
    expect(page.locator("#heroProjectName")).to_be_visible()
    expect(page.locator("#questionInput")).to_be_visible()
    expect(page.locator("#projectPage")).to_be_hidden()
    snap(page, f"eigenes-1-leer-{tag}")

    ask(page, WISH)
    ended(page, "Ich habe drei Chats gestartet")
    to_project(page, "Rösterei")
    # consens hears from the computer where the new chats belong.
    stands(page, ["Datenschutzseite prüfen: Braucht dich", "Newsletter-Anmeldung reparieren: Arbeitet", "Produktfotos verkleinern: Wartet"])
    page.locator("#projectPageMenu").click()
    expect(menu(page).locator(".bookmark-menu-item")).to_have_text(["Neuer Chat", "Anweisungen", "Umbenennen", "Alle anhalten", "Projekt löschen"])
    snap(page, f"eigenes-2-menue-{tag}")
    menu(page).locator('[data-action="stop"]').click()
    stands(page, [])
    until(lambda: not [turn for turn in computer.turns() if turn.get("status") == "pending"])
    snap(page, f"eigenes-3-angehalten-{tag}")

    # The address leads back to it.
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#projectPageTitle")).to_have_text("Rösterei", timeout=30_000)
    expect(page.locator("#projectPageChat")).to_be_visible(timeout=30_000)
    expect(page.locator("#questionInput")).to_be_visible(timeout=30_000)
    page.locator("#projectPageMenu").click()
    menu(page).locator('[data-action="rename"]').click()
    page.locator(".project-head > input").fill("Rösterei am Markt")
    page.keyboard.press("Enter")
    expect(page.locator("#projectPageTitle")).to_have_text("Rösterei am Markt")
    assert page.failures == []
    page.context.close()
