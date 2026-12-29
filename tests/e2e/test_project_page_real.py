"""The page of a project and its project chat: the built page, the app with its
Firestore emulator and the program (docs/connect.md, "Koordinierender Chat").
Only the words of the two plans (tests/connect/scripted.mjs) are written down
here.
"""
import json
import time

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, Computer, ask, empty_account, snap
from test_connect_frontend import DARK, DESKTOP, PHONE, PHONE_DARK, suffix
from test_connect_git_real import begin, ended
from test_connect_real import serving, until

from tests.e2e_worker import port

PORT = port(8048)
LOOKED = "Wie ist der Shop aufgebaut?"
WISH = "Mach den Shop bereit für den Frühlingsverkauf: Versandkosten in den Warenkorb, Newsletter-Anmeldung reparieren, Datenschutzseite prüfen und Produktfotos verkleinern."
COST = "Zeige die Versandkosten schon im Warenkorb an."
PRIVACY = "Prüfe die Datenschutzseite auf veraltete Angaben."
NEWS = "Repariere die Anmeldung zum Newsletter."
PHOTOS = "Verkleinere die Produktfotos auf der Startseite."
STARTED = "Ich habe vier Chats gestartet. Die Versandkosten entstehen in einer eigenen Kopie, damit sich die Änderungen nicht in die Quere kommen. Ich melde mich, sobald etwas fertig ist."
SUMMARY = "Die Versandkosten stehen jetzt im Warenkorb, ab 50 € ist der Versand frei. Die Änderung liegt in einer eigenen Kopie und wartet darauf, dass du sie übernimmst."
DONE = "Damit sind alle vier Aufgaben fertig. Die Versandkosten liegen noch in einer eigenen Kopie: Übernimm sie dort, wenn sie dir so gefallen."

SHIPPING = "* Die Versandkosten stehen im Warenkorb | Ab 50 € ist der Versand frei."
ROAST = "Schreib einen Text über unsere neue Röstung."
READ = "Lies den Text zur neuen Röstung gegen."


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
        # An order of one task, whose result brings about another one.
        {"ask": ROAST, "answer": "Ich lasse den Text schreiben.", "uses": [["start_chat", {"title": "Text zur neuen Röstung", "task": "Beschreibe die neue Röstung."}]]},
        {"ask": "Beschreibe die neue Röstung.", "answer": "### Neue Röstung\n\nSie schmeckt nach **Kakao** und Nuss."},
        {"ask": "schmeckt nach **Kakao** und Nuss", "answer": "Der Text steht, jemand liest ihn noch gegen.", "uses": [["start_chat", {"title": "Text gegenlesen", "task": READ}]]},
        {"ask": READ, "answer": "Zwei Kommas fehlten.", "steps": [{"command": "npm test -- text", "prints": "1 von 2…\n", "output": "ok\n"}]},
        {"ask": "Zwei Kommas fehlten.", "answer": "Der Text ist fertig."},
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


def to_projects(page):
    """By the sidebar, or one step back where the page of a project is open."""
    if page.locator("#projectPageBack").is_visible():
        page.locator("#projectPageBack").click()
    else:
        drawer(page)
        page.locator("#sidebarProjects").click()
    expect(page.locator("#projectsPage")).to_be_visible()
    page.wait_for_function("() => !document.body.classList.contains('is-paging')")
    return page.locator("#projectsPage .project-tile")


def to_project(page, name):
    to_projects(page).filter(has_text=name).click()
    expect(page.locator("#projectPageTitle")).to_have_text(name)
    expect(page.locator("#projectPage")).to_be_visible()


# The page of a project from top to bottom: what is asked, what is done, the line of what is at work with its tasks,
# and the chats of before.
READ = """() => { const words = (at, part) => { const one = at.querySelector(part); return one && one.checkVisibility() ? one.textContent.trim() : ''; };
  const all = selector => [...document.querySelectorAll('#projectPage ' + selector)].filter(one => one.checkVisibility() && !one.classList.contains('is-leaving'));
  return [...all('.project-ask').map(one => '? ' + (words(one, '.project-ask-words') || words(one, '.agent-hold-title'))),
    ...all('.project-news').map(one => '* ' + [words(one, '.project-news-open > span'), words(one, '.project-news-line')].filter(Boolean).join(' | ')),
    ...all('.tasks-count').map(one => '~ ' + words(one, '.tasks-count-words')),
    ...all('#projectPageTasks .tasks-row').map(one => '  ' + words(one, '.tasks-name') + ': ' + one.querySelector('.tasks-time').textContent),
    ...all('.project-chat').map(one => words(one, '.project-chat-name') + ': ' + words(one, '.project-chat-day'))]; }"""


def reads(page):
    return page.evaluate(READ)


def comes(read, wanted, seconds=20):
    """What `read` returns is this before long; else the test says what it was."""
    end = time.monotonic() + seconds
    while (now := read()) != wanted and time.monotonic() < end:
        time.sleep(0.05)
    assert now == wanted


def under(page):
    """The line below the answer that gave the tasks and, once it is open, each task with its word."""
    return page.locator(".order-tasks").first.evaluate("""node => [node.querySelector('.tasks-count-words').textContent,
      ...[...node.querySelectorAll('.order-rows:not([hidden]) .tasks-row')].map(row => `${row.querySelector('.tasks-name').textContent}: ${row.querySelector('.tasks-time').textContent}`)]""")


def places(page):
    """Where on the page the tasks of the first order stand, and what comes after them."""
    return page.locator(".order-tasks").first.evaluate("""node => [...node.querySelectorAll('.tasks-name'), node.nextElementSibling, document.querySelector('#threadAsk')]
      .map(one => { const { top, left } = one.getBoundingClientRect(); return [Math.round(top + scrollY), Math.round(left)]; })""")


def letters(page):
    """The lines of what came back from the tasks, also of those too far up to be drawn."""
    return [line.strip() for line in page.locator(".chat-letter:visible > summary").all_text_contents()]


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
    comes(lambda: reads(page), [f"{LOOKED}: Heute"])
    expect(page.locator("#questionInput")).to_have_attribute("placeholder", "Was soll passieren?")
    expect(page.locator("#composerAccess")).to_have_count(0)
    snap(page, f"projekt-1-anfang-{tag}")
    # Looking at it has changed nothing: the way back leads to the chat before, and new chats begin as they did.
    assert kept(page) == before
    page.go_back()
    expect(page.locator("#projectsPage")).to_be_visible()
    page.go_back()
    expect(page.locator("#projectsPage")).to_be_hidden()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Warenkorb und den Produktseiten")
    assert page.url.endswith(address)
    # The page at its own address, with the computers still to be heard.
    page.go_forward()
    page.go_forward()
    page.reload(wait_until="domcontentloaded")
    comes(lambda: reads(page), [f"{LOOKED}: Heute"])
    expect(page.locator("#questionInput")).to_have_attribute("placeholder", "Was soll passieren?", timeout=30_000)

    # The field of the page is that of a new chat of the project, and the first message makes it the project chat.
    ask(page, WISH)
    expect(page.locator("#projectPage")).to_be_hidden()
    ended(page, "Ich habe vier Chats gestartet")
    # What came of the message is one line under the answer to it, which opens to the tasks.
    comes(lambda: under(page), ["Arbeitet an 2 Dingen"])
    ended(page, "Die Versandkosten stehen jetzt im Warenkorb")
    page.locator(".order-tasks .tasks-count").click()
    at_work = ["Arbeitet an 2 Dingen", "Versandkosten im Warenkorb: Fertig", "Newsletter-Anmeldung reparieren: Arbeitet", "Datenschutzseite prüfen: Braucht dich", "Produktfotos verkleinern: Wartet"]
    comes(lambda: under(page), at_work)
    # A result is one line. In a bubble stands what the person wrote.
    until(lambda: len(letters(page)) == 1)
    assert letters(page)[0].startswith("„Versandkosten im Warenkorb“ ist fertig · ")
    assert page.locator(".thread-ask-bubble:visible").all_inner_texts() == [WISH]
    page.wait_for_timeout(600)
    snap(page, f"projekt-2-verteilt-{tag}")
    stood = places(page)

    # Its tile says that it needs the person, and the page asks and shows what came of the first task.
    page.go_back()
    expect(page.locator("#projectPageTitle")).to_have_text("roesterei-shop")
    asked, cost = "? Auf der Seite steht noch Google Analytics. Nutzt ihr das noch?", SHIPPING
    comes(lambda: reads(page)[:3], [asked, cost, "~ Arbeitet an 2 Dingen"])
    snap(page, f"projekt-3-uebersicht-{tag}")
    page.locator("#projectPageWork .tasks-count").click()
    comes(lambda: reads(page)[3:5], ["  Newsletter-Anmeldung reparieren: Arbeitet", "  Produktfotos verkleinern: Wartet"])
    page.wait_for_timeout(400)
    snap(page, f"projekt-3-aufgeklappt-{tag}")
    tile = to_projects(page).nth(1)
    expect(tile).to_have_accessible_name("roesterei-shop Braucht dich")
    snap(page, f"projekt-3-kachel-{tag}")
    tile.click()

    # The question is answered right there, and what comes of it stands there as well.
    card = page.locator("#projectPageAsks .agent-hold-card")
    expect(card).to_be_visible()
    card.get_by_role("button", name="Nein, entfernen").click()
    expect(page.locator("#projectPageAsks > *")).to_have_count(0)
    comes(lambda: reads(page)[:3], ["* Die Datenschutzseite ist auf dem neuesten Stand", cost, "~ Arbeitet an 2 Dingen"])
    computer.let("step")
    # All of them are over: the project chat says how it went, once.
    done = "* Damit sind alle vier Aufgaben fertig | Die Versandkosten liegen noch in einer eigenen Kopie: Übernimm sie dort, wenn sie dir so gefallen."
    comes(lambda: reads(page), [done, f"{LOOKED}: Heute"])
    until(lambda: not [turn for turn in computer.turns() if turn.get("status") == "pending"])
    snap(page, f"projekt-4-fertig-{tag}")

    page.locator(".project-news-open").click()
    expect(page.locator("#projectPage")).to_be_hidden()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Damit sind alle vier Aufgaben fertig")
    # The line is still open from before.
    all_done = ["4 Dinge fertig", "Versandkosten im Warenkorb: Fertig", "Newsletter-Anmeldung reparieren: Fertig", "Datenschutzseite prüfen: Fertig", "Produktfotos verkleinern: Fertig"]
    comes(lambda: under(page), all_done)
    page.wait_for_timeout(500)
    assert len(letters(page)) == 4 and all("ist fertig" in line for line in letters(page))
    assert places(page)[:-1] == stood[:-1]
    snap(page, f"projekt-5-projektchat-{tag}")
    page.locator(".order-tasks .tasks-count").click()
    comes(lambda: under(page), all_done[:1])
    until(lambda: not letters(page))
    page.wait_for_timeout(500)
    snap(page, f"projekt-5-zusammengeklappt-{tag}")
    # Looked at, it is one of the chats of before.
    page.go_back()
    comes(lambda: [line[-7:] for line in reads(page)], [": Heute", ": Heute"])
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_new_project_in_a_folder_is_that_folder_and_stops_as_a_whole(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    to_projects(page).first.click()
    expect(page.locator("#projectPageNewTitle")).to_be_visible()
    # Where it works is chosen where every new chat has it, and not taken from the last one.
    folder = page.locator("#composerAccess")
    expect(folder).to_have_text("Ordner wählen")
    snap(page, f"neues-1-leer-{tag}")
    folder.click()
    page.locator("#connectPlaceMenu").get_by_text("roesterei-shop", exact=True).click()
    expect(folder).to_have_text("roesterei-shop")
    page.locator("#questionInput").fill(WISH)
    page.locator("#sendButton").click()
    ended(page, "Ich habe vier Chats gestartet")
    page.go_back()
    expect(page.locator("#projectPageTitle")).to_have_text("roesterei-shop")
    comes(lambda: [line for line in reads(page) if line[0] in "?~"], ["? Auf der Seite steht noch Google Analytics. Nutzt ihr das noch?", "~ Arbeitet an 2 Dingen"])
    page.locator("#projectPageMenu").click()
    expect(menu(page).locator(".bookmark-menu-item")).to_have_text(["Neuer Chat", "Alles stoppen", "Projekt ausblenden"])
    snap(page, f"neues-2-menue-{tag}")
    menu(page).locator('[data-action="stop"]').click()
    # What was done before that stands there. What the project chat said when it handed them out is no result.
    comes(lambda: [line for line in reads(page) if line[0] in "?~*"], [SHIPPING])
    until(lambda: not [turn for turn in computer.turns() if turn.get("status") == "pending"])
    snap(page, f"neues-3-gestoppt-{tag}")
    # Nor does the project itself count as done, also after a reload.
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#projectPageTitle")).to_have_text("roesterei-shop", timeout=30_000)
    comes(lambda: [line for line in reads(page) if line[0] in "?~*"], [SHIPPING])
    expect(to_projects(page).nth(1)).to_have_accessible_name("roesterei-shop Heute")
    assert page.failures == []
    page.context.close()


def test_a_new_project_without_a_folder_is_ones_own_and_is_called_by_its_chat(browser, served):
    base, computer = served
    page = begin(browser, base, PHONE, None)
    to_projects(page).first.click()
    page.locator("#questionInput").fill(LOOKED)
    page.locator("#sendButton").click()
    ended(page, "Warenkorb und den Produktseiten")
    page.go_back()
    expect(page.locator("#projectPageTitle")).to_have_text(LOOKED)
    comes(lambda: reads(page), [f"{LOOKED}: Heute"])
    # Its address leads back to it, and there it gets the name the person wants.
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#projectPageTitle")).to_have_text(LOOKED, timeout=30_000)
    expect(page.locator("#questionInput")).to_be_visible(timeout=30_000)
    page.locator("#projectPageMenu").click()
    expect(menu(page).locator(".bookmark-menu-item")).to_have_text(["Umbenennen", "Anweisungen", "Projekt löschen"])
    menu(page).locator('[data-action="rename"]').click()
    page.locator(".project-head > input").fill("Rösterei am Markt")
    page.keyboard.press("Enter")
    expect(page.locator("#projectPageTitle")).to_have_text("Rösterei am Markt")
    expect(to_projects(page).nth(1).locator(".project-tile-name")).to_have_text("Rösterei am Markt")
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_what_a_result_brings_about_stands_with_the_order_it_came_of(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    ask(page, LOOKED)
    ended(page, "Warenkorb und den Produktseiten")
    to_project(page, "roesterei-shop")
    expect(page.locator("#questionInput")).to_have_attribute("placeholder", "Was soll passieren?")
    ask(page, ROAST)
    ended(page, "jemand liest ihn noch gegen")
    comes(lambda: under(page), ["Arbeitet an einer Sache"])
    page.locator(".order-tasks .tasks-count").click()
    both = ["Arbeitet an einer Sache", "Text zur neuen Röstung: Fertig", "Text gegenlesen: Arbeitet"]
    comes(lambda: under(page), both)
    assert page.locator(".order-tasks").count() == 1
    # All of the result is behind its line, as it was written, with the way to its chat.
    result = page.locator(".chat-letter:visible").first
    result.locator("summary").click()
    expect(result.locator("h3")).to_have_text("Neue Röstung")
    expect(result.locator(".chat-letter-link")).to_have_text("„Text zur neuen Röstung“ öffnen")
    snap(page, f"auftrag-1-ergebnis-{tag}")
    # The same after a reload, and on a device that has never seen the chat.
    page.reload(wait_until="domcontentloaded")
    until(lambda: page.locator(".order-tasks").count() == 1, 30)
    comes(lambda: under(page), both[:1])
    computer.let("step")
    comes(lambda: under(page), ["2 Dinge fertig"])
    ended(page, "Der Text ist fertig")
    # A second order has its own tasks, and the first keeps its.
    ask(page, WISH)
    ended(page, "Ich habe vier Chats gestartet")
    until(lambda: page.locator(".order-tasks").count() == 2)
    assert under(page) == ["2 Dinge fertig"]
    assert page.failures == []
    page.context.close()
