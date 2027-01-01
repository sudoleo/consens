"""The panel beside a chat on the user's computer in the built page
(docs/connect.md, "Die Leiste am Chat"): where the chat works, what it changed,
who works on it, and what every row leads to."""
import base64
import copy
from pathlib import Path
import re
from urllib.parse import urlsplit

from playwright.sync_api import expect
from test_connect_access import DIFF, FILES, WEBSITE, Station, changed
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, _iso, _json, ask, chat_row, device, frame, open_app, phase4_server, pick, suffix, shot, turn)
from test_connect_helpers_frontend import FOUR, ONE, THREE, TWO, Team, helper, opened, team, told
from test_touch_targets import assert_tappable
import pytest

PROJECT = {"id": WEBSITE, "name": "website", "access": "folder", "keyed": True}
VIEWS = pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
QUESTION = "Bau die Kontaktseite um."


class Desk(Team, Station):
    """A computer whose helpers can be read and whose chats work in folders of the user's."""

    def __init__(self, *, project=PROJECT, helped=(), **more):
        super().__init__({**device(), "access": 1}, **more)
        self.opened, self.branch, self.project = [], "feat/kontakt", project
        self.rows = [chat_row(1, "Kontaktseite umbauen", provider="claude", **({"project": project} if project else {})), chat_row(2, "Impressum prüfen", provider="claude")]
        self.chats = self.rows
        first = turn(1, QUESTION, "Die Kontaktseite hat jetzt ein Formular.", "claude", changes=changed())
        second = turn(2, "Und das Impressum?", "Das Impressum ist aktualisiert.", "claude", changes=changed([{**FILES[0], "path": "impressum.html", "added": 4, "removed": 0}]), position=2)
        for one in (first, second):
            if project:
                one["agent_settings"]["project"] = project
            else:
                one.pop("changes")
        if helped:
            second["agent_activity"] = [{"id": "h", "kind": "tool", "name": "delegate", "status": "succeeded", "helpers": list(helped)}]
        self.turns = {**self.turns, self.rows[0]["id"]: [first, second], self.rows[1]["id"]: [turn(3, "Zug oder Flug?", "Der Zug.", "claude")]}

    def reach(self, route):
        path = urlsplit(route.request.url).path
        if path.endswith("/folder"):
            self.calls.append(("GET", path))
            return _json(route, {"here": True, "branch": self.branch})
        if path.endswith("/folder/open"):
            line = "POST /" + path.split("/connect/d/", 1)[1].split("/", 1)[1]
            refused = self.check(line, route.request.post_data_json)
            self.opened.append(refused or line)
            return _json(route, {"status": "open"})
        if "/changes/" in path and "/turns/" in path:
            return _json(route, DIFF)
        return super().reach(route)


def begin(browser, server, view, desk, title="Kontaktseite", wait=True):
    context, page = open_app(browser, server, desk, view, handheld=view[0] < 700)
    page.wait_for_function("id => App.connectAccess.of(id)", arg=MAC)
    page.evaluate("id => App.connectAccess.refresh(id)", MAC)
    choose(page, title)
    if wait:
        expect(page.locator("#connectPanelButton")).to_be_visible()
    return context, page


def choose(page, title):
    if page.viewport_size["width"] < 700:
        page.locator("#toggleSidebarButton").click()
    page.locator(".sidebar .bookmark", has_text=title).click()
    page.wait_for_function("title => document.querySelector('.sidebar .bookmark.is-active')?.textContent.includes(title)", arg=title)


def open_panel(page):
    page.locator("#connectPanelButton").click()
    panel = page.locator("#connectPanel")
    expect(panel).to_be_visible()
    page.wait_for_timeout(450)
    return panel


def level(panel):
    """The level on show; it has stopped moving."""
    panel.page.wait_for_function("() => document.querySelector('#connectPanel').getAnimations({subtree: true}).filter(one => one.effect.getTiming().iterations !== Infinity).every(one => one.playState !== 'running')")
    return panel.locator(".connect-panel-level:not([inert])")


def calls_for_help(page, helpers):
    ask(page, "Teil dir das auf.")
    body = page.evaluate("() => window.__asked.at(-1).body")
    frame(page, "accepted", chat_id=body["chat_id"], turn_id="t9", status="accepted")
    told(page, helpers)


def fits(page):
    return page.evaluate("""() => { const panel = document.querySelector('#connectPanel'), box = panel.getBoundingClientRect();
        return document.documentElement.scrollWidth <= document.documentElement.clientWidth && [...panel.querySelectorAll('.connect-panel-level:not([inert]) *')].filter(node => node.getClientRects().length && !node.closest('.file-diff, svg, .helper-switch[aria-pressed=false]'))
          .every(node => { const at = node.getBoundingClientRect(); return at.left >= box.left - 1 && at.right <= box.right + 1; }); }""")


@VIEWS
def test_where_the_chat_works_and_what_it_changed(browser, phase4_server, view):
    desk = Desk()
    context, page = begin(browser, phase4_server, view, desk)
    try:
        expect(page.locator("#connectPanel")).to_have_count(0)
        panel = open_panel(page)
        top = level(panel)
        expect(top.locator("h2")).to_have_text("website")
        expect(top.get_by_text("MacBook Pro")).to_be_hidden()
        expect(top.get_by_role("button", name=re.compile("^Änderungen"))).to_be_visible()
        top.get_by_text("Tools und Details").click()
        expect(top.get_by_text("MacBook Pro")).to_be_visible()
        texts = ["MacBook Pro", "Projekte/website", "feat/kontakt", "Änderungen"]
        if view[0] > 700:
            texts.insert(2, "Im Finder öffnen")
        expect(top.locator(".connect-panel-words")).to_have_text(texts)
        expect(top.locator(".connect-panel-tail").last).to_have_text("+34−3")
        expect(top.locator(".connect-panel-team")).to_be_hidden()
        assert fits(page)
        shot(page, f"leiste-{suffix(view)}")

        # Down to the files, and one of them opens its difference right there.
        top.get_by_role("button", name=re.compile("^Änderungen")).click()
        files = level(panel)
        expect(files.locator("h2")).to_have_text("Änderungen")
        expect(files.locator(".connect-panel-asked")).to_have_text(["Und das Impressum?", QUESTION])
        files.locator(".agent-changes-file").nth(1).click()
        expect(files.locator(".file-diff-line.is-added").first).to_contain_text("Schreib uns")
        assert fits(page)
        shot(page, f"leiste-aenderungen-{suffix(view)}")
        files.get_by_role("button", name="Zurück").click()
        expect(level(panel).locator("h2")).to_have_text("website")
        expect(level(panel).get_by_role("button", name=re.compile("^Änderungen"))).to_be_focused()

        if view[0] > 700:
            page.get_by_role("button", name="Im Finder öffnen").click()
            page.wait_for_timeout(300)
            assert desk.opened == [f"POST /agent/chats/{desk.rows[0]['id']}/folder/open"]
        page.keyboard.press("Escape")
        expect(panel).to_be_hidden()
        expect(page.locator("#connectPanelButton")).to_be_focused()
        expect(page.locator("body")).not_to_have_class(re.compile("agent-sidebar-open"))
    finally:
        context.close()


@VIEWS
def test_a_helper_is_read_and_written_to_in_the_panel(browser, phase4_server, view):
    desk = Desk(helped=[helper(ONE, "Alte Verweise suchen", "claude", "done", gist="Drei Verweise führen ins Leere.")])
    context, page = begin(browser, phase4_server, view, desk)
    try:
        calls_for_help(page, team()[1:])
        panel = open_panel(page)
        top = level(panel)
        if view[0] > 700:
            # Those over the field stand there alone until they are moved here.
            expect(top.locator(".connect-panel-team > .helper-rows .helper-row")).to_have_count(0)
            page.get_by_role("button", name="Helfer neben dem Chat zeigen").click()
        expect(top.locator(".connect-panel-team > .helper-rows")).to_be_hidden()
        top.locator(".connect-panel-team .side-fold").click()
        expect(top.locator(".connect-panel-done")).to_have_text("0 von 3 fertig")
        expect(top.locator(".connect-panel-team > .helper-rows .helper-name")).to_have_text(["Buchungen in Gruppen einteilen", "Oberfläche bauen", "Abos und Fixkosten finden"])
        assert [node.get_attribute("data-state") for node in top.locator(".agent-sidebar-segments i").all()] == ["out", "busy", "busy"]
        assert fits(page)
        shot(page, f"leiste-helfer-{suffix(view)}")

        top.get_by_role("button", name=re.compile("Oberfläche bauen")).click()
        opened = level(panel)
        expect(opened.locator("h2").first).to_have_text("Oberfläche bauen")
        expect(opened.locator(".helper-label")).to_have_text("Claude Opus 5.6")
        expect(opened.locator(".helper-activity")).to_contain_text("Ich baue zuerst die Übersicht.")
        expect(page.locator("#helperDialog[open]")).to_have_count(0)
        # Only the other helpers may scroll out of sight within the strip.
        expect(opened.locator('.helper-switch[aria-pressed=true]')).to_be_in_viewport(ratio=1)
        level(panel)
        assert fits(page)
        shot(page, f"leiste-helfer-offen-{suffix(view)}")
        field = opened.get_by_role("textbox")
        field.fill("Nimm bitte Balken statt Kreise.")
        field.press("Enter")
        expect(opened.locator(".helper-window")).to_contain_text("Nimm bitte Balken statt Kreise.")
        page.wait_for_timeout(700)  # longer than a double tap, which would not stop it
        assert desk.notes[0][0] == THREE and desk.notes[0][1]["text"] == "Nimm bitte Balken statt Kreise."
        opened.get_by_role("button", name="Helfer stoppen").click()
        expect(opened.locator(".helper-answer")).to_have_text("Die Übersicht steht.")

        # Back, and the one of the answer before is read the same way.
        page.keyboard.press("Escape")
        top = level(panel)
        expect(top.get_by_role("button", name=re.compile("Oberfläche bauen"))).to_be_focused()
        top.get_by_text("Früher").click()
        top.get_by_role("button", name=re.compile("Alte Verweise")).click()
        expect(level(panel).locator(".helper-answer")).to_contain_text("312 Buchungen")
        level(panel).get_by_role("button", name="Leiste schließen").click()
        expect(panel).to_be_hidden()
    finally:
        context.close()


def test_a_row_in_the_chat_opens_beside_it(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        calls_for_help(page, team()[1:])
        opened(page, 3)
        row = page.locator("#helperBar .helper-row", has_text="Oberfläche bauen")
        other = page.locator("#helperBar .helper-row", has_text="Abos")
        panel = page.locator("#connectPanel")
        middle = "() => { const box = document.querySelector('.input-section').getBoundingClientRect(); return box.left + box.width / 2; }"
        stood = page.evaluate(middle)
        row.click()
        expect(page.get_by_role("complementary", name="Oberfläche bauen").locator(".helper-activity")).to_contain_text("Ich baue zuerst")
        expect(page.locator("#helperDialog[open]")).to_have_count(0)
        expect(level(panel).get_by_role("button", name="Zurück")).to_have_count(0)
        assert fits(page) and page.evaluate(middle) < stood
        width = panel.bounding_box()["width"]
        assert width >= 380
        shot(page, f"helfer-neben-dem-chat-{suffix(DESKTOP)}")
        # The chat stays in use, and from one helper to the next there is no way back in between.
        page.locator("#questionInput").fill("Und die Farben?")
        other.click()
        expect(level(panel).locator("h2").first).to_have_text("Abos und Fixkosten finden")
        assert panel.bounding_box()["width"] == width
        page.keyboard.press("Escape")
        expect(panel).to_be_hidden()
        expect(other).to_be_focused()
        page.wait_for_function(f"was => Math.abs(({middle})() - was) < 1", arg=stood)
        assert page.locator("#questionInput").input_value() == "Und die Farben?"
        # The rest of what the panel has is one press away, and from there it keeps its own way back.
        row.click()
        level(panel)
        page.locator("#connectPanelButton").click()
        expect(level(panel).locator("h2").first).to_have_text("website")
        row.click()
        expect(level(panel).locator(".helper-activity")).to_contain_text("Ich baue zuerst")
        level(panel).get_by_role("button", name="Zurück").click()
        expect(level(panel).locator("h2").first).to_have_text("website")
    finally:
        context.close()


def test_the_line_being_read_stays_when_a_helper_comes_beside_it(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    line = """() => { const field = document.querySelector('.input-section').getBoundingClientRect();
        if (!window.__line) { const at = document.caretPositionFromPoint(field.left + field.width / 2, innerHeight * .3);
          window.__line = document.createRange(); __line.setStart(at.offsetNode, at.offset - 1); __line.setEnd(at.offsetNode, at.offset); }
        return __line.getClientRects()[0].top; }"""
    row = page.locator("#helperBar .helper-row", has_text="Abos")
    try:
        calls_for_help(page, team()[1:])
        sentence = "Ein Satz, der lang genug ist, um in einer schmalen Spalte anders umzubrechen als in einer breiten. "
        frame(page, "delta", text="\n\n".join(f"**Absatz {number}.** {sentence * 4}" for number in range(30)))
        expect(page.locator("#agentAnswerBody")).to_contain_text("Absatz 29.")
        page.wait_for_timeout(800)
        opened(page, 3)
        page.mouse.move(700, 300)
        page.evaluate("() => scrollTo(0, 1500)")
        page.wait_for_timeout(500)
        stood = page.evaluate(line)
        row.evaluate("node => node.click()")  # the test's own click would scroll the page first
        expect(page.locator("#connectPanel")).to_be_visible()
        level(page.locator("#connectPanel"))
        page.wait_for_timeout(700)
        beside = page.evaluate(line)
        page.keyboard.press("Escape")
        page.wait_for_timeout(700)
        after = page.evaluate(line)
        # The letter before the held one can end up at the end of the line above.
        assert abs(beside - stood) < 30 and abs(after - stood) < 2, (stood, beside, after)
    finally:
        context.close()


def test_a_window_stands_over_the_chat(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())

    def stands():
        page.evaluate("() => Promise.all(document.querySelector('dialog[open]').getAnimations({ subtree: true }).map(motion => motion.finished))")
        off = page.evaluate("""() => { const middle = node => { const box = node.getBoundingClientRect(); return box.left + box.width / 2; };
            return Math.abs(middle(document.querySelector('dialog[open] > .modal-content')) - middle(document.querySelector('.input-section'))); }""")
        assert off <= 1.5, off

    question = "() => { App.confirm({ title: 'Chat löschen?', confirmLabel: 'Löschen' }); }"
    try:
        page.evaluate(question)
        stands()
        page.keyboard.press("Escape")
        open_panel(page)
        page.evaluate(question)
        stands()
        page.set_viewport_size({"width": 1240, "height": 860})
        page.wait_for_timeout(500)
        stands()
    finally:
        context.close()


@VIEWS
def test_what_waits_stands_first(browser, phase4_server, view):
    context, page = begin(browser, phase4_server, view, Desk())
    try:
        helpers = team()[1:]
        calls_for_help(page, helpers)
        expect(page.locator("#connectPanelButton")).not_to_have_class(re.compile("is-asking"))
        helpers[1] = {**helpers[1], "waiting": True}
        told(page, helpers)
        expect(page.locator("#connectPanelButton")).to_have_class(re.compile("is-asking"))
        page.wait_for_timeout(200)
        shot(page, f"leiste-wartet-knopf-{suffix(view)}")
        panel = open_panel(page)
        first = level(panel).locator(".connect-panel-row").first
        expect(first).to_have_text("Oberfläche bauen hat eine Frage")
        shot(page, f"leiste-wartet-{suffix(view)}")
        first.click()
        expect(level(panel).locator("h2").first).to_have_text("Oberfläche bauen")
        expect(panel.get_by_role("button", name="Zurück")).to_be_focused()
        helpers[1] = {**helpers[1], "waiting": False}
        told(page, helpers)
        page.keyboard.press("Escape")
        expect(level(panel).locator(".connect-panel-row").first).to_have_text("MacBook Pro")
    finally:
        context.close()


def test_it_stays_from_chat_to_chat_and_never_comes_by_itself(browser, phase4_server):
    desk = Desk()
    context, page = begin(browser, phase4_server, DESKTOP, desk)
    try:
        panel = open_panel(page)
        panel.get_by_role("button", name=re.compile("^Änderungen")).click()
        level(panel)
        choose(page, "Impressum prüfen")
        expect(level(panel).locator("h2").first).to_have_text("Dieser Chat")
        choose(page, "Kontaktseite")
        expect(level(panel).locator("h2").first).to_have_text("website")
        level(panel).get_by_role("button", name="Leiste schließen").click()
        choose(page, "Impressum prüfen")
        choose(page, "Kontaktseite")
        expect(page.locator("#connectPanelButton")).to_be_visible()
        expect(panel).to_be_hidden()
        page.reload()
        page.wait_for_selector(".sidebar .bookmark")
        expect(page.locator("#connectPanel")).to_have_count(0)
    finally:
        context.close()


@VIEWS
def test_a_chat_without_a_project_has_it_too(browser, phase4_server, view):
    context, page = begin(browser, phase4_server, view, Desk(project=None))
    try:
        page.route("**/files/*", lambda route: _json(route, {"files": [
            {"id": "a" * 32, "name": "kometenkick.html", "kind": "vm_file", "mime": "text/html", "status": "ready", "turn_id": "0" * 32, "size": 41200},
            {"id": "b" * 32, "name": "frage.pdf", "kind": "upload", "mime": "application/pdf", "status": "ready", "size": 100}]}))
        top = level(open_panel(page))
        # What came out of the chat, wherever it stands in it, and not what the user added.
        expect(top.locator(".connect-panel-made .agent-file-row")).to_be_hidden()
        top.locator(".connect-panel-made summary").click()
        expect(top.locator(".connect-panel-made h3")).to_have_text("Dateien")
        expect(top.locator(".connect-panel-made .agent-file-row")).to_have_count(1)
        expect(top.locator(".connect-panel-made")).to_contain_text("kometenkick.html")
        assert fits(page)
        if view[0] < 700:
            assert_tappable(page, ".connect-panel-made .agent-files-icon-btn")
        shot(page, f"leiste-dateien-{suffix(view)}")
        made = top.locator(".connect-panel-made")
        made.locator("summary").click()
        expect(made.locator(".agent-file-row")).to_be_hidden()
        assert fits(page)
        shot(page, f"leiste-dateien-zu-{suffix(view)}")
        page.keyboard.press("Escape")
        calls_for_help(page, team()[1:])
        top = level(open_panel(page))
        expect(top.locator("h2")).to_have_text("Dieser Chat")
        expect(top.locator(".connect-panel-words").nth(1)).to_have_text("Eigener Ordner für diesen Chat")
    finally:
        context.close()


def test_an_older_program_and_a_computer_that_is_off_leave_rows_out(browser, phase4_server):
    desk = Desk()
    reach = desk.reach
    desk.reach = lambda route: _json(route, {"error": "x", "code": "not_found"}, 404) if urlsplit(route.request.url).path.endswith("/folder") else reach(route)
    context, page = begin(browser, phase4_server, DESKTOP, desk)
    try:
        top = level(open_panel(page))
        expect(top.locator(".connect-panel-words")).to_have_text(["MacBook Pro", "Projekte/website", "Änderungen"])
        desk.devices = [{**item, "online": False} for item in copy.deepcopy(desk.devices)]
        page.evaluate("() => App.connect.load({ force: true })")
        expect(top.locator(".connect-panel-tail").first).to_have_text("Nicht erreichbar")
    finally:
        context.close()


NOTES = {"id": "b" * 12, "name": "notizen", "access": "folder", "keyed": True}


class Shelf(Desk):
    """Nine consecutive chats in one folder, one in a second, one in none."""

    def __init__(self):
        super().__init__()
        self.devices = [{**item, "copies": 1} for item in self.devices]
        self.rows += [chat_row(number, f"Website Aufgabe {number}", provider="chatgpt", project=PROJECT) for number in range(3, 11)]
        self.rows += [chat_row(12, "Notizen sortieren", provider="claude", project=NOTES)]
        self.folders.append({**self.folders[0], "id": NOTES["id"], "name": "notizen"})
        self.rows.append(self.rows.pop(1))
        for index, row in enumerate(self.rows):
            row["timestamp"] = _iso(minutes=-index-1)

    def list(self, key):
        return {**super().list(key), "folder_icons": True}

    def reach(self, route):
        path = urlsplit(route.request.url).path
        if path.endswith("/icon"):
            line = "POST /access/" + path.split("/access/")[1]
            assert self.check(line, route.request.post_data_json) is None
            png = Path("static/favicon-dark.png" if route.request.post_data_json["dark"] else "static/favicon.png")
            return _json(route, {"image": "data:image/png;base64," + base64.b64encode(png.read_bytes()).decode() if WEBSITE in line else ""})
        return super().reach(route)


@VIEWS
def test_folders_stand_in_the_list(browser, phase4_server, view):
    desk, phone = Shelf(), view[0] < 700
    context, page = open_app(browser, phase4_server, desk, view, handheld=phone)
    try:
        page.wait_for_function("id => App.connectAccess.of(id)", arg=MAC)
        drawer = lambda: phone and page.locator("#toggleSidebarButton").click()
        drawer()
        place = lambda title: page.locator(".sidebar .bookmark", has_text=title).first.locator(".chat-about")
        expect(place("Notizen sortieren").locator(".chat-place")).to_have_text("notizen")
        expect(place("Website Aufgabe 3").locator(".chat-place")).to_have_text("website")
        expect(place("Website Aufgabe 3").locator(".folder-art img")).to_be_visible()
        expect(place("Notizen sortieren").locator(".folder-art svg")).to_be_visible()
        expect(place("Impressum prüfen").locator(".chat-place")).to_be_hidden()
        page.wait_for_timeout(400)
        shot(page, f"liste-{suffix(view)}")

        # A folder's name finds its chats.
        page.evaluate("() => { const field = document.getElementById('chatSearch'); field.value = 'website'; filterBookmarks('website'); }")
        expect(page.locator(".sidebar .bookmark:visible")).to_have_count(9)
        page.evaluate("() => { document.getElementById('chatSearch').value = ''; filterBookmarks(''); }")

        # A folder is only the place: none of these began a project in it.
        assert page.evaluate("() => App.chatProjects.all().length") == 0
        begin_in = lambda name: page.evaluate("""name => { const folder = [...document.querySelectorAll('.bookmark')].map(App.connectFolders.ofRow).find(one => one?.name === name);
          document.getElementById('newRunButton').click(); App.connectFolders.start(folder); }""", name)
        begin_in("notizen")
        expect(page.locator("#composerAccess")).to_contain_text("notizen")
        expect(page.locator("body")).to_have_class(re.compile("is-hero"))
        assert page.evaluate("() => App.agentChat.pick().device_id") == MAC
        if not phone:
            begin_in("website")
            expect(page.locator(".composer-lead #composerAccess img")).to_be_visible()
            expect(page.locator("#composerAccess")).to_contain_text("website")
            shot(page, f"ordner-{suffix(view)}")
            page.locator("#composerAccess").click()
            expect(page.locator(f'[data-key="folder:{WEBSITE}"]')).to_be_visible()
            page.get_by_role("switch", name="In eigener Kopie").click()
            expect(page.locator("#composerAccess")).to_have_text("website · Kopie")
            expect(page.locator('#composerAccess [data-level="copy"] img')).to_be_visible()
    finally:
        context.close()


def test_the_folder_over_the_chat_covers_no_question(browser, phase4_server):
    context, page = begin(browser, phase4_server, (1440, 900, "light"), Desk())
    try:
        open_panel(page)
        page.evaluate("() => document.scrollingElement.scrollTo(0, 0)")
        page.wait_for_timeout(300)
        button = page.locator(".app-top-actions > #composerAccess").bounding_box()
        first = page.locator(".thread-ask-bubble", has_text=QUESTION).first.bounding_box()
        assert button["x"] + button["width"] > first["x"] and button["x"] < first["x"] + first["width"]
        assert button["y"] + button["height"] <= first["y"] + 0.5, (button, first)
        shot(page, "ordner-ueber-dem-chat")
    finally:
        context.close()


def test_a_chat_dragged_by_hand_keeps_its_place(browser, phase4_server):
    desk = Shelf()
    context, page = open_app(browser, phase4_server, desk, DARK)
    try:
        chats = page.locator(".sidebar .bookmark:visible")
        expect(chats.nth(1)).to_be_visible()
        page.wait_for_timeout(500)
        first, second = (chats.nth(at).locator("p").text_content() for at in (0, 1))

        def move(source, target):
            first, second = source.bounding_box(), target.bounding_box()
            page.mouse.move(first["x"] + 45, first["y"] + 12)
            page.mouse.down()
            page.mouse.move(second["x"] + 45, second["y"] + 4, steps=6)
            page.mouse.up()

        move(chats.nth(1), chats.first)
        expect(chats.first).to_contain_text(second)
        expect(chats.nth(1)).to_contain_text(first)
        page.reload()
        expect(chats.first).to_contain_text(second)
        expect(chats.nth(1)).to_contain_text(first)
        assert not desk.patches
    finally:
        context.close()


def test_folders_stand_before_the_computer_answers_and_go_with_it(browser, phase4_server):
    desk = Shelf()
    context, page = open_app(browser, phase4_server, desk, DESKTOP)
    try:
        said = page.locator(".sidebar .bookmark .chat-place", has_text="website")
        expect(said).to_have_count(9)
        page.wait_for_function("() => (localStorage.getItem('consensio.planChats.v1') || '').includes('notizen')")
        desk.devices = [{**item, "online": False} for item in desk.devices]
        page.reload()
        expect(said).to_have_count(9)
        expect(page.locator(".sidebar .bookmark.is-away").first).to_be_visible()
        desk.devices = []
        page.evaluate("() => App.connect.load({ force: true })")
        expect(said).to_have_count(0)
        expect(page.locator("#sidebarProjects")).to_be_hidden()
    finally:
        context.close()


def test_the_chat_has_its_name_and_a_page_is_free_of_its_panel(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        name, panel, collapse = page.locator("#chatTitle .chat-title-text"), page.locator("#connectPanel"), page.locator("#sidebarToggleInner")
        # Beside the open list, where the chat is marked, the name would stand there twice.
        said = page.locator(".sidebar .bookmark.is-active > p").inner_text()
        expect(page).to_have_title(re.compile(re.escape(said)))
        expect(name).to_be_hidden()
        collapse.click()
        expect(name).to_be_visible()
        expect(name).to_have_text(said)
        page.locator("#toggleSidebarButton").click()
        expect(name).to_be_hidden()
        open_panel(page)
        page.locator("#sidebarTasks").click()
        expect(page.locator("#tasksPage")).to_be_visible()
        expect(panel).to_be_hidden()
        expect(name).to_be_hidden()
        page.go_back()
        expect(panel).to_be_visible()
        collapse.click()
        expect(name).to_have_text(said)
        name.click()
        page.get_by_role("menuitem", name=re.compile("Umbenennen|Rename")).click()
        page.locator(".chat-title-field").press("Escape")
        expect(page.locator("#chatTitle")).to_be_focused()
    finally:
        context.close()


def test_a_chat_that_does_not_open_is_one_click_away(browser, phase4_server):
    desk = Desk()
    context, page = open_app(browser, phase4_server, desk, DESKTOP)
    try:
        broken = [True]
        page.route("**/conversation*", lambda route: route.fulfill(status=500, content_type="application/json", body='{"detail": "x"}') if broken[0] else route.fallback())
        row = page.locator(f".bookmark[data-id$='{desk.rows[0]['id']}'] > p")
        row.click()
        again = page.locator("#appToasts button", has_text=re.compile("Try again|versuchen"))
        expect(again).to_be_visible(timeout=15000)
        broken[0] = False
        again.click()
        expect(page.locator("#chatTitle .chat-title-text")).to_have_text(row.inner_text())
        expect(again).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK], ids=suffix)
@pytest.mark.parametrize("opened", [True, False], ids=["neben-der-leiste", "ohne-leiste"])
def test_what_scrolls_away_fades_below_the_folder(browser, phase4_server, view, opened):
    """The folder stands over the thread's right end: words end below it, and never behind it."""
    desk = Desk()
    desk.turns[desk.rows[0]["id"]][1]["consensus"] = "\n\n".join("Das Impressum nennt jetzt Anschrift, Telefon und die verantwortliche Person, und jede Zeile reicht bis an den Rand." for _ in range(30))
    context, page = begin(browser, phase4_server, view, desk)
    try:
        if opened:
            open_panel(page)
        folder, edge, words = page.locator(".app-top-actions > .composer-access"), page.locator(".app-mobile-header-edge"), page.locator("#agentAnswerBody")
        expect(folder).to_contain_text("website")
        expect(words).to_be_visible()
        # A wheel gesture interrupts the chat's opening alignment.
        page.mouse.move(view[0] // 2, 200)
        page.mouse.wheel(0, -20000)
        page.wait_for_function("() => scrollY === 0 && !document.body.classList.contains('chat-scroll-following')")
        expect(edge).to_have_css("opacity", "0")
        place = folder.bounding_box()
        page.evaluate("() => window.scrollTo(0, document.querySelector('#agentAnswerBody').getBoundingClientRect().top + scrollY + 200)")
        expect(edge).to_have_css("opacity", "1")
        over, under = edge.bounding_box(), words.bounding_box()
        assert folder.bounding_box() == place
        assert over["x"] <= under["x"] and over["x"] + over["width"] >= under["x"] + under["width"]
        assert over["y"] == 0 and over["height"] <= 12
        guard = folder.evaluate("""el => {
            const style = getComputedStyle(el.parentElement, "::before");
            return [style.opacity, style.maskComposite.split(", ")[0], parseFloat(style.left), parseFloat(style.bottom)];
        }""")
        assert guard[:2] == ["1", "intersect"] and -16 <= guard[2] < 0 and guard[3] < 0
        shot(page, f"ordner-beim-scrollen-{'leiste' if opened else 'breit'}-{suffix(view)}")
        folder.click()
        expect(folder).to_have_attribute("aria-expanded", "true")
    finally:
        context.close()


def test_a_narrower_window_puts_the_panel_aside_and_a_wider_one_brings_it_back(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        panel = open_panel(page)
        size = page.viewport_size
        page.set_viewport_size({"width": 1100, "height": size["height"]})
        expect(panel).to_be_hidden()
        expect(page.locator("body")).not_to_have_class(re.compile("agent-sidebar-sheet"))
        page.set_viewport_size(size)
        expect(panel).to_be_visible()
        expect(panel).to_have_attribute("role", "complementary")
        # Asked for in the narrow window it lies over the chat; closed there it stays closed.
        page.set_viewport_size({"width": 1100, "height": size["height"]})
        expect(panel).to_be_hidden()
        page.locator("#connectPanelButton").click()
        expect(panel).to_have_attribute("role", "dialog")
        page.keyboard.press("Escape")
        expect(panel).to_be_hidden()
        page.set_viewport_size(size)
        page.wait_for_timeout(300)
        expect(panel).to_be_hidden()
    finally:
        context.close()
