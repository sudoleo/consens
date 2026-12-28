"""Notifications while consens.io is closed (static/js/push.js and
push-worker.js) in a real browser: the real service worker in its scope and
under its CSP, a message as a push service would deliver it, and the click.
Only the push service itself is a stand-in: a private window has none."""
import json
from contextlib import contextmanager

import pytest
from playwright.sync_api import expect

from test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401 (fixture)

KEY = "BNbxGYNMhEIi9zrneh7mqKYSxxNkJPRaTeQRQAdSTOLd4yHQbZyVBKHGWmUFFBf_FUHAdJ3UPPSr5sZYrJTn7Qg"
CHAT, OTHER = "chat_gold", "pc_0011223344556677_" + "a" * 32
SERVICE = """
(() => {
  let made = null, count = 0;
  const make = key => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${++count}`, options: { applicationServerKey: key.buffer },
    toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'p', auth: 'a' } }; },
    async unsubscribe() { made = null; return true; } });
  PushManager.prototype.subscribe = async options => (made = make(options.applicationServerKey));
  PushManager.prototype.getSubscription = async () => made;
  window.__subscribed = () => Boolean(made);
  const asked = () => { window.__asked = (window.__asked || 0) + 1; return Promise.resolve('granted'); };
  Notification.requestPermission = asked;
  document.addEventListener('DOMContentLoaded', () => { document.getElementById('runNotifySetting')?.setAttribute('data-push-key', '%s'); });
})();
""" % KEY


@pytest.fixture(scope="module")
def full_browser(browser):
    """The whole browser instead of Playwright's headless shell, in which
    every page is refused notifications whatever was granted."""
    full = browser.browser_type.launch(channel="chromium")
    yield full
    full.close()


@contextmanager
def app(browser, server, *, on=False, installed=False, reachable=None):
    calls = []

    def routes(page):
        def devices(route):
            body = route.request.post_data
            calls.append((route.request.method, route.request.headers["authorization"], json.loads(body) if body else route.request.url.rsplit("/", 1)[1]))
            if reachable and not reachable():
                route.abort("internetdisconnected")
            elif route.request.method == "DELETE":
                route.fulfill(status=204)
            else:
                _json(route, {"id": "f" * 64})

        # The whole browser speaks the computer's language, the shell English.
        page.context.add_cookies([{"name": "consens_lang", "value": "en", "url": server}])
        page.context.grant_permissions(["notifications"], origin=server)
        page.route("**/api/my/push/devices**", devices)
        page.route("**/bookmarks?*", lambda route: _json(route, {"next_cursor": None, "bookmarks": [
            {"id": CHAT, "query": "Gold", "title": "Price of gold", "timestamp": "2026-12-20T10:00:00Z", "execution_mode": "agent"}]}))

    chosen = "localStorage.setItem('consensio.runNotify.v1', 'on');" if on else ""
    if installed:
        chosen += """
        const match = window.matchMedia.bind(window);
        window.matchMedia = query => query.includes("display-mode: standalone") ? match("all") : match(query);
        """
    context, page = _real_firebase_page(browser, server, init_script=SERVICE + chosen, before_goto=routes)
    try:
        yield context, page, calls
    finally:
        context.close()


def switched_on(page):
    page.wait_for_function("() => App.push.active() && window.bookmarksData?.length")
    # The list may have come after the sign-on: the page keeps it when it goes.
    page.evaluate("""() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange')); delete document.hidden; }""")
    page.wait_for_function("""() => new Promise(resolve => {
      const opening = indexedDB.open('consens-push', 1);
      opening.onsuccess = () => {
        const asked = opening.result.transaction('kept').objectStore('kept').get('titles');
        asked.onsuccess = () => { opening.result.close(); resolve(Boolean(asked.result?.chat_gold)); };
      };
    })""")


def push_service(context, page, server):
    """What the browser does when its push service has a message."""
    session = context.new_cdp_session(page)
    seen = []
    session.on("ServiceWorker.workerRegistrationUpdated", lambda event: seen.extend(event["registrations"]))
    session.send("ServiceWorker.enable")
    page.wait_for_timeout(200)
    [registration] = [one for one in seen if one["scopeURL"] == f"{server}/app" and not one["isDeleted"]]

    def deliver(**message):
        session.send("ServiceWorker.deliverPushMessage", {
            "origin": server, "registrationId": registration["registrationId"], "data": json.dumps(message)})
        page.wait_for_timeout(300)
    return deliver


def notes(context):
    return context.service_workers[0].evaluate("""async () => (await registration.getNotifications())
      .map(({title, body, tag}) => ({title, body, tag}))""")


@pytest.mark.parametrize("installed", [False, True], ids=["tab", "installed"])
def test_a_device_missing_on_the_network_registers_when_it_returns(full_browser, phase4_server, installed):
    reachable = False
    with app(full_browser, phase4_server, on=True, installed=installed, reachable=lambda: reachable) as (context, page, calls):
        assert page.evaluate("matchMedia('(display-mode: standalone)').matches") == installed
        assert not page.evaluate("App.push.sync()")
        assert calls and not page.evaluate("localStorage.getItem('consensio.push.v1')")
        before = len(calls)
        context.set_offline(True)
        page.wait_for_function("() => !navigator.onLine")
        reachable = True
        context.set_offline(False)
        page.wait_for_function("() => App.push.active()", timeout=8000)
        assert [method for method, _, _ in calls[before:]] == ["PUT"]
        assert not page.evaluate("window.__asked")


def test_the_switch_signs_this_browser_on_and_off(full_browser, phase4_server):
    with app(full_browser, phase4_server) as (context, page, calls):
        # The browser may say yes already: only the switch means it.
        page.wait_for_timeout(300)
        assert calls == [] and not context.service_workers
        page.evaluate("() => { const box = document.getElementById('runNotifySwitch'); box.checked = true; box.dispatchEvent(new Event('change', {bubbles: true})); }")
        page.wait_for_function("() => App.push.active()")
        [(method, who, body)] = calls
        assert method == "PUT" and who.startswith("Bearer ") and body["transport"] == "web"
        [worker] = context.service_workers
        assert worker.url == f"{phase4_server}/push-worker.js"
        # It stands between no request and the server.
        assert page.evaluate("navigator.serviceWorker.getRegistrations().then(all => all.map(one => new URL(one.scope).pathname))") == ["/app"]
        page.evaluate("() => { const box = document.getElementById('runNotifySwitch'); box.checked = false; box.dispatchEvent(new Event('change', {bubbles: true})); }")
        page.wait_for_function("async () => !(await navigator.serviceWorker.getRegistrations()).length")
        assert calls[1][0] == "DELETE" and calls[1][2] == "f" * 64
        assert not page.evaluate("window.__subscribed()")


def test_questions_only_survives_reload_and_filters_in_flight_messages(full_browser, phase4_server):
    with app(full_browser, phase4_server, on=True) as (context, page, calls):
        switched_on(page)
        page.evaluate("App.openSettings('agentSettingsSection')")
        choice = page.locator("#runNotifyQuestionsOnly")
        expect(choice).to_be_visible()
        expect(choice).not_to_be_checked()
        choice.check()
        expect(choice).to_be_enabled()
        assert calls[-1][2]["questions_only"] is True

        page.reload(wait_until="domcontentloaded")
        switched_on(page)
        expect(choice).to_be_checked()
        deliver = push_service(context, page, phase4_server)
        page.goto(phase4_server + "/privacy", wait_until="domcontentloaded")
        deliver(kind="done", chat=OTHER)
        deliver(kind="failed", chat=OTHER)
        deliver(kind="waiting", chat=CHAT)
        assert [note["tag"] for note in notes(context)] == [f"consens-chat-{CHAT}"]


def test_answering_the_main_question_preserves_the_helper_banner(full_browser, phase4_server):
    with app(full_browser, phase4_server, on=True) as (context, page, calls):
        switched_on(page)
        deliver = push_service(context, page, phase4_server)
        page.goto(phase4_server + "/privacy", wait_until="domcontentloaded")
        key = "a" * 32
        tag = f"consens-chat-{CHAT}"
        deliver(kind="waiting", chat=CHAT, question=key)
        deliver(kind="waiting", chat=CHAT)
        assert sorted(note["tag"] for note in notes(context)) == [tag, f"{tag}:{key}"]
        deliver(kind="over", chat=CHAT, question="main")
        assert [note["tag"] for note in notes(context)] == [f"{tag}:{key}"]
        deliver(kind="over", chat=CHAT, question=key)
        assert notes(context) == []


def test_only_the_open_helper_question_remains_until_the_chat_finishes(full_browser, phase4_server):
    with app(full_browser, phase4_server, on=True) as (context, page, calls):
        switched_on(page)
        deliver = push_service(context, page, phase4_server)
        page.goto(phase4_server + "/privacy", wait_until="domcontentloaded")
        first, second = "a" * 32, "b" * 32
        tag = f"consens-chat-{CHAT}"
        for key in (first, second, first):
            deliver(kind="waiting", chat=CHAT, question=key)
        assert sorted(note["tag"] for note in notes(context)) == [f"{tag}:{first}", f"{tag}:{second}"]
        deliver(kind="over", chat=CHAT, question=first)
        assert [note["tag"] for note in notes(context)] == [f"{tag}:{second}"]
        deliver(kind="done", chat=CHAT)
        assert [note["tag"] for note in notes(context)] == [tag]


def test_a_message_shows_while_the_app_is_closed_and_the_click_opens_its_chat(full_browser, phase4_server):
    with app(full_browser, phase4_server, on=True) as (context, page, calls):
        switched_on(page)
        deliver = push_service(context, page, phase4_server)
        # Somebody has the app in front of them.
        deliver(kind="done", chat=CHAT)
        assert notes(context) == []
        # The app is closed; another page of the site is open.
        page.goto(phase4_server + "/privacy", wait_until="domcontentloaded")
        deliver(kind="waiting", chat=CHAT)
        deliver(kind="done", chat=CHAT)
        deliver(kind="done", chat=OTHER)
        assert sorted(notes(context), key=lambda note: note["tag"]) == [
            {"title": "Price of gold", "body": "Your answer is ready.", "tag": f"consens-chat-{CHAT}"},
            {"title": "consens.io", "body": "Your answer is ready.", "tag": f"consens-chat-{OTHER}"}]
        # The click, with the app open again on something else. Without a real
        # click the browser refuses the focus, so that is stood in for.
        page.goto(phase4_server + "/app", wait_until="domcontentloaded")
        page.wait_for_function("() => App.push?.active() && typeof window.openBookmark === 'function'")
        page.evaluate("() => { window.__opened = []; window.openBookmark = id => window.__opened.push(id); }")
        context.service_workers[0].evaluate("""async chat => {
          WindowClient.prototype.focus = async function () { return this; };
          const [notification] = await registration.getNotifications({ tag: `consens-chat-${chat}` });
          self.dispatchEvent(new NotificationEvent('notificationclick', { notification }));
        }""", CHAT)
        page.wait_for_function("() => window.__opened.length")
        assert page.evaluate("window.__opened") == [CHAT]
        assert [note["tag"] for note in notes(context)] == [f"consens-chat-{OTHER}"]


def test_logging_out_leaves_nothing_of_the_account_on_the_device(full_browser, phase4_server):
    with app(full_browser, phase4_server, on=True) as (context, page, calls):
        switched_on(page)
        page.evaluate("() => document.getElementById('logoutButton').click()")
        page.get_by_role("button", name="Log out").last.click()
        page.wait_for_function("() => !App.authState.uid")
        assert [method for method, *_ in calls] == ["PUT", "DELETE"]
        assert page.evaluate("""async () => {
          const kept = await new Promise(resolve => {
            const opening = indexedDB.open('consens-push', 1);
            opening.onsuccess = () => { const asked = opening.result.transaction('kept').objectStore('kept').getAllKeys();
              asked.onsuccess = () => { opening.result.close(); resolve(asked.result); }; };
          });
          return [kept, (await navigator.serviceWorker.getRegistrations()).length, window.__subscribed(), localStorage.getItem('consensio.push.v1')];
        }""") == [[], 0, False, None]


def test_without_a_key_on_the_server_nothing_is_there(full_browser, phase4_server):
    context, page = _real_firebase_page(full_browser, phase4_server, init_script="localStorage.setItem('consensio.runNotify.v1', 'on');")
    try:
        expect(page.locator("#runNotifySetting")).to_be_attached()
        assert page.locator("#runNotifySetting").get_attribute("data-push-key") == ""
        assert page.evaluate("[App.push.supported(), App.push.active()]") == [False, False]
        assert not context.service_workers
    finally:
        context.close()
