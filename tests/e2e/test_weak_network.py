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


AT_REST = """() => new Promise(resolve => {
  let last = "", same = 0;
  const look = () => {
    const now = scrollY + "/" + document.documentElement.scrollHeight;
    same = now === last && scrollY > 0 ? same + 1 : 0;
    last = now;
    if (same >= 12) resolve(true); else requestAnimationFrame(look);
  };
  look();
})"""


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
    # Where the reader is: under the words, not above an answer that may be longer than the screen.
    expect(page.locator(".agent-answer-pending")).to_contain_text("Keine Verbindung. Geht von selbst weiter…")
    page.wait_for_timeout(3000)
    line.turn("open")
    expect(body).to_contain_text("consens-059-and-on from consens.", timeout=30000)
    settled(page)
    text = body.inner_text()
    assert [text.count(f"consens-{index:03}") for index in range(60)] == [1] * 60
    assert reopened(page) == ["slow answer"]


LAST_READ = """() => {
  const line = document.querySelector('#questionInput').closest('form, .composer, #composer')?.getBoundingClientRect().top || innerHeight;
  const read = [...document.querySelectorAll('#agentAnswerBody p')].filter(part => part.getBoundingClientRect().top < line - 20);
  return read.length ? read.at(-1).innerText.match(/Part-\\d+/)?.[0] || '' : ''; }"""


def test_what_was_missed_leaves_the_last_words_read_in_view(page, line):
    send(page, "reel please")
    expect(page.locator("#agentAnswerBody")).to_contain_text("Part-010", timeout=20000)
    line.turn("gone")
    expect(page.locator(".agent-answer-pending")).to_contain_text("Keine Verbindung")
    page.wait_for_timeout(1000)
    last = page.evaluate(LAST_READ)
    assert last
    page.wait_for_timeout(5000)
    line.turn("open")
    expect(page.locator("#agentAnswerBody")).to_contain_text("Part-039", timeout=20000)
    settled(page)
    page.wait_for_timeout(1000)
    place = page.evaluate("part => { const at = [...document.querySelectorAll('#agentAnswerBody p')].find(node => node.innerText.includes(part)).getBoundingClientRect(); return [at.top, at.bottom, innerHeight]; }", last)
    assert place[1] > 0 and place[0] < place[2], (last, place)
    expect(page.get_by_role("button", name="Neueste Nachricht")).to_be_visible()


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
        expect(page.locator("#agentAnswerActivity")).to_contain_text("Keine Verbindung. Geht von selbst weiter…")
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


def test_a_message_that_waits_leaves_the_reader_where_they_were(page, line):
    send(page, "reel please")
    settled(page)
    expect(page.locator("#agentAnswerBody")).to_contain_text("Part-039", timeout=20000)
    page.evaluate("() => scrollTo(0, 500)")
    page.wait_for_timeout(500)
    assert page.evaluate("() => scrollY") == 500
    line.turn("gone")
    by_hand(page, "Second from here")
    expect(page.locator(ROW)).to_contain_text(WAITS)
    page.wait_for_timeout(1000)
    assert abs(page.evaluate("() => scrollY") - 500) <= 1


def by_hand(page, words):
    """Playwright's own fill and click scroll the page first."""
    field = page.locator("#questionInput").bounding_box()
    page.mouse.click(field["x"] + 40, field["y"] + field["height"] / 2)
    page.keyboard.type(words)
    page.keyboard.press("Enter")


def test_every_message_over_a_dead_line_arrives_once_and_in_order(page, line):
    send(page, "First one")
    settled(page)
    line.turn("gone")
    for words, rows in (("Second", 1), ("Third", 2), ("Fourth", 2)):
        by_hand(page, words)
        expect(page.locator(ROW)).to_have_count(rows)
        page.wait_for_timeout(700)
    expect(page.locator(ROW).nth(1)).to_contain_text("Third")
    page.wait_for_timeout(1500)
    line.turn("open")
    page.wait_for_function(f"() => ({QUESTIONS})().length === 3", timeout=40000)
    settled(page)
    asked = reopened(page)
    assert [asked[0], asked[1], "".join(asked[2].split())] == ["First one", "Second", "ThirdFourth"]
    expect(page.locator(ROW)).to_have_count(0)


def test_a_chat_that_does_not_open_leaves_the_one_on_screen_in_its_place(page, line):
    for words in ("Chat one", "reel please"):
        page.locator("#newRunButton").click()
        send(page, words)
        settled(page)
    assert reopened(page) == ["reel please"]
    # One turn of the wheel this large, on a page that is still being laid out, goes into Chrome's rubber band.
    page.wait_for_function(AT_REST)
    page.mouse.move(700, 400)
    page.mouse.wheel(0, -1500)
    page.wait_for_timeout(700)
    place = page.evaluate("() => scrollY")
    assert 0 < place < page.evaluate("() => document.documentElement.scrollHeight - innerHeight") - 1000
    # A chat kept on this device opens without the network too, once that copy is written. This is about one that is not there.
    page.evaluate("() => { App.keptChats = { ...App.keptChats, view: async () => null }; }")
    line.turn("gone")
    row = page.locator("#bookmarksContainer .bookmark[data-id]").nth(1).bounding_box()
    page.mouse.click(row["x"] + 40, row["y"] + row["height"] / 2)
    expect(page.get_by_text("Keine Verbindung. Der Chat öffnet sich von selbst, sobald sie wieder da ist.")).to_be_visible(timeout=15000)
    page.wait_for_timeout(900)
    assert abs(page.evaluate("() => scrollY") - place) <= 1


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
    expect(page.get_by_text("Keine Verbindung. Der Chat öffnet sich von selbst, sobald sie wieder da ist.")).to_be_visible(timeout=15000)
    assert page.evaluate(QUESTIONS) == ["Chat two"]
    assert page.locator("#questionInput").input_value() == "Half a thought"
    line.turn("open")
    # Nobody taps again.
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
