"""The sidebar as an inbox (static/js/inbox.js) and the page All chats: what
needs the person, what runs, and below that every chat by date."""
import json
import re
import time
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect

from test_connect_frontend import (  # noqa: F401 - pytest finds phase4_server here
    DARK, DESKTOP, PHONE, PHONE_DARK, _iso, _json, chat_row, open_app, phase4_server, shot, suffix, turn,
)
from test_connect_tasks_frontend import TASKS, sidebar, task
from test_plan_chat_projects_frontend import TAX, Shelf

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
        self.seen, self.settles, self.cursor = [], [], None

    def routes(self):
        routes = super().routes()
        listed = next(key for key in routes if isinstance(key, re.Pattern) and "bookmarks" in key.pattern)
        return {**routes,
                "**/user_status": lambda route: _json(route, {"tier": "free", "is_pro": False, "agent_access": True, "ai_consent": True,
                                                              "connect": {"claude": True, "chatgpt": True}, "inbox": True}),
                listed: lambda route: _json(route, {
                    "status": "success", "bookmarks": self.saved, "pinned": [], "inbox": self.unread, "settled": self.settled,
                    "has_more": bool(self.cursor), "next_cursor": self.cursor, "projects": [{"id": TAX, "name": "Steuer 2026", "instructions": False}]}),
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
        if path.endswith("/snooze"):
            entry = next(item for item in self.unread + self.saved if item["id"] == chat)
            data = route.request.post_data_json
            assert data["version"] == entry.get("snooze_version", 0)
            entry.update(snooze_until=data["until"], snooze_version=data["version"] + 1)
            return _json(route, {"status": "success", "version": entry["snooze_version"]})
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


def inbox(browser, server, view=DESKTOP, *, path="/app", tasks=None, more=(), computer_chats=(), cursor=None):
    computer = Inbox()
    computer.cursor = cursor
    computer.saved += more
    computer.chats += computer_chats
    context, page = open_app(browser, server, computer, view, path=path,
                             before=f"window.__firstTasks = {json.dumps(work() if tasks is None else tasks)};" + TASKS)
    sidebar(page)
    expect(page.locator("#bookmarksContainer .bookmark[data-inbox='you']").first).to_be_visible()
    page.wait_for_timeout(600)
    return context, page, computer


def shown(page):
    """The groups as they are seen, with their rows, "#" before the one of a project."""
    return page.evaluate("""() => {
      const found = {};
      let name = '';
      for (const node of document.querySelectorAll('#bookmarksContainer > *')) {
        if (!node.getClientRects().length) continue;
        if (node.matches('.chat-list-heading')) found[name = node.firstChild.data.trim()] = [];
        else (found[name] ||= []).push(node.matches('.project-row') ? `# ${node.querySelector('.project-row-name').textContent}` : node.querySelector('p').textContent);
      }
      return found;
    }""")


# title -> what draws a green check on its row
GREEN = """() => {
  const probe = document.body.appendChild(document.createElement('i'));
  probe.style.color = 'var(--agree)';
  const agree = getComputedStyle(probe).color, found = {};
  probe.remove();
  for (const svg of document.querySelectorAll('#bookmarksContainer .bookmark > :is(.chat-sign, .bookmark-settle-button) > svg')) {
    const style = getComputedStyle(svg), host = svg.parentElement;
    if (!svg.getClientRects().length || style.visibility === 'hidden' || getComputedStyle(host).opacity === '0' || host.offsetWidth <= 1) continue;
    if (style.stroke === agree) found[host.parentElement.querySelector('p').textContent] = host.classList[0];
  }
  return found;
}"""


def row(page, title):
    return page.locator("#bookmarksContainer .bookmark", has_text=title)


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_the_list_shows_what_needs_the_person_and_what_runs(browser, phase4_server, view):
    context, page, _ = inbox(browser, phase4_server, view)
    assert shown(page) == {"Für dich": ["Mietvertrag prüfen", "Flüge nach Lissabon"], "Arbeitet": ["App für meine Ausgaben"],
                           "Heute": ["Wärmepumpe im Altbau"], "Letzte 7 Tage": ["Nachtzug oder Flug", "# Steuer 2026", "Balkonkraftwerk"]}
    expect(row(page, "Mietvertrag").locator(".chat-state")).to_have_text("Limit erreicht")
    # The "!" of a used-up plan keeps clear of the name and of the check to settle with.
    spent = row(page, "Mietvertrag")
    expect(spent.locator('.chat-sign[data-state="spent"] > svg')).to_be_visible()
    name, sign = (spent.locator(part).bounding_box() for part in ("> p", ".chat-sign"))
    assert name["x"] + name["width"] <= sign["x"]
    if view[0] < 700:
        settle = spent.locator(".bookmark-settle-button > svg").bounding_box()
        assert sign["x"] + sign["width"] + 4 <= settle["x"], (sign, settle)
    expect(row(page, "Flüge").locator(".chat-about")).to_have_attribute("title", ANSWER)
    expect(row(page, "App für").locator(".chat-state")).to_have_text("6 Min.")
    expect(row(page, "Belege").locator(".chat-place")).to_have_text("Steuer 2026")
    # Only what is done and unread has the green check; with a finger it is the one to settle with.
    green = page.evaluate(GREEN)
    assert green == {"Flüge nach Lissabon": "bookmark-settle-button" if view[0] < 700 else "chat-sign"}
    weights = [row(page, title).locator("p").evaluate("el => getComputedStyle(el).fontWeight") for title in ("Flüge", "Mietvertrag", "Wärmepumpe")]
    assert weights[0] == weights[1] != weights[2]
    expect(page.locator("#sidebarChats")).to_be_visible()
    expect(page.locator("#sidebarTasks")).to_be_hidden()
    heights = page.evaluate("() => [...document.querySelectorAll('#bookmarksContainer .bookmark')].filter(row => row.getClientRects().length).map(row => row.offsetHeight)")
    assert set(heights) == {58 if view[0] < 700 else 50}
    shot(page, f"inbox-{suffix(view)}")
    context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_a_chat_moved_into_a_project_goes_into_its_row(browser, phase4_server, view):
    context, page, _ = inbox(browser, phase4_server, view)
    try:
        chat, pending = row(page, "Wärmepumpe"), []
        path = f"**/bookmarks/{HOUSE}/project"
        page.route(path, lambda route: pending.append(route))
        chat.locator(".bookmark-menu-button").dispatch_event("click", {"detail": 1})
        page.locator('.bookmark-menu-item[data-action="move"]').click()
        with page.expect_request(path):
            page.get_by_role("menuitemradio", name="Steuer 2026").click()
        # At once, before the server has answered.
        expect(chat).to_be_hidden()
        assert pending[0].request.post_data_json == {"project_id": TAX}
        _json(pending[0], {"status": "success"})
        page.wait_for_timeout(400)
        # Its row stands where the newest of its chats stood.
        listed = shown(page)
        assert (listed["Heute"], listed["Letzte 7 Tage"]) == (["# Steuer 2026"], ["Nachtzug oder Flug", "Balkonkraftwerk"])
    finally:
        context.close()


def test_computer_stays_reachable_when_its_only_chat_is_in_for_you(browser, phase4_server):
    project = {"id": "8" * 12, "name": "consens.io", "access": "folder", "keyed": True}
    local = chat_row(4, "Startseite prüfen", provider="claude", timestamp=_iso(minutes=-1), project=project)
    failed = task(4, local["title"], "failed", code="limit_reached", resets_at=_iso(hours=1))
    context, page, computer = inbox(browser, phase4_server, tasks=[failed], computer_chats=[local])
    try:
        chat = row(page, local["title"])
        expect(chat).to_have_attribute("data-inbox", "you")
        expect(chat).not_to_have_class(re.compile("is-away"))
        expect(chat).to_be_visible()
        expect(chat.locator(".chat-place")).to_have_text(project["name"])
        computer.devices = [{**item, "online": False} for item in computer.devices]
        page.evaluate("() => App.connect.load({ force: true })")
        expect(chat).to_have_class(re.compile("is-away"))
    finally:
        context.close()


def test_a_snoozed_account_chat_stays_hidden_beside_its_project_and_rests_there(browser, phase4_server):
    reminder = saved("9" * 32, "Belege prüfen", timestamp=_iso(minutes=-1), project_id=TAX,
                     snooze_until=int(time.time() * 1000) + 3600000, snooze_version=1)
    context, page, _ = inbox(browser, phase4_server, more=[reminder])
    try:
        chat = row(page, reminder["title"])
        expect(chat).to_have_count(1)
        page.evaluate("id => App.watch.openProject(id)", TAX)
        # In its project it is one of the chats of before, and nothing that waits for anybody.
        expect(page.locator("#projectPageLatest .project-from-name")).to_have_text(["Belege prüfen", "Belege sortieren"])
        expect(page.locator("#projectPageAsks > *, #projectPageWorking > *")).to_have_count(0)
        expect(page.locator(".project-row", has_text="Steuer 2026")).to_be_visible()
        expect(chat).to_be_hidden()
        page.locator("#sidebarChats").click()
        expect(page.locator(".chats-reminder")).to_be_visible()
    finally:
        context.close()


def test_a_new_run_in_a_project_brings_its_row_above(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    try:
        page.evaluate("id => App.chatProjects.newChat(id)", TAX)
        page.evaluate("""() => {
          const projectId = App.chatProjects.armed();
          window.__newChat = App.runRegistry.create({question: 'New receipts', bookmarkId: 'new-receipts',
            config: {executionMode: 'agent', projectId}});
          App.runRegistry.setStatus(__newChat.runId, 'running');
        }""")
        project = page.locator(".project-row", has_text="Steuer 2026")
        page.mouse.move(900, 500)
        expect(project).to_have_attribute("data-state", "works")
        expect(project.locator(".chat-state")).to_have_text("Arbeitet")
        expect(project.locator(".chat-sign.spinner")).to_be_visible()
        expect(page.locator('#bookmarksContainer .bookmark[data-id="new-receipts"]')).to_be_hidden()
        heading = project.evaluate("node => { while (!node.matches('.chat-list-heading')) node = node.previousElementSibling; return node.dataset.group; }")
        assert heading == "running"
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_a_running_chat_counts_beside_its_name(browser, phase4_server, view):
    """Seconds in the first minute, then minutes; name and plan stand still beside them."""
    tasks = [task(1, "Mietvertrag prüfen", "failed", code="limit_reached"), task(2, "App für meine Ausgaben", since=_iso()),
             task(3, "Balkonkraftwerk", provider="chatgpt", since=_iso(minutes=-72))]
    context, page, _ = inbox(browser, phase4_server, view, tasks=tasks)
    new, long = (row(page, title) for title in ("App für", "Balkonkraftwerk"))
    expect(new.locator(".chat-state")).to_have_text(re.compile(r"^[1-9] Sek\.$"))
    expect(long.locator(".chat-state")).to_have_text("1 Std. 12 Min.")
    wide = new.locator("p").bounding_box()["width"]
    page.evaluate("() => { const now = Date.now; Date.now = () => now() + 42000; }")
    expect(new.locator(".chat-state")).to_have_text(re.compile(r"^[45]\d Sek\.$"))
    assert new.locator("p").bounding_box()["width"] == wide
    shot(page, f"inbox-uhr-{suffix(view)}")
    page.evaluate("() => { const now = Date.now; Date.now = () => now() + 45000; }")
    expect(new.locator(".chat-state")).to_have_text("1 Min.")
    assert new.locator("p").bounding_box()["width"] == wide
    context.close()


def test_a_read_answer_stays_until_the_next_chat_and_then_goes_to_its_date(browser, phase4_server):
    context, page, computer = inbox(browser, phase4_server)
    row(page, "Flüge").locator("p").click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("38 €")
    page.mouse.move(900, 500)
    expect(row(page, "Flüge")).not_to_have_attribute("data-task", re.compile("."))
    assert computer.seen == [(FLIGHT, "1" * 32)]
    assert page.evaluate(GREEN) == {}, "read, so the check is gone"
    assert shown(page)["Für dich"] == ["Mietvertrag prüfen", "Flüge nach Lissabon"]
    shot(page, "inbox-gelesen")
    row(page, "Wärmepumpe").locator("p").click()
    page.wait_for_timeout(700)
    assert "Flüge nach Lissabon" in shown(page)["Für dich"], "nothing moves under the pointer"
    page.mouse.move(900, 500)
    page.wait_for_timeout(700)
    assert shown(page)["Für dich"] == ["Mietvertrag prüfen"]
    assert "Flüge nach Lissabon" in shown(page)["Letzte 30 Tage"]
    assert computer.seen == [(FLIGHT, "1" * 32)]
    context.close()


def test_our_own_used_up_allowance_is_said_until_the_chat_is_opened(browser, phase4_server):
    spent, broken = (saved(number * 32, title, timestamp=_iso(hours=-1), news="failed", news_turn="1" * 32, **more)
                     for number, title, more in (("8", "Umzug planen", {"news_spent": True}), ("9", "Fahrrad kaufen", {})))
    context, page, computer = inbox(browser, phase4_server, more=[spent, broken])
    sign = row(page, "Umzug").locator('.chat-sign[data-state="spent"] > svg')
    expect(sign).to_be_visible()
    expect(row(page, "Umzug").locator(".chat-state")).to_have_text("Limit erreicht")
    expect(row(page, "Umzug").locator(".chat-about")).to_have_attribute("title", "Dein Tageskontingent ist aufgebraucht")
    expect(row(page, "Fahrrad").locator(".chat-state")).to_have_text("Fehlgeschlagen")
    expect(row(page, "Fahrrad").locator('.chat-sign[data-state="failed"] > i')).to_be_visible()
    row(page, "Umzug").locator("p").click()
    page.mouse.move(900, 500)
    expect(sign).to_have_count(0)
    assert computer.seen == [("8" * 32, "1" * 32)]
    context.close()


def test_a_task_goes_from_running_to_for_you_and_never_beside_someone_who_types(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    page.locator("#questionInput").press_sequentially("Wie")
    page.evaluate("task => window.__tasks({ tasks: [task] })", task(2, "App für meine Ausgaben", "done", gist="Die App läuft."))
    page.wait_for_timeout(200)
    assert shown(page)["Arbeitet"] == ["App für meine Ausgaben"]
    expect(row(page, "App für")).to_have_attribute("data-inbox", "you", timeout=4000)
    page.wait_for_timeout(500)
    assert shown(page)["Für dich"] == ["Mietvertrag prüfen", "App für meine Ausgaben", "Flüge nach Lissabon"]
    expect(row(page, "App für").locator(".chat-about")).to_have_attribute("title", "Die App läuft.")
    assert page.locator("#questionInput").input_value() == "Wie"
    context.close()


def test_the_search_finds_the_earlier_and_the_settled_chats(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    page.locator("#bookmarkSearchTrigger").click()
    page.locator("#chatSearch").fill("münchen")
    expect(page.locator("#bookmarksContainer .inbox-old")).to_have_count(2)
    assert shown(page) == {"Frühere Chats": ["Tram in München", "Stromtarif wechseln"]}
    expect(page.locator(".inbox-old", has_text="Stromtarif").locator("mark")).to_have_text("München")
    # With the words found or without, as high as every other chat.
    assert page.locator(".inbox-old").evaluate_all("rows => rows.map(row => row.offsetHeight)") == [50, 50]
    shot(page, "inbox-suche")
    page.locator("#chatSearch").fill("flug")
    expect(page.locator("#bookmarksContainer .inbox-old")).to_have_count(0)
    page.locator("#chatSearch").fill("flüge")
    page.wait_for_timeout(400)
    assert shown(page) == {"Für dich": ["Flüge nach Lissabon"]}
    page.locator("#chatSearch").fill("tram")
    page.locator(".inbox-old", has_text="Tram").click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("38 €")
    page.locator("#chatSearch").press("Escape")
    page.wait_for_timeout(400)
    assert list(shown(page)) == ["Für dich", "Arbeitet", "Heute", "Letzte 7 Tage"]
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


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_sidebar_retries_a_partial_search_with_a_title_match(browser, phase4_server, view):
    context, page, _ = inbox(browser, phase4_server, view)
    try:
        if view[0] > 640:
            page.locator("#bookmarkSearchTrigger").click()
        field = page.locator("#chatSearch")
        failure = page.locator("#bookmarkSearchFailure")
        # A local title can match even when the answer containing the same word is missing.
        page.route(f"{phase4_server}/bookmarks/search", lambda route: _json(route, {}, 503), times=1)
        field.fill("münchen")
        # The translated text is already present while the first search is pending.
        expect(failure).to_be_visible()
        expect(failure).to_contain_text("konnten nicht durchsucht werden")
        expect(page.locator("#bookmarksSearchEmpty")).not_to_be_visible()
        expect(page.locator(".inbox-old")).to_have_count(1)
        shot(page, f"suche-unvollstaendig-{suffix(view)}")
        if view[0] > 640:
            field.press("Enter")
        else:
            failure.get_by_role("button", name="Noch einmal versuchen").tap()
        expect(page.locator(".inbox-old")).to_have_count(2)
        expect(failure).to_be_hidden()
        expect(field).to_be_focused()
        expect(field).to_have_value("münchen")
        found = page.locator(".inbox-old", has_text="Stromtarif")
        expect(found.locator("mark")).to_have_text("München")
        # A chat list that arrives meanwhile draws the same rows once more.
        page.evaluate("window.filterBookmarks(document.getElementById('chatSearch').value)")
        assert found.locator("mark").all_text_contents() == ["München"]
        shot(page, f"suche-wieder-da-{suffix(view)}")
        page.route(f"{phase4_server}/bookmarks/search", lambda route: _json(route, {}, 503), times=1)
        field.fill("keine passende überschrift")
        expect(failure).to_be_visible()
        expect(page.locator("#bookmarksSearchEmpty")).not_to_be_visible()
        field.fill("")
        expect(failure).to_be_hidden()
    finally:
        context.close()


def test_all_chats_retries_a_partial_search_without_losing_the_title_match(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    try:
        page.locator("#sidebarChats").click()
        # Both searches end in /bookmarks/search and either may arrive first.
        page.route("**/connect/d/*/bookmarks/search", lambda route: _json(route, {"results": [], "bookmarks": [], "next_cursor": None}))
        page.route(f"{phase4_server}/bookmarks/search", lambda route: _json(route, {}, 503), times=1)
        field = page.locator("#chatsPageSearch")
        field.fill("münchen")
        expect(page.locator("#chatsPageEmpty")).to_contain_text("konnten nicht durchsucht werden")
        expect(page.locator(".chats-row")).to_have_count(1)
        page.locator("#chatsPage").get_by_role("button", name="Noch einmal versuchen").click()
        expect(page.locator(".chats-row")).to_have_count(2)
        expect(field).to_be_focused()
        expect(field).to_have_value("münchen")
        expect(page.locator("#chatsPageEmpty")).to_be_hidden()
    finally:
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
    expect(notice).to_contain_text("2 Chats in „Alle Chats“")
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
    flight = row(page, "Flüge")
    check = flight.locator(".bookmark-settle-button").bounding_box()
    mark = flight.locator(".chat-plan").bounding_box()
    title = flight.locator(":scope > p").bounding_box()
    glyph = flight.locator(".bookmark-settle-button > svg").bounding_box()
    # The check stands on the name's line, the mark of the plan below it at the same end.
    assert title["x"] + title["width"] <= glyph["x"] and glyph["y"] + glyph["height"] <= mark["y"] + 1, (title, glyph, mark)
    assert abs(glyph["y"] + glyph["height"] / 2 - title["y"] - title["height"] / 2) < 2, (title, glyph)
    assert check["height"] >= 44 and check["width"] >= 44, check
    row(page, "Flüge").locator(".bookmark-settle-button").tap()
    expect(row(page, "Flüge")).to_have_count(0)
    assert computer.settles == [FLIGHT]
    expect(page.locator(".toast.is-shown").get_by_text("Jetzt in „Alle Chats“", exact=True)).to_be_visible()
    shot(page, "inbox-erledigt-handy")
    context.close()


CIRCLES = """() => {
  const list = document.getElementById('bookmarksContainer');
  const seen = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  return [...list.querySelectorAll('.bookmark.is-pickable')].filter(seen).map(row => {
    const box = row.getBoundingClientRect(), circle = getComputedStyle(row, '::after');
    // The circle is drawn from its middle.
    const middle = box.top + parseFloat(circle.top), half = parseFloat(circle.height) / 2;
    const marks = [...row.querySelectorAll('.chat-plan, .chat-sign.spinner, .chat-state:not(:empty), .bookmark-settle-button, .bookmark-menu-button')].filter(seen);
    return { name: row.querySelector('p').textContent, quiet: row.classList.contains('is-quiet'), place: row.querySelector('.chat-place').textContent, top: middle - half - box.top, bottom: middle + half,
             edge: box.right - parseFloat(circle.right), plan: marks.filter(node => node.matches('.chat-plan')).map(node => node.getBoundingClientRect().right),
             marks: marks.map(node => [node.className, node.getBoundingClientRect().top]) };
  });
}"""


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_the_circle_of_a_selection_covers_no_mark(browser, phase4_server, view):
    folder = {"id": "8" * 12, "name": "consens.io", "access": "folder", "keyed": True}
    context, page, _ = inbox(browser, phase4_server, view, computer_chats=[chat_row(9, "Ladezeit messen", provider="claude", project=folder, timestamp=_iso(minutes=-30))])
    page.evaluate("id => App.chatSelect.start(id)", FLIGHT)
    row(page, "Wärmepumpe").locator("> p").click()
    expect(page.locator(".bookmark.is-picked")).to_have_count(2)
    page.wait_for_timeout(300)
    shot(page, f"inbox-auswahl-{suffix(view)}")
    rows = page.evaluate(CIRCLES)
    assert len(rows) > 3 and {bool(each["place"]) for each in rows} == {True, False}
    for each in rows:
        assert each["top"] >= 4, each
        if each["quiet"]:
            # The selection circle occupies the mark's place in a centred row.
            assert not each["marks"] and not each["place"], each
            continue
        assert each["plan"], each
        assert all(top >= each["bottom"] + 2 for _, top in each["marks"]), each
        assert abs(each["edge"] - each["plan"][0]) < 1, each
    context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_all_that_is_only_news_settles_at_its_heading(browser, phase4_server, view):
    news = saved("1d" * 16, "Regal anbringen", timestamp=_iso(days=-1), news="done", news_turn="1" * 32, gist=ANSWER)
    context, page, computer = inbox(browser, phase4_server, view, more=[news])
    heading = page.locator(".chat-list-heading[data-group='you']")
    button = heading.locator(".chat-list-settle-all")
    if view is PHONE:
        expect(button).to_be_hidden()
        context.close()
        return
    before = heading.bounding_box()
    expect(button).to_have_css("opacity", "0")
    heading.hover()
    expect(button).to_have_css("opacity", "1")
    assert heading.bounding_box() == before
    shot(page, f"inbox-alle-{suffix(view)}")
    button.click()
    notice = page.locator(".toast.is-shown")
    expect(notice).to_contain_text("2 Chats in „Alle Chats“")
    expect(button).to_have_count(0)
    # What failed still wants something.
    assert list(shown(page).values())[0] == ["Mietvertrag prüfen"]
    assert (computer.settles[0][0], set(computer.settles[0][1])) == ("archive", {news["id"], FLIGHT})
    notice.get_by_role("button").first.click()
    expect(row(page, "Regal")).to_be_visible()
    context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_a_list_with_nothing_left_stays_empty(browser, phase4_server, view):
    context, page, _ = inbox(browser, phase4_server, view)
    page.evaluate("() => App.bookmarkUi.settleChats([...document.querySelectorAll('#bookmarksContainer .bookmark:not([data-inbox])')].map(row => row.dataset.id))")
    expect(page.locator(".toast.is-shown .toast-text")).to_have_text(re.compile(r"^(\d+ Chats|Jetzt) in „Alle Chats“$"))
    page.wait_for_timeout(600)
    if view == PHONE:
        # One line, above the buttons at the foot of the drawer.
        notice, foot = (page.locator(part).bounding_box() for part in (".toast.is-shown", ".sidebar-settings"))
        assert notice["height"] <= 50 and notice["y"] + notice["height"] < foot["y"]
        assert notice["x"] + notice["width"] < foot["x"] + foot["width"]
    shot(page, f"inbox-leer-{suffix(view)}")
    # What still wants something stays, and nothing explains the space below it.
    assert page.evaluate("() => [...document.querySelectorAll('#bookmarksContainer > :not(.bookmark, .chat-list-heading)')].map(node => node.id || node.className)") == []
    context.close()


def test_a_few_open_chats_keep_no_load_more(browser, phase4_server):
    pinned = saved("2e" * 16, "Umzug planen", timestamp=_iso(days=-2), pinned=True, pinned_at=_iso(days=-1))
    notes = [saved(f"{number:x}d" * 16, f"Notiz {number}", timestamp=_iso(minutes=-100 - number)) for number in range(1, 9)]
    context, page, _ = inbox(browser, phase4_server, more=[pinned, *notes], cursor="older")
    expect(page.locator("#bookmarksLoadMore")).to_be_visible()
    # From the computer, and older than what the pages of consens reached: it waits for them.
    expect(row(page, "Balkonkraftwerk")).to_be_hidden()
    page.evaluate("ids => App.bookmarkUi.settleChats(ids)", [note["id"] for note in notes])
    expect(page.locator("#bookmarksLoadMore")).to_be_hidden()
    expect(row(page, "Nachtzug")).to_be_visible()
    expect(row(page, "Balkonkraftwerk")).to_be_visible()
    page.wait_for_timeout(600)
    shot(page, "inbox-wenige-offen")
    page.evaluate("id => App.bookmarkUi.settleChats([...document.querySelectorAll('#bookmarksContainer .bookmark:not([data-inbox])')].map(row => row.dataset.id).filter(row => row !== id))", pinned["id"])
    expect(page.locator("#bookmarksLoadMore")).to_be_hidden()
    expect(row(page, "Umzug")).to_be_visible()
    page.wait_for_timeout(600)
    shot(page, "inbox-nur-angeheftet")
    context.close()


def test_the_check_moves_nothing_and_is_not_for_a_chat_at_work(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    before = row(page, "Flüge").locator("p").bounding_box()
    row(page, "Flüge").hover()
    expect(row(page, "Flüge").locator(".bookmark-settle-button")).to_have_css("opacity", "1")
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


def test_local_failure_cannot_be_snoozed_from_the_chat_menu(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    try:
        # A local comparison has no server news to keep the menu from offering a reminder.
        page.evaluate("""id => {
          for (const status of ["running", "failed"]) {
            const context = { runId: "local", status, bookmark: { id } };
            window.dispatchEvent(new CustomEvent("consensio:run-registry-change", { detail: { context } }));
          }
        }""", HOUSE)
        chat = row(page, "Wärmepumpe")
        expect(chat).to_have_attribute("data-task", "failed")
        expect(chat).to_have_attribute("data-inbox", "you")
        chat.hover()
        chat.locator(".bookmark-menu-button").click()
        expect(page.locator('.bookmark-menu-item[data-action="pin"]')).to_be_visible()
        expect(page.locator('.bookmark-menu-item[data-action="snooze"]')).to_have_count(0)
    finally:
        context.close()


def test_snooze_survives_reload_and_can_be_changed_without_reading(browser, phase4_server):
    context, page, computer = inbox(browser, phase4_server)
    chat = row(page, "Flüge")
    chat.hover()
    chat.locator(".bookmark-menu-button").click()
    page.locator('.bookmark-menu-item[data-action="snooze"]').click()
    dialog = page.locator("dialog.chat-snooze")
    expect(dialog.locator("h2")).to_have_text("Chat zurückstellen")
    expect(dialog.locator("label")).to_contain_text(page.evaluate("Intl.DateTimeFormat().resolvedOptions().timeZone"))
    expect(dialog.locator("input")).to_have_value(re.compile("T09:00$"))
    dialog.locator(".confirm-accept").click()
    expect(chat).to_be_hidden()
    first = computer.unread[0]["snooze_until"]
    page.reload()
    sidebar(page)
    expect(row(page, "Wärmepumpe")).to_be_visible()
    expect(chat).to_be_hidden()
    page.locator("#sidebarChats").click()
    page.locator(".chats-reminder").click()
    dialog.locator("input").fill("2040-04-04T12:15")
    dialog.locator(".confirm-accept").click()
    expect(page.locator(".chats-reminder")).to_contain_text("2040")
    page.locator(".toast.is-shown .toast-action").click()
    expect(page.locator(".chats-reminder")).not_to_contain_text("2040")
    assert computer.unread[0]["snooze_until"] == first
    assert computer.seen == computer.settles == []
    context.close()


@pytest.mark.parametrize("event", ["failed", "asking"])
def test_interrupted_reminder_returns_to_the_inbox_without_undo(browser, phase4_server, event):
    note = saved("9" * 32, "Angebot prüfen", timestamp=_iso(minutes=-1), snooze_version=2,
                 snooze_until=int(time.time() * 1000) + 3600000 if event == "failed" else None)
    context, page, _ = inbox(browser, phase4_server, more=[note])
    try:
        path = f"**/bookmarks/{note['id']}/snooze"
        writes = []
        page.route(path, lambda route: writes.append(route))
        chat = row(page, note["title"])
        if event == "failed":
            page.locator("#sidebarChats").click()
            page.locator(".chats-reminder").click()
        else:
            chat.hover()
            chat.locator(".bookmark-menu-button").click()
            page.locator('.bookmark-menu-item[data-action="snooze"]').click()
        dialog = page.locator("dialog.chat-snooze")
        dialog.locator("input").fill("2040-04-04T12:15")
        with page.expect_request(path):
            dialog.locator(".confirm-accept").click()

        # A transient undo is wrong even if the automatic dismissal immediately hides it.
        def interrupt():
            page.evaluate("""([id, event]) => {
              const show = App.undoNotice.show;
              window.__notices = [];
              App.undoNotice.show = options => { __notices.push(options.text); return show(options); };
              const run = App.runRegistry.create({bookmarkId: id, background: true, question: "Angebot prüfen",
                metadata: event === "asking" ? {hold: {request: "Weiter?"}} : {}});
              App.runRegistry.setStatus(run.runId, "running");
              if (event === "failed") App.runRegistry.setStatus(run.runId, "failed");
            }""", [note["id"], event])

        if event == "failed":
            # The old version's dismissal is in flight as the new version is confirmed.
            with page.expect_request(path):
                interrupt()
        else:
            interrupt()
        expect(chat).to_have_attribute("data-task", event)
        assert writes[0].request.post_data_json["version"] == 2
        assert writes[0].request.post_data_json["until"] > (note["snooze_until"] or 0)
        with page.expect_request(path):
            _json(writes[0], {"status": "success", "version": 3})
        page.wait_for_function("id => bookmarksData.find(chat => chat.id === id).snooze_version === 3", arg=note["id"])
        versions = [2, 3] if event == "failed" else [3]
        assert [r.request.post_data_json for r in writes[1:]] == [{"version": v, "until": None} for v in versions]
        _json(writes[-1], {"status": "success", "version": 4})
        page.wait_for_function("""id => {
          const chat = bookmarksData.find(chat => chat.id === id);
          return chat.snooze_version === 4 && chat.snooze_until === null;
        }""", arg=note["id"])
        if event == "failed":
            # The changed title proves that the stale list fetched after the 409 was actually applied.
            note.update(title="Angebot prüfen und vergleichen", title_source="user")
            with page.expect_response(re.compile(r"/bookmarks\?limit=")) as response:
                _json(writes[1], {"status": "conflict"}, status=409)
            stale = next(item for item in response.value.json()["bookmarks"] if item["id"] == note["id"])
            assert stale["snooze_version"] == 2 and stale["snooze_until"] == note["snooze_until"]
            expect(chat.locator("p")).to_have_text(note["title"])
            expect(page.locator(".chats-reminder")).to_have_count(0)
        expect(chat).to_be_visible()
        expect(chat).to_have_attribute("data-task", event)
        expect(chat).to_have_attribute("data-inbox", "you")
        assert page.evaluate("window.__notices") == []
    finally:
        context.close()
