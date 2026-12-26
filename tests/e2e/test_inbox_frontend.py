"""The sidebar as an inbox (static/js/inbox.js) and the page All chats: what
needs the person, what runs, what they read today, and every other chat."""
import json
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect

from test_connect_frontend import (  # noqa: F401 - pytest finds phase4_server here
    DARK, DESKTOP, PHONE, PHONE_DARK, _iso, _json, chat_row, open_app, phase4_server, shot, suffix, turn,
)
from test_connect_tasks_frontend import TASKS, sidebar, task
from test_plan_chat_projects_frontend import Shelf, TAX, folder, pull

FLIGHT, HOUSE, TRAIN, TRAM, TARIFF = "f" * 32, "e" * 32, "d" * 32, "c" * 32, "b" * 32
ANSWER = "Der Flug am 12. März ist 38 € günstiger. TAP fliegt ab München."


def saved(chat, title, **more):
    return {**chat_row(1, title, **more), "id": chat, "chat_id": chat, "has_consensus": True}


class Inbox(Shelf):
    """An account with the inbox: chats at consens, chats on its Mac, settled ones."""

    def __init__(self):
        super().__init__(chats=[chat_row(1, "Mietvertrag prüfen", provider="claude", timestamp=_iso(minutes=-3)),
                                chat_row(2, "App für meine Ausgaben", provider="claude", timestamp=_iso(days=-3)),
                                chat_row(3, "Balkonkraftwerk", provider="claude", timestamp=_iso(days=-5))])
        self.saved = [saved(HOUSE, "Wärmepumpe im Altbau", timestamp=_iso(minutes=-90)),
                      saved(TRAIN, "Nachtzug oder Flug", timestamp=_iso(days=-3)),
                      saved("a" * 32, "Belege sortieren", timestamp=_iso(days=-4), project_id=TAX)]
        self.unread = [saved(FLIGHT, "Flüge nach Lissabon", timestamp=_iso(days=-20), news="done", news_turn="1" * 32, gist=ANSWER)]
        self.settled = [saved(TRAM, "Tram in München", timestamp=_iso(days=-6), archived=True),
                        saved(TARIFF, "Stromtarif wechseln", timestamp=_iso(days=-40), archived=True)]
        self.seen, self.settles = [], []

    def routes(self):
        routes = super().routes()
        listed = next(key for key in routes if isinstance(key, re.Pattern) and "bookmarks" in key.pattern)
        return {**routes,
                "**/user_status": lambda route: _json(route, {"tier": "free", "is_pro": False, "agent_access": True, "ai_consent": True,
                                                              "connect": {"claude": True, "chatgpt": True}, "inbox": True}),
                listed: lambda route: _json(route, {
                    "status": "success", "bookmarks": self.saved, "pinned": [], "inbox": self.unread, "settled": self.settled,
                    "has_more": False, "next_cursor": None, "projects": [{"id": TAX, "name": "Steuer 2026", "instructions": False}]}),
                re.compile(r"^https?://[^/]+/bookmarks/"): self.chat}

    def chat(self, route):
        path = urlsplit(route.request.url).path
        if path == "/bookmarks/search":
            hit = {"bookmark_id": TARIFF, "turn_id": "1" * 32, "place": "answer", "before": "Der alte Tarif der Stadtwerke ", "match": "München", "after": " endet im Januar."}
            return _json(route, {"results": [hit] if "münchen" in route.request.post_data_json["query"] else []})
        if path == "/bookmarks/bulk":
            asked = route.request.post_data_json
            self.settles.append((asked["action"], asked["ids"]))
            return _json(route, {"status": "success", "done": asked["ids"], "failed": [], "missing": []})
        chat = path.split("/")[2]
        if path.endswith("/seen"):
            self.seen.append((chat, route.request.post_data_json["turn_id"]))
            return _json(route, {"status": "success", "seen": True})
        if path.endswith("/archive"):
            self.settles.append(chat)
            return _json(route, {"status": "success", "bookmark": {"id": chat, "archived": True}})
        if path.endswith("/conversation"):
            return _json(route, {"status": "success", "chat_id": chat, "turns": [turn(0x1, "Wann?", ANSWER) | {"id": "1" * 32}],
                                 "has_more": False, "next_cursor": None, "running": None})
        row = next(row for row in self.saved + self.unread + self.settled if row["id"] == chat)
        return _json(route, {"status": "success", "bookmark": {**row, "responses": {"consensus": ANSWER}}})


def work():
    return [task(1, "Mietvertrag prüfen", "failed", code="limit_reached", resets_at=_iso(hours=1)),
            task(2, "App für meine Ausgaben", step=None)]


def inbox(browser, server, view=DESKTOP, *, path="/app", tasks=None, more=(), computer_chats=()):
    computer = Inbox()
    computer.saved += more
    computer.chats += computer_chats
    context, page = open_app(browser, server, computer, view, path=path,
                             before=f"window.__firstTasks = {json.dumps(work() if tasks is None else tasks)};" + TASKS)
    sidebar(page)
    expect(page.locator("#bookmarksContainer .bookmark[data-inbox='you']").first).to_be_visible()
    page.wait_for_timeout(600)
    return context, page, computer


def shown(page):
    """The groups as they are seen, with their rows."""
    return page.evaluate("""() => {
      const found = {};
      let name = '';
      for (const node of document.querySelectorAll('#bookmarksContainer > *')) {
        if (!node.getClientRects().length) continue;
        if (node.matches('.chat-list-heading')) found[name = node.innerText.trim()] = [];
        else (found[name] ||= []).push(node.querySelector('p, .chat-project-name').textContent);
      }
      return found;
    }""")


def row(page, title):
    return page.locator("#bookmarksContainer .bookmark", has_text=title)


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_the_list_shows_what_needs_the_person_and_what_runs(browser, phase4_server, view):
    context, page, _ = inbox(browser, phase4_server, view)
    assert shown(page) == {"Für dich": ["Mietvertrag prüfen", "Flüge nach Lissabon"], "Läuft": ["App für meine Ausgaben"],
                           "Zuletzt": ["Wärmepumpe im Altbau"], "Projekte": ["Steuer 2026"]}
    expect(row(page, "Mietvertrag").locator(".inbox-end")).to_have_text("Fehler")
    expect(row(page, "Flüge").locator(".inbox-words")).to_have_text(ANSWER)
    expect(row(page, "App für").locator(".inbox-end")).to_have_text("6 Min.")
    expect(page.locator("#sidebarChats")).to_be_visible()
    expect(page.locator("#sidebarTasks")).to_be_hidden()
    heights = page.evaluate("() => [...document.querySelectorAll('#bookmarksContainer .bookmark')].filter(row => row.getClientRects().length).map(row => row.offsetHeight)")
    assert heights == ([64, 64, 44, 44] if view[0] < 700 else [54, 54, 36, 36])
    shot(page, f"inbox-{suffix(view)}")
    context.close()


def test_moving_a_recent_chat_is_immediate_and_folding_keeps_it_filed(browser, phase4_server):
    context, page, computer = inbox(browser, phase4_server)
    try:
        project = folder(page, TAX)
        toggle = project.locator(".chat-project-toggle")
        toggle.click()
        chat = row(page, "Wärmepumpe")
        expect(chat).to_have_attribute("data-inbox", "recent")
        # Keep the pointer over the list and the write in flight through the fold.
        pending = []
        page.route(f"**/bookmarks/{HOUSE}/project", lambda route: pending.append(route))
        with page.expect_request(f"**/bookmarks/{HOUSE}/project"):
            pull(page, chat, project)
        assert chat.evaluate("row => row.classList.contains('in-project') && !row.dataset.inbox && !row.classList.contains('is-folded')")
        toggle.click()
        expect(chat).to_have_class(re.compile("is-folded"))
        assert pending[0].request.post_data_json == {"project_id": TAX}
        next(item for item in computer.saved if item["id"] == HOUSE)["project_id"] = TAX
        _json(pending[0], {"status": "success"})
        page.mouse.move(900, 500)
        expect(chat).to_be_hidden()
        expect(chat).to_have_attribute("data-inbox", "")
        page.reload()
        expect(project).to_be_visible()
        expect(chat).to_have_class(re.compile("is-folded"))
        expect(chat).to_be_hidden()
        toggle.click()
        expect(chat).to_be_visible()
        expect(chat).to_have_class(re.compile("in-project"))
        expect(chat).to_have_attribute("data-inbox", "")
    finally:
        context.close()


def test_phone_filing_and_toggling_never_put_the_chat_back_in_recent(browser, phase4_server):
    context, page, computer = inbox(browser, phase4_server, PHONE_DARK)
    try:
        chat = row(page, "Wärmepumpe")
        toggle = folder(page, TAX).locator(".chat-project-toggle")
        expect(chat).to_have_attribute("data-inbox", "recent")
        pending = []
        path = f"**/bookmarks/{HOUSE}/project"
        page.route(path, lambda route: pending.append(route))
        toggle.tap()
        # The menu button is hidden on phones. Hold the row until its sheet opens.
        touch = context.new_cdp_session(page)
        box = chat.locator("p").bounding_box()
        point = {"x": box["x"] + 20, "y": box["y"] + box["height"] / 2}
        touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [point]})
        move = page.locator('.bookmark-menu-item[data-action="move"]')
        expect(move).to_be_visible()
        touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        move.tap()
        with page.expect_request(path):
            page.get_by_role("menuitemradio", name="Steuer 2026").tap()
        assert chat.evaluate("row => row.classList.contains('in-project') && !row.dataset.inbox")
        for attempt in range(3):
            toggle.tap()
            expect(chat).to_be_hidden()
            expect(chat).to_have_attribute("data-inbox", "")
            if attempt == 0:
                assert pending[0].request.post_data_json == {"project_id": TAX}
                next(item for item in computer.saved if item["id"] == HOUSE)["project_id"] = TAX
                _json(pending[0], {"status": "success"})
            toggle.tap()
            expect(chat).to_be_visible()
            expect(chat).to_have_class(re.compile("in-project"))
            expect(chat).to_have_attribute("data-inbox", "")
        assert len(pending) == 1
    finally:
        context.close()


def test_phone_folding_a_computer_folder_keeps_its_recent_chat_inside(browser, phase4_server):
    project = {"id": "8" * 12, "name": "consens.io", "access": "folder", "keyed": True}
    local = chat_row(4, "Startseite prüfen", provider="claude", timestamp=_iso(minutes=-1), project=project)
    context, page, _ = inbox(browser, phase4_server, PHONE, computer_chats=[local])
    try:
        toggle = page.locator("#bookmarksContainer .chat-project", has_text="consens.io").locator(".chat-project-toggle")
        chat = row(page, "Startseite prüfen")
        expect(toggle).to_be_visible()
        for _ in range(3):
            expect(chat).to_be_hidden()
            expect(chat).to_have_attribute("data-inbox", "")
            toggle.tap()
            expect(chat).to_be_visible()
            expect(chat).to_have_class(re.compile("in-project"))
            expect(chat).to_have_attribute("data-inbox", "")
            toggle.tap()
        expect(chat).to_be_hidden()
        expect(chat).to_have_attribute("data-inbox", "")
    finally:
        context.close()


def test_a_new_run_in_a_project_never_appears_in_recent_or_running(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    try:
        project = folder(page, TAX)
        project.hover()
        project.locator(".chat-project-new").click()
        page.evaluate("""() => {
          const projectId = App.chatProjects.armed();
          window.__newChat = App.runRegistry.create({question: 'New receipts', bookmarkId: 'new-receipts',
            config: {executionMode: 'agent', projectId}});
          App.runRegistry.setStatus(__newChat.runId, 'running');
        }""")
        chat = page.locator('#bookmarksContainer .bookmark[data-id="new-receipts"]')
        expect(chat).to_be_visible()
        expect(chat).to_have_attribute("data-project-id", TAX)
        expect(chat).to_have_attribute("data-inbox", "")
        expect(chat).to_have_class(re.compile("in-project"))
        clock = chat.locator(".task-time")
        expect(chat.locator(".run-entry-status")).to_be_hidden()
        expect(clock).to_be_visible()
        expect(clock).to_have_text(re.compile(r"^\d+ Sek\.$"))
        toggle = project.locator(".chat-project-toggle")
        toggle.click()
        page.mouse.move(900, 500)
        expect(chat).to_be_hidden()
        expect(chat).to_have_attribute("data-inbox", "")
        page.evaluate("() => { const now = Date.now; Date.now = () => now() + 60000; }")
        toggle.click()
        expect(clock).to_be_visible()
        expect(clock).to_have_text("1 Min.")
        expect(chat).to_have_attribute("data-inbox", "")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_a_running_chat_counts_beside_its_name(browser, phase4_server, view):
    """Seconds in the first minute, then minutes; the name stands still beside them."""
    tasks = [task(1, "Mietvertrag prüfen", "failed", code="limit_reached"), task(2, "App für meine Ausgaben", since=_iso()),
             task(3, "Balkonkraftwerk", provider="chatgpt", since=_iso(minutes=-72))]
    context, page, _ = inbox(browser, phase4_server, view, tasks=tasks)
    new, long = (row(page, title) for title in ("App für", "Balkonkraftwerk"))
    expect(new.locator(".inbox-end")).to_have_text(re.compile(r"^[1-9] Sek\.$"))
    expect(long.locator(".inbox-end")).to_have_text("1 Std. 12 Min.")
    wide = new.locator("p").bounding_box()["width"]
    page.evaluate("() => { const now = Date.now; Date.now = () => now() + 42000; }")
    expect(new.locator(".inbox-end")).to_have_text(re.compile(r"^[45]\d Sek\.$"))
    assert new.locator("p").bounding_box()["width"] == wide
    shot(page, f"inbox-uhr-{suffix(view)}")
    page.evaluate("() => { const now = Date.now; Date.now = () => now() + 45000; }")
    expect(new.locator(".inbox-end")).to_have_text("1 Min.")
    assert new.locator("p").bounding_box()["width"] == wide
    context.close()


def test_a_read_answer_stays_until_the_next_chat_and_then_stands_under_recent(browser, phase4_server):
    context, page, computer = inbox(browser, phase4_server)
    row(page, "Flüge").locator("p").click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("38 €")
    page.mouse.move(900, 500)
    expect(row(page, "Flüge")).to_have_attribute("data-inbox-read", "true")
    assert computer.seen == [(FLIGHT, "1" * 32)]
    assert shown(page)["Für dich"] == ["Mietvertrag prüfen", "Flüge nach Lissabon"]
    shot(page, "inbox-gelesen")
    row(page, "Wärmepumpe").locator("p").click()
    page.wait_for_timeout(700)
    assert "Flüge nach Lissabon" in shown(page)["Für dich"], "nothing moves under the pointer"
    page.mouse.move(900, 500)
    page.wait_for_timeout(700)
    assert shown(page)["Für dich"] == ["Mietvertrag prüfen"]
    assert set(shown(page)["Zuletzt"]) == {"Wärmepumpe im Altbau", "Flüge nach Lissabon"}
    assert computer.seen == [(FLIGHT, "1" * 32)]
    context.close()


def test_a_task_goes_from_running_to_for_you_and_never_beside_someone_who_types(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    page.locator("#questionInput").press_sequentially("Wie")
    page.evaluate("task => window.__tasks({ tasks: [task] })", task(2, "App für meine Ausgaben", "done", gist="Die App läuft."))
    page.wait_for_timeout(200)
    assert shown(page)["Läuft"] == ["App für meine Ausgaben"]
    expect(row(page, "App für")).to_have_attribute("data-inbox", "you", timeout=4000)
    page.wait_for_timeout(500)
    assert shown(page)["Für dich"] == ["Mietvertrag prüfen", "App für meine Ausgaben", "Flüge nach Lissabon"]
    expect(row(page, "App für").locator(".inbox-words")).to_have_text("Die App läuft.")
    assert page.locator("#questionInput").input_value() == "Wie"
    context.close()


def test_the_search_finds_the_earlier_and_the_settled_chats(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    page.locator("#bookmarkSearchTrigger").click()
    page.locator("#chatSearch").fill("münchen")
    expect(page.locator("#bookmarksContainer .inbox-old")).to_have_count(2)
    assert shown(page) == {"Frühere Chats": ["Tram in München", "Stromtarif wechseln"]}
    expect(page.locator(".inbox-old", has_text="Stromtarif").locator("mark")).to_have_text("München")
    shot(page, "inbox-suche")
    page.locator("#chatSearch").fill("flug")
    expect(page.locator("#bookmarksContainer .inbox-old")).to_have_count(0)
    page.locator("#chatSearch").fill("flüge")
    page.wait_for_timeout(400)
    assert shown(page) == {"Inbox": ["Flüge nach Lissabon"]}
    page.locator("#chatSearch").fill("tram")
    page.locator(".inbox-old", has_text="Tram").click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("38 €")
    page.locator("#chatSearch").press("Escape")
    page.wait_for_timeout(400)
    assert list(shown(page)) == ["Für dich", "Läuft", "Zuletzt", "Projekte"]
    context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_the_page_all_chats_has_every_chat_by_day(browser, phase4_server, view):
    context, page, _ = inbox(browser, phase4_server, view)
    page.locator("#sidebarChats").click()
    expect(page.locator("#chatsPage")).to_be_visible()
    expect(page.locator(".chats-row")).to_have_count(9)
    assert page.locator(".chats-row > p").all_text_contents()[-1] == "Stromtarif wechseln"
    page.wait_for_timeout(500)
    shot(page, f"inbox-alle-{suffix(view)}")
    page.locator("#chatsPageSearch").fill("münchen")
    expect(page.locator(".chats-row")).to_have_count(2)
    page.locator(".chats-row", has_text="Stromtarif").click()
    expect(page.locator("#chatsPage")).to_be_hidden()
    expect(page.locator("#agentAnswerBody")).to_contain_text("38 €")
    context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_every_old_chat_settles_at_once(browser, phase4_server, view):
    old = [saved("1a" * 16, "Balkon bepflanzen", timestamp=_iso(days=-9)), saved("1b" * 16, "Kündigung schreiben", timestamp=_iso(days=-45))]
    pinned = saved("1c" * 16, "Packliste", timestamp=_iso(days=-50), pinned=True, pinned_at=_iso(days=-50))
    context, page, computer = inbox(browser, phase4_server, view, more=[*old, pinned])
    page.locator("#sidebarChats").click()
    page.wait_for_timeout(500)
    page.locator("#chatsPageTidy").click()
    dialog = page.locator("#appConfirmDialog")
    expect(dialog.locator("h2")).to_have_text("2 alte Chats erledigen?")
    page.wait_for_timeout(400)
    shot(page, f"inbox-alte-frage-{suffix(view)}")
    dialog.get_by_role("button", name="Erledigen").click()
    notice = page.locator(".toast.is-shown")
    expect(notice).to_contain_text("2 Chats erledigt.")
    assert computer.settles == [("archive", [one["id"] for one in old])]
    expect(page.locator(".chats-row.is-settled")).to_have_count(4)
    page.wait_for_timeout(500)
    shot(page, f"inbox-alte-erledigt-{suffix(view)}")
    notice.get_by_role("button").first.click()
    expect(page.locator(".chats-row.is-settled")).to_have_count(2)
    assert computer.settles[-1] == ("unarchive", [one["id"] for one in old])
    context.close()


def test_the_page_opens_by_its_address(browser, phase4_server):
    computer = Inbox()
    context, page = open_app(browser, phase4_server, computer, path="/app/chats", before=TASKS)
    expect(page.locator("#chatsPage")).to_be_visible()
    expect(page.locator(".chats-row")).to_have_count(9)
    expect(page.locator("#sidebarChats")).to_have_attribute("aria-current", "page")
    context.close()


def test_the_check_settles_with_a_finger(browser, phase4_server):
    context, page, computer = inbox(browser, phase4_server, PHONE)
    row(page, "Flüge").locator(".bookmark-settle-button").tap()
    expect(row(page, "Flüge")).to_have_count(0)
    assert computer.settles == [FLIGHT]
    expect(page.get_by_text("Chat erledigt.", exact=True)).to_be_visible()
    shot(page, "inbox-erledigt-handy")
    context.close()


def test_the_check_stands_where_the_state_was(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    before = row(page, "Flüge").locator("p").bounding_box()
    row(page, "Flüge").hover()
    expect(row(page, "Flüge").locator(".bookmark-settle-button")).to_have_css("opacity", "1")
    expect(row(page, "Flüge").locator(".inbox-end")).to_have_css("opacity", "0")
    assert row(page, "Flüge").locator("p").bounding_box() == before
    page.wait_for_timeout(300)
    shot(page, "inbox-haken")
    row(page, "App für").hover()
    expect(row(page, "App für").locator(".bookmark-settle-button")).to_have_count(0)
    context.close()


def test_the_inbox_is_there_with_the_first_frame_of_the_next_visit(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    assert page.evaluate("() => JSON.parse(localStorage.getItem('consensio.inbox.v1')).uid") == "account-a"
    page.add_init_script("document.addEventListener('DOMContentLoaded', () => { window.__first = document.documentElement.classList.contains('is-inbox'); })")
    page.reload()
    page.wait_for_function("() => window.App?.inbox?.on()")
    assert page.evaluate("() => window.__first") is True
    context.close()
