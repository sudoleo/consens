"""The page of a project and its project chat: the built page, the app with its
Firestore emulator and the program (docs/connect.md, "Koordinierender Chat").
Only the words of the two plans (tests/connect/scripted.mjs) are written down
here.
"""
import json
import re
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
STARTED = "Ich habe vier Chats gestartet. Ich melde mich, sobald etwas fertig ist."
SUMMARY = "Die Versandkosten stehen jetzt im Warenkorb, ab 50 € ist der Versand frei."
DONE = "Damit sind alle vier Aufgaben fertig. Die Versandkosten warten noch auf deine Übernahme."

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
            ["start_chat", {"title": "Versandkosten im Warenkorb", "task": COST, "model": "plan:claude:claude-opus-5.6"}],
            ["start_chat", {"title": "Newsletter-Anmeldung reparieren", "task": NEWS}],
            ["start_chat", {"title": "Datenschutzseite prüfen", "task": PRIVACY}],
            ["start_chat", {"title": "Produktfotos verkleinern", "task": PHOTOS}]]},
        {"ask": COST, "answer": "Die Versandkosten stehen im Warenkorb. Ab 50 € ist der Versand frei.", "files": {"warenkorb.html": "<h1>Warenkorb</h1>\n<p>Versand: 4,90 €</p>\n"}},
        {"ask": NEWS, "answer": "Die Anmeldung zum Newsletter geht wieder.", "steps": [{"command": "npm ci", "output": "ok\n", "takes": 2500}, {"command": "npm test -- newsletter", "prints": "12 von 40 Tests…\n", "output": "✓ 40 Tests\n"}]},
        {"ask": PRIVACY, "answer": "Die Datenschutzseite ist auf dem neuesten Stand.", "asks": {"question": "Auf der Seite steht noch Google Analytics. Nutzt ihr das noch?", "options": ["Ja, stehen lassen", "Nein, entfernen"]}},
        {"ask": PHOTOS, "answer": "Die Fotos auf der Startseite sind jetzt 70 % kleiner."},
        # What the project chat says to each result that comes back to it.
        {"ask": "Ab 50 € ist der Versand frei.", "answer": SUMMARY},
        {"ask": "Die Datenschutzseite ist auf dem neuesten Stand.", "answer": "Auch die Datenschutzseite ist fertig: Google Analytics steht dort nicht mehr."},
        {"ask": "Die Anmeldung zum Newsletter geht wieder.", "answer": DONE},
        {"ask": "sind jetzt 70 % kleiner.", "answer": "Auch die Produktfotos sind verkleinert."},
        {"ask": "👎", "answer": "Was stört dich daran?"},
        # An order of one task, whose result brings about another one.
        {"ask": ROAST, "answer": "Ich lasse den Text schreiben.", "uses": [["start_chat", {"title": "Text zur neuen Röstung", "task": "Beschreibe die neue Röstung."}]]},
        {"ask": "Beschreibe die neue Röstung.", "answer": "### Neue Röstung\n\nSie schmeckt nach **Kakao** und Nuss."},
        {"ask": "schmeckt nach **Kakao** und Nuss", "answer": "Der Text steht, jemand liest ihn noch gegen.", "uses": [["start_chat", {"title": "Text gegenlesen", "task": READ}]]},
        {"ask": READ, "answer": "Zwei Kommas fehlten.", "steps": [{"command": "npm test -- text", "prints": "1 von 2…\n", "output": "ok\n"}]},
        {"ask": "Zwei Kommas fehlten.", "answer": "Der Text ist fertig."},
    ]}), encoding="utf-8")
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all") as (base, log):
        computer = Computer(base, script, CONSENS_TEST_FOLDER=str(shop))
        computer.shop = shop / "warenkorb.html"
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
    # Wider, a project opens in its chat (test_project_runs_frontend.py) and not on its page.
    if page.viewport_size["width"] >= 1200:
        page.set_viewport_size({"width": 1180, "height": page.viewport_size["height"]})
    if page.locator("#projectPageBack").is_visible():
        page.locator("#projectPageBack").click()
    else:
        drawer(page)
        page.locator("#sidebarProjects").click()
    expect(page.locator("#projectsPage")).to_be_visible()
    page.wait_for_function("() => !document.body.classList.contains('is-paging')")
    return page.locator("#projectsPage .project-tile")


def begin_project(page, words):
    """A new project that works in the shop's folder, begun with these words."""
    to_projects(page)
    page.locator("#projectsPageNew").click()
    expect(page.locator("#projectPageNewTitle")).to_be_visible()
    # The folder choice stands on the page and, with whole-computer access, in the plus menu as well.
    page.wait_for_function("() => !document.body.classList.contains('is-paging')")
    page.locator("#attachTrigger").click()
    option = page.locator("#attachPlaceOption")
    expect(option).to_contain_text("Ganzer Computer")
    expect(page.locator("#composerAccess")).to_contain_text("Ganzer Computer")
    option.click()
    page.locator("#connectPlaceMenu").get_by_text("roesterei-shop", exact=True).click()
    expect(page.locator("#composerAccess")).to_have_text("roesterei-shop")
    page.locator("#questionInput").fill(words)


def handed_out(page):
    """The order was given to four chats. What the first of them brings can have begun the next answer already, so this one may stand further up."""
    expect(page.locator("#agentAnswerBody, .thread-history-answer-body").filter(has_text="Ich habe vier Chats gestartet").first).to_be_attached(timeout=20_000)
    page.wait_for_function("() => !App.runRegistry.isExecuting(App.runRegistry.visible()?.runId)")


# The page of a project from top to bottom: what is asked, what is at work, and the results with the chat each is from.
READ = """() => { const words = (at, part) => { const one = at.querySelector(part); return one && one.checkVisibility() ? one.textContent.trim() : ''; };
  const all = selector => [...document.querySelectorAll('#projectPage ' + selector)].filter(one => one.checkVisibility() && !one.classList.contains('is-leaving'));
  return [...all('.project-ask').map(one => '? ' + (words(one, '.project-ask-words') || words(one, '.agent-hold-title'))),
    ...all('#projectPageWorking > .project-entry, #projectPageWaiting > .project-entry').map(one => '~ ' + words(one, '.project-from-name')),
    ...all('.project-results > .project-entry').map(one => words(one, '.project-from-name') + ': ' + words(one, '.project-entry-words'))]; }"""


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


def waiting(page):
    """The chats at which the page on view says that changes wait for the person's click."""
    return [name.removeprefix("Änderungen warten: ") for name in page.locator(".task-changes:visible").evaluate_all("all => all.map(one => one.getAttribute('aria-label'))")]


def shut_panel(page):
    """Each Escape goes back one level of it, and then closes it where it lies over the chat."""
    until(lambda: page.evaluate("() => { const over = [...document.querySelectorAll('.agent-sidebar-scrim')].some(one => one.checkVisibility() && getComputedStyle(one).pointerEvents !== 'none'); return !over; }") or page.keyboard.press("Escape"))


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
    # A folder in which somebody works is no project yet. Looking changes nothing: new chats begin as they did.
    expect(to_projects(page)).to_have_count(0)
    assert kept(page) == before
    page.go_back()
    expect(page.locator("#projectsPage")).to_be_hidden()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Warenkorb und den Produktseiten")
    assert page.url.endswith(address)

    # The first message of a project that works in a folder begins its project chat.
    begin_project(page, WISH)
    snap(page, f"projekt-1-anfang-{tag}")
    page.locator("#sendButton").click()
    expect(page.locator("#projectPage")).to_be_hidden()
    handed_out(page)
    # What came of the message is one line under the answer to it, which opens to the tasks.
    comes(lambda: under(page)[:1], ["Arbeitet an einer Sache"])
    at_work = ["Arbeitet an einer Sache", "Versandkosten im Warenkorb: Fertig", "Newsletter-Anmeldung reparieren: Arbeitet", "Datenschutzseite prüfen: Braucht dich", "Produktfotos verkleinern: Fertig"]
    # It stands open by itself, because what one of them changed waits for a click. The line that says it is done says so, too.
    comes(lambda: under(page), at_work)
    cost_chat = "Versandkosten im Warenkorb"
    until(lambda: len(letters(page)) == 2)
    comes(lambda: waiting(page), [cost_chat, cost_chat])
    for rows in ([at_work[0]], at_work):
        page.locator(".order-tasks .tasks-count").click()
        comes(lambda: under(page), rows)
    # A result is one line. In a bubble stands what the person wrote.
    until(lambda: len(letters(page)) == 2)
    assert all("ist fertig" in line for line in letters(page))
    assert page.locator(".thread-ask-bubble:visible").all_inner_texts() == [WISH]
    # What a task made in its own copy stays there: nobody has allowed direct changes of this project.
    assert "Versand" not in computer.shop.read_text(encoding="utf-8")
    until(lambda: len([turn for turn in computer.turns() if turn.get("status") == "pending"]) == 2)
    page.wait_for_timeout(600)
    snap(page, f"projekt-2-verteilt-{tag}")
    stood = places(page)

    # Back leads to the project. It says what is asked, what is at work and what has happened, each with its chat.
    page.go_back()
    expect(page.locator("#projectPage")).to_be_visible()
    asked, works = "? Auf der Seite steht noch Google Analytics. Nutzt ihr das noch?", "~ Newsletter-Anmeldung reparieren"
    cost, photos = "Versandkosten im Warenkorb: Die Versandkosten stehen im Warenkorb. Ab 50 € ist der Versand frei.", "Produktfotos verkleinern: Die Fotos auf der Startseite sind jetzt 70 % kleiner."
    comes(lambda: reads(page)[:2], [asked, works])
    assert {cost, photos} <= {*reads(page)} and not [line for line in reads(page) if LOOKED in line]
    snap(page, f"projekt-3-uebersicht-{tag}")
    tile = to_projects(page).first
    expect(tile).to_have_accessible_name(re.compile("Braucht dich$"))
    assert waiting(page) == [cost_chat]
    snap(page, f"projekt-3-kachel-{tag}")
    tile.click()

    # The question is answered right there, and what comes of it stands there as well.
    card = page.locator("#projectPageAsks .agent-hold-card")
    expect(card).to_be_visible()
    card.get_by_role("button", name="Nein, entfernen").click()
    expect(page.locator("#projectPageAsks > *")).to_have_count(0)
    privacy = "Datenschutzseite prüfen: Die Datenschutzseite ist auf dem neuesten Stand."
    until(lambda: reads(page)[0] == works and privacy in reads(page))
    computer.let("step")
    # All of them are over, and the project chat says how it went.
    done = f"Projektchat: {DONE}"
    comes(lambda: reads(page)[0], done)
    assert len(reads(page)) == 5
    until(lambda: not [turn for turn in computer.turns() if turn.get("status") == "pending"])
    expect(page.locator("#projectPageStanding")).to_have_text("Alles fertig, Änderungen warten")
    assert waiting(page) == [cost_chat]
    snap(page, f"projekt-4-fertig-{tag}")
    tile = to_projects(page).first
    expect(tile).to_have_accessible_name(re.compile("Änderungen warten$"))
    page.wait_for_timeout(600)
    snap(page, f"projekt-4-kachel-{tag}")
    tile.click()

    page.locator(".project-results .project-entry-open").first.click()
    expect(page.locator("#projectPage")).to_be_hidden()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Damit sind alle vier Aufgaben fertig")
    # The line is still open from before.
    all_done = ["4 Dinge fertig, Änderungen warten", "Versandkosten im Warenkorb: Fertig", "Newsletter-Anmeldung reparieren: Fertig", "Datenschutzseite prüfen: Fertig", "Produktfotos verkleinern: Fertig"]
    comes(lambda: under(page), all_done)
    page.wait_for_timeout(500)
    assert len(letters(page)) == 4 and all("ist fertig" in line for line in letters(page))
    # Nothing moved, but that the question in the row of the third is one line now that it is answered.
    now = places(page)
    assert now[:3] == stood[:3]
    closed = stood[3][0] - now[3][0]
    assert closed > 0 and [[top + closed, left] for top, left in now[3:-1]] == stood[3:-1]
    snap(page, f"projekt-5-projektchat-{tag}")
    page.locator(".order-tasks .tasks-count").click()
    comes(lambda: under(page), all_done[:1])
    until(lambda: not letters(page))
    page.wait_for_timeout(500)
    snap(page, f"projekt-5-zusammengeklappt-{tag}")
    page.go_back()
    comes(lambda: reads(page)[0], done)
    # A result that is done with leaves the page, and the project chat has no check: the project would go with it.
    settles = page.locator(".project-results .project-entry-settle")
    count = settles.count()
    assert count == len(reads(page)) - 1
    page.locator(".project-results .project-entry", has_text="Produktfotos verkleinern").hover()
    page.locator(".project-results .project-entry", has_text="Produktfotos verkleinern").locator(".project-entry-settle").click()
    expect(settles).to_have_count(count - 1)
    until(lambda: not [line for line in reads(page) if line.startswith("Produktfotos")])
    # A reaction to the newest is a message in the chat it is from.
    page.locator(".project-results .project-entry").first.hover()
    pill = page.locator(".project-results .project-entry-react")
    expect(pill).to_have_count(1)
    pill.hover() if view[0] > 1000 else pill.tap()
    expect(page.locator(".agent-reactions")).to_be_visible()
    page.wait_for_timeout(400)
    page.locator('.agent-reactions [data-emoji="👎"]').click()
    expect(page.locator("#projectPage")).to_be_hidden()
    ended(page, "Was stört dich daran?")
    snap(page, f"projekt-6-reagiert-{tag}")
    page.go_back()
    # The same in English, as the page begins anew with it.
    for lang, standing, one in [("en", "All done, changes waiting", "Changes waiting"), ("de", "Alles fertig, Änderungen warten", "Änderungen warten")]:
        page.context.add_cookies([{"name": "consens_lang", "value": lang, "url": base}])
        page.reload()
        expect(page.locator("#projectPageStanding")).to_have_text(standing, timeout=20_000)
        expect(page.locator(".project-results .task-changes")).to_have_text([one])
        page.wait_for_timeout(600)
        if lang == "en":
            snap(page, f"projekt-7-englisch-{tag}")
    # One click leads from "done" to what is not in the project yet, a second one brings it there.
    page.locator(".project-results .project-entry", has_text=cost_chat).locator(".task-changes").click()
    expect(page.locator("#projectPage")).to_be_hidden()
    take = page.locator("#connectPanel").get_by_role("button", name="Ins Projekt übernehmen")
    expect(take).to_be_visible(timeout=20_000)
    page.wait_for_timeout(600)
    snap(page, f"projekt-7-uebernehmen-{tag}")
    # Without the panel the chat of the task says so itself, also after a reload, and leads there.
    shut_panel(page)
    page.reload()
    comes(lambda: waiting(page), [cost_chat], 30)
    page.wait_for_timeout(600)
    snap(page, f"projekt-7-aufgabenchat-{tag}")
    page.locator("#agentAnswerBody ~ .task-changes").click()
    expect(take).to_be_visible(timeout=20_000)
    shop = lambda: computer.shop.read_text(encoding="utf-8") if computer.shop.exists() else ""  # exchanged this moment
    assert "Versand" not in shop()
    take.click()
    until(lambda: "Versand: 4,90 €" in shop())
    # After that nothing says so any more, wherever it was done.
    shut_panel(page)
    comes(lambda: waiting(page), [])
    tile = to_projects(page).first
    comes(lambda: waiting(page), [])
    expect(tile).not_to_have_accessible_name(re.compile("Änderungen warten"))
    tile.click()
    expect(page.locator("#projectPageStanding")).to_have_text(re.compile("^Alles fertig seit"))
    assert waiting(page) == []
    snap(page, f"projekt-8-uebernommen-{tag}")
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK], ids=suffix)
def test_a_new_project_stands_in_its_form_from_the_first_moment(browser, served, view):
    """On a slow connection too: its chat with the project's own panel, and in it whoever is at work."""
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    page.set_viewport_size({"width": 1440, "height": 900})
    page.evaluate("""() => { const real = window.fetch; window.fetch = async (...args) => {
      await new Promise(done => setTimeout(done, /projects|bookmarks/.test(String(args[0]?.url || args[0])) ? 2500 : 500)); return real(...args); }; }""")
    page.locator("#sidebarProjects").click()
    page.locator("#projectsPageNew").click()
    expect(page.locator("#projectPageNewTitle")).to_be_visible()
    page.wait_for_function("() => !document.body.classList.contains('is-paging')")
    # No folder: with the whole computer it looks for the right one itself.
    page.locator("#questionInput").fill(WISH)
    page.locator("#sendButton").click()
    expect(page.locator("#connectPanel")).to_be_visible(timeout=3_000)
    expect(page.locator("#chatProjectBack")).to_have_text("Projekte", timeout=1_000)
    page.locator("#chatProjectBack").click()
    page.locator("#projectsPage .project-tile").first.click()
    # From here on neither the empty page of a project nor another form comes in between.
    page.evaluate("""() => { window.__other = 0; const seen = id => document.getElementById(id)?.checkVisibility();
      const look = () => { if (seen('projectPage') || !seen('connectPanel')) window.__other += 1; requestAnimationFrame(look); }; setTimeout(look, 600); }""")
    expect(page.locator("#projectRuns .tasks-row", has_text="Newsletter-Anmeldung reparieren")).to_be_visible(timeout=20_000)
    expect(page.locator("#connectPanel [data-close]:visible")).to_have_count(0)
    # The way back to all projects stands there while the first answer is still written.
    expect(page.locator("#chatProjectBack")).to_have_text("Projekte")
    handed_out(page)
    # Who works is seen at it: what it did before stands below what it does now.
    expect(page.locator('#projectRuns [data-group="running"] .project-runs-steps')).to_be_visible(timeout=20_000)
    page.wait_for_timeout(1500)
    snap(page, f"leiste-1-agenten-{tag}")
    assert page.evaluate("window.__other") == 0
    page.locator("#projectRuns .tasks-row", has_text="Newsletter-Anmeldung reparieren").locator(".tasks-open").click()
    expect(page.locator("#chatProjectBack")).to_be_visible()
    expect(page.locator("#connectPanel")).to_be_visible()
    page.wait_for_timeout(1200)
    expect(page.locator('#projectRuns [data-group="running"] .project-runs-steps')).to_be_visible()
    snap(page, f"leiste-2-ein-agent-{tag}")
    # What belongs to the open chat alone is one level down.
    page.locator(".connect-panel-more button").click()
    expect(page.locator("#connectPanel .connect-panel-own")).to_be_visible()
    snap(page, f"leiste-3-dieser-chat-{tag}")
    page.keyboard.press("Escape")
    expect(page.locator("#projectRuns")).to_be_visible()
    expect(page.locator("#connectPanel .connect-panel-own")).to_be_hidden()
    computer.let("step")
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#projectRuns .tasks-row")).to_have_count(4, timeout=30_000)
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_project_stops_as_a_whole_and_can_be_begun_twice_in_one_folder(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    begin_project(page, WISH)
    page.locator("#sendButton").click()
    handed_out(page)
    page.go_back()
    expect(page.locator("#projectPage")).to_be_visible()
    comes(lambda: [line for line in reads(page) if line[0] in "?~"], ["? Auf der Seite steht noch Google Analytics. Nutzt ihr das noch?", "~ Newsletter-Anmeldung reparieren"])
    page.locator("#projectPageMenu").click()
    expect(menu(page).locator(".bookmark-menu-item")).to_have_text(["In Seitenleiste anheften", "Neuer Chat", "Umbenennen", "Anweisungen", "Alles stoppen", "Einrichtungsbefehle", "Projekt löschen"])
    snap(page, f"neues-2-menue-{tag}")
    menu(page).locator('[data-action="stop"]').click()
    comes(lambda: [line for line in reads(page) if line[0] in "?~"], [])
    until(lambda: not [turn for turn in computer.turns() if turn.get("status") == "pending"])
    snap(page, f"neues-3-gestoppt-{tag}")
    # What the project chat said when it handed them out is no result: the project does not count as done, also after a reload.
    page.reload(wait_until="domcontentloaded")
    expect(page.locator(".project-results .project-entry").first).to_be_visible(timeout=30_000)
    # How it stands would follow the name. The name itself changes once the wait for a title is over.
    tile = to_projects(page).first
    # One of them was done before, and its changes wait all the same.
    comes(lambda: tile.evaluate("tile => tile.getAttribute('aria-label').replace(tile.querySelector('.project-tile-name').textContent, '')"), ", Änderungen warten")
    # The folder is only the place: another project can be begun in it.
    begin_project(page, ROAST)
    page.locator("#sendButton").click()
    ended(page, "jemand liest ihn noch gegen")
    expect(to_projects(page)).to_have_count(2)
    assert page.failures == []
    page.context.close()


def test_a_new_project_without_a_folder_is_ones_own_and_is_called_by_its_chat(browser, served):
    base, computer = served
    page = begin(browser, base, PHONE, None)
    to_projects(page)
    page.locator("#projectsPageNew").click()
    page.locator("#questionInput").fill(LOOKED)
    page.locator("#sendButton").click()
    ended(page, "Warenkorb und den Produktseiten")
    page.go_back()
    # Its chat gets no title here, so its words stand there once the wait for one is over.
    expect(page.locator("#projectPageTitle")).to_have_text(LOOKED, timeout=25_000)
    comes(lambda: reads(page), ["Projektchat: Der Shop besteht aus dem Warenkorb und den Produktseiten."])
    # Its address leads back to it, and there it gets the name the person wants.
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#projectPageTitle")).to_have_text(LOOKED, timeout=30_000)
    expect(page.locator("#questionInput")).to_be_visible(timeout=30_000)
    page.locator("#projectPageMenu").click()
    expect(menu(page).locator(".bookmark-menu-item")).to_have_text(["In Seitenleiste anheften", "Neuer Chat", "Umbenennen", "Anweisungen", "Projekt löschen"])
    menu(page).locator('[data-action="rename"]').click()
    page.locator(".project-head > input").fill("Rösterei am Markt")
    page.keyboard.press("Enter")
    expect(page.locator("#projectPageTitle")).to_have_text("Rösterei am Markt")
    expect(to_projects(page).first.locator(".project-tile-name")).to_have_text("Rösterei am Markt")
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_what_a_result_brings_about_stands_with_the_order_it_came_of(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    ask(page, LOOKED)
    ended(page, "Warenkorb und den Produktseiten")
    begin_project(page, ROAST)
    page.locator("#sendButton").click()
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
    handed_out(page)
    until(lambda: page.locator(".order-tasks").count() == 2)
    assert under(page) == ["2 Dinge fertig"]
    assert page.failures == []
    page.context.close()
