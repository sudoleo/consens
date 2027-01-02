"""What the tasks of a project chat bring into it: their pictures, their
questions and, once all of them are done, one line (docs/connect.md,
"Koordinierender Chat"). The built page, the app with its Firestore emulator and
the program; only the words of the plans are written down here.
"""
import json
import re

import pytest
from playwright.sync_api import expect
from shop_pictures import taken
from test_connect_checks_real import CLAUDE, GPT, Computer, ask, empty_account, snap
from test_connect_frontend import DESKTOP, PHONE, PHONE_DARK, suffix
from test_connect_git_real import begin, ended
from test_connect_real import serving, until
from test_project_page_real import begin_project, comes, to_projects

from tests.e2e_worker import port

PORT = port(8062)
LOOKED = "Wie ist der Shop aufgebaut?"
WISH = "Mach den Warenkorb und die Startseite fertig und prüfe die Datenschutzseite."
CART, HOME, PRIVACY = "Zeige die Versandkosten schon im Warenkorb an.", "Bring die neuen Röstungen auf die Startseite.", "Prüfe die Datenschutzseite auf veraltete Angaben."
STARTED = "Ich habe drei Chats gestartet und melde mich, sobald etwas fertig ist."
REST = "Räum die alten Fotos weg und prüfe die Links im Fuß der Seite."
PHOTOS, LINKS = "Lösche die Fotos, die nirgends mehr gezeigt werden.", "Prüfe jeden Link im Fuß der Seite."
MORE = "Sag mir, wenn beides erledigt ist."
QUESTION = "Auf der Seite steht noch Google Analytics. Nutzt ihr das noch?"
DONE = "Warenkorb, Startseite und Datenschutzseite sind fertig. So sieht der Warenkorb jetzt aus:\n\n![Warenkorb mit Versandkosten](picture:?)"


@pytest.fixture()
def served(tmp_path, browser):
    empty_account()
    script, shop = tmp_path / "script", tmp_path / "Projekte" / "roesterei-shop"
    script.mkdir()
    shop.mkdir(parents=True)
    taken(browser, shop)
    (script / "script.json").write_text(json.dumps({"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
        {"ask": LOOKED, "answer": "Der Shop besteht aus dem Warenkorb und den Produktseiten."},
        {"ask": WISH, "answer": STARTED, "uses": [
            ["start_chat", {"title": "Versandkosten im Warenkorb", "task": CART}],
            ["start_chat", {"title": "Neue Röstungen auf der Startseite", "task": HOME, "own_copy": True}],
            ["start_chat", {"title": "Datenschutzseite prüfen", "task": PRIVACY, "own_copy": True, "model": "plan:claude:claude-opus-5.6"}]]},
        {"ask": CART, "answer": "Der Warenkorb zeigt jetzt die Versandkosten.", "silent": True,
         "uses": [["show_pictures", {"pictures": [{"path": "warenkorb.png", "title": "Mit Versandkosten"}, {"path": "warenkorb-frei.png", "title": "Ab 50 € ohne"}]}]]},
        {"ask": HOME, "answer": "Die Röstungen stehen auf der Startseite.", "steps": [{"command": "npm run build", "prints": "Seiten…\n", "output": "ok\n"}],
         "uses": [["show_pictures", {"pictures": [{"path": "roestungen.png"}, {"path": "startseite-handy.png", "title": "Am Handy"}, {"path": "startseite.png", "title": "Am Rechner"}]}]]},
        {"ask": PRIVACY, "answer": "Die Datenschutzseite ist auf dem neuesten Stand.", "asks": {"question": QUESTION, "options": ["Ja, stehen lassen", "Nein, entfernen"]}},
        {"ask": REST, "answer": "Zwei Chats sind an der Arbeit.", "uses": [["start_chat", {"title": "Alte Fotos löschen", "task": PHOTOS, "own_copy": False}], ["start_chat", {"title": "Links im Fuß prüfen", "task": LINKS, "own_copy": True}]]},
        {"ask": PHOTOS, "answer": "Zwölf Fotos sind gelöscht.", "asks": {"command": "rm -rf fotos/alt", "why": "Auf keiner Seite werden sie noch gezeigt."}},
        {"ask": LINKS, "answer": "Alle neun Links führen ans Ziel.", "asks": {"question": "Der Link zu Facebook geht nicht mehr. Soll er weg?", "options": ["Ja, weg damit", "Nein"]}},
        {"ask": MORE, "answer": "Mache ich."},
        {"ask": "Zwölf Fotos sind gelöscht.", "answer": "Die alten Fotos sind weg."},
        {"ask": "Alle neun Links führen ans Ziel.", "answer": "Im Fuß stimmen alle Links."},
        {"ask": "Der Warenkorb zeigt jetzt die Versandkosten.", "answer": DONE},
        {"ask": "Die Röstungen stehen auf der Startseite.", "answer": "Die Startseite ist fertig."},
        {"ask": "Die Datenschutzseite ist auf dem neuesten Stand.", "answer": "Google Analytics steht nicht mehr auf der Datenschutzseite."},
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


def rows(page):
    """Each task below the order: its sign, its name, what is written beside it and how many pictures it shows."""
    return page.locator(".order-tasks").first.evaluate("""node => [...node.querySelectorAll('.tasks-row')].map(row => [row.dataset.look, row.querySelector('.tasks-name').textContent,
      row.querySelector('.tasks-time:not(.is-silent)')?.textContent || '', [...row.querySelectorAll('.task-pictures img')].filter(img => img.naturalWidth > 0).length])""")


# A question where it takes its answer: in the row of the task.
HERE = ".order-ask-now:not([hidden], [inert]) .agent-hold-card"
CARDS = "#orderHold:not([hidden]) .agent-hold-card"
# Where on the screen something stands, frame by frame while the page goes on.
WATCH = """selector => { const at = document.querySelector(selector); window.__places = []; window.__watching = true;
  const look = () => { if (!window.__watching) return; if (at.isConnected) window.__places.push(at.getBoundingClientRect().top); requestAnimationFrame(look); }; look(); }"""


def inside(card):
    """Nothing in it reaches beyond its edge."""
    return card.evaluate("""node => { const { left, right } = node.getBoundingClientRect();
      return [...node.querySelectorAll('*')].every(one => { const box = one.getBoundingClientRect(); return !box.width || (box.left >= left - 0.5 && box.right <= right + 0.5); }); }""")


def watched(page):
    places = page.evaluate("() => { window.__watching = false; return window.__places; }")
    assert len(places) > 10
    return places


def leaps(page):
    """The largest step between two frames of what was watched, in pixels."""
    places = watched(page)
    return max(abs(now - before) for before, now in zip(places, places[1:]))


def listed(page):
    """The chats in the sidebar, and what each row says of how its chat stands."""
    return page.locator("#bookmarksContainer > .bookmark:visible").evaluate_all("all => all.map(row => [row.querySelector('p').textContent, row.querySelector('.chat-state').textContent, row.dataset.task || ''])")


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK, PHONE], ids=suffix)
def test_tasks_ask_and_show_in_the_project_chat_and_fold_once_done(browser, served, view):
    base, computer = served
    page, tag = begin(browser, base, view, None), suffix(view)
    ask(page, LOOKED)
    ended(page, "Warenkorb und den Produktseiten")
    begin_project(page, WISH)
    page.wait_for_timeout(600)
    page.evaluate(WATCH, ".input-section .chat-input-container")
    page.locator("#sendButton").click()
    ended(page, "sobald etwas fertig ist")
    # From the foot of the page the field goes to the foot of the chat, not by way of the start screen.
    places = watched(page)
    assert min(places) > places[0] - 1.5
    # One line until somebody wants to see them.
    line = page.locator(".order-tasks .tasks-count").first
    expect(line).to_have_text("Arbeitet an 2 Dingen")
    expect(line).to_have_attribute("aria-expanded", "false")
    line.click()
    # The pictures of one that is still at work, small below its line. The newest two, and how many more there are.
    comes(lambda: rows(page), [["works", "Versandkosten im Warenkorb", "", 2], ["works", "Neue Röstungen auf der Startseite", "", 0], ["needs", "Datenschutzseite prüfen", "Braucht dich", 0]])
    # What a task asks stands in its row, and nowhere else.
    card = page.locator(HERE)
    expect(card.locator(".agent-hold-title")).to_have_text(QUESTION)
    expect(page.locator(CARDS)).to_have_count(0)
    page.wait_for_timeout(600)
    assert inside(card)
    # Below its name, and at the same edge.
    asks = page.locator(".order-tasks .tasks-row", has=card)
    name, title, answer = (asks.locator(one).first.bounding_box() for one in (".tasks-name", ".agent-hold-title", ".agent-ask-choice"))
    assert abs(name["x"] - title["x"]) < 1 and abs(name["x"] - answer["x"]) < 1 and title["y"] >= name["y"] + name["height"]
    snap(page, f"aufgaben-1-frage-{tag}")
    # Folded, the question stands over the field, with the name of the task. The rows stay as high as they were.
    height = asks.bounding_box()["height"]
    line.click()
    over = page.locator(CARDS)
    expect(over.locator(".order-ask-task")).to_have_text("Datenschutzseite prüfen")
    expect(over.locator(".agent-hold-title")).to_have_text(QUESTION)
    page.wait_for_timeout(600)
    assert inside(over)
    snap(page, f"aufgaben-1-eingeklappt-{tag}")
    line.click()
    expect(card).to_be_visible()
    expect(over).to_have_count(0)
    page.wait_for_timeout(600)
    assert abs(asks.bounding_box()["height"] - height) < 1
    if view == DESKTOP:
        # Among all chats the entry Projects says it.
        comes(lambda: listed(page), [[LOOKED, "", ""]])
        expect(page.locator("#sidebarProjects")).to_have_accessible_name("Projekte, eins braucht dich")
        snap(page, f"aufgaben-1-liste-{tag}")
    page.evaluate(WATCH, ".order-tasks .tasks-row")
    computer.let("step")
    comes(lambda: rows(page)[1][3], 2)
    page.wait_for_timeout(500)
    # A line that grows by its pictures moves none above it.
    assert leaps(page) < 1.5
    assert page.locator(".task-pictures [data-row-more]").count() == 1
    boxes = page.locator(".task-pictures > figure").evaluate_all("all => all.map(one => { const { height, width, left } = one.getBoundingClientRect(); return [Math.round(height), Math.round(width), Math.round(left)]; })")
    assert len({height for height, _, _ in boxes}) == 1 and all(width > 60 for _, width, _ in boxes)
    names = page.locator(".order-tasks .tasks-name").evaluate_all("all => all.map(one => Math.round(one.getBoundingClientRect().left))")
    assert {*names} == {boxes[0][2]} == {boxes[2][2]}
    snap(page, f"aufgaben-2-bilder-{tag}")

    # All of a task's pictures in the viewer, from the one that was pressed.
    page.locator(".task-pictures [data-row-more] button").first.click()
    expect(page.locator("#attachmentViewerModal")).to_be_visible()
    until(lambda: page.locator("#attachmentViewerModal img").evaluate_all("all => all.some(img => img.naturalWidth > 0)"))
    snap(page, f"aufgaben-3-gross-{tag}")
    # The older ones as well, which have no tile below the row.
    shown = lambda: page.locator("#attachmentViewerModal img").evaluate_all("all => all.filter(img => img.checkVisibility() && img.naturalWidth > 0).map(img => img.src)")
    seen = {*shown()}
    for _ in range(2):
        page.keyboard.press("ArrowLeft")
        page.wait_for_timeout(400)
        seen |= {*shown()}
    # The viewer loads those beside the one it shows, too.
    until(lambda: seen.update(shown()) or len(seen) == 3)
    page.keyboard.press("Escape")
    expect(page.locator("#attachmentViewerModal")).to_be_hidden()

    # Answered here, it is answered: the task goes on, and nothing asks any more. What was said stays in the row.
    page.evaluate(WATCH, ".order-tasks .tasks-row")
    card.get_by_role("button", name="Nein, entfernen").click()
    expect(card).to_have_count(0)
    expect(page.locator(CARDS)).to_have_count(0)
    said = page.locator(".order-tasks .order-said-open")
    expect(said).to_have_text("Du: Nein, entfernen")
    expect(said).to_have_attribute("aria-expanded", "false")
    page.wait_for_timeout(500)
    snap(page, f"aufgaben-4-beantwortet-{tag}")
    said.press("Enter")
    expect(page.locator(".order-tasks .order-said-question")).to_have_text(QUESTION)
    page.wait_for_timeout(400)
    snap(page, f"aufgaben-4-aufgeklappt-{tag}")
    said.press("Enter")
    expect(page.locator(".order-tasks .order-said-question")).to_be_hidden()
    comes(lambda: [row[0] for row in rows(page)], ["works", "done", "done"])
    assert [turn["assistant_response"] for turn in computer.turns() if turn.get("status") == "completed" and "neuesten Stand" in turn["assistant_response"] and "Google" not in turn["assistant_response"]]
    ended(page, "Google Analytics steht nicht mehr")
    until(lambda: page.locator(".chat-letter:visible").count() == 2)
    # What came back stands below, and pushed nothing that was being read.
    assert leaps(page) < 1.5

    if view == DESKTOP:
        expect(page.locator("#sidebarProjects")).to_have_accessible_name("Projekte, eins arbeitet")
        page.locator("#bookmarkSearchTrigger").click()
        page.locator("#chatSearch").fill("Versandkosten")
        until(lambda: any(row[0] == "Versandkosten im Warenkorb" for row in listed(page)))
        page.locator("#chatSearch").fill("")
        page.keyboard.press("Escape")

    # The last one ends: what was said on the way is behind the line as well. Its answer shows a picture of the task.
    line.scroll_into_view_if_needed()
    line.click()
    expect(line).to_have_attribute("aria-expanded", "false")
    # The page of the project shows the last picture of what is done.
    to_projects(page).first.click()
    expect(page.locator("#projectPage")).to_be_visible()
    updates = page.locator(".project-results > .project-entry")
    pictures = lambda entry: entry.locator(".project-entry-pictures img").evaluate_all("all => all.map(img => img.naturalWidth > 0)")
    until(lambda: pictures(updates.filter(has_text="Neue Röstungen auf der Startseite")) == [True])
    page.wait_for_timeout(500)
    snap(page, f"projekt-fertig-1-{tag}")
    computer.let("answers")
    whole = updates.first
    expect(whole).to_contain_text("Warenkorb, Startseite und Datenschutzseite sind fertig")
    expect(whole.locator(".project-from-name")).to_have_text("Projektchat")
    page.wait_for_timeout(500)
    snap(page, f"projekt-fertig-2-{tag}")
    page.locator("#projectPageBack").click()
    tile = page.locator("#projectsPage .project-tile")
    expect(tile).to_have_accessible_name(re.compile("Fertig$"))
    page.wait_for_timeout(500)
    snap(page, f"projekt-fertig-3-{tag}")
    tile.click()
    page.wait_for_function("() => !document.body.classList.contains('is-paging')")
    whole.locator(".project-entry-open").click()
    ended(page, "So sieht der Warenkorb jetzt aus")
    fold = line
    expect(fold).to_have_text("3 Dinge fertig")
    expect(fold).to_have_attribute("aria-expanded", "false")
    until(lambda: page.locator(".thread-history-turn:visible").count() == 1)
    # Nor does a line above the last answer say that one of them is done.
    until(lambda: page.locator(".chat-letter:visible").count() == 0)
    until(lambda: page.locator("#agentAnswerBody img").evaluate_all("all => all.some(img => img.naturalWidth > 0)"))
    page.wait_for_timeout(500)
    snap(page, f"aufgaben-4-fertig-{tag}")
    if view == DESKTOP:
        comes(lambda: listed(page), [[LOOKED, "", ""]])
    fold.scroll_into_view_if_needed()
    fold.click()
    comes(lambda: [row[3] for row in rows(page)], [2, 2, 0])
    expect(page.locator(".order-tasks .order-said-open")).to_have_text("Du: Nein, entfernen")
    until(lambda: page.locator(".thread-history-turn:visible").count() == page.locator(".thread-history-turn").count() > 1)
    page.wait_for_timeout(500)
    snap(page, f"aufgaben-5-offen-{tag}")
    fold.click()
    until(lambda: page.locator(".thread-history-turn:visible").count() == 1)

    # The same after a reload.
    page.reload(wait_until="domcontentloaded")
    expect(line).to_have_text("3 Dinge fertig", timeout=30_000)
    until(lambda: page.locator(".thread-history-turn:visible").count() == 1)
    # What was answered as well: the computer keeps it.
    line.click()
    expect(page.locator(".order-tasks .order-said-open")).to_have_text("Du: Nein, entfernen")
    assert page.failures == []


def test_leave_for_a_task_is_given_in_the_project_chat(browser, served):
    base, computer = served
    page, tag = begin(browser, base, PHONE_DARK, None), suffix(PHONE_DARK)
    ask(page, LOOKED)
    ended(page, "Warenkorb und den Produktseiten")
    begin_project(page, REST)
    # Its tasks may do what the project chat may, and that one asks before each command. Only a
    # task the person lets change the project itself can ask: one in a copy stays locked in.
    page.evaluate("""async () => { const { id } = App.connect.devices()[0], [folder] = App.connectAccess.of(id).folders;
      await App.connectAccess.setAuto(false);
      await App.connect.ask(id, "POST", `/access/folders/${folder.id}/original`, { on: true, consent: 2 }, { sign: true }); }""")
    page.locator("#sendButton").click()
    ended(page, "Zwei Chats sind an der Arbeit.")
    card = page.locator(CARDS)
    # One after the other, the one that asked first in front, with all that its own chat shows of it.
    expect(card.locator(".order-ask-task")).to_have_text("Alte Fotos löschen")
    expect(card.locator(".agent-hold-title")).to_contain_text("diesen Befehl ausführen?")
    expect(card.locator("pre")).to_have_text("rm -rf fotos/alt")
    expect(card).to_contain_text("Auf keiner Seite werden sie noch gezeigt.")
    line = page.locator(".order-tasks .tasks-count")
    expect(line).to_have_text("2 Dinge brauchen dich")
    line.click()
    comes(lambda: [row[:3] for row in rows(page)], [["needs", "Alte Fotos löschen", "Braucht dich"], ["needs", "Links im Fuß prüfen", "Braucht dich"]])
    # Unfolded, each asks in its own row, and nothing covers them.
    here = page.locator(HERE)
    expect(here.first.locator("pre")).to_have_text("rm -rf fotos/alt")
    expect(card).to_have_count(0)
    page.wait_for_timeout(600)
    assert inside(here.first)
    expect(page.locator(".chat-scroll-latest")).to_be_hidden()
    snap(page, f"freigabe-1-{tag}")
    line.click()
    expect(card.locator("pre")).to_have_text("rm -rf fotos/alt")

    # The same question in the chat of the task, in another tab.
    task = page.evaluate("() => window.bookmarksData.find(one => one.title === 'Alte Fotos löschen').id")
    other = page.context.new_page()
    other.goto(f"{base}/app")
    other.wait_for_function("id => (window.bookmarksData || []).some(one => one.id === id)", arg=task)
    other.evaluate("id => { window.openBookmark(id); }", task)
    theirs = other.locator("#agentHold:not([hidden]) .agent-hold-card, .agent-hold-card:visible").first
    expect(theirs.locator("pre")).to_have_text("rm -rf fotos/alt")
    texts = [[*one.locator(".agent-hold-actions button").all_text_contents()] for one in (card, theirs)]
    assert len(texts[0]) == len(texts[1]) == 3

    # A message to the project chat goes out meanwhile. Nobody asks for a copy: what is at work there is its own.
    page.go_back()
    expect(page.locator("#projectPage")).to_be_visible()
    # Both ask on the page of the project as well, each under the name of its chat.
    asks = page.locator("#projectPageAsks .agent-hold-card")
    expect(asks).to_have_count(2)
    expect(page.locator("#projectPageAsks .project-from")).to_have_text(["Alte Fotos löschen", "Links im Fuß prüfen"])
    expect(asks.first.locator("pre")).to_have_text("rm -rf fotos/alt")
    expect(asks.last.locator(".project-ask-way")).to_have_text("Der Link zu Facebook geht nicht mehr. Soll er weg?")
    page.wait_for_timeout(500)
    assert inside(asks.first) and inside(asks.last)
    snap(page, f"freigabe-2-projekt-{tag}")
    ask(page, MORE)
    ended(page, "Mache ich.")
    page.go_back()

    # Allowed there it is allowed, and gone wherever it stood.
    asks.first.get_by_role("button", name="Einmal erlauben").click()
    expect(asks).to_have_count(1)
    expect(theirs).to_have_count(0)
    page.go_forward()
    expect(card.locator(".order-ask-task")).to_have_text("Links im Fuß prüfen")
    other.close()
    card.get_by_role("button", name="Ja, weg damit").click()
    expect(card).to_have_count(0)
    until(lambda: {turn["assistant_response"] for turn in computer.turns() if turn.get("status") == "completed"} >= {"Zwölf Fotos sind gelöscht.", "Alle neun Links führen ans Ziel."})
    assert page.failures == []
