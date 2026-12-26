"""The browser of a chat on the computer, for the panel beside the chat
(app/services/connect_screens.py). The computer's side is an echo here; the
real one is in tests/connect/screen.test.mjs."""
import json
import logging
import socketserver
import threading

import pytest
from websockets.exceptions import ConnectionClosed
from websockets.sync.client import connect as open_socket

from app.api.routers import connect as router_module
from app.services import connect_screens, connect_views
from test_connect_line import UID, headers, server, until  # noqa: F401
from test_connect_views import VIEW, Viewer, lines  # noqa: F401

SAID = {"screen": True, "limited": True}


class Computer(Viewer):
    said = SAID

    def send(self, kind, number, body=b""):
        super().send(kind, number, json.dumps(self.said).encode() if kind == 16 else body)


class Echoes(socketserver.ThreadingTCPServer):
    daemon_threads, block_on_close = True, False


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        while data := self.request.recv(65536):
            self.request.sendall(data)


@pytest.fixture
def screen(server, lines):  # noqa: F811
    # Lines of its own: a test that shuts the app down closes those of the process for good.
    server.hub.on_drop = router_module._gone
    with Echoes(("127.0.0.1", 0), Echo) as echo:
        threading.Thread(target=echo.serve_forever, daemon=True).start()
        server.computer = server.connected(hello={"browser": 1})
        server.viewer = Computer(server, server.computer.token, {VIEW: echo.server_address[1]})

        def opened(token=None, **more):
            page = open_socket(server.ws + "/connect/screen", legacy=True)
            page.send(json.dumps({"id_token": token or headers()["Authorization"].removeprefix("Bearer "), "device_id": server.computer.id, "view": VIEW, **more}))
            return page

        server.opened = opened
        yield server
        echo.shutdown()


def refused(page):
    said = json.loads(page.recv(timeout=5))["end"]
    with pytest.raises(ConnectionClosed) as closed:
        page.recv(timeout=5)
    assert closed.value.rcvd.code == said
    return said


def test_what_the_page_and_the_computer_say_goes_through_unread(screen, caplog):
    caplog.set_level(logging.DEBUG)
    with screen.opened() as page:
        secret = b"geheim" * 100_000
        page.send(secret)
        back = b""
        while len(back) < len(secret):
            back += page.recv(timeout=5)
        assert back == secret
        page.send("words are for nobody here")
        assert refused(page) == connect_screens.OVER
    until(lambda: connect_views.lines._streams == 0)
    # The two WebSocket libraries of this test write down every frame at this level, the service never runs at it.
    said = " ".join(record.getMessage() for record in caplog.records if record.name == "root")
    assert "Connect screen open" in said and "geheim" not in said and VIEW not in said


def test_only_the_account_of_the_computer_with_a_view_that_holds_gets_in(screen):
    assert refused(screen.opened(token=" ")) == connect_screens.FORBIDDEN
    assert refused(screen.opened(id_token=None)) == connect_screens.FORBIDDEN
    assert refused(screen.opened(token=headers("someone-else")["Authorization"].removeprefix("Bearer "))) == connect_screens.OFFLINE
    assert refused(screen.opened(device_id="0" * 32)) in {connect_screens.OFFLINE, connect_screens.OVER}
    assert refused(screen.opened(view="ef" * 32)) == connect_screens.OVER
    assert refused(screen.opened(view="x")) == connect_screens.OVER
    # A view of a project is none of a browser.
    screen.viewer.said = {"port": 5173, "limited": False}
    assert refused(screen.opened()) == connect_screens.OVER


def test_the_line_ends_with_the_computer_and_with_what_an_account_may_carry(screen, monkeypatch):
    monkeypatch.setattr(connect_screens, "WATCH_SECONDS", 0.1)
    page = screen.opened()
    page.send(b"a")
    assert page.recv(timeout=5) == b"a"
    with monkeypatch.context() as little:
        little.setattr(connect_views, "HOUR_BYTES", 0)
        assert refused(page) == connect_screens.BUSY
    page = screen.opened()
    page.send(b"a")
    assert page.recv(timeout=5) == b"a"
    screen.computer.close()
    screen.viewer.socket.close()
    assert refused(page) in {connect_screens.OFFLINE, connect_screens.OVER}
