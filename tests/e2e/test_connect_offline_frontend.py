"""Chats of the user's own plans while their computer is away (docs/connect.md
"Oberfläche"): what was open last can be read, and a message waits in this
browser until the computer is back.
"""
import json
import re

from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    BUDGET, CHATS, DESKTOP, MAC, PHONE, PHONE_DARK, VIEWS, Computer, _json, _route_account_settings, agent_model_options, device, open_app, phase4_server, shot,
    suffix, turn)
from test_touch_targets import assert_tappable

ROW = CHATS[0]["id"]
CHAT = f"pc_{MAC}_{ROW}"
OTHER = f"pc_{MAC}_{CHATS[1]['id']}"
ANSWER = "\n\n".join(["Die Miete steigt nach dem Vertrag jedes Jahr mit dem Index.", *[f"Absatz {n}: " + "Das steht im Vertrag unter den Nebenkosten. " * 6 for n in range(1, 6)]])

# The computer begins a request once, whichever page asks: `Away.begin` answers
# for all of them, and what it lets through goes on as the stream of a page.
BEGUN = r"""
(() => {
  const inner = window.fetch;
  window.fetch = async (url, options = {}) => {
    if (!/^\/connect\/d\/[^/]+\/agent$/.test(String(url)) || options.method !== 'POST') return inner(url, options);
    const said = await window.__begin(options.body);
    if (!said) return inner(url, options);
    return new Response(JSON.stringify(said), { status: said.status, headers: { 'Content-Type': 'application/json' } });
  };
})();
"""


class Away(Computer):
    """A computer that can be switched off and on, for every page of the browser."""

    deleted = ()

    def __init__(self, *devices, **more):
        super().__init__(*devices, **more)
        self.devices[0]["providers"]["chatgpt"]["sign_in"] = "a" * 24
        self.begun = []

    def begin(self, sent):
        body = json.loads(sent)
        if not self.devices[0]["online"]:
            return {"status": 503, "error": "x", "code": "device_offline"}
        # The outbox can reach POST /agent before the list refresh sees
        # the deletion. Connect refuses the missing chat in either order.
        if body.get("chat_id") in self.deleted:
            return {"status": 404, "error": "Chat not found", "code": "chat_not_found"}
        if any(one["client_request_id"] == body["client_request_id"] for one in self.begun):
            return {"status": 409, "error": "x", "code": "request_running", "recovery_state": "running", "recoverable": True}
        if body.get("recover_only"):
            return {"status": 404, "error": "x", "code": "answer_unavailable", "recoverable": False}
        self.begun.append(body)
        return None

    def switch(self, page, on):
        self.devices[0]["online"] = on
        # A look that is under way may still bring the state before.
        page.evaluate("""async on => {
          do await App.connect.load({ force: true }); while (App.connect.devices()[0]?.online !== on); }""", on)

    def reach(self, route):
        path = route.request.url.split("?")[0]
        if self.devices and self.devices[0]["online"] and any(chat in path for chat in self.deleted):
            return _json(route, {"error": "x", "code": "chat_not_found"}, 404)
        return super().reach(route)


def lisbon(**more):
    return Away(device(), chats=[dict(row) for row in CHATS], turns={ROW: [turn(7, "Wie stark darf die Miete steigen?", ANSWER, plan="claude")],
                                                                      CHATS[1]["id"]: [turn(8, "Summe?", "412 Euro.")]}, **more)


def open_away(browser, server, computer, view=DESKTOP, before=""):
    return open_app(browser, server, computer, view, before=BEGUN + before,
                    extra=lambda page: page.context.expose_function("__begin", computer.begin))


def records(page, area=""):
    return page.evaluate("""area => new Promise(resolve => { const opening = indexedDB.open('consens-device', 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore('records');
      opening.onsuccess = () => { const asked = opening.result.transaction('records').objectStore('records').getAllKeys();
        asked.onsuccess = () => { opening.result.close(); resolve(asked.result.filter(key => !area || key[1] === area).map(key => key[2])); }; }; })""", area)


def wait_records(page, area, wanted):
    for _ in range(60):
        found = sorted(records(page, area))
        if found == sorted(wanted):
            return
        page.wait_for_timeout(50)
    raise AssertionError((area, found, wanted))


def read_chat(page, chat=CHAT, words="Die Miete steigt"):
    page.wait_for_function("() => (window.bookmarksData || []).length >= 3")
    # The list is written a moment after it is drawn.
    page.wait_for_function("() => localStorage.getItem('consensio.planChats.v1') || !App.connect.devices()[0]?.online")
    page.evaluate("id => { window.openBookmark(id); }", chat)
    expect(page.locator("#agentAnswerBody")).to_contain_text(words)


def write(page, words):
    page.locator("#questionInput").click()
    page.locator("#questionInput").fill(words)
    page.locator("#sendButton").click()


WAITING = "#agentQueue .is-outbox"


def another_tab(context, server, computer):
    page = context.new_page()
    page.route("**/auth/session", lambda route: _json(route, {"status": "ok"}))
    _route_account_settings(page)
    page.route("**/agent/models", lambda route: _json(route, {**agent_model_options(), "token_budget": BUDGET}))
    page.route("**/agent/budget", lambda route: _json(route, {"token_budget": BUDGET}))
    page.route("**/agent/watches*", lambda route: _json(route, {"watches": [], "intervals": ["daily"], "active_count": 0, "active_limit": 2}))
    page.route("**/agent/google/connections", lambda route: _json(route, {"configured": False, "connections": []}))
    for pattern, handler in computer.routes().items():
        page.route(pattern, handler)
    page.goto(server + "/app", wait_until="domcontentloaded")
    page.wait_for_function("() => App.connect?.fresh() === true")
    return page


@VIEWS
def test_a_chat_opened_before_can_be_read_and_written_to(browser, phase4_server, view):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer, view)
    row, field, notice = page.locator(WAITING), page.locator("#questionInput"), page.locator("#agentComposerNotice")
    try:
        read_chat(page)
        wait_records(page, "planChats", [CHAT])
        computer.switch(page, False)
        page.reload()
        # The address names the chat: it stands there again, from this browser.
        expect(page.locator("#agentAnswerBody")).to_contain_text("Die Miete steigt")
        expect(page.locator("#threadAskText")).to_contain_text("Wie stark darf die Miete steigen?")
        expect(field).to_have_attribute("placeholder", "MacBook Pro ist nicht erreichbar.")
        expect(notice).to_be_hidden()
        expect(page.locator(".bookmark.is-away")).to_have_count(3)
        shot(page, f"gelesen-{suffix(view)}")

        field.click()
        field.fill("Und wenn der Index fällt?")
        expect(notice).to_contain_text("Deine Nachricht geht raus, sobald der Computer wieder da ist.")
        expect(notice.get_by_role("button")).to_have_count(0)
        shot(page, f"schreiben-{suffix(view)}")
        page.evaluate("() => { const send = document.getElementById('sendButton'); send.click(); send.click(); }")
        expect(row.locator(".agent-queue-text")).to_have_text("Und wenn der Index fällt?")
        expect(row).to_contain_text("Wartet auf deinen Computer")
        expect(field).to_have_value("")
        shot(page, f"wartet-{suffix(view)}")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")

        page.reload()
        expect(row).to_contain_text("Und wenn der Index fällt?")
        row.get_by_role("button", name="Wartende Nachricht ändern").click()
        expect(field).to_have_value("Und wenn der Index fällt?")
        expect(row).to_have_count(0)
        field.fill("Und wenn der Index sinkt?")
        page.locator("#sendButton").click()
        expect(row).to_contain_text("Und wenn der Index sinkt?")
        if view in (PHONE, PHONE_DARK):
            # The cross takes the message away for good, so the pencil beside it needs its full width.
            for control in (".agent-queue-edit", ".agent-queue-remove"):
                assert_tappable(page, f"{WAITING} {control}")
        assert computer.begun == []

        computer.switch(page, True)
        expect(row).to_have_count(0)
        expect(page.locator("#threadAskText")).to_contain_text("Und wenn der Index sinkt?")
        shot(page, f"unterwegs-{suffix(view)}")
        page.evaluate("() => App.connect.load({ force: true })")
        page.wait_for_timeout(300)
        assert [body["question"] for body in computer.begun] == ["Und wenn der Index sinkt?"]
        assert computer.begun[0]["sign_in"] == "a" * 24 + "."
        wait_records(page, "outbox", [])
    finally:
        context.close()


def test_the_fresh_chat_takes_the_place_of_the_kept_one_without_a_jump(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer, PHONE)
    try:
        read_chat(page)
        wait_records(page, "planChats", [CHAT])
        computer.switch(page, False)
        page.reload()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Die Miete steigt")
        place = "() => document.getElementById('agentAnswerBody').firstElementChild.getBoundingClientRect().top"
        page.wait_for_timeout(500)
        page.mouse.move(190, 400)
        page.mouse.wheel(0, 160)
        page.wait_for_timeout(400)
        before = page.evaluate(place)
        page.evaluate("() => { window.__node = document.getElementById('agentAnswerBody').firstElementChild; }")
        asked = len([1 for _method, path in computer.calls if path.endswith("/conversation")])
        computer.switch(page, True)
        for _ in range(40):
            if len([1 for _method, path in computer.calls if path.endswith("/conversation")]) > asked:
                break
            page.wait_for_timeout(50)
        else:
            raise AssertionError("the chat on the page is asked for again")
        page.wait_for_timeout(300)
        assert abs(page.evaluate(place) - before) < 1
        assert page.evaluate("() => window.__node.isConnected"), "the same words are not drawn again"
        expect(page.locator("#questionInput")).to_have_attribute("placeholder", re.compile("^(?!MacBook)"))
    finally:
        context.close()


def test_two_tabs_send_it_once_and_both_show_it(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer)
    try:
        read_chat(page)
        other = another_tab(context, phase4_server, computer)
        read_chat(other)
        computer.switch(page, False)
        other.evaluate("() => App.connect.load({ force: true })")
        write(page, "Gilt das auch für die Garage?")
        for tab in (page, other):
            expect(tab.locator(WAITING)).to_contain_text("Gilt das auch für die Garage?")
        computer.switch(page, True)
        other.evaluate("() => { App.connect.load({ force: true }); }")
        for tab in (page, other):
            expect(tab.locator(WAITING)).to_have_count(0)
            expect(tab.locator("#threadAskText")).to_contain_text("Gilt das auch für die Garage?")
        page.wait_for_timeout(300)
        assert len(computer.begun) == 1
    finally:
        context.close()


def test_a_computer_that_leaves_with_the_click_on_send_leaves_the_message_waiting(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer)
    try:
        read_chat(page)
        # The page still believes it is there.
        computer.devices[0]["online"] = False
        write(page, "Und die Kaution?")
        expect(page.locator(WAITING)).to_contain_text("Und die Kaution?")
        expect(page.locator("#threadAskText")).to_contain_text("Wie stark darf die Miete steigen?")
        expect(page.locator("#questionInput")).to_have_value("")
        shot(page, "beim-senden-weg-desktop-hell")
        computer.switch(page, True)
        expect(page.locator("#threadAskText")).to_contain_text("Und die Kaution?")
        assert [body["question"] for body in computer.begun] == ["Und die Kaution?"]
    finally:
        context.close()


def test_nothing_older_than_a_day_goes_out_by_itself(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer)
    row = page.locator(WAITING)
    try:
        read_chat(page)
        computer.switch(page, False)
        write(page, "Noch aktuell?")
        expect(row).to_contain_text("Wartet auf deinen Computer")
        page.evaluate("""id => App.deviceStore.area('outbox', { most: 10, days: 7, chars: 30000000, strict: true })
          .change(id, old => ({ ...old, at: old.at - 25 * 3600 * 1000 }))""", CHAT)
        page.reload()
        expect(row).to_contain_text("Nicht gesendet")
        computer.switch(page, True)
        page.wait_for_timeout(600)
        assert computer.begun == []
        shot(page, "nach-einem-tag-desktop-hell")
        row.get_by_role("button", name="Wartende Nachricht ändern").click()
        expect(page.locator("#questionInput")).to_have_value("Noch aktuell?")
    finally:
        context.close()


def test_a_chat_deleted_on_the_computer_meanwhile(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer)
    try:
        read_chat(page)
        wait_records(page, "planChats", [CHAT])
        computer.switch(page, False)
        write(page, "Bist du noch da?")
        expect(page.locator(WAITING)).to_have_count(1)
        computer.deleted = (ROW,)
        computer.chats.pop(0)
        computer.switch(page, True)
        expect(page.locator("body")).to_contain_text("Deine wartende Nachricht steht in einem neuen Chat.")
        expect(page.locator("#questionInput")).to_have_value("Bist du noch da?")
        expect(page.locator("#threadAskText")).not_to_contain_text("Wie stark")
        expect(page.locator(f'.bookmark[data-id="{CHAT}"]')).to_have_count(0)
        wait_records(page, "planChats", [])
        wait_records(page, "outbox", [])
        assert not computer.begun
        shot(page, "chat-geloescht-desktop-hell")
    finally:
        context.close()


def test_signing_out_and_another_account_leave_nothing_behind(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer)
    try:
        read_chat(page)
        read_chat(page, OTHER, "412 Euro")
        wait_records(page, "planChats", [CHAT, OTHER])
        computer.switch(page, False)
        write(page, "Mein Geheimnis")
        wait_records(page, "outbox", [OTHER])
        page.evaluate("() => window.__switchE2EUser('account-b')")
        page.wait_for_function("() => App.connect.user() === 'account-b'")
        wait_records(page, "", [])
        expect(page.locator(WAITING)).to_have_count(0)
        expect(page.locator("body")).not_to_contain_text("Mein Geheimnis")
        expect(page.locator("#agentAnswerBody")).to_be_empty()
        assert page.locator("#agentAnswerBody").get_attribute("data-markdown") is None
        page.evaluate("id => window.openBookmark(id)", CHAT)
        page.wait_for_timeout(300)
        expect(page.locator("body")).not_to_contain_text("Die Miete steigt")
        page.evaluate("() => window.__switchE2EUser(null)")
        page.wait_for_timeout(300)
        assert records(page) == []
        assert computer.begun == []
    finally:
        context.close()


def test_a_browser_that_stores_nothing_works_as_before(browser, phase4_server):
    computer = lisbon()
    blocked = "Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('Blocked', 'SecurityError'); } });"
    context, page = open_away(browser, phase4_server, computer, before=blocked)
    try:
        read_chat(page)
        computer.switch(page, False)
        write(page, "Bleibt das?")
        expect(page.locator("body")).to_contain_text("Der Speicher ist möglicherweise voll oder gesperrt. Dein Entwurf bleibt erhalten.")
        expect(page.locator("#questionInput")).to_have_value("Bleibt das?")
        expect(page.locator(WAITING)).to_have_count(0)
        computer.switch(page, True)
        write(page, "Jetzt")
        page.wait_for_function("() => Boolean(window.__frame)")
        assert [body["question"] for body in computer.begun] == ["Jetzt"]
    finally:
        context.close()


def test_a_deleted_chat_and_a_disconnected_computer_are_forgotten(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer)
    try:
        read_chat(page)
        read_chat(page, OTHER, "412 Euro")
        wait_records(page, "planChats", [CHAT, OTHER])
        page.evaluate("id => window.deleteBookmark(id)", OTHER)
        wait_records(page, "planChats", [CHAT])
        computer.devices.clear()
        page.evaluate("() => App.connect.load({ force: true })")
        wait_records(page, "planChats", [])
    finally:
        context.close()


def test_deletion_reaches_the_other_tab_before_its_old_list(browser, phase4_server):
    computer = lisbon()
    context, first = open_away(browser, phase4_server, computer)
    try:
        read_chat(first)
        other = another_tab(context, phase4_server, computer)
        read_chat(other)
        wait_records(other, "planChats", [CHAT])
        old = [dict(chat) for chat in computer.chats]
        held = []
        other.route(f"**/connect/d/{MAC}/bookmarks?*", lambda route: held.append(route))
        with other.expect_request(f"**/connect/d/{MAC}/bookmarks?*"):
            other.evaluate("id => App.connectChats.again(id)", MAC)
        first.evaluate("id => window.deleteBookmark(id)", CHAT)
        other.wait_for_function("id => !App.bookmarkUi.canWrite(id)", arg=CHAT)
        expect(other.locator("#agentAnswerBody")).to_be_empty()
        assert other.locator("#agentAnswerBody").get_attribute("data-markdown") is None
        assert other.evaluate("id => App.chatPages.turns(id)", CHAT) == []
        with other.expect_response(f"**/connect/d/{MAC}/bookmarks?*"):
            _json(held[0], {"bookmarks": old, "has_more": False})
        computer.switch(other, False)
        other.evaluate("rows => App.inbox.keep(rows)", [{"id": CHAT, "title": old[0]["title"]}])
        assert not other.evaluate("id => App.inbox.matching('Mietvertrag').some(c => c.id === id)", CHAT)
        assert not other.evaluate("id => window.openBookmark(id)", CHAT)
        wait_records(other, "planChats", [])
        other.reload()
        other.wait_for_function("() => App.connect?.fresh() === true")
        expect(other.locator(f'.bookmark[data-id="{CHAT}"]')).to_have_count(0)
        assert not other.evaluate("id => App.connectKept.view(id)", CHAT)
        assert old[0]["title"] not in other.evaluate("localStorage.getItem('consensio.planChats.v1') || ''")
        assert computer.begun == []
    finally:
        context.close()


def test_a_saved_chat_without_a_list_entry_is_dated_and_rechecked(browser, phase4_server):
    computer = lisbon()
    context, page = open_away(browser, phase4_server, computer)
    try:
        read_chat(page, OTHER, "412 Euro")
        wait_records(page, "planChats", [OTHER])
        computer.switch(page, False)
        page.add_init_script("localStorage.removeItem('consensio.planChats.v1')")
        page.reload()
        expect(page.locator("#agentAnswerBody")).to_contain_text("412 Euro")
        expect(page.locator("#planChatSaved")).to_have_text(re.compile(r"Hier gespeichert am .*\d\d:\d\d.*Neuere Nachrichten können fehlen\."))
        assert computer.begun == []
        computer.turns[CHATS[1]["id"]] = [turn(8, "Summe?", "524 Euro.")]
        computer.switch(page, True)
        expect(page.locator("#agentAnswerBody")).to_contain_text("524 Euro")
        expect(page.locator("#planChatSaved")).to_have_count(0)
        page.wait_for_function("async id => (await App.connectKept.view(id))?.turns[0].consensus === '524 Euro.'", arg=OTHER)
    finally:
        context.close()
