"""A project on the user's own computer, seen through consens.io
(app/services/connect_views.py, connect_view_pages.py).

A real server and real WebSockets. ``Viewer`` stands for the program's end of
the second line (connect/view.mjs) and connects to a small web server that
stands for the project.
"""
import http.server
import json
import re
import socket
import struct
import threading
import time
import zlib
from contextlib import suppress
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect as open_socket
from websockets.sync.server import serve

from app.api.routers import connect as router_module
from app.core import security
from app.services import agent_apps, connect_view_pages, connect_views
from test_connect_line import UID, headers, server, until  # noqa: F401

HOST = "apps.test"
VIEW, KEY = "ab" * 32, "cd" * 8
HEAD = struct.Struct(">BI")


class Viewer:
    """Views to ports of this computer. ``answers`` says for a view what it is
    refused with."""

    def __init__(self, server, token, ports=None):
        # Known before the line stands: a request may already wait for it.
        self.ports, self.limited, self.answers, self.packed = dict(ports or {}), False, {}, False
        self.socket = open_socket(server.ws + "/connect/view", additional_headers={"Authorization": f"Bearer {token}"}, legacy=True)
        assert self.socket.recv(timeout=5) == "ready"
        self.pipes, self.room, self.most = {}, {}, 0
        self.lock, self.more = threading.Lock(), threading.Condition()
        self.closed = threading.Event()
        threading.Thread(target=self._read, daemon=True).start()

    def send(self, kind, number, body=b""):
        with self.lock, suppress(ConnectionClosed):
            self.socket.send(HEAD.pack(kind, number) + body)

    def _read(self):
        with suppress(ConnectionClosed):
            for frame in self.socket:
                kind, number = HEAD.unpack_from(frame)
                body = frame[HEAD.size:]
                if kind == 1:
                    self._open(number, body.decode())
                elif kind == 2 and number in self.pipes:
                    self.pipes[number].sendall(body)
                    self.send(5, number, struct.pack(">I", len(body)))
                elif kind == 4 and number in self.pipes:
                    with suppress(OSError):
                        self.pipes.pop(number).shutdown(socket.SHUT_RDWR)
                elif kind == 5:
                    with self.more:
                        self.room[number] = self.room.get(number, 0) + struct.unpack(">I", body)[0]
                        self.more.notify_all()
        self.closed.set()

    def _open(self, number, view):
        port = self.ports.get(view)
        if view in self.answers or port is None:
            self.send(17, number, self.answers.get(view, "over").encode())
            return
        self.pipes[number] = socket.create_connection(("127.0.0.1", port))
        self.most = max(self.most, len(self.pipes))
        self.send(16, number, json.dumps({"port": port, "limited": self.limited, **({"packed": True} if self.packed else {})}).encode())
        self.send(5, number, struct.pack(">I", 65536))
        threading.Thread(target=self._pump, args=(number, self.pipes[number]), daemon=True).start()

    def _pump(self, number, pipe):
        press = zlib.compressobj(4, zlib.DEFLATED, -zlib.MAX_WBITS) if self.packed else None
        with suppress(OSError):
            while data := pipe.recv(32768):
                if press:
                    data = press.compress(data) + press.flush(zlib.Z_SYNC_FLUSH)
                while data:
                    with self.more:
                        self.more.wait_for(lambda: self.room.get(number, 0) > 0 or number not in self.pipes, 20)
                        size = min(len(data), self.room.get(number, 0))
                        self.room[number] = self.room.get(number, 0) - size
                    if number not in self.pipes:
                        return
                    self.send(2, number, data[:size])
                    data = data[size:]
        if self.pipes.pop(number, None) is not None:
            self.send(3, number)


class Project(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    PAGES = {
        "/": ("<!doctype html><html><head><title>Shop</title></head><body>hello</body></html>", {}),
        "/bare": ("<p>no head at all</p>", {}),
        "/nonce": ("<!doctype html><head lang=de><title>x</title>", {"Content-Security-Policy": "script-src 'nonce-abcdefgh12'; frame-ancestors 'none'; img-src 'self'",
                                                                    "X-Frame-Options": "DENY"}),
        "/away": ("", {"Location": "https://login.example/x?<y>"}), "/home": ("", {"Location": "/"}),
    }

    def log_message(self, *args):
        pass

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/asked":
            return self.answer(json.dumps(dict(self.headers.items())), {"Content-Type": "application/json"})
        if path == "/big":
            return self.answer("x" * 3_000_000, {"Content-Type": "text/plain"})
        if path == "/cookie":
            return self.answer("ok", {"Set-Cookie": "sid=1; Path=/; SameSite=Lax; HttpOnly", "Content-Type": "text/plain"})
        if path == "/slow":
            time.sleep(0.2)
            return self.answer("ok", {"Content-Type": "text/plain"})
        text, more = self.PAGES.get(path, ("missing", {}))
        return self.answer(text, {"Content-Type": "text/html; charset=utf-8", **more}, 302 if "Location" in more else 200)

    def do_POST(self):
        self.answer(self.rfile.read(int(self.headers["Content-Length"])).decode(), {"Content-Type": "text/plain"})

    def answer(self, text, more, status=200):
        body = text.encode()
        self.send_response(status)
        for name, value in more.items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        with suppress(OSError):
            self.wfile.write(body)


@pytest.fixture
def project():
    web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Project)
    threading.Thread(target=web.serve_forever, daemon=True).start()
    yield web.server_address[1]
    web.shutdown()
    web.server_close()


@pytest.fixture
def lines(monkeypatch):
    found = connect_views.ViewLines()
    monkeypatch.setattr(connect_views, "lines", found)
    return found


@pytest.fixture
def seen(server, project, lines, monkeypatch):  # noqa: F811
    """A computer, its second line and a browser that has the project open in a frame."""
    monkeypatch.setenv("AGENT_APP_HOST", HOST)
    monkeypatch.setattr(connect_view_pages, "hub", server.hub)
    server.hub.on_drop = router_module._gone
    computer = server.connected(hello={"projects": 1})
    viewer = Viewer(server, computer.token, {VIEW: project})
    site = str(server.client.base_url).rstrip("/")

    def opened(framed=True, view=VIEW, key=KEY, **more):
        body = {"device_id": computer.id, "view": view, "key": key, "framed": framed, **more}
        return server.client.post("/connect/views", json=body, headers={**headers(), "Origin": site})

    def browser(framed=True, **more):
        client = httpx.Client(base_url=site, headers={"host": HOST, "accept": "text/html"}, timeout=15)
        address = opened(framed, **more).json()["url"]
        assert address.startswith(f"https://{HOST}/__consens/open?t=")
        client.trail = []
        for _ in range(3):
            parts = urlsplit(address)
            answer = client.get(f"{parts.path}?{parts.query}")
            client.trail.append(answer)
            if answer.status_code != 303:
                break
            for cookie in answer.headers.get_list("set-cookie"):
                client.headers["cookie"] = cookie.split(";")[0]
            address = answer.headers["location"]
        return client

    found = type("Seen", (), dict(server=server, computer=computer, viewer=viewer, port=project, site=site, opened=staticmethod(opened),
                                  browser=staticmethod(browser), lines=lines))
    yield found
    viewer.socket.close()


def test_the_page_opens_a_project_in_its_frame_and_the_frames_cookie_belongs_to_both_sites(seen):
    listed = seen.server.client.get("/agent/connect", headers=headers()).json()["devices"][0]
    assert listed["projects"] is True
    client = seen.browser()
    first, second, page = client.trail
    assert first.headers["clear-site-data"] == '"cache", "cookies", "storage"'
    cookie = second.headers["set-cookie"]
    assert cookie.startswith(f"{agent_apps.COOKIE}=") and cookie.endswith("HttpOnly; Secure; SameSite=None; Partitioned")
    assert "cross-origin-opener-policy" not in second.headers
    assert page.text == '<!doctype html><html><head><script src="/__consens/point.js"></script><title>Shop</title></head><body>hello</body></html>'
    assert page.headers.get_list("content-security-policy") == [f"frame-ancestors 'self' {seen.site}"]
    again = client.get("/__consens/open?t=" + parse_qs(urlsplit(seen.opened().json()["url"]).query)["t"][0])
    assert again.status_code == 303 and "clear-site-data" not in again.headers, "the same project keeps what it stored"
    asked = client.get("/asked", headers={"sec-fetch-mode": "cors", "accept-encoding": "gzip", "x-forwarded-for": "10.0.0.1"}).json()
    asked = {name.lower(): value for name, value in asked.items()}
    assert asked["host"] == f"localhost:{seen.port}" and "cookie" not in asked and "x-forwarded-for" not in asked
    assert client.post("/", content=b"a" * 300_000).text == "a" * 300_000
    assert len(client.get("/big").text) == 3_000_000


def test_only_the_page_of_consens_io_shows_it_and_the_projects_other_rules_stay(seen):
    client = seen.browser()
    page = client.get("/nonce")
    assert page.text.startswith('<!doctype html><head lang=de><script src="/__consens/point.js" nonce="abcdefgh12"></script>')
    assert "x-frame-options" not in page.headers
    assert page.headers.get_list("content-security-policy") == ["script-src 'nonce-abcdefgh12'; img-src 'self'", f"frame-ancestors 'self' {seen.site}"]
    assert client.get("/bare").text == '<script src="/__consens/point.js"></script><p>no head at all</p>'
    assert client.get("/", headers={"sec-fetch-mode": "cors"}).text.count("<script") == 0
    assert client.get("/cookie").headers["set-cookie"] == "sid=1; Path=/; HttpOnly; Secure; SameSite=None; Partitioned"
    seen.viewer.limited = True
    rules = client.get("/").headers.get_list("content-security-policy")
    assert rules[1].startswith("default-src 'self' data: blob:") and f"connect-src 'self' data: blob: wss://{HOST}" in rules[1]
    script = client.get("/__consens/point.js")
    assert script.status_code == 200 and "__CONSENS_SITE__" not in script.text


def test_a_tab_of_its_own_gets_the_project_as_it_is(seen):
    client = seen.browser(framed=False)
    assert client.trail[1].headers["set-cookie"].endswith("HttpOnly; Secure; SameSite=Lax")
    assert client.trail[1].headers["cross-origin-opener-policy"] == "same-origin"
    assert "<script" not in client.trail[2].text and client.get("/cookie").headers["set-cookie"] == "sid=1; Path=/; SameSite=Lax; HttpOnly"
    assert client.get("/away").headers["location"].startswith("https://login.example/")


def test_a_page_that_leads_elsewhere_says_so_instead_of_going_there(seen):
    client = seen.browser()
    page = client.get("/away", headers={"accept-language": "de"})
    assert page.status_code == 200 and 'href="https://login.example/x?&lt;y&gt;" target="_blank"' in page.text
    assert "führt aus dem Projekt hinaus" in page.text and '"state": "away"' in page.text
    assert client.get("/home").headers["location"] == "/"
    # A view that is locked in opens no window, so it offers none.
    seen.viewer.limited = True
    assert "<a " not in seen.browser().get("/away").text


def test_the_pages_of_ours_speak_the_language_of_the_page_around_them(seen):
    seen.server.client.cookies.set("consens_lang", "de")
    page = seen.browser().get("/away", headers={"accept-language": "en"})
    assert '<html lang="de"' in page.text and "führt aus dem Projekt hinaus" in page.text


@pytest.mark.parametrize("reason,status", [("over", 410), ("ended", 503), ("starting", 503), ("refused", 502), ("made up", 502)])
def test_the_page_around_the_frame_hears_why_nothing_shows(seen, reason, status):
    client = seen.browser()
    seen.viewer.answers[VIEW] = reason
    page = client.get("/")
    assert page.status_code == status
    said = re.search(r"<script>top\.postMessage\((\{.*?\}), \"(.*?)\"\)</script>", page.text)
    assert json.loads(said[1]) == {"consens": "project", "state": reason if reason != "made up" else "refused"} and said[2] == seen.site
    assert "script-src 'sha256-" in page.headers["content-security-policy"]


def test_who_may_not_look_gets_nowhere(seen):
    client, body = seen.server.client, {"device_id": seen.computer.id, "view": VIEW, "key": KEY, "framed": True}
    assert client.post("/connect/views", json=body).status_code == 401
    assert client.post("/connect/views", json=body, headers=headers("someone-else")).json()["code"] == "not_found"
    assert client.post("/connect/views", json=body, headers={**headers(), "Origin": "https://evil.example"}).json()["code"] == "not_found"
    assert client.post("/connect/views", json={**body, "view": "x"}, headers=headers()).json()["code"] == "not_found"
    for more in ({"Origin": seen.site}, {"Authorization": "Bearer cns_dev_wrong"}):
        with pytest.raises((InvalidStatus, ConnectionClosed)):
            open_socket(seen.server.ws + "/connect/view", additional_headers={"Authorization": f"Bearer {seen.computer.token}", **more}, legacy=True).recv(timeout=5)
    assert httpx.get(f"{seen.site}/", headers={"host": HOST}).status_code == 403


def test_a_frame_without_its_cookie_says_so_and_a_tab_gets_the_usual_page(seen):
    client = httpx.Client(base_url=seen.site, headers={"host": HOST, "accept": "text/html"})
    framed = client.get("/", headers={"sec-fetch-dest": "iframe"})
    assert framed.status_code == 403 and '"state": "cookie"' in framed.text
    assert "frame-ancestors 'self' *" in framed.headers["content-security-policy"]
    plain = client.get("/")
    assert plain.status_code == 403 and "postMessage" not in plain.text and "frame-ancestors 'none'" in plain.headers["content-security-policy"]


def test_the_view_ends_with_the_computer(seen, monkeypatch):
    client = seen.browser()
    seen.server.client.delete(f"/agent/connect/devices/{seen.computer.id}", headers=headers())
    assert seen.viewer.closed.wait(5)
    started = time.monotonic()
    page = client.get("/")
    assert '"state": "offline"' in page.text and time.monotonic() - started < 2


def test_a_cut_line_that_comes_back_is_not_noticed(seen):
    client = seen.browser()
    seen.viewer.socket.close()
    until(lambda: seen.lines.get(UID, seen.computer.id) is None)

    def back():
        time.sleep(0.5)
        seen.viewer = Viewer(seen.server, seen.computer.token, {VIEW: seen.port})
    threading.Thread(target=back).start()
    assert "hello" in client.get("/").text


def test_a_line_that_breaks_while_a_file_loads_ends_that_file_and_leaves_nothing(seen):
    client = seen.browser()
    with client.stream("GET", "/big") as answer:
        assert answer.status_code == 200
        seen.viewer.socket.socket.shutdown(socket.SHUT_RDWR)
        with pytest.raises(httpx.RemoteProtocolError):
            answer.read()
    until(lambda: seen.lines._streams == 0)
    Viewer(seen.server, seen.computer.token, {VIEW: seen.port})
    assert len(client.get("/big").text) == 3_000_000


def test_more_requests_than_places_wait_their_turn(seen, monkeypatch):
    monkeypatch.setattr(connect_views, "MOST_REQUESTS", 4)
    second = Viewer(seen.server, seen.computer.token, {VIEW: seen.port})
    client = seen.browser()
    done = []
    threads = [threading.Thread(target=lambda: done.append(client.get("/slow").text)) for _ in range(12)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(15)
    assert done == ["ok"] * 12 and second.most <= 4
    until(lambda: seen.lines._streams == 0)


def test_what_an_account_loads_in_an_hour_has_an_end(seen, monkeypatch):
    client = seen.browser()
    assert client.get("/big").status_code == 200
    monkeypatch.setattr(connect_views, "HOUR_BYTES", 2_000_000)
    assert client.get("/").status_code == 429


def test_a_packed_answer_arrives_whole_and_counts_as_what_it_was(seen, monkeypatch):
    seen.viewer.packed = True
    client = seen.browser()
    assert client.get("/big").text == "x" * 3_000_000
    assert client.get("/nonce").text.startswith("<!doctype html><head lang=de><script")
    assert client.post("/", content="y" * 200_000).text == "y" * 200_000
    until(lambda: seen.lines._streams == 0)
    monkeypatch.setattr(connect_views, "HOUR_BYTES", 2_000_000)
    assert client.get("/").status_code == 429


@pytest.mark.parametrize("body", [b"\xff" * 100, zlib.compress(b"HTTP/1.1 200 OK\r\n", wbits=-15) + b"more"], ids=["no stream", "after its end"])
def test_a_packed_answer_that_cannot_be_read_ends_that_request_only(seen, body):
    client, whole = seen.browser(), seen.viewer._open

    def broken(number, view):
        seen.viewer.send(16, number, json.dumps({"port": seen.port, "limited": False, "packed": True}).encode())
        seen.viewer.send(5, number, struct.pack(">I", 65536))
        seen.viewer.send(2, number, body)
    seen.viewer._open = broken
    assert client.get("/").status_code == 502
    seen.viewer._open = whole
    assert client.get("/").status_code == 200


def test_a_computer_that_sends_more_than_it_may_loses_its_line(seen):
    client = seen.browser()

    def flood(number, view):
        seen.viewer.send(16, number, json.dumps({"port": seen.port, "limited": False}).encode())
        for _ in range(6):
            seen.viewer.send(2, number, b"x" * 32768)
    seen.viewer._open = flood
    assert client.get("/").status_code == 502
    assert seen.viewer.closed.wait(5)


def test_a_socket_of_the_project_goes_through_with_its_name(seen, project):
    def handle(websocket):
        websocket.send(json.dumps([websocket.request.headers.get("Host"), websocket.request.headers.get("Origin"), websocket.subprotocol]))
        for message in websocket:
            websocket.send(message)
    web = serve(handle, "127.0.0.1", 0, subprotocols=["vite-hmr"])
    threading.Thread(target=web.serve_forever, daemon=True).start()
    port = web.socket.getsockname()[1]
    client = seen.browser()
    seen.viewer.ports[VIEW] = port
    raw = socket.create_connection(("127.0.0.1", seen.server.port))
    with open_socket(f"ws://{HOST}/", sock=raw, additional_headers={"Cookie": client.headers["cookie"]}, subprotocols=["vite-hmr"], legacy=True) as page:
        assert json.loads(page.recv(timeout=5)) == [f"localhost:{port}", f"http://localhost:{port}", "vite-hmr"]
        page.send("x" * 200_000)
        assert page.recv(timeout=5) == "x" * 200_000
    until(lambda: seen.lines._streams == 0)
    web.shutdown()


@pytest.mark.parametrize("path, goes", [("/cookie?tab=2#prices", "/cookie?tab=2#prices"), ("//other.example/x", "/"), ("https://other.example", "/"), ("/\\other.example", "/")])
def test_a_page_opened_anew_goes_on_where_it_was_and_only_there(seen, path, goes):
    client = seen.browser(path=path)
    assert client.trail[1].headers["location"] == goes


def test_the_app_page_may_hold_the_frame_and_no_other_page_may(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()
    app.add_middleware(security.CustomSecurityMiddleware)
    monkeypatch.setenv("AGENT_APP_HOST", HOST)
    client = TestClient(app)
    rule = {path: client.get(path).headers["content-security-policy"] for path in ("/app", "/pricing")}
    assert f"https://{HOST};" in rule["/app"] and HOST not in rule["/pricing"]


# --- one computer among many ----------------------------------------------------------


def test_a_computer_that_never_pauses_leaves_the_server_to_others():
    """The WebSocket hands over what has arrived without giving way itself."""
    import asyncio

    class Socket:
        taken = 0

        async def receive(self):
            self.taken += 1
            return {"type": "websocket.receive", "bytes": HEAD.pack(connect_views.PING, 0)} if self.taken <= 30_000 else {"type": "websocket.disconnect"}

        async def send_bytes(self, data):
            pass

        async def send_text(self, text):
            pass

        async def close(self, code):
            pass

    async def run():
        websocket, turns = Socket(), []
        line = asyncio.ensure_future(connect_views.serve(websocket, "somebody", "0" * 16, lambda: True))
        until_ = time.monotonic() + 1
        while time.monotonic() < until_ and not line.done():
            turns.append(websocket.taken)
            await asyncio.sleep(0.001)
        line.cancel()
        await asyncio.gather(line, return_exceptions=True)
        return websocket.taken, turns

    taken, turns = asyncio.run(run())
    assert len(turns) > 10
    # What it may send at once and in one second, and no more.
    assert taken < 2 * connect_views.FRAMES_PER_SECOND + connect_views.FRAME_BURST


@pytest.mark.parametrize("size", [65_536, 8192])
def test_a_page_without_an_end_to_its_tags_is_passed_on_at_once(size):
    page = connect_view_pages.Page(connect_views.View("somebody", "0" * 16, VIEW, KEY, "https://consens.test"),
                                   {"method": "GET", "headers": [(b"sec-fetch-mode", b"navigate")]})
    page.begin(200, [(b"content-type", b"text/html")])
    text = b"<head " * 12_000
    began = time.thread_time()
    out = b"".join(page.add(text[at:at + size]) for at in range(0, len(text), size)) + page.rest()
    assert time.thread_time() - began < 0.5
    assert out.replace(page.tag, b"") == text and out.count(page.tag) == 1


@pytest.mark.parametrize("size", [1, 5, 1000])
def test_the_head_of_a_page_is_found_however_it_arrives(size):
    page = connect_view_pages.Page(connect_views.View("somebody", "0" * 16, VIEW, KEY, "https://consens.test"),
                                   {"method": "GET", "headers": [(b"sec-fetch-mode", b"navigate")]})
    page.begin(200, [(b"content-type", b"text/html")])
    text = b"<!doctype html><html><header></header>< head><HEAD lang='de'\n class=x><title>a</title>"
    out = b"".join(page.add(text[at:at + size]) for at in range(0, len(text), size)) + page.rest()
    assert out == text.replace(b"class=x>", b"class=x>" + page.tag)
