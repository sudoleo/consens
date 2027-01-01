"""A signed-in start of /app out of what this browser has kept.

The chat list and the chats opened last stand there before Firebase has said
who is signed in (kept-chats.js), the first requests are on their way by then
(early-requests.js), and the server's answers change only what has changed.
"""

from __future__ import annotations

import base64
import json
import re
import time

import pytest
from playwright.sync_api import expect

from test_agent_chat_frontend import CATALOG
from test_phase4_frontend import FIREBASE_APP_STUB, FIREBASE_AUTH_STUB, _json, _route_account_settings, phase4_server  # noqa: F401

CHAT = "a" * 32


def _token() -> str:
    part = base64.urlsafe_b64encode(json.dumps({
        "user_id": "account-a", "email_verified": True, "exp": int(time.time()) + 3000,
    }).encode()).decode().rstrip("=")
    return f"x.{part}.y"


# Firebase answers when the test says so (window.__answer), at once without __HOLD.
AUTH_STUB = FIREBASE_AUTH_STUB.replace('"token-" + uid', "window.__TOKEN").replace(
    "queueMicrotask(() => window.__switchE2EUser(window.__E2E_INITIAL_UID));",
    "window.__answer = uid => window.__switchE2EUser(uid);\n"
    "  if (!sessionStorage.getItem('hold')) queueMicrotask(() => window.__answer('account-a'));")


def _turn(n: int, answer: str) -> dict:
    return {"id": f"{n:032x}", "question": f"Question {n}", "status": "completed", "position": n, "mode": "Agent",
            "execution_mode": "agent", "consensus": answer, "differences": "", "model_answers": {}, "sources": [],
            "agent_settings": {"model_id": CATALOG["models"][0]["id"], "label": "x", "reasoning_effort": "default"},
            "agent_activity": [], "agent_usage": {}}


# Not a default argument: Playwright hands a second parameter the request.
def _says(body):
    return lambda route: _json(route, body)


def _script(body):
    return lambda route: route.fulfill(content_type="application/javascript", body=body)


class Account:
    def __init__(self, browser, server, *, width=1440):
        self.server = server
        self.names = {f"b{n}": f"Chat {n}" for n in range(1, 7)}
        self.projects, self.asked = [], []
        self.answers = {name: [f"The answer in {name}."] for name in self.names}
        self.context = browser.new_context(viewport={"width": width, "height": 900})
        self.context.add_init_script(f"window.__TOKEN = {json.dumps(_token())};")
        for part, body in (("app", FIREBASE_APP_STUB), ("auth", AUTH_STUB)):
            self.context.route(f"https://www.gstatic.com/firebasejs/9.22.0/firebase-{part}.js",
                               _script(body))
        self.context.route("https://cloud.umami.is/**", lambda route: route.fulfill(content_type="application/javascript", body="/**/"))
        page = self.page = self.context.new_page()
        self.errors = []
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        for path, body in {
            "**/confirm-registration": {"status": "ok"}, "**/auth/session": {"status": "ok"}, "**/agent/models": CATALOG,
            "**/user_status": {"tier": "pro", "is_pro": True, "agent_access": True, "ai_consent": True},
            "**/usage": {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500},
            "**/api/my/memory": {"memory": {"content": "", "revision": 0}}, "**/api/my/starter-questions": {"questions": []},
            "**/agent/budget": {"token_budget": {"limit": 5000000, "used": 0, "remaining": 5000000}},
        }.items():
            page.route(path, _says(body))
        _route_account_settings(page)
        page.route("**/bookmarks?*", self._list)
        page.route("**/bookmarks/b*", self._chat)
        page.route("**/bookmarks/*/conversation*", self._chat)

    def _meta(self, name):
        day = 24 - int(name[1:])
        return {"id": name, "title": self.names[name], "query": "Q", "mode": "Agent", "chat_id": CHAT, "has_consensus": True,
                "timestamp": f"2026-11-{day:02d}T1{len(self.answers[name]) % 10}:00:00+00:00", "pinned": False, "project_id": None}

    def _list(self, route):
        self.asked.append("list")
        _json(route, {"bookmarks": [self._meta(name) for name in self.names], "next_cursor": None, "projects": self.projects})

    def _chat(self, route):
        path = route.request.url.split("/bookmarks/")[1]
        name = path.split("/")[0].split("?")[0]
        self.asked.append(path.split("?")[0])
        if name not in self.names:
            _json(route, {"detail": "Bookmark not found"}, 404)
        elif "conversation" in path:
            _json(route, {"chat_id": CHAT, "turns": [_turn(n, text) for n, text in enumerate(self.answers[name], 1)], "next_cursor": None,
                          "has_more": False, "order": "newest"})
        else:
            _json(route, {"bookmark": {**self._meta(name), "execution_mode": "agent", "responses": {"consensus": self.answers[name][-1]}, "sources": []}})

    def visit(self):
        """A first start, with every answer, then the page is left."""
        self.page.goto(self.server + "/app")
        self.page.wait_for_function("() => window.__consensioAuthState?.known === true")
        expect(self.row("b1")).to_be_visible()

    def held(self, address="/app"):
        """The next start, where Firebase has not answered yet."""
        self.page.evaluate("sessionStorage.setItem('hold', '1')")
        self.page.goto("about:blank")
        self.asked.clear()
        self.page.goto(self.server + address)

    def answer(self, uid="account-a"):
        self.page.evaluate("uid => { window.__answer(uid); }", uid)
        self.page.wait_for_function("() => window.__consensioAuthState?.known === true")

    def row(self, name):
        return self.page.locator(f'#bookmarksContainer .bookmark[data-id="{name}"]')

    def rows(self):
        return self.page.eval_on_selector_all("#bookmarksContainer .bookmark", "rows => rows.map(row => row.querySelector('p').textContent)")

    def reading(self, text):
        expect(self.page.locator("#agentAnswer, #threadHistory").get_by_text(text, exact=True).first).to_be_visible()

    def records(self):
        """The keys of App.deviceStore's kept chats."""
        return self.page.evaluate("""() => new Promise(resolve => { const opening = indexedDB.open('consens-device', 1);
          opening.onsuccess = () => { const db = opening.result, keys = db.transaction('records').objectStore('records').getAllKeys();
            keys.onsuccess = () => { db.close(); resolve(keys.result.filter(key => key[1] === 'chats').map(key => key[2])); }; }; })""")

    def kept(self, *names):
        # Written a moment after the chat stands on the page.
        deadline = time.monotonic() + 5
        while self.records() != list(names):
            assert time.monotonic() < deadline, self.records()
            self.page.wait_for_timeout(50)


@pytest.fixture
def account(browser, phase4_server):  # noqa: F811
    made = Account(browser, phase4_server)
    yield made
    assert not made.errors
    made.context.close()


def test_the_list_stands_before_firebase_answers_and_takes_over_only_what_changed(account):
    account.visit()
    account.held()
    expect(account.row("b1")).to_be_visible()
    assert account.rows() == [f"Chat {n}" for n in range(1, 7)]
    assert account.page.locator(".bookmarks-skeleton").count() == 0
    # Asked for from the head, once.
    assert account.asked.count("list") == 1
    # Elsewhere b3 was deleted and b2 renamed; the early answer says so already.
    account.page.evaluate("document.querySelector('.bookmark[data-id=b1]').marked = true")
    account.answer()
    expect(account.row("b1")).to_be_visible()
    assert account.asked.count("list") == 1
    assert account.page.evaluate("document.querySelector('.bookmark[data-id=b1]').marked") is True

    del account.names["b3"]
    account.names["b2"] = "Renamed"
    account.answers["b5"].append("New.")
    account.held()
    assert account.rows()[1:3] == ["Chat 2", "Chat 3"]
    top = account.row("b1").bounding_box()
    account.answer()
    expect(account.row("b3")).to_have_count(0)
    assert account.rows() == ["Chat 1", "Renamed", "Chat 4", "Chat 5", "Chat 6"]
    assert account.row("b1").bounding_box() == top


def test_an_account_with_every_chat_settled_starts_without_an_error(account):
    # No row, but a project: the list is kept all the same.
    account.names = {}
    account.projects = [{"id": "p_1", "name": "Move", "created_at": "2026-11-01T10:00:00+00:00", "instructions": False}]
    account.page.goto(account.server + "/app")
    account.page.wait_for_function("() => Boolean(localStorage.getItem('consensio.chatList.v1'))")
    account.held()
    account.answer()
    expect(account.page.locator("#sidebarProjects")).to_be_visible()
    account.page.wait_for_function("() => Array.isArray(window.bookmarksData) && !document.querySelector('.bookmarks-skeleton')")
    # A list that failed says so, and is asked for again after two seconds.
    assert account.page.locator(".bookmarks-load-error").count() == 0
    assert account.asked.count("list") == 1


def test_a_pinned_project_stands_in_the_sidebar_from_the_first_frame_and_nothing_moves_later(account):
    made = {"created_at": "2026-11-01T10:00:00+00:00", "instructions": False}
    account.projects = [{"id": "p_moving000001", "name": "Move", "pinned_at": "2026-11-02T10:00:00+00:00", **made}, {"id": "p_garden000001", "name": "Garden", **made}]
    account.visit()
    account.held()
    pins = account.page.locator("#sidebarPins .sidebar-pin-name")
    expect(pins).to_have_text(["Move"])
    top = account.row("b1").bounding_box()
    account.answer()
    account.page.wait_for_function("() => App.chatProjects.heard()")
    expect(pins).to_have_text(["Move"])
    assert account.row("b1").bounding_box() == top


def test_the_chat_of_the_address_is_read_before_firebase_answers_and_gets_what_is_new(account):
    account.visit()
    account.row("b1").click()
    account.reading("The answer in b1.")
    account.kept("b1")
    account.answers["b1"].append("A second answer.")
    account.held("/app#chat=b1")
    account.reading("The answer in b1.")
    expect(account.page.locator(".thread-opening")).to_have_count(0)
    assert account.page.evaluate("window.__consensioAuthState.known") is False
    account.answer()
    account.reading("A second answer.")
    assert account.page.evaluate("location.hash") == "#chat=b1"
    # Its two requests went out once, before anybody was signed in.
    assert sorted(entry for entry in account.asked if entry != "list") == ["b1", "b1/conversation"]
    # The field is this chat's: a message goes on in it.
    assert account.page.evaluate("App.runRegistry.getSelectedConversationBasis().turnId") == f"{2:032x}"


def test_a_row_opens_before_firebase_answers_kept_or_not(account):
    account.visit()
    account.row("b2").click()
    account.reading("The answer in b2.")
    account.kept("b2")
    account.held()
    account.row("b2").click()
    account.reading("The answer in b2.")
    # Never opened here: it comes once somebody may ask for it.
    account.row("b4").click()
    expect(account.page.locator(".thread-opening")).to_be_visible()
    account.answer()
    account.reading("The answer in b4.")
    assert account.page.evaluate("App.runRegistry.getSelectedConversationIdentity().bookmarkId") == "b4"


def test_nothing_stays_of_a_session_that_has_ended(account):
    account.visit()
    account.row("b1").click()
    account.reading("The answer in b1.")
    account.kept("b1")
    account.held("/app#chat=b1")
    account.reading("The answer in b1.")
    account.answer(None)
    expect(account.page.locator("#bookmarksContainer .bookmark")).to_have_count(0)
    expect(account.page.locator("#agentAnswer")).to_be_hidden()
    assert account.page.evaluate("[location.hash, localStorage.getItem('consensio.chatList.v1')]") == ["", None]
    account.kept()


def test_the_kept_list_stays_where_the_server_cannot_be_reached(account):
    account.visit()
    account.page.route("**/bookmarks?*", lambda route: route.abort())
    account.held()
    account.answer()
    expect(account.page.get_by_text("Your chats couldn’t be loaded.")).to_be_visible()
    assert account.rows() == [f"Chat {n}" for n in range(1, 7)]
    account.page.unroute("**/bookmarks?*")
    account.page.route("**/bookmarks?*", account._list)
    del account.names["b6"]
    account.page.get_by_role("button", name="Try again").click()
    expect(account.row("b6")).to_have_count(0)
    expect(account.page.get_by_text("Your chats couldn’t be loaded.")).to_have_count(0)
    assert account.rows() == [f"Chat {n}" for n in range(1, 6)]


def _hold_app(account):
    # The browser may have the account and its first page while the last
    # deferred script still has a long way to go.
    held = []
    account.page.route("**/dist/app.*.js", lambda route: held.append(route))
    account.page.goto(account.server + "/app", wait_until="commit")
    expect(account.row("b1")).to_be_visible(timeout=6000)
    assert held and not account.page.evaluate("Boolean(window.App.agentChat)")
    assert account.asked.count("list") == 1
    return held[0]


def test_fresh_list_opens_a_chat_chosen_before_the_renderer_arrives(account):
    # A returning account starts with the desktop sidebar open. Without
    # a session hint the guest layout deliberately starts with it folded.
    account.page.add_init_script(f"localStorage.setItem('id_token', {json.dumps(_token())});")
    app = _hold_app(account)
    expect(account.row("b1")).to_be_in_viewport()
    account.row("b1").locator("p").click()
    app.continue_()
    account.reading("The answer in b1.")
    assert account.asked.count("list") == 1


@pytest.mark.parametrize("enter", [False, True])
def test_send_before_the_rest_of_the_app_waits_for_the_real_agent_once(account, enter):
    page = account.page
    sent = []
    page.route("**/chats", _says({"chat": {"id": CHAT, "execution_mode": "agent"}}))

    def answer(route):
        sent.append(route.request.post_data_json)
        _json(route, {"detail": "Stopped in test"}, status=400)

    page.route("**/agent", answer)
    app = _hold_app(account)
    field = page.locator("#questionInput")
    field.fill("Which day is it?")
    expect(page.locator("#sendButton")).to_be_enabled()
    if enter:
        field.press("Enter")
        field.press("Enter")
    else:
        page.locator("#sendButton").click()
    assert not sent
    with page.expect_response("**/agent"):
        app.continue_()
    page.wait_for_load_state("domcontentloaded")
    assert len(sent) == 1
    assert sent[0]["question"] == "Which day is it?"
    assert account.asked.count("list") == 1


def test_fresh_rows_stand_still_when_the_rest_of_the_app_arrives(account):
    account.page.add_init_script(f"localStorage.setItem('id_token', {json.dumps(_token())});")
    app = _hold_app(account)
    top = account.row("b1").bounding_box()["y"]
    app.continue_()
    expect(account.page.locator("#desktopSidebarViews #viewSwitchWatches")).to_be_visible()
    assert account.row("b1").bounding_box()["y"] == top


def test_what_is_typed_after_choosing_a_kept_chat_is_that_chats(account):
    account.visit()
    account.row("b2").click()
    account.reading("The answer in b2.")
    account.kept("b2")
    page = account.page
    account.asked.clear()
    app = _hold_app(account)
    account.row("b2").locator("p").click()
    expect(account.row("b2")).to_have_class(re.compile(r"\bis-active\b"))
    page.locator("#questionInput").click()
    page.keyboard.type("And tomorrow?")
    app.continue_()
    account.reading("The answer in b2.")
    expect(page.locator("#questionInput")).to_have_value("And tomorrow?")


def test_an_early_send_waits_for_the_model_the_account_has_chosen(account):
    page = account.page
    chosen = CATALOG["models"][1]["id"]
    settings, sent = [], []
    page.route("**/api/my/settings", lambda route: settings.append(route))
    page.route("**/chats", _says({"chat": {"id": CHAT, "execution_mode": "agent"}}))

    def answer(route):
        sent.append(route.request.post_data_json)
        _json(route, {"detail": "Stopped in test"}, status=400)

    page.route("**/agent", answer)
    app = _hold_app(account)
    page.locator("#questionInput").fill("Which day is it?")
    page.locator("#sendButton").click()
    app.continue_()
    # The full composer could send by now.
    page.wait_for_function("() => window.App.agentChat && App.agentAccess && !App.agentChat.sendBlocker()")
    assert not sent
    with page.expect_response("**/agent"):
        for route in settings:
            _json(route, {"settings": {"agent_model": {"model_id": chosen, "reasoning_effort": "high"}}, "revision": 1, "field_revisions": {"agent_model": 1}})
    assert [ask["model_id"] for ask in sent] == [chosen]


def test_one_enter_while_the_models_load_sends_once(account):
    page = account.page
    models, sent = [], []
    page.route("**/agent/models", lambda route: models.append(route))
    page.route("**/chats", _says({"chat": {"id": CHAT, "execution_mode": "agent"}}))

    def answer(route):
        sent.append(route.request.post_data_json)
        _json(route, {"detail": "Stopped in test"}, status=400)

    page.route("**/agent", answer)
    page.goto(account.server + "/app", wait_until="domcontentloaded")
    page.wait_for_function("() => window.App?.agentChat?.sendBlocker()?.loading && App.userSettings.status().loaded")
    page.locator("#questionInput").fill("Which day is it?")
    page.keyboard.press("Enter")
    expect(page.locator("#appToasts")).to_contain_text("Will be sent when ready")
    page.keyboard.press("Enter")
    assert not sent
    with page.expect_response("**/agent"):
        for route in models:
            _json(route, CATALOG)
    page.wait_for_timeout(300)
    assert [ask["question"] for ask in sent] == ["Which day is it?"]


def test_an_account_that_comes_after_a_failed_start_is_offered_a_reload(account):
    page = account.page
    page.add_init_script("sessionStorage.setItem('hold', '1')")
    page.route("**/dist/app.*.js", lambda route: route.fulfill(status=404))
    page.goto(account.server + "/app", wait_until="domcontentloaded")
    account.answer()
    page.locator("#questionInput").fill("Which day is it?")
    expect(page.locator("#appToasts").get_by_role("button", name="Reload")).to_be_visible()
    expect(page.locator("#sendButton")).to_be_disabled()
