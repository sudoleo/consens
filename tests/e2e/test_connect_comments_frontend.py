"""What a message to a chat on the user's computer can point at, in the built
page (docs/connect.md): comments on the lines an answer changed, and files of
the folder it works in behind an "@"."""
import re

from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, _json, ask, frame, phase4_server, pick, suffix, shot, turn, unfold)
from test_connect_offline_frontend import CHAT, WAITING, lisbon, open_away, read_chat, wait_records
from test_connect_panel_frontend import Desk, begin, choose, level, open_panel
import pytest

VIEWS = pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
TREE = ["src/", "docs/", "package.json", "README.md", "src/pages/", "src/pages/kontakt.html", "src/pages/impressum.html", "src/components/",
        "src/components/formular.js", "src/components/formular test.js", "docs/kontakt und anfahrt/"]

# How far the tone under a path lies from the field's own words.
APART = """() => { const input = document.querySelector('#questionInput'), over = input.getBoundingClientRect(), words = document.querySelector('.composer-paths > div').getBoundingClientRect();
    return [words.height - input.scrollHeight, words.width - input.clientWidth, words.left - over.left - input.clientLeft, words.top - over.top - input.clientTop + input.scrollTop]; }"""


class Finder(Desk):
    """Its program finds files by their name."""

    def __init__(self, **more):
        super().__init__(**more)
        self.devices[0]["files"] = True
        self.asked = []

    def reach(self, route):
        path = route.request.url.split(f"/connect/d/{MAC}", 1)[1].split("?")[0] if f"/connect/d/{MAC}" in route.request.url else ""
        if not path.endswith("/find"):
            return super().reach(route)
        body = route.request.post_data_json
        if path.startswith("/access/"):
            refused = self.check(f"POST {path}", body)
            assert not refused, refused
        self.asked.append((path, body["words"]))
        words = body["words"].lower()
        found = [name for name in TREE if (words in name.lower() if words else "/" not in name.rstrip("/"))]
        return _json(route, {"files": [{"path": name.rstrip("/"), **({"folder": True} if name.endswith("/") else {})} for name in found], "more": False})


def line(scope, number, kind=""):
    return scope.locator(f".takes-note{kind}").filter(has=scope.page.locator("button", has_text=re.compile(rf"^{number}$")))


def sent(page):
    page.wait_for_function("() => Boolean(window.__frame)")
    return page.evaluate("() => window.__asked.at(-1).body.question")


@VIEWS
def test_changed_lines_are_commented_and_go_out_with_the_next_message(browser, phase4_server, view):
    phone = view[0] < 700
    context, page = begin(browser, phase4_server, view, Desk())
    press = (lambda node: node.tap()) if phone else (lambda node: node.click())
    try:
        # File rows load on demand. Wait for the earlier answer even if the latest one's files arrive first.
        expect(page.locator(".changed-files")).to_have_count(2)
        answer = page.locator("#threadHistory .changed-files")
        unfold(answer)
        expect(answer.locator("button.changed-files-file").first).to_contain_text("kontakt.html")
        press(answer.locator("button.changed-files-file", has_text="kontakt.html"))
        code = answer.locator(".file-diff")
        expect(code).to_be_visible()

        # One line, and with a second one everything between them.
        press(line(code, 13, ".is-added"))
        editor = code.locator(".line-note-editor")
        expect(editor.get_by_role("textbox")).to_have_attribute("aria-label", "Zeile 13 kommentieren")
        if phone:
            expect(editor.get_by_role("textbox")).not_to_be_focused()
            press(line(code, 15, ".is-added"))
        else:
            expect(editor.get_by_role("textbox")).to_be_focused()
            line(code, 15, ".is-added").click(modifiers=["Shift"])
        expect(code.locator(".is-picked")).to_have_count(3)
        field = editor.get_by_role("textbox")
        field.fill("Bitte ohne Pflichtfeld.")
        box, over = editor.bounding_box(), code.bounding_box()
        assert box["x"] >= over["x"] - 1 and box["x"] + box["width"] <= over["x"] + over["width"] + 1
        shot(page, f"zeile-schreiben-{suffix(view)}")
        press(editor.get_by_role("button", name="Hinzufügen"))
        expect(editor).to_have_count(0)
        expect(code.locator(".line-note-text")).to_have_text("Bitte ohne Pflichtfeld.")

        # The other answer's file, from the panel.
        panel = open_panel(page)
        level(panel).get_by_role("button", name=re.compile("^Änderungen")).click()
        files = level(panel)
        files.locator(".agent-changes-file", has_text="impressum.html").click()
        press(files.locator(".file-diff-line.is-removed").first)
        files.locator(".line-note-field").fill("Der alte Titel war besser. Er sagte sofort, worum es auf der Seite geht.")
        shot(page, f"zeile-leiste-{suffix(view)}")
        press(files.get_by_role("button", name="Hinzufügen"))
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        if phone:
            page.keyboard.press("Escape")
            page.keyboard.press("Escape")
            expect(panel).to_be_hidden()

        waiting = page.get_by_role("group", name="2 Kommentare zu geänderten Zeilen")
        expect(waiting.locator(".composer-line-place")).to_have_text(["kontakt.html · Zeilen 13–15", "impressum.html · Entfernte Zeile 13"])
        assert waiting.locator(".composer-line-place").evaluate_all("nodes => nodes.every(node => node.scrollWidth <= node.clientWidth)"), "the numbers can be read"
        page.wait_for_timeout(300)
        shot(page, f"zeile-eingabefeld-{suffix(view)}")
        assert page.evaluate("() => window.__asked?.length || 0") == 0, "nothing goes out by itself"

        # To another chat and back: they wait where they were written.
        if not phone:
            page.keyboard.press("Escape")
        choose(page, "Impressum")
        expect(page.locator("#composerLines")).to_be_hidden()
        choose(page, "Kontaktseite")
        expect(waiting.locator(".composer-line")).to_have_count(2)

        page.locator("#questionInput").click()
        page.locator("#questionInput").fill("Bau das noch um.")
        page.locator("#sendButton").click()
        question = sent(page)
        assert question == "\n".join(["Bau das noch um.", "", "Comments on changed lines:", "", "[1] src/pages/kontakt.html, lines 13-15",
                                      "| +  <h1>Schreib uns</h1>", '| +  <form id="kontakt" method="post">', '| +    <input name="mail" type="email" required>', "↳ Bitte ohne Pflichtfeld.", "",
                                      "[2] impressum.html, line 13 before the change", "| -  <h1>Kontakt</h1>", "↳ Der alte Titel war besser. Er sagte sofort, worum es auf der Seite geht."])
        expect(page.locator("#composerLines")).to_be_hidden()
        bubble = page.locator("#threadAskText")
        expect(bubble.locator(".thread-ask-note-place")).to_have_text(["kontakt.html · Zeilen 13–15", "impressum.html · Entfernte Zeile 13"])
        expect(bubble).not_to_contain_text("Comments on changed lines")
        frame(page, "accepted", chat_id=page.evaluate("() => window.__asked.at(-1).body.chat_id"), turn_id="t9", status="accepted")
        page.wait_for_timeout(300)
        shot(page, f"zeile-gesendet-{suffix(view)}")
    finally:
        context.close()


def test_a_comment_goes_into_the_running_answer_and_reads_quietly_there(browser, phase4_server):
    desk = Desk()
    context, page = begin(browser, phase4_server, DESKTOP, desk)
    try:
        ask(page, "Und jetzt die Startseite.")
        frame(page, "accepted", chat_id=page.evaluate("() => window.__asked.at(-1).body.chat_id"), turn_id="t9", status="accepted")
        frame(page, "activity", version=1, step_id="completion:0", kind="status", id="completion:0/status", status="working", text="Working")
        files = page.locator(".changed-files").last
        unfold(files)
        files.locator("button.changed-files-file").first.click()
        line(files, 13, ".is-added").click()
        page.keyboard.type("Diese Zeile bleibt.")
        page.keyboard.press("Enter")
        expect(page.locator(".composer-line-text")).to_have_text("Diese Zeile bleibt.")
        page.locator("#questionInput").fill("Beachte das.")
        page.locator("#sendButton").click()
        message = page.locator("#agentAnswerActivity .agent-user-message")
        expect(message.locator(".thread-ask-note-place")).to_have_text("impressum.html · Zeile 13")
        expect(message).to_contain_text("Beachte das.")
        expect(message).not_to_contain_text("Comments on changed lines")
        assert desk.notes[-1][1]["text"].startswith("Beachte das.\n\nComments on changed lines:\n\n[1] impressum.html, line 13\n| +")
        expect(page.locator("#composerLines")).to_be_hidden()
        shot(page, "zeile-laufende-antwort-desktop-hell")
    finally:
        context.close()


def test_the_keyboard_and_the_mouse_both_take_several_lines(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        files = page.locator(".changed-files").last
        unfold(files)
        files.locator("button.changed-files-file").first.click()
        code = files.locator(".file-diff")
        # Along the numbers.
        start, stop = (line(code, number, ".is-added").locator("button").bounding_box() for number in (13, 15))
        page.mouse.move(start["x"] + 20, start["y"] + 8)
        page.mouse.down()
        page.mouse.move(stop["x"] + 20, stop["y"] + 8, steps=6)
        expect(code.locator(".is-picked")).to_have_count(3)
        page.mouse.up()
        editor = code.locator(".line-note-editor textarea")
        expect(editor).to_be_focused()
        page.keyboard.press("Escape")
        expect(editor).to_have_count(0)
        expect(line(code, 15, ".is-added").locator("button")).to_be_focused()

        # Over the words: they stay marked for copying, and a letter begins the comment.
        words = [line(code, number, ".is-added").locator("code").bounding_box() for number in (13, 14)]
        page.mouse.move(words[0]["x"] + 30, words[0]["y"] + 8)
        page.mouse.down()
        page.mouse.move(words[1]["x"] + 80, words[1]["y"] + 8, steps=6)
        page.mouse.up()
        expect(editor).to_be_visible()
        assert "Schreib uns" in page.evaluate("() => String(getSelection())")
        page.keyboard.type("Warum")
        expect(editor).to_have_value("Warum")
        expect(page.locator("#questionInput")).to_have_value("")
        page.keyboard.press("Escape")

        # With the keys alone.
        page.keyboard.press("ArrowUp")
        page.keyboard.press("Shift+ArrowUp")
        expect(code.locator(".is-picked")).to_have_count(2)
        page.keyboard.press("Enter")
        expect(editor).to_be_focused()
        page.keyboard.type("so nicht")
        page.keyboard.press("Enter")
        expect(page.locator(".composer-line-text")).to_have_text("so nicht")
        page.locator(".composer-line .line-note-remove").click()
        expect(page.locator("#composerLines")).to_be_hidden()
        expect(page.locator("#questionInput")).to_be_focused()
        assert page.evaluate("() => window.__asked?.length || 0") == 0
    finally:
        context.close()


@VIEWS
def test_an_at_sign_finds_files_of_the_folder(browser, phase4_server, view):
    desk = Finder()
    context, page = begin(browser, phase4_server, view, desk)
    try:
        field, menu = page.locator("#questionInput"), page.locator("#mentionMenu")
        field.click()
        page.keyboard.type("Schau dir @")
        expect(menu.locator(".mention-heading").first).to_have_text("Dateien und Ordner")
        rows = menu.get_by_role("option")
        expect(rows.first).to_have_text("src")
        expect(menu.get_by_role("group", name="An ein anderes Modell geben").get_by_role("option").first).to_be_attached()
        box = menu.bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= view[0] and box["y"] >= 0 and box["y"] + box["height"] <= view[1]
        shot(page, f"datei-liste-{suffix(view)}")
        page.keyboard.type("formular")
        expect(rows).to_have_text(["formular.jssrc/components", "formular test.jssrc/components"])
        shot(page, f"datei-gefiltert-{suffix(view)}")
        assert desk.asked[-1] == (f"/agent/chats/{desk.rows[0]['id']}/find", "formular")
        page.keyboard.press("Enter")
        expect(field).to_have_value("Schau dir @src/components/formular.js ")
        page.keyboard.type("und @formular")
        expect(rows).to_have_count(2)
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Tab")
        expect(field).to_have_value('Schau dir @src/components/formular.js und @"src/components/formular test.js" ')
        page.keyboard.type("an, dazu max@web.de")
        expect(menu).to_be_hidden()
        page.wait_for_timeout(300)
        marks = page.locator(".composer-paths span")
        expect(marks).to_have_text(["@src/components/formular.js", '@"src/components/formular test.js"'])
        # The tone lies exactly under the words: both boxes break the same lines.
        off = page.evaluate(APART)
        assert max(map(abs, off)) <= 1, off
        shot(page, f"datei-im-feld-{suffix(view)}")

        # What opens over the field moves it, and the tone with it.
        page.evaluate("""() => App.lineNotes.set([{ path: 'src/app.js', first: 3, last: 3, before: false, lines: [['+', 'x']], text: 'Hm.' }])""")
        expect(page.locator(".composer-line")).to_have_count(1)
        page.wait_for_timeout(300)
        off = page.evaluate(APART)
        assert max(map(abs, off)) <= 1, off
        page.evaluate("() => App.lineNotes.clear()")

        # One press takes a path whole, undo brings it back.
        before = field.input_value()
        field.evaluate("node => { const at = node.value.indexOf(' und'); node.setSelectionRange(at, at); }")
        page.keyboard.press("Backspace")
        expect(field).to_have_value(before.replace("@src/components/formular.js", ""))
        page.keyboard.press("ControlOrMeta+z")
        expect(field).to_have_value(before)
        page.locator("#sendButton").click()
        assert sent(page) == before
        expect(page.locator(".composer-paths")).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_reopening_the_file_picker_finds_files_after_a_failed_lookup(browser, phase4_server, view):
    desk = Finder()
    context, page = begin(browser, phase4_server, view, desk)
    try:
        page.route("**/find", lambda route: _json(route, {"error": "busy"}, status=503), times=1)
        field, menu = page.locator("#questionInput"), page.locator("#mentionMenu")
        field.fill("@")
        expect(menu.get_by_role("option").first).to_be_visible()
        expect(menu.locator(".mention-file")).to_have_count(0)
        field.fill("")
        field.fill("@")
        expect(menu.get_by_role("option").first).to_have_text("src")
        field.fill("@formular")
        expect(menu.get_by_role("option")).to_have_count(2)
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")
        expect(field).to_have_value('@"src/components/formular test.js" ')
        page.locator("#sendButton").click()
        assert sent(page).strip() == '@"src/components/formular test.js"'
    finally:
        context.close()


def test_before_the_first_message_the_chosen_folder_is_asked_with_a_signature(browser, phase4_server):
    desk = Finder()
    context, page = begin(browser, phase4_server, DESKTOP, desk)
    try:
        page.locator("#newRunButton").click()
        pick(page, OPUS)
        page.evaluate("id => App.connectAccess.choose('folder', App.connectAccess.of(id).folders[0], id)", MAC)
        page.locator("#questionInput").click()
        page.keyboard.type("@kontakt")
        expect(page.locator("#mentionMenu").get_by_role("option")).to_have_count(2)
        folder = desk.folders[0]["id"]
        assert desk.asked[-1] == (f"/access/folders/{folder}/find", "kontakt")
    finally:
        context.close()


def test_an_older_program_a_slow_one_and_none_leave_the_models(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        page.locator("#questionInput").click()
        page.keyboard.type("@")
        expect(page.get_by_role("listbox", name="An ein anderes Modell geben").get_by_role("option").first).to_be_visible()
        expect(page.locator(".mention-file")).to_have_count(0)
    finally:
        context.close()
    desk = Finder()
    context, page = begin(browser, phase4_server, DESKTOP, desk)
    try:
        page.route("**/find", lambda route: _json(route, {"code": "device_offline", "error": "x"}, status=503))
        page.locator("#questionInput").click()
        page.keyboard.type("@")
        expect(page.get_by_role("listbox", name="An ein anderes Modell geben").get_by_role("option").first).to_be_visible()
        page.keyboard.type("kontakt")
        expect(page.locator("#mentionMenu")).to_be_hidden()
        page.keyboard.press("Enter")
        assert sent(page) == "@kontakt"
    finally:
        context.close()


NOTE = "{ path: 'src/app.js', first: 3, last: 3, before: false, lines: [['+', 'x']], text: 'Warum?' }"
BLOCK = "Comments on changed lines:\n\n[1] src/app.js, line 3\n| +x\n↳ Warum?"


def test_a_comment_waits_for_the_computer_and_goes_into_its_chat(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer)
    row = page.locator(WAITING)
    try:
        read_chat(page)
        wait_records(page, "planChats", [CHAT])
        computer.switch(page, False)
        page.evaluate(f"() => App.lineNotes.set([{NOTE}])")
        page.locator("#questionInput").click()
        page.locator("#questionInput").fill("Sieh in @src/app.js nach.")
        page.locator("#sendButton").click()
        expect(row.locator(".agent-queue-text")).to_have_text("Sieh in @src/app.js nach.")
        expect(page.locator("#composerLines")).to_be_hidden()
        page.reload()
        row.get_by_role("button", name="Wartende Nachricht ändern").click()
        expect(page.locator("#questionInput")).to_have_value("Sieh in @src/app.js nach.")
        expect(page.locator(".composer-line-text")).to_have_text("Warum?")
        page.locator("#sendButton").click()
        expect(row).to_have_count(1)
        assert computer.begun == []
        computer.switch(page, True)
        expect(row).to_have_count(0)
        expect(page.locator("#threadAskText .thread-ask-note-place")).to_have_text("app.js · Zeile 3")
        assert [(body["chat_id"], body["question"]) for body in computer.begun] == [(CHAT.rsplit("_", 1)[1], f"Sieh in @src/app.js nach.\n\n{BLOCK}")]
    finally:
        context.close()


def test_a_message_that_moves_to_a_new_chat_takes_its_comments_along(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    waiting, field = page.locator(".composer-line-text"), page.locator("#questionInput")
    try:
        page.evaluate(f"() => App.lineNotes.set([{NOTE}])")
        field.fill("Und hier?")
        page.evaluate("() => App.agentChat.anotherChat()")
        expect(field).to_have_value("Und hier?")
        expect(waiting).to_have_text("Warum?")
        choose(page, "Kontaktseite")
        expect(field).to_have_value("")
        expect(waiting).to_have_count(0)
        # A question asked again (chat-branch.js): its comments are comments again.
        page.evaluate("words => App.agentChat.anotherChat(words)", f"Bau um.\n\n{BLOCK}")
        expect(field).to_have_value(re.compile("^Bau um\\.(\n\nUnd hier\\?)?$"))
        expect(waiting.first).to_have_text("Warum?")
        expect(field).not_to_have_value(re.compile("Comments on changed lines"))
    finally:
        context.close()
