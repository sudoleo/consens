"""The app over a poor connection: it opens, sends, uploads, changes chats and
saves settings while the way to the server is gone or the server restarts.

The built page and the app with its Firestore emulator; the agent runs in full
with a scripted provider (chat_seam_server.py). Between them stands a line the
test cuts and opens again (WeakLine).
"""
import json
import re
import socket
import threading
import time
import uuid

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import empty_account
from test_connect_real import FIREBASE_APP_STUB, FIREBASE_AUTH_STUB, UID, serving
from tests.e2e_worker import port

PORT, OUTER = port(8041), port(8042)
REFUSAL = b"HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/html\r\nContent-Length: 20\r\nConnection: close\r\n\r\n<h1>Unavailable</h1>"
# gone: no connection at all. restart: something in front of the server answers 503.
STATES = ["gone", "restart"]
READY = "() => window.__consensioAuthState?.known === true && document.querySelector('#agentModelDropdown')?.options.length > 1"
SETTLED = "() => App.runRegistry.visible() && !App.runRegistry.isExecuting(App.runRegistry.visible().runId)"
QUESTIONS = "() => [...document.querySelectorAll('.thread-history-question-text, #threadAsk .thread-ask-text')].map(node => node.textContent.trim())"
ROW, WAITS = "#agentQueue .is-outbox", "Wartet auf die Verbindung"
ROWS = "words => [...document.querySelectorAll('#bookmarksContainer .bookmark[data-id]')].filter(row => row.innerText.includes(words)).length"


class WeakLine:
    def __init__(self, near_port, far_port):
        self.far_port, self.state, self.pairs = far_port, "open", set()
        self.door = socket.create_server(("127.0.0.1", near_port))
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                near, _ = self.door.accept()
            except OSError:
                return
            threading.Thread(target=self.begin, args=(near,), daemon=True).start()

    def begin(self, near):
        try:
            if self.state == "gone":
                near.close()
            elif self.state == "restart":
                self.refuse(near)
            else:
                far = socket.create_connection(("127.0.0.1", self.far_port))
                pair = (near, far)
                self.pairs.add(pair)
                for source, sink in (pair, pair[::-1]):
                    source.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                    threading.Thread(target=self.pump, args=(pair, source, sink), daemon=True).start()
        except OSError:
            near.close()

    @staticmethod
    def refuse(near):
        near.settimeout(5)
        head = b""
        while b"\r\n\r\n" not in head:
            data = near.recv(65536)
            if not data:
                break
            head += data
        near.sendall(REFUSAL)
        near.shutdown(socket.SHUT_WR)
        # Closed with words unread, the browser would see a reset instead.
        while near.recv(65536):
            pass
        near.close()

    def pump(self, pair, source, sink):
        try:
            while data := source.recv(65536):
                sink.sendall(data)
        except OSError:
            pass
        self.end(pair)

    def end(self, pair):
        self.pairs.discard(pair)
        for side in pair:
            try:
                side.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    def turn(self, state):
        self.state = state
        if state != "open":
            for pair in list(self.pairs):
                self.end(pair)

    def close(self):
        self.turn("gone")
        self.door.close()


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    folder = tmp_path_factory.mktemp("weak")
    empty_account()
    try:
        with serving(folder, port=PORT, app="chat_seam_server", AGENT_FILES_LOCAL_DIR=str(folder / "files")) as (_base, log):
            line = WeakLine(OUTER, PORT)
            try:
                yield f"http://127.0.0.1:{OUTER}", line
            finally:
                line.close()
                print(log.read_text(encoding="utf-8")[-3000:])
    finally:
        empty_account()


@pytest.fixture()
def line(world):
    yield world[1]
    world[1].turn("open")


@pytest.fixture()
def page(browser, world, line):
    context = browser.new_context(viewport={"width": 1280, "height": 860})
    context.add_cookies([{"name": "consens_lang", "value": "de", "url": world[0]}])
    context.add_init_script(f"window.__E2E_INITIAL_UID = {json.dumps(UID)};")
    for part, source in (("app", FIREBASE_APP_STUB), ("auth", FIREBASE_AUTH_STUB)):
        context.route(f"https://www.gstatic.com/firebasejs/9.22.0/firebase-{part}.js",
                      lambda route, _request, source=source: route.fulfill(content_type="application/javascript", body=source))
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(content_type="application/javascript", body=""))
    page = context.new_page()
    page.set_default_timeout(30000)
    page.failures = []
    page.on("pageerror", lambda error: page.failures.append(str(error)))
    page.goto(f"{world[0]}/app", wait_until="domcontentloaded")
    page.wait_for_function(READY)
    yield page
    assert page.failures == []
    context.close()


def send(page, words):
    page.locator("#questionInput").fill(words)
    page.locator("#sendButton").click()


def settled(page):
    page.wait_for_function(SETTLED)
    # Two messages this close together are one gesture (run-registry.js claimStartAction).
    page.wait_for_timeout(500)


def reopened(page):
    page.reload()
    page.wait_for_function(READY)
    page.wait_for_function(f"() => ({QUESTIONS})().some(Boolean)")
    return page.evaluate(QUESTIONS)


@pytest.mark.parametrize("state", STATES)
def test_an_answer_goes_on_after_a_break_whole_and_once(page, line, state):
    send(page, "slow answer")
    body = page.locator("#agentAnswerBody")
    expect(body).to_contain_text("consens-005", timeout=15000)
    line.turn(state)
    expect(page.locator("#agentAnswerActivity")).to_contain_text("Verbindet neu")
    page.wait_for_timeout(3000)
    line.turn("open")
    expect(body).to_contain_text("consens-059-and-on from consens.", timeout=30000)
    settled(page)
    text = body.inner_text()
    assert [text.count(f"consens-{index:03}") for index in range(60)] == [1] * 60
    assert reopened(page) == ["slow answer"]


@pytest.mark.parametrize("state", STATES)
def test_a_message_sent_without_a_connection_goes_out_once(page, line, state):
    send(page, "First one")
    settled(page)
    line.turn(state)
    send(page, "Second from me")
    if state == "gone":
        # Nobody there to answer: it waits over the field, and only there.
        expect(page.locator(ROW)).to_contain_text(WAITS)
        assert page.evaluate(QUESTIONS) == ["First one"]
        expect(page.locator("#agentAnswerBody")).to_contain_text("Hello from consens.")
    else:
        expect(page.locator("#agentAnswerActivity")).to_contain_text("Verbindet neu")
    page.wait_for_timeout(4000)
    if state == "gone":
        # The network is back while the server restarts: that is no answer to the message either.
        line.turn("restart")
        page.wait_for_timeout(3000)
        expect(page.locator(ROW)).to_have_count(1)
    line.turn("open")
    page.wait_for_function(f"() => JSON.stringify(({QUESTIONS})()) === '[\"First one\",\"Second from me\"]'")
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello from consens.", timeout=30000)
    settled(page)
    expect(page.locator(ROW)).to_have_count(0)
    assert page.locator("#questionInput").input_value() == ""
    assert reopened(page) == ["First one", "Second from me"]


@pytest.mark.parametrize("state", STATES)
def test_a_first_message_waits_with_its_file_and_makes_one_chat(page, line, state):
    words = f"Read {uuid.uuid4().hex[:8]}"
    page.locator("#attachFileInput").set_input_files({"name": "notes.txt", "mimeType": "text/plain", "buffer": b"One line of notes\n" * 2000})
    page.wait_for_function("() => window.pendingAttachments.length === 1 && !App.attachments.isImporting()")
    # The chat is there, the way ends under its file.
    page.on("request", lambda request: line.turn(state) if request.method == "POST" and request.url.endswith("/files") and line.state == "open" and not page.cut else None)
    page.cut = False
    send(page, words)
    expect(page.locator(ROW)).to_contain_text(f"{WAITS}, mit 1 Datei", timeout=15000)
    page.cut = True
    assert page.locator("#questionInput").input_value() == ""
    line.turn("open")
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello from consens.", timeout=30000)
    settled(page)
    expect(page.locator("#threadAskAttachments")).to_contain_text("notes.txt")
    assert reopened(page) == [words]
    page.wait_for_function(f"words => ({ROWS})(words) > 0", arg=words)
    assert page.evaluate(ROWS, words) == 1


def test_a_page_opened_during_a_restart_fills_itself(page, line):
    send(page, "Kept for the list")
    settled(page)
    ends = time.monotonic() + 8

    def unavailable(route):
        if time.monotonic() < ends:
            route.fulfill(status=503, content_type="text/html", body="<h1>Unavailable</h1>")
        else:
            route.fallback()
    page.context.route(re.compile(r"^http://127[^/]+/(bookmarks|agent|user_status|usage|api|confirm)"), unavailable)
    page.evaluate("() => localStorage.clear()")
    page.goto("about:blank")
    page.goto(f"http://127.0.0.1:{OUTER}/app", wait_until="domcontentloaded")
    page.wait_for_function("() => document.querySelector('#questionInput')?.getClientRects().length")
    page.locator("#questionInput").fill("Typed meanwhile")
    expect(page.get_by_text("Dein Konto war nicht erreichbar. Neuer Versuch…")).to_be_visible(timeout=15000)
    # Nobody clicks anything: account, models and chats come by themselves.
    page.wait_for_function(READY)
    expect(page.locator("#bookmarksContainer .bookmark[data-id]").first).to_be_visible()
    expect(page.locator(".bookmarks-load-error")).to_have_count(0)
    expect(page.locator("#sendButton")).to_be_enabled()
    assert page.locator("#questionInput").input_value() == "Typed meanwhile"


def test_a_chat_that_cannot_be_opened_says_so_and_opens_later(page, line):
    for words in ("Chat one", "Chat two"):
        page.locator("#newRunButton").click()
        send(page, words)
        settled(page)
    assert reopened(page) == ["Chat two"]
    page.locator("#questionInput").fill("Half a thought")
    line.turn("gone")
    row = page.locator("#bookmarksContainer .bookmark[data-id]").nth(1)
    row.click()
    expect(page.get_by_text(re.compile("nicht erreichbar|offline")).filter(visible=True).first).to_be_visible(timeout=15000)
    assert page.evaluate(QUESTIONS) == ["Chat two"]
    assert page.locator("#questionInput").input_value() == "Half a thought"
    line.turn("open")
    row.click()
    page.wait_for_function(f"() => JSON.stringify(({QUESTIONS})()) === '[\"Chat one\"]'")


@pytest.mark.parametrize("state", STATES)
def test_a_setting_chosen_without_a_connection_is_saved(page, line, state):
    saved = """async () => { const token = await window.auth.currentUser.getIdToken();
      const response = await fetch('/api/my/settings', { headers: { Authorization: 'Bearer ' + token } });
      return (await response.json()).settings?.detailed_progress ?? false; }"""
    wanted = not page.evaluate(saved)
    line.turn(state)
    page.evaluate("value => App.userSettings.set('detailed_progress', value, {})", wanted)
    page.wait_for_timeout(1500)
    line.turn("open")
    page.wait_for_function(f"async wanted => (await ({saved})()) === wanted", arg=wanted)
    assert page.evaluate("() => App.userSettings.get('detailed_progress')") is wanted
