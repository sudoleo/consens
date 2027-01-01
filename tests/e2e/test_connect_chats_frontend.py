"""What chats on the user's computer share with the chats at consens, in the
built page (docs/connect.md "Suchen, archivieren, abzweigen")."""
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, SAVED, Computer, _iso, _json, ask, device, frame, leaks, open_app, phase4_server, pick, shot,
    suffix, turn)
from test_connect_offline_frontend import WAITING, Away, open_away, write

VIEWS = pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
LEASE, COSTS, LETTER = (row["id"] for row in CHATS)
COPY, SIDE = "f" * 32, "9" * 32
TURNS = [turn(1, "Was steht in Paragraf 3?", "Die Kaution beträgt drei Monatsmieten.", "claude"),
         turn(2, "Und in Paragraf 4?", "Die Miete ist am dritten Werktag fällig.", "claude")]


def on(chat):
    return f"pc_{MAC}_{chat}"


class Able(Computer):
    """A program with `chats: 1`: it searches, settles, branches, answers on
    the side and gives a waiting message back."""

    def __init__(self, *, online=True, read=(), **more):
        rows = [dict(row) for row in CHATS]
        super().__init__({**device(online=online), "chats": 1}, chats=rows, saved=[dict(row) for row in SAVED], turns={LEASE: TURNS}, **more)
        self.archive, self.read, self.asked = [], set(read), []
        self.settled = []

    def routes(self):
        return {**super().routes(), **{re.compile(rf"^https?://[^/]+/bookmarks/{path}(\?|$)"): answer for path, answer in {
            "search": self.search, "bulk": self.bulk,
            "archived": lambda route: _json(route, {"status": "success", "bookmarks": self.settled, "has_more": False, "next_cursor": None})}.items()}}

    # The two chats at consens.
    def search(self, route):
        hit = {"bookmark_id": SAVED[0]["id"], "chat_id": "c", "turn_id": "t", "place": "answer", "before": "ohne ", "match": "Kaution", "after": " für den Zähler"}
        return _json(route, {"results": [hit]})

    def bulk(self, route):
        body = route.request.post_data_json
        self.asked.append(("bulk", body))
        for row in [row for row in self.saved if row["id"] in body["ids"]]:
            self.saved.remove(row)
            if body["action"] == "archive":
                self.settled.append({**row, "archived": True, "archived_at": _iso()})
        return _json(route, {"status": "success", "done": body["ids"], "missing": []})

    def reach(self, route):
        request = route.request
        path = urlsplit(request.url).path.split("/", 4)[4]
        if not self.devices[0]["online"]:
            return super().reach(route)
        body = request.post_data_json if request.post_data and request.method != "PUT" else {}
        if path == "bookmarks/search":
            self.asked.append(("search", body))
            hit = {"bookmark_id": LEASE, "chat_id": LEASE, "turn_id": TURNS[0]["id"], "place": "answer", "before": "Die ", "match": "Kaution", "after": " beträgt drei Monatsmieten."}
            return _json(route, {"results": [hit], "bookmarks": [self.chats[0]], "next_cursor": None})
        if path == "bookmarks/archived":
            return _json(route, {"status": "success", "bookmarks": self.archive, "has_more": False, "next_cursor": None})
        if match := re.fullmatch(r"bookmarks/(\w+)/archive", path):
            self.asked.append(("archive", match[1], body["archived"]))
            source, target = (self.chats, self.archive) if body["archived"] else (self.archive, self.chats)
            row = next(row for row in source if row["id"] == match[1])
            source.remove(row)
            row.update(archived=body["archived"], archived_at=_iso())
            target.insert(0, row)
            return _json(route, {"status": "success", "bookmark": row})
        if match := re.fullmatch(r"agent/chats/(\w+)/branch", path):
            self.asked.append(("branch", match[1], body))
            row = {**self.chats[0], "id": COPY, "title": "Mietvertrag prüfen (2)", "timestamp": _iso()}
            self.chats.insert(0, row)
            upto = next(at for at, item in enumerate(TURNS, 1) if item["id"] == body["turn_id"])
            self.turns[COPY] = [turn(0x20 + at, item["question"], item["consensus"], "claude") for at, item in enumerate(TURNS[:upto], 1)]
            return _json(route, {"status": "success", "chat_id": COPY, "bookmark_meta": row}, 201)
        if re.fullmatch(r"agent/chats/\w+/side", path):
            self.asked.append(("side", request.method))
            return _json(route, {"status": "success", "side": None} if request.method == "GET" else {"status": "success", "chat_id": SIDE}, 200 if request.method == "GET" else 201)
        if request.method == "DELETE" and (match := re.search(r"/notes/([^/]+)$", path)):
            note = next(item for item in self.notes if item["note_id"] == match[1])
            self.asked.append(("withdraw", note["text"]))
            return _json(route, {"error": "x", "code": "note_read"}, 409) if note["text"] in self.read else _json(route, {"status": "withdrawn"})
        return super().reach(route)


class Both(Able, Away):
    """The same program on a computer that can go away and come back."""

    def __init__(self, **more):
        super().__init__(**more)
        self.busy = True

    def begin(self, sent):
        refused = super().begin(sent)
        if refused or not self.busy:
            return refused
        self.begun.pop()
        return {"status": 409, "error": "x", "code": "provider_busy"}


# What stands beside each other under an answer, as it is seen: from one glyph or word to the next.
GAPS = """root => { const row = [...root.querySelectorAll('.agent-copy-pill')].at(-1).parentElement;
  const seen = [...row.querySelectorAll('.consensus-share-pill, .plan-check-ask')].filter(node => node.getClientRects().length).map(node => {
    // The check's surfaces have air around what is seen.
    const [first, last] = node.matches('.plan-check-ask') ? [node.querySelector('.plan-check-mark'), node.querySelector('.plan-check-more > .chevron') || node.querySelector('.plan-check-press')] : Array(2).fill(node.querySelector('svg'));
    const box = { ...first.getBoundingClientRect().toJSON(), right: last.getBoundingClientRect().right }; return [box.left, box.right, Math.round((box.top + box.bottom) / 2)]; });
  seen.sort((a, b) => (Math.abs(a[2] - b[2]) < 4 ? a[0] - b[0] : a[2] - b[2]));
  return { gaps: seen.slice(1).flatMap((box, at) => (Math.abs(box[2] - seen[at][2]) < 4 ? [Math.round(box[0] - seen[at][1])] : [])), count: seen.length, right: Math.max(...seen.map(box => box[1])) }; }"""


def even(root, page):
    """Nothing in the row touches, and on a phone every gap is the same."""
    found = root.evaluate(GAPS)
    assert found["count"] >= 2 and found["gaps"] and found["right"] <= page.viewport_size["width"], found
    assert max(found["gaps"]) - min(found["gaps"]) <= 1 and min(found["gaps"]) >= 20, found


# The chat's name in the phone's bar and the glyphs around it.
BAR = """() => { const bar = document.querySelector('.app-mobile-header'); const name = bar.querySelector('.app-mobile-title-text').getBoundingClientRect();
  const glyphs = [...bar.querySelectorAll('button:not(#mobileChatTitle, #composerAccess)')].filter(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible').map(node => node.getBoundingClientRect());
  return { name: [name.left, name.right], glyphs: glyphs.map(box => [box.left, box.right]), over: glyphs.some(box => box.left < name.right && box.right > name.left) }; }"""


def named(page):
    """The three glyphs of a chat on the computer leave its name alone."""
    found = page.evaluate(BAR)
    assert len(found["glyphs"]) == 4 and found["name"][1] - found["name"][0] > 80 and not found["over"], found


@pytest.mark.parametrize("simulator", [False, True])
def test_long_phone_title_stays_between_the_menu_and_the_computers_tools(browser, phase4_server, simulator):
    from test_connect_access import Station, start

    title = "Nutze bitte genau zwei parallele Helfer für die Reiseplanung"
    place = {"id": "", "name": "", "access": "own", "keyed": True}
    row = {**CHATS[0], "title": title, "query": title, "project": place}
    answer = turn(1, title, "Die Fahrt dauert 47 Minuten und die drei Tickets kosten insgesamt 36 Euro.", "claude")
    answer["agent_settings"]["project"] = place
    if simulator:
        answer["agent_activity"] = [{"id": "test", "name": "simulator", "action": "run", "status": "succeeded", "title": "Fahrt"}]
    computer = Station({**device(), "chats": 1, "browser": True, "simulator": simulator},
                       chats=[row], turns={LEASE: [answer]})
    context, page, _ = start(browser, phase4_server, PHONE, computer)
    try:
        page.evaluate("id => window.openBookmark(id)", on(LEASE))
        expect(page.locator("#agentAnswerBody")).to_contain_text("47 Minuten")
        expect(page.locator("#browserButton")).to_be_visible()
        expect(page.locator(".app-mobile-header > #composerAccess")).to_be_visible()
        if simulator:
            expect(page.locator("#simulatorButton")).to_be_visible()
        expect(page.locator("#mobileChatTitle")).to_contain_text("Nutze bitte")
        for width in (390, 320, 430):
            page.set_viewport_size({"width": width, "height": 844})
            found = page.evaluate(BAR)
            assert len(found["glyphs"]) == (4 if width == 320 else 5 + simulator) and not found["over"], found
            assert all(right - left >= 44 for left, right in found["glyphs"]), found
            assert found["name"][1] - found["name"][0] >= (80 if width == 320 else 28), found
            # The folder icon alone would fit even if the name disappeared.
            folder_name = page.locator("#composerAccess .composer-access-name").bounding_box()
            assert folder_name and folder_name["width"] >= 28, (folder_name, found)
            folder = page.locator("#composerAccess").bounding_box()
            assert all(right <= folder["x"] or left >= folder["x"] + folder["width"]
                       for left, right in found["glyphs"]), (folder, found)
            if width != 430:
                shot(page, f"kopf-{width}-{'simulator' if simulator else 'browser'}")
            if width == 320:
                expect(page.locator("#browserButton")).to_be_hidden()
                page.locator("#connectPanelButton").click()
                panel = page.locator("#connectPanel")
                panel.locator(".connect-panel-tools > summary").click()
                panel.get_by_role("button", name="Browser", exact=True).click(trial=True)
                if simulator:
                    panel.get_by_role("button", name="Simulator", exact=True).click(trial=True)
                page.keyboard.press("Escape")
                expect(panel).to_be_hidden()
        expect(page.locator("#browserButton")).to_be_visible()
        if simulator:
            expect(page.locator("#simulatorButton")).to_be_visible()
        page.locator("#sideChatButton").click()
        expect(page.locator("#sideChatButton")).to_have_attribute("aria-pressed", "true")
    finally:
        context.close()


def row(page, id):
    return page.locator(f'#bookmarksContainer .bookmark[data-id="{id}"]')


def sidebar(page):
    if page.viewport_size["width"] < 700:
        page.locator("#toggleSidebarButton").click()


def look_for(page, words):
    page.locator("#toggleSidebarButton" if page.viewport_size["width"] < 700 else "#bookmarkSearchTrigger").click()
    page.locator("#chatSearch").fill(words)


def lease(page):
    page.evaluate("id => window.openBookmark(id)", on(LEASE))
    expect(page.locator("#agentAnswerBody")).to_contain_text("dritten Werktag")


@VIEWS
def test_the_search_finds_words_on_the_computer(browser, phase4_server, view):
    computer = Able()
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    try:
        look_for(page, "kaution")
        expect(page.locator("#bookmarksContainer .bookmark[data-id]:visible")).to_have_count(2)
        expect(row(page, on(LEASE))).to_contain_text("Kaution beträgt drei Monatsmieten")
        expect(row(page, SAVED[0]["id"])).to_contain_text("Kaution")
        expect(page.locator("#bookmarksSearchNote")).to_have_count(0)
        page.wait_for_timeout(300)
        shot(page, f"suche-fund-{suffix(view)}")
        assert computer.asked[-1] == ("search", {"query": "kaution"})
        row(page, on(LEASE)).locator("> p").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("dritten Werktag")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_a_computer_that_is_away_costs_one_quiet_line(browser, phase4_server, view):
    computer = Able()
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    try:
        page.wait_for_function("() => (window.bookmarksData || []).length >= 5")
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load()")
        look_for(page, "kaution")
        expect(page.locator("#bookmarksContainer .bookmark[data-id]:visible")).to_have_count(1)
        expect(page.locator("#bookmarksSearchNote")).to_have_text("MacBook Pro ist nicht erreichbar. Die Chats dort findest du nur über ihren Namen.")
        page.wait_for_timeout(300)
        shot(page, f"suche-computer-aus-{suffix(view)}")
        assert not [call for call in computer.asked if call[0] == "search"]
    finally:
        context.close()


@VIEWS
def test_a_browser_that_never_met_the_computer_says_where_its_chats_are(browser, phase4_server, view):
    computer = Able(online=False)
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    try:
        sidebar(page)
        note = page.locator("#planChatsAway")
        expect(note).to_have_text("Chats auf MacBook Pro erscheinen, sobald der Computer erreichbar ist.")
        assert page.evaluate("() => document.getElementById('bookmarksContainer').lastElementChild.id") == "planChatsAway"
        page.wait_for_timeout(300)
        shot(page, f"liste-computer-aus-{suffix(view)}")
        page.locator("#chatSearch").evaluate("(field) => { field.value = 'Kaution'; field.dispatchEvent(new Event('input', { bubbles: true })); }")
        # Nobody looked there, so the search says it as well.
        expect(row(page, SAVED[0]["id"])).to_contain_text("Kaution")
        expect(note).to_be_visible()
        expect(page.locator("#bookmarksSearchNote")).to_have_count(0)
        page.locator("#chatSearch").evaluate("(field) => { field.value = ''; field.dispatchEvent(new Event('input', { bubbles: true })); }")
        expect(note).to_be_visible()
        computer.devices[0]["online"] = True
        page.evaluate("() => App.connect.load({ force: true })")
        expect(row(page, on(LEASE))).to_be_visible()
        expect(note).to_have_count(0)
    finally:
        context.close()


@VIEWS
def test_a_question_on_the_side_stays_beside_the_chat(browser, phase4_server, view):
    computer = Able()
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        lease(page)
        seen = leaks(page)
        page.locator("#sideChatButton").click()
        panel = page.locator("#sideChat")
        field = panel.locator(".side-chat-input")
        expect(field).to_be_focused()
        field.fill("Ist das üblich?")
        panel.locator(".side-chat-send").click()
        page.wait_for_function("() => window.__asked?.length === 1")
        asked = page.evaluate("window.__asked[0]")
        assert asked["url"] == f"/connect/d/{MAC}/agent" and asked["body"]["chat_id"] == SIDE and "project" not in asked["body"]
        answer = "Ja, drei Monatsmieten sind die Obergrenze."
        done = turn(0xa, "Ist das üblich?", answer, "claude", temporary=True, client_request_id=asked["body"]["client_request_id"])
        frame(page, "accepted", chat_id=SIDE, turn_id=done["id"])
        frame(page, "final", response=answer, turn=done, chat_id=SIDE, turn_id=done["id"], temporary=True)
        page.evaluate("() => window.__end()")
        expect(panel.locator(".consensus-answer-body")).to_contain_text("Obergrenze")
        expect(panel.locator(".plan-check-press")).to_have_count(0)
        page.wait_for_timeout(700)
        shot(page, f"nebenbei-{suffix(view)}")
        if view[0] < 700:
            for width in (390, 320):
                page.set_viewport_size({"width": width, "height": 844})
                page.wait_for_timeout(200)
                even(panel, page)
            shot(page, f"nebenbei-320-{view[2]}")
        # In no list, and no word of it at consens.
        assert page.evaluate("id => !(window.bookmarksData || []).some(item => item.id === id)", on(SIDE))
        assert not [path for _, path, body in seen if not path.startswith("/connect/") and ("üblich" in body or SIDE in body or SIDE in path)]
    finally:
        context.close()


def test_the_reviewer_menu_clears_the_jump_to_latest_in_landscape(browser, phase4_server):
    computer = Able()
    computer.turns[LEASE] = [TURNS[0], turn(2, "Und in Paragraf 4?",
                                         "Die Miete ist am dritten Werktag fällig.\n\n" + "Ein Absatz.\n\n" * 22, "claude")]
    context, page = open_app(browser, phase4_server, computer, PHONE_DARK, handheld=True)
    try:
        lease(page)
        page.set_viewport_size({"width": 480, "height": 320})
        page.evaluate("""() => {
            dispatchEvent(new WheelEvent("wheel", {deltaY: -200}));
            scrollTo(0, 0);
        }""")
        latest = page.locator(".chat-scroll-latest")
        expect(latest).to_be_visible()
        expect(latest).to_have_css("opacity", "1")
        more = page.locator("#threadHistory .plan-check-more").first
        arrow = latest.bounding_box()
        page.evaluate("y => scrollBy(0, y)", more.bounding_box()["y"] - arrow["y"] + 4)
        box = more.bounding_box()
        assert box["y"] < arrow["y"] + 20 < box["y"] + box["height"]
        # The arrow's hit area reaches two pixels beyond its visible edge.
        assert box["x"] + box["width"] <= arrow["x"] - 2
        page.touchscreen.tap(box["x"] + box["width"] - 3, box["y"] + 22)
        expect(more).to_have_attribute("aria-expanded", "true")
    finally:
        context.close()


@VIEWS
def test_an_answer_goes_on_in_a_chat_of_its_own(browser, phase4_server, view):
    computer = Able()
    computer.turns[LEASE] = [*TURNS, turn(3, "Und die Nebenkosten?", "Sie sind am dritten Werktag mit fällig.", "claude")]
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        lease(page)
        seen = leaks(page)
        # Changing the second question: the chat up to the first, and its words in the field.
        bubble = page.locator("#threadHistory .thread-history-question", has_text="Paragraf 4")
        if view[0] < 700:
            pressed = bubble.locator(".thread-ask-bubble")
            box = pressed.bounding_box()
            point = {"pointerType": "touch", "isPrimary": True, "clientX": box["x"] + 20, "clientY": box["y"] + 20}
            pressed.dispatch_event("pointerdown", point)
            page.wait_for_timeout(600)
            pressed.dispatch_event("pointerup", point)
            page.locator('.thread-ask-menu [data-action="edit"]').click()
        else:
            bubble.hover()
            bubble.locator(".thread-ask-edit").click()
        expect(page.locator("#questionInput")).to_have_value("Und in Paragraf 4?")
        expect(page.locator("#agentAnswerBody")).to_contain_text("drei Monatsmieten")
        expect(page.locator("#appToasts")).to_contain_text("Dateien auf deinem Computer bleiben, wie sie jetzt sind.")
        assert computer.asked == [("branch", LEASE, {"turn_id": TURNS[0]["id"]})]
        shot(page, f"neuer-chat-{suffix(view)}")
        if view[0] < 700:
            page.locator("#appToasts > *").first.wait_for(state="hidden", timeout=15000)
            for width in (390, 320):
                page.set_viewport_size({"width": width, "height": 844})
                page.wait_for_timeout(200)
                expect(page.locator("#agentAnswer .plan-check-press")).to_be_visible()
                even(page.locator("#agentAnswer"), page)
                named(page)
            shot(page, f"neuer-chat-320-{view[2]}")
        assert page.evaluate("() => (window.__asked || []).length") == 0, "nothing begins by itself"
        assert not [path for _, path, _ in seen if (LEASE in path or COPY in path) and not path.startswith("/connect/")]
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_a_project_chat_can_be_restored_when_the_cloud_archive_fails(browser, phase4_server, view):
    computer = Able()
    chat = next(item for item in computer.chats if item["id"] == LEASE)
    computer.chats.remove(chat)
    computer.archive.append({**chat, "archived": True, "archived_at": _iso()})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        page.route(re.compile(r"^https?://[^/]+/bookmarks/archived(\?|$)"), lambda route: _json(route, {"error": "busy"}, status=503))
        page.evaluate("() => App.commands.run('archive')")
        archive = page.locator("#chatArchiveDialog")
        entry = archive.locator(f'li[data-id="{on(LEASE)}"]')
        expect(entry).to_be_visible()
        expect(archive.locator(".chat-archive-status")).to_contain_text("consens.io")
        archive.locator(".chat-archive-search").fill("Mietvertrag")
        if view[0] < 700:
            entry.locator(".chat-archive-more").click()
            archive.locator('.chat-archive-menu [data-action="unarchive"]').click()
        else:
            entry.locator(".chat-archive-restore").click()
        expect(entry).to_have_count(0)
        assert computer.asked.count(("archive", LEASE, False)) == 1
        archive.locator(".chat-archive-close").click()
        sidebar(page)
        row(page, on(LEASE)).locator("> p").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("dritten Werktag")
    finally:
        context.close()


@VIEWS
def test_chats_of_both_kinds_are_settled_together(browser, phase4_server, view):
    computer = Able()
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        sidebar(page)
        page.wait_for_function("() => (window.bookmarksData || []).length >= 5")
        row(page, on(COSTS)).locator(".bookmark-menu-button").dispatch_event("click", {"detail": 1})
        page.locator('.bookmark-menu-item[data-action="select"]').click()
        row(page, SAVED[1]["id"]).locator("> p").click()
        bar = page.locator(".chat-select-bar")
        expect(bar.locator(".chat-select-count")).to_contain_text("2")
        expect(bar.locator('[data-action="move"]'), "there is no project to move them to").to_have_count(0)
        page.wait_for_timeout(300)
        shot(page, f"auswahl-{suffix(view)}")
        bar.locator('[data-action="settle"]').click()
        expect(row(page, on(COSTS))).to_have_count(0)
        expect(row(page, SAVED[1]["id"])).to_have_count(0)
        expect(page.locator("#appToasts")).to_be_visible()
        assert ("archive", COSTS, True) in computer.asked
        assert [body["ids"] for kind, body in [call for call in computer.asked if call[0] == "bulk"]] == [[SAVED[1]["id"]]]
        page.evaluate("() => App.commands.run('archive')")
        archive = page.locator("#chatArchiveDialog")
        expect(archive.locator("li[data-id]")).to_have_count(2)
        expect(archive.locator(f'li[data-id="{on(COSTS)}"]')).to_contain_text("Ausgaben für November")
        page.wait_for_timeout(300)
        shot(page, f"archiv-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_a_waiting_message_can_be_taken_back_or_changed(browser, phase4_server, view):
    computer = Able(read=["Zu spät"])
    context, page = open_app(browser, phase4_server, computer, view)
    field = page.locator("#questionInput")
    try:
        pick(page, OPUS)
        ask(page, "Fass den Vertrag zusammen")
        chat = page.evaluate("window.__asked[0].body.chat_id")
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        frame(page, "activity", version=1, step_id="completion:0", kind="status", id="completion:0/status", status="working", text="Working")
        waiting = page.locator("#agentAnswerActivity .agent-user-message")

        def say(words):
            field.click()
            field.fill(words)
            page.locator("#sendButton").click()
            expect(waiting.filter(has_text=words).locator(".agent-user-message-state")).to_contain_text("vor dem nächsten Schritt")

        def change(message, action):
            """The words under it, or on the phone the menu a tap opens."""
            if view[0] < 700:
                message.locator(".agent-user-message-menu").tap()
                page.locator(f'.thread-ask-menu [data-action="{action}"]').tap()
            else:
                message.hover()
                message.locator(f'[data-change="{action}"]').click()

        say("Lass die Nebenkosten weg")
        say("Und bitte als Liste mit den Fristen, damit ich sie in den Kalender eintragen kann")
        page.wait_for_timeout(300)
        shot(page, f"wartet-{suffix(view)}")
        first = waiting.filter(has_text="Nebenkosten")
        expect(first.locator("[data-change]")).to_have_count(2)
        change(first, "remove")
        expect(first).to_have_count(0)
        expect(field).to_have_value("")
        # Editing has its own field. An unrelated draft must survive both
        # a successful replacement and a race with the agent reading it.
        field.fill("Noch etwas")
        second = waiting.filter(has_text="Fristen")
        dialog = page.locator("dialog.agent-note-editor")
        editor = dialog.locator("textarea")
        change(second, "edit")
        expect(editor).to_have_value("Und bitte als Liste mit den Fristen, damit ich sie in den Kalender eintragen kann")
        editor.fill("Nur die Termine")
        dialog.locator(".confirm-accept").click()
        expect(dialog).to_have_count(0)
        expect(second).to_have_count(0)
        expect(waiting.filter(has_text="Nur die Termine").locator(".agent-user-message-state")).to_contain_text("vor dem nächsten Schritt")
        expect(field).to_have_value("Noch etwas")
        shot(page, f"geaendert-{suffix(view)}")
        say("Zu spät")
        field.fill("Mein Entwurf")
        late = waiting.filter(has_text="Zu spät")
        change(late, "edit")
        editor.fill("Ungesendete Korrektur")
        dialog.locator(".confirm-accept").click()
        expect(dialog.locator('[role="status"]')).to_contain_text("Diese Nachricht lässt sich nicht mehr ändern")
        expect(editor).to_have_value("Ungesendete Korrektur")
        dialog.locator(".confirm-cancel").click()
        expect(dialog).to_have_count(0)
        expect(late.locator("[data-change]")).to_have_count(0)
        expect(late).to_have_count(1)
        expect(field).to_have_value("Mein Entwurf")
        assert [call[1] for call in computer.asked] == ["Lass die Nebenkosten weg", "Und bitte als Liste mit den Fristen, damit ich sie in den Kalender eintragen kann", "Zu spät"]
        assert page.evaluate("window.__asked.length") == 1
        assert [note["text"] for note in computer.notes] == [
            "Lass die Nebenkosten weg", "Und bitte als Liste mit den Fristen, damit ich sie in den Kalender eintragen kann",
            "Nur die Termine", "Zu spät",
        ]
        assert len({note["note_id"] for note in computer.notes}) == 4
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_message_that_waits_for_the_computer_stays_with_its_chat(browser, phase4_server, view):
    """Going on elsewhere from an earlier question takes nothing along that
    waits, and the message goes out once, where it was written."""
    computer = Both()
    computer.turns[LEASE] = [*TURNS, turn(3, "Und die Nebenkosten?", "Sie sind am dritten Werktag mit fällig.", "claude")]
    context, page = open_away(browser, phase4_server, computer, view)
    field = page.locator("#questionInput")
    try:
        lease(page)
        computer.switch(page, False)
        write(page, "Und die Garage?")
        waiting = page.locator(WAITING)
        expect(waiting).to_contain_text("Wartet auf deinen Computer")
        expect(waiting.locator(".agent-queue-edit")).to_be_visible()
        page.wait_for_timeout(300)
        shot(page, f"wartet-auf-computer-{suffix(view)}")
        # Back, but busy: it waits on while the user goes elsewhere.
        computer.switch(page, True)
        page.evaluate("() => App.chatBranch.edit(document.querySelectorAll('#threadHistory .thread-history-question')[1])")
        expect(field).to_have_value("Und in Paragraf 4?")
        expect(page.locator("#agentAnswerBody")).to_contain_text("drei Monatsmieten")
        expect(waiting).to_have_count(0)
        assert computer.begun == []
        computer.busy = False
        page.evaluate("() => App.connect.load({ force: true })")
        for _ in range(120):
            if computer.begun:
                break
            page.wait_for_timeout(100)
        page.evaluate("() => App.connect.load({ force: true })")
        page.wait_for_timeout(500)
        assert [(body["chat_id"], body["question"]) for body in computer.begun] == [(LEASE, "Und die Garage?")]
        expect(field).to_have_value("Und in Paragraf 4?")
        assert page.evaluate("() => App.agentChat.openChat()") == on(COPY)
    finally:
        context.close()


class Damaged(Able):
    """One chat's file cannot be read any more, and one of its two messages neither."""

    def reach(self, route):
        path = urlsplit(route.request.url).path.split("/", 4)[4]
        self.chats = [{**chat, "damaged": True} if chat["id"] == LEASE else chat for chat in self.chats]
        if path == f"bookmarks/{LEASE}/conversation":
            return _json(route, {"status": "success", "chat_id": LEASE, "turns": TURNS[1:], "has_more": False, "next_cursor": None,
                                 "running": None, "damaged": 1})
        return super().reach(route)


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_a_damaged_chat_stays_and_says_so_and_can_be_deleted(browser, phase4_server, view):
    computer = Damaged()
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    try:
        page.wait_for_function("() => (window.bookmarksData || []).length >= 5")
        lease(page)
        expect(page.locator("body")).to_contain_text("Einige Nachrichten dieses Chats sind auf deinem Computer beschädigt")
        expect(page.locator("body")).to_contain_text("Du kannst ihn lesen oder löschen, aber nicht fortsetzen.")
        expect(page.locator(".plan-check-press, .agent-branch-pill")).to_have_count(0)
        shot(page, f"beschaedigt-{suffix(view)}")
        sidebar(page)
        expect(row(page, on(LEASE))).to_have_class(re.compile(r"\bis-away\b"))
        shot(page, f"beschaedigt-liste-{suffix(view)}")
        page.evaluate("id => window.deleteBookmark(id)", on(LEASE))
        expect(row(page, on(LEASE))).to_have_count(0)
        assert LEASE not in [chat["id"] for chat in computer.chats]
    finally:
        context.close()


def test_an_offline_draft_is_still_in_the_archived_chat(browser, phase4_server):
    computer = Both()
    context, page = open_away(browser, phase4_server, computer)
    try:
        row(page, on(LEASE)).locator("> p").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("dritten Werktag")
        computer.switch(page, False)
        field = page.locator("#questionInput")
        field.fill("Wie sieht es im Januar aus?")
        page.locator("#newRunButton").click()
        computer.switch(page, True)
        page.evaluate("id => App.bookmarkUi.settleChats([id])", on(LEASE))
        assert ("archive", LEASE, True) in computer.asked
        page.evaluate("() => App.commands.run('archive')")
        page.locator(f'#chatArchiveDialog li[data-id="{on(LEASE)}"] .chat-archive-open').click()
        expect(field).to_have_value("Wie sieht es im Januar aus?")
        assert computer.begun == []
        expect(page.locator(WAITING)).to_have_count(0)
    finally:
        context.close()
