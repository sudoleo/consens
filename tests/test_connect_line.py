"""The line to the user's computer, over a real server and a real WebSocket.

``Computer`` stands for the program (docs/connect.md); the database is the
suite's double. TestClient would not do: it hands over an answer only once it
is whole, and here it matters when each part arrives.
"""
import base64
import gzip
import hashlib
import json
import logging
import queue
import re
import socket
import shutil
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from types import SimpleNamespace

import httpx
import pytest
import uvicorn
from cachetools import TTLCache
from fastapi import FastAPI
from fastapi.exceptions import HTTPException
from slowapi.errors import RateLimitExceeded
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect as open_socket

import main
from app.api.routers import connect as router_module
from app.core.app_host import AppHostMiddleware
from app.core.observability import CorrelationMiddleware, OAuthAccessFilter
from app.core.rate_limit import api_uid_limiter, limiter
from app.core.request_limits import RequestBodyLimitMiddleware
from app.core import security
from app.core.security import CustomSecurityMiddleware
from app.core.site import SITE_URL
from app.services import account_changes, account_deletion, account_tier, connect_access, connect_hub, connect_paths, connect_relay, connect_state, live_board, push
from app.services.agent_memory import FirestoreAgentMemoryRepository
from app.services.api_account_cleanup import ApiAccountInactive
from app.services.connect_devices import FirestoreConnectDevices
from app.services.llm.streaming import SSE_PADDING
from test_chat_history import FakeChatDatabase

UID, OTHER = "plan-owner", "someone-else"
CHAT, FILE, NOTE = "a" * 32, "b" * 32, "c" * 12
MARKER = "zebra-geheim-4711"
PROVIDERS = {"chatgpt": {"state": "ready", "models": [{"id": "gpt-6", "label": "GPT-6", "default": True}]},
             "claude": {"state": "signed_out"}}


def headers(who=UID):
    return {"Authorization": f"Bearer {who}"}


class Computer:
    """The program's end of the line. ``next`` gives the server's messages
    without its pings, ``answer`` a whole answer."""

    def __init__(self, server, token, *, hello=None, **options):
        self.socket = open_socket(server.ws + "/connect/ws", additional_headers={"Authorization": f"Bearer {token}"},
                                  legacy=True, **options)
        self.messages = queue.Queue()
        self.pings = 0
        threading.Thread(target=self._read, daemon=True).start()
        if hello is not False:
            # A full server says so without waiting for it.
            with suppress(ConnectionClosed):
                self.send(t="hello", **{"protocol": 2, "version": "1.0.0", "name": "x", "platform": "darwin",
                                        "providers": PROVIDERS, **(hello or {})})

    def _read(self):
        try:
            for text in self.socket:
                message = json.loads(text)
                if message["t"] == "ping":
                    self.pings += 1
                    # The server may close right behind its ping: what it said
                    # in between is still to be read.
                    with suppress(ConnectionClosed):
                        self.send(t="pong", n=message["n"])
                else:
                    self.messages.put(message)
        except ConnectionClosed:
            pass
        self.messages.put({"t": "closed"})

    def send(self, **message):
        self.socket.send(json.dumps(message))

    def next(self, kind=None, timeout=5):
        while True:
            message = self.messages.get(timeout=timeout)
            if kind is None or message["t"] == kind:
                return message

    def request(self):
        """The next request with its whole body."""
        request, body = self.next("req"), b""
        if request["length"]:
            self.send(t="pull", id=request["id"], bytes=request["length"])
        while (message := self.next())["t"] != "end":
            if message["t"] == "chunk":
                assert message["id"] == request["id"] and len(message["data"]) <= 90_000
                body += base64.b64decode(message["data"])
        return request, body

    def answer(self, request, body, *, status=200, type="application/json"):
        self.send(t="res", id=request["id"], status=status, type=type)
        if body:
            self.send(t="chunk", id=request["id"], data=body if isinstance(body, str) else json.dumps(body))
        self.send(t="end", id=request["id"])

    def bye(self):
        reason = self.next("bye")["reason"]
        assert self.next()["t"] == "closed"
        return reason

    def close(self):
        self.socket.close()


@pytest.fixture
def server(monkeypatch):
    limiter.reset()
    api_uid_limiter.reset()
    db = FakeChatDatabase()
    hub = connect_hub.Hub()
    inactive, admins, testers, mails = set(), set(), set(), []
    repo = FirestoreConnectDevices(db)

    def ensure_active(uid):
        if uid in inactive:
            raise ApiAccountInactive("blocked")

    for name, value in {"hub": hub, "_saved": TTLCache(maxsize=100, ttl=0.01), "devices": repo, "db_firestore": db, "ACCESS_SECONDS": 0.05, "ADMIT_SECONDS": 0,
                        "memory_repository": FirestoreAgentMemoryRepository(db), "get_user_tier": lambda uid: "free",
                        "refresh_account_status": lambda uid: None,
                        "verify_user_token": lambda token: token if token in {UID, OTHER} else 1 / 0,
                        "account_status": SimpleNamespace(ensure_active=ensure_active)}.items():
        monkeypatch.setattr(router_module, name, value)
    monkeypatch.setattr(router_module.auth, "get_user", lambda uid: SimpleNamespace(email=f"{uid}@example.com"))
    monkeypatch.setattr(router_module.mailer, "is_configured", lambda: True)
    monkeypatch.setattr(router_module.mailer, "deliver_now", mails.append)
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: uid in admins)
    monkeypatch.setattr(connect_access, "is_connect_tester", lambda uid: uid in testers)
    for name in ("CONNECT_ACCESS", "CONNECT_CLAUDE", "CONNECT_CHATGPT"):
        monkeypatch.setenv(name, "all")
    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(HTTPException, main.handle_http_exception)
    app.add_exception_handler(RateLimitExceeded, main.handle_rate_limit)
    app.add_middleware(CustomSecurityMiddleware)
    app.add_middleware(RequestBodyLimitMiddleware)
    app.add_middleware(CorrelationMiddleware)
    app.add_middleware(AppHostMiddleware)
    app.include_router(router_module.router)
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    process = uvicorn.Server(uvicorn.Config(app, log_config=None, lifespan="off", timeout_graceful_shutdown=2))
    thread = threading.Thread(target=process.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not process.started and time.monotonic() < deadline:
        time.sleep(0.01)
    client = httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=10)
    pool = ThreadPoolExecutor(8)
    computers = []

    def connected(uid=UID, **options):
        _, code = repo.create_pairing(uid)
        _, device, token = repo.pair(code, name="MacBook", platform="mac", arch="arm64", version="1.0.0")
        computer = Computer(served, token, **options)
        computers.append(computer)
        computer.token, computer.id = token, device["id"]
        computer.welcome = computer.next("welcome")
        return computer

    def ask(computer, method, path, *, who=UID, **options):
        return pool.submit(client.request, method, f"/connect/d/{computer.id}/{path}", headers={
            **headers(who), **options.pop("headers", {})}, **options)

    served = SimpleNamespace(app=app, ws=f"ws://127.0.0.1:{port}", port=port, client=client, db=db, hub=hub, repo=repo, mails=mails,
                             inactive=inactive, admins=admins, testers=testers, connected=connected, ask=ask)
    yield served
    for computer in computers:
        computer.close()
    pool.shutdown(wait=False, cancel_futures=True)
    client.close()
    process.should_exit = True
    thread.join(10)


def until(check, seconds=5):
    deadline = time.monotonic() + seconds
    while not (value := check()):
        assert time.monotonic() < deadline, "did not happen in time"
        time.sleep(0.01)
    return value


def message(**fields):
    return {"question": "Hi", "client_request_id": "r-1", "model_id": "plan:chatgpt:gpt-6", **fields}


# --- connecting a computer ------------------------------------------------------


def test_a_computer_is_connected_with_the_owners_full_address_and_they_get_a_mail(server):
    made = server.client.post("/agent/connect/pairings", headers=headers()).json()
    assert made["commands"]["mac"] == made["commands"]["linux"]
    unix, windows = made["commands"]["mac"], made["commands"]["windows"]
    for tool in ("curl -fsSL", "wget -qO-"):
        assert f"{tool} {SITE_URL}/static/connect/install.sh | sh -s -- {made['code']}" in unix
    assert f"{SITE_URL}/static/connect/install.ps1))) {made['code']}" in windows
    assert windows.index("LanguageMode") < windows.index("[scriptblock]")
    asked = server.client.post("/connect/pair/inspect", json={"code": made["code"]})
    assert asked.json() == {"account": f"{UID}@example.com"} and asked.headers["cache-control"] == "private, no-store"
    assert server.client.get(f"/agent/connect/pairings/{made['pairing_id']}", headers=headers()).json() == {
        "status": "waiting", "step": "terminal"}
    paired = server.client.post("/connect/pair", json={"code": made["code"], "name": "Max' <b>Mac</b>", "platform": "darwin",
                                                       "arch": "arm64", "version": "1.0.0"})
    assert paired.status_code == 201 and set(paired.json()) == {"device_id", "token", "account_key"}
    assert re.fullmatch(r"[0-9a-f]{24}", paired.json()["account_key"]) and UID not in paired.json()["account_key"]
    assert server.client.get(f"/agent/connect/pairings/{made['pairing_id']}", headers=headers()).json() == {
        "status": "connected", "device_id": paired.json()["device_id"]}
    until(lambda: server.mails)
    mail = server.mails[0]
    assert mail["To"] == f"{UID}@example.com" and "Max' <b>Mac</b>" in mail.get_body(("plain",)).get_content()
    assert "<b>Mac</b>" not in mail.get_body(("html",)).get_content()
    again = server.client.post("/connect/pair/inspect", json={"code": made["code"]})
    never = server.client.post("/connect/pair/inspect", json={"code": "ZZZZZ-ZZZZZ"})
    assert again.status_code == never.status_code == 404 and again.json() == never.json()
    assert again.json()["code"] == "invalid_code"


def test_the_code_for_the_program_works_only_for_the_program(server):
    verifier = "v" * 43
    wanted = {"challenge": hashlib.sha256(verifier.encode()).hexdigest()}
    code = server.client.post("/agent/connect/pairings", headers=headers(), json=wanted).json()["code"]
    machine = {"code": code, "platform": "mac", "version": "1.0.0"}
    for path in ("/connect/pair/inspect", "/connect/pair"):
        refused = [server.client.post(path, json={**machine, **proof}) for proof in ({}, {"verifier": "w" * 43})]
        assert [(answer.status_code, answer.json()["code"]) for answer in refused] == [(404, "invalid_code")] * 2
        assert server.client.post(path, json={**machine, "verifier": verifier}).status_code in (200, 201)
    for wrong in ("x" * 64, "a" * 63, "a" * 64 + "\n", 5):
        assert server.client.post("/agent/connect/pairings", headers=headers(), json={"challenge": wrong}).status_code == 422


def test_the_browser_that_connects_a_computer_is_named_to_it_and_to_nobody_else(server):
    key = {"spki": "A" * 122 + "==", "name": "iPhone\u202e, Safari\n" + "x" * 100}
    made = server.client.post("/agent/connect/pairings", headers=headers(), json={"key": key}).json()
    said = server.client.post("/connect/pair/inspect", json={"code": made["code"]}).json()
    assert set(said) == {"account", "key"} and said["key"]["spki"] == key["spki"]
    assert said["key"]["name"].isprintable() and len(said["key"]["name"]) <= 60
    paired = server.client.post("/connect/pair", json={"code": made["code"], "platform": "mac", "version": "1.0.0"})
    assert set(paired.json()) == {"device_id", "token", "account_key"}
    # With the code its key is gone from the database as well.
    assert key["spki"] not in repr(server.db.__dict__)
    for wrong in ({"spki": "x"}, {"spki": "A" * 124}, {"spki": key["spki"], "more": 1}, {"spki": key["spki"], "name": "x" * 201}, "x"):
        assert server.client.post("/agent/connect/pairings", headers=headers(), json={"key": wrong}).status_code == 422


def test_closing_the_page_takes_the_code_and_the_name_back(server):
    key = {"spki": "A" * 122 + "==", "name": "Annas iPhone"}
    made = server.client.post("/agent/connect/pairings", headers=headers(), json={"key": key}).json()
    address = f"/agent/connect/pairings/{made['pairing_id']}"
    assert server.client.delete(address).status_code == 401
    assert "Annas iPhone" in repr(server.db.__dict__)
    for _ in range(2):
        assert server.client.delete(address, headers=headers()).json() == {"status": "cancelled"}
    assert "Annas iPhone" not in repr(server.db.__dict__)
    assert server.client.post("/connect/pair/inspect", json={"code": made["code"]}).status_code != 200


def test_connected_version_is_current_even_before_the_database_write(server, monkeypatch):
    async def delayed_save(*args):
        pass

    monkeypatch.setattr(router_module, "_save", delayed_save)
    monkeypatch.setattr(router_module, "PROGRAM_VERSION", "1.16.10")
    computer = server.connected(hello={"version": "1.16.4", "note_images": True})
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert device["version"] == "1.16.4" and device["note_images"]
    assert device["available_version"] == "1.16.10" and not device["update_required"]
    for shipped in ["1.16.4", "1.16.3"]:
        monkeypatch.setattr(router_module, "PROGRAM_VERSION", shipped)
        [current] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
        assert "available_version" not in current
    computer.close()


def test_the_list_says_whether_a_program_can_work_on_projects(server):
    listed = lambda: server.client.get("/agent/connect", headers=headers()).json()["devices"][0]  # noqa: E731
    computer = server.connected(hello={"access": 1})
    assert listed()["access"] == 1
    computer.close()
    until(lambda: not listed()["online"])
    assert listed()["access"] == 1, "also while it is off"
    for said in (None, "1", True, -1, 1.5, 1000):
        older = Computer(server, computer.token, hello={} if said is None else {"access": said})
        older.next("welcome")
        assert listed()["access"] == 0
        older.close()


@pytest.mark.parametrize("name", ["files", "note_images"])
def test_the_list_only_advertises_file_features_while_supported(server, name):
    listed = lambda: server.client.get("/agent/connect", headers=headers()).json()["devices"][0]  # noqa: E731
    computer = server.connected(hello={name: True})
    assert listed()[name] is True
    computer.close()
    until(lambda: not listed()["online"])
    assert name not in listed(), "nobody can ask it now"
    older = Computer(server, computer.token, hello={name: "yes"})
    older.next("welcome")
    assert name not in listed()
    older.close()


@pytest.mark.parametrize("name", ["undo", "copies", "schedules", "later", "shorten", "guides", "coordinates", "installs", "git", "carried", "auto", "browser", "simulator", "load", "usage", "warm", "balance"])
def test_the_list_says_what_a_program_can_do_by_its_number(server, name):
    listed = lambda: server.client.get("/agent/connect", headers=headers()).json()["devices"][0]  # noqa: E731
    computer = server.connected(hello={name: 1})
    assert listed()[name] == 1
    computer.close()
    until(lambda: not listed()["online"])
    for said in (None, "1", True, -1):
        older = Computer(server, computer.token, hello={} if said is None else {name: said})
        older.next("welcome")
        assert name not in listed()
        older.close()


def test_the_list_says_whether_a_program_knows_the_newer_ways_with_chats(server):
    """Search, archive, branch, side chat, taking a message back: the page offers none of it without."""
    listed = lambda: server.client.get("/agent/connect", headers=headers()).json()["devices"][0]  # noqa: E731
    computer = server.connected(hello={"chats": 1})
    assert listed()["chats"] == 1
    computer.close()
    until(lambda: not listed()["online"])
    for said in (None, "1", True, -1):
        older = Computer(server, computer.token, hello={} if said is None else {"chats": said})
        older.next("welcome")
        assert "chats" not in listed()
        older.close()


def test_guessing_codes_stops_after_ten_tries_over_both_routes(server):
    body = {"code": "ZZZZZ-ZZZZZ", "platform": "mac", "version": "1.0.0"}
    tries = [server.client.post("/connect/pair" + ("/inspect" if index % 2 else ""), json=body).status_code
             for index in range(10)]
    assert tries == [404] * 10
    assert server.client.post("/connect/pair", json=body).status_code == 429
    assert server.client.post("/connect/pair/inspect", json=body).status_code == 429


def test_diagnostics_read_the_last_state_without_refresh_and_relay_only_their_own_fields(server):
    computer = server.connected()
    line = server.hub.get(UID, computer.id)
    assert server.client.get("/agent/connect?diagnosis=1", headers=headers()).json()["devices"][0]["online"]
    assert line.refreshed == 0
    key = "a" * 32
    call = server.ask(computer, "GET", f"doctor?key={key}&id=browser&token=secret")
    request, body = computer.request()
    assert request["query"] == {"key": key, "id": "browser"} and not body
    computer.answer(request, {"checks": []})
    assert call.result(5).json() == {"checks": []}
    assert server.ask(computer, "POST", "doctor/repair", who=OTHER, json={}).result(5).status_code == 404
    assert server.ask(computer, "GET", "doctor?key=invalid").result(5).status_code == 404
    call = server.ask(computer, "POST", "doctor/repair", json={"id": "service", "proof": {}})
    request, body = computer.request()
    assert json.loads(body) == {"id": "service", "proof": {}}
    computer.answer(request, {"code": "proof_required"}, status=403)
    assert call.result(5).status_code == 403


def test_the_list_shows_what_is_live_and_removing_ends_the_line_at_once(server):
    computer = server.connected()
    assert computer.welcome["providers"] == ["claude", "chatgpt"] and computer.welcome["protocol"] == 2
    listed = server.client.get("/agent/connect", headers=headers()).json()
    assert listed["enabled"] is True and listed["providers"] == ["claude", "chatgpt"]
    [device] = listed["devices"]
    assert device["online"] is True and device["update_required"] is False and device["platform"] == "mac"
    assert device["providers"]["chatgpt"]["models"][0]["id"] == "gpt-6"
    assert computer.next("refresh")
    computer.send(t="providers", providers={"chatgpt": {"state": "limited"}})
    until(lambda: server.client.get("/agent/connect", headers=headers()).json()["devices"][0]["providers"].get("chatgpt", {}).get("state")
          == "limited")
    assert server.client.get("/agent/connect", headers=headers(OTHER)).json()["devices"] == []
    path = f"/agent/connect/devices/{computer.id}"
    assert server.client.patch(path, headers=headers(OTHER), json={"name": "x"}).status_code == 404
    assert server.client.delete(path, headers=headers(OTHER)).status_code == 404
    assert server.client.patch(path, headers=headers(), json={"name": "Work"}).status_code == 200
    waiting = server.ask(computer, "GET", "bookmarks")
    computer.next("req")
    assert server.client.delete(path, headers=headers()).status_code == 200
    assert computer.bye() == "revoked"
    assert waiting.result(5).json()["code"] == "device_offline"
    assert server.ask(computer, "GET", "bookmarks").result(5).status_code == 404
    late = Computer(server, computer.token, hello=False)
    assert late.bye() == "revoked"


def test_the_list_names_the_apps_there_are_and_only_over_https(server, monkeypatch):
    apps = lambda: server.client.get("/agent/connect", headers=headers()).json()["apps"]  # noqa: E731
    for name in ("CONNECT_APP_MAC_URL", "CONNECT_APP_MAC_INTEL_URL", "CONNECT_APP_WINDOWS_URL"):
        monkeypatch.delenv(name, raising=False)
    assert apps() == {}
    monkeypatch.setenv("CONNECT_APP_MAC_URL", " https://downloads.example/consens.dmg ")
    assert apps() == {"mac": "https://downloads.example/consens.dmg"}
    monkeypatch.setenv("CONNECT_APP_WINDOWS_URL", "https://downloads.example/consens.exe")
    assert set(apps()) == {"mac", "windows"}
    monkeypatch.setenv("CONNECT_APP_MAC_INTEL_URL", "https://downloads.example/intel.dmg")
    assert apps()["mac_intel"] == "https://downloads.example/intel.dmg" and len(apps()) == 3
    monkeypatch.delenv("CONNECT_APP_MAC_INTEL_URL")
    for wrong in ("http://downloads.example/x", "javascript:alert(1)", "https://", "//downloads.example/x", "x",
                  "https://[broken", "https://downloads.example/a b", "https://user:pw@downloads.example/x"):
        monkeypatch.setenv("CONNECT_APP_WINDOWS_URL", wrong)
        assert set(apps()) == {"mac"}, wrong


def test_the_list_names_the_guide_to_whoever_may_read_it(server, monkeypatch):
    """/help/connect opens for the same accounts, before it is public (test_connect_guide.py)."""
    helped = lambda who=UID: server.client.get("/agent/connect", headers=headers(who)).json().get("help", False)  # noqa: E731
    server.testers.add(UID)
    assert helped() is helped(OTHER) is True
    monkeypatch.setenv("CONNECT_CLAUDE", "off")
    assert helped() is helped(OTHER) is True
    for name in ("CONNECT_CHATGPT", "CONNECT_ACCESS"):
        for value, tester in (("testers", True), ("admin", False), ("off", False), ("", False)):
            with monkeypatch.context() as switch:
                switch.setenv(name, value)
                assert (helped(), helped(OTHER)) == (tester, False), (name, value)


def test_leaving_the_test_group_ends_an_open_line_as_fast_as_the_switch(server, monkeypatch):
    monkeypatch.setattr(connect_access, "is_connect_tester", security.is_connect_tester)
    monkeypatch.setattr(security, "db_firestore", server.db)
    monkeypatch.setattr(account_tier.auth, "get_user", lambda uid: SimpleNamespace(uid=uid, email=""))
    monkeypatch.setattr(security, "_tier_cache", TTLCache(maxsize=10, ttl=600))
    monkeypatch.setenv("CONNECT_ACCESS", "testers")
    assert server.client.post("/agent/connect/pairings", headers=headers()).status_code == 403
    account_tier.set_connect_tester(UID, True, admin_uid="operator", db=server.db)
    computer = server.connected()
    assert computer.welcome["providers"] == ["claude", "chatgpt"]
    assert server.client.get("/agent/connect", headers=headers(OTHER)).json()["enabled"] is False
    waiting = server.ask(computer, "GET", "bookmarks")
    computer.next("req")
    account_tier.set_connect_tester(UID, False, admin_uid="operator", db=server.db)
    assert computer.bye() == "disabled" and waiting.result(5).json()["code"] == "device_offline"
    assert server.ask(computer, "GET", "bookmarks").result(5).json()["code"] == "disabled"
    assert Computer(server, computer.token, hello=False).bye() == "disabled"


def test_a_computer_removes_itself_with_its_token_as_often_as_it_likes(server, monkeypatch):
    computer, other = server.connected(), server.connected()
    leave = lambda token: server.client.delete("/connect/device", headers={"Authorization": f"Bearer {token}"})  # noqa: E731
    # Malformed, never given out or used up: the same answer, which names no reason.
    strangers = [leave("cns_dev_" + "x" * 43), leave("x"), leave(UID), server.client.delete("/connect/device"),
                 server.client.delete("/connect/device", headers={"Cookie": f"session={computer.token}"})]
    assert len(server.repo.list(UID)) == 2
    waiting = server.ask(computer, "GET", "bookmarks")
    computer.next("req")
    # Taking access away works with the plans closed, too, and for a blocked account.
    server.inactive.add(UID)
    left, *again = [leave(computer.token) for _ in range(3)]
    assert (left.status_code, left.content) == (204, b"") and left.headers["cache-control"] == "private, no-store"
    assert {(answer.status_code, answer.text) for answer in again + strangers} == {(401, again[0].text)}
    assert again[0].json()["code"] == "revoked"
    assert computer.bye() == "revoked" and waiting.result(5).json()["code"] == "device_offline"
    assert [row["id"] for row in server.repo.list(UID)] == [other.id]
    assert Computer(server, computer.token, hello=False).bye() == "revoked"
    assert server.ask(computer, "GET", "bookmarks").result(5).status_code == 404
    assert server.hub.get(UID, other.id) is not None
    server.inactive.clear()
    monkeypatch.setenv("CONNECT_ACCESS", "off")
    assert leave(other.token).status_code == 204 and server.repo.list(UID) == []


def test_a_computer_that_repeats_its_goodbye_also_ends_a_line_left_open(server, monkeypatch):
    computer = server.connected()
    leave = lambda: server.client.delete("/connect/device", headers={"Authorization": f"Bearer {computer.token}"})  # noqa: E731
    with monkeypatch.context() as broken:
        broken.setattr(server.db, "run_transaction", lambda operation: 1 / 0)
        assert leave().status_code == 503 and len(server.repo.list(UID)) == 1
    # Gone from the database, by a process that ended before it could end the line.
    server.repo.remove(UID, computer.id)
    assert leave().status_code == 204 and computer.bye() == "revoked"
    assert leave().status_code == 401
    limiter.reset()
    assert [leave().status_code for _ in range(21)][-1] == 429


@pytest.mark.parametrize("path,data", [
    ("providers/chatgpt/login", {"action": "cancel", "id": "a" * 32}), ("providers/claude/check", {}),
    ("providers/claude/login", {"proof": {"sign": "test"}}),
])
def test_sign_in_controls_reach_only_the_owners_computer(server, path, data):
    computer = server.connected()
    assert server.ask(computer, "POST", path, who=OTHER, json=data).result(5).status_code == 404
    call = server.ask(computer, "POST", path, json=data)
    request, body = computer.request()
    assert request["path"] == f"/{path}" and json.loads(body) == data
    computer.answer(request, {"state": "ready"})
    assert call.result(5).json() == {"state": "ready"}


def test_only_chatgpt_can_be_signed_in_to_from_the_page(server):
    computer = server.connected()
    path = f"/agent/connect/devices/{computer.id}/providers"
    assert server.client.post(f"{path}/chatgpt/login", headers=headers()).status_code == 200
    assert computer.next("login") == {"t": "login", "provider": "chatgpt"}
    assert server.client.post(f"{path}/chatgpt/logout", headers=headers()).status_code == 200
    assert computer.next("logout")["provider"] == "chatgpt"
    for provider in ("claude", "gemini"):
        assert server.client.post(f"{path}/{provider}/login", headers=headers()).status_code == 404
    assert server.client.post(f"{path}/chatgpt/login", headers=headers(OTHER)).status_code == 404
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    offline = server.client.post(f"{path}/chatgpt/login", headers=headers())
    assert offline.status_code == 503 and offline.json()["code"] == "device_offline"


@pytest.mark.parametrize("account", [False, True])
def test_revocation_does_not_wait_for_the_websocket_goodbye(server, monkeypatch, account):
    computer = server.connected()
    asked = {"Authorization": f"Bearer {computer.token}"}
    # A slow socket can keep the goodbye waiting behind a write.
    pending = []
    end = server.hub._end
    monkeypatch.setattr(server.hub, "_end", lambda line, reason: pending.append((line, reason)))
    if account:
        server.inactive.add(UID)
        server.hub.drop_account(UID)
    else:
        assert server.client.delete(f"/agent/connect/devices/{computer.id}", headers=headers()).status_code == 200
    try:
        assert server.client.get("/connect/profile", headers=asked).status_code == 401
        assert server.hub.get(UID, computer.id) is None
    finally:
        for line, reason in pending:
            end(line, reason)
    assert computer.bye() == "revoked"


def test_the_profile_gives_the_memory_only_while_it_is_on(server):
    computer = server.connected()
    asked = {"Authorization": f"Bearer {computer.token}"}
    FirestoreAgentMemoryRepository(server.db).apply(UID, [{"op": "add", "id": "", "text": "Rides a tram."}], origin="user")
    profile = server.client.get("/connect/profile", headers=asked).json()
    assert profile["language"] == "en" and "Rides a tram." in profile["memory"]
    server.db.collection("users").document(UID).collection("memory").document("profile").set({"enabled": False}, merge=True)
    assert server.client.get("/connect/profile", headers=asked).json()["memory"] == ""
    assert server.client.get("/connect/profile", headers=headers()).status_code == 401
    server.inactive.add(UID)
    # Deleting the account ends its lines, and with them what they vouch for.
    server.hub.drop_account(UID)
    until(lambda: server.hub.get(UID, computer.id) is None)
    assert server.client.get("/connect/profile", headers=asked).status_code == 401


# --- the switches -----------------------------------------------------------------


def test_closed_plans_are_closed_in_every_route_but_a_computer_can_still_be_removed(server, monkeypatch):
    computer = server.connected()
    monkeypatch.setenv("CONNECT_ACCESS", "off")
    assert computer.bye() == "disabled"
    listed = server.client.get("/agent/connect", headers=headers()).json()
    assert listed["enabled"] is False and listed["providers"] == []
    assert listed["devices"][0]["online"] is False and listed["devices"][0]["providers"] == {}
    device = f"/agent/connect/devices/{computer.id}"
    for method, path, body in (("POST", "/agent/connect/pairings", {}), ("GET", f"/agent/connect/pairings/{'0' * 32}", None),
                               ("PATCH", device, {"name": "x"}), ("POST", f"{device}/providers/chatgpt/login", None),
                               ("GET", f"/connect/d/{computer.id}/bookmarks", None)):
        refused = server.client.request(method, path, headers=headers(), json=body)
        assert (refused.status_code, refused.json()["code"]) == (403, "disabled"), path
    assert server.client.get("/connect/profile", headers={"Authorization": f"Bearer {computer.token}"}).status_code == 403
    assert Computer(server, computer.token, hello=False).bye() == "disabled"
    assert server.client.delete(device, headers=headers()).status_code == 200


ALL_CHECKS = {provider: ["other", "same", "consens"] for provider in ("claude", "chatgpt")}


@pytest.mark.parametrize(("off", "claude", "chatgpt"), [
    ("", ALL_CHECKS["claude"], ALL_CHECKS["chatgpt"]), (" , ", ALL_CHECKS["claude"], ALL_CHECKS["chatgpt"]),
    ("claude", [], ALL_CHECKS["chatgpt"]), ("Claude:Other, chatgpt:same", ["same", "consens"], ["other", "consens"]),
    ("all", [], []), ("claude:othr", [], []), ("another", [], []), ("gemini", ALL_CHECKS["claude"], ALL_CHECKS["chatgpt"]),
])
def test_the_operator_says_what_checks_by_itself(monkeypatch, off, claude, chatgpt):
    monkeypatch.setenv("CONNECT_CHECK_OFF", off)
    assert connect_access.automatic_checks(("claude", "chatgpt")) == {"claude": claude, "chatgpt": chatgpt}
    assert connect_access.automatic_checks(("claude",)) == {"claude": [source for source in claude if source != "other"]}


@pytest.mark.parametrize(("off", "depths"), [
    ("", ["work", "along"]), ("along", ["work"]), ("Work", []), ("claude", ["work", "along"]), ("all", []), ("alogn", []),
])
def test_the_operator_says_how_far_a_plan_looks(monkeypatch, off, depths):
    monkeypatch.setenv("CONNECT_CHECK_OFF", off)
    assert connect_access.check_depths() == depths
    assert (connect_access.automatic_checks(("claude",))["claude"] == ["same", "consens"]) is (off in {"", "along", "Work"})


def test_a_computer_hears_within_seconds_what_may_check_by_itself(server, monkeypatch):
    computer = server.connected(hello={"check": 1})
    assert computer.welcome["checks"] == ALL_CHECKS
    listed = lambda: server.client.get("/agent/connect", headers=headers()).json()  # noqa: E731
    assert listed()["checks"] == ALL_CHECKS and listed()["devices"][0]["check"] == 1
    assert computer.welcome["check_depths"] == listed()["check_depths"] == ["work", "along"]
    monkeypatch.setenv("CONNECT_CHECK_OFF", "claude:other")
    assert computer.next("welcome")["checks"] == {**ALL_CHECKS, "claude": ["same", "consens"]}
    assert listed()["checks"]["claude"] == ["same", "consens"]
    monkeypatch.setenv("CONNECT_CHECK_OFF", "along")
    assert computer.next("welcome")["check_depths"] == listed()["check_depths"] == ["work"]
    computer.close()
    until(lambda: not listed()["devices"][0]["online"])
    assert "check" not in listed()["devices"][0]
    older = Computer(server, computer.token)
    assert older.next("welcome") and "check" not in listed()["devices"][0]
    older.close()


def test_the_computer_picks_among_the_plans_that_are_open(server):
    computer = server.connected(hello={"balance": 1})
    server.ask(computer, "POST", "agent", json=message(model_id="plan:auto"))
    _, body = computer.request()
    assert json.loads(body)["model_id"] == "plan:auto"
    # Not as one of several, and by no other name.
    for wrong in ({"models": [{"model_id": "plan:auto"}]}, {"model_id": "plan:auto:x"}):
        refused = server.ask(computer, "POST", "agent", json=message(**wrong)).result(5)
        assert refused.json()["code"] == "model_unavailable"
    assert router_module._model_allowed({"model_id": "plan:auto"}, []) == "disabled"


def test_one_closed_provider_is_told_to_the_computer_and_gets_no_message(server, monkeypatch):
    computer = server.connected()
    monkeypatch.setenv("CONNECT_CLAUDE", "admin")
    assert computer.next("welcome")["providers"] == ["chatgpt"]
    refused = server.ask(computer, "POST", "agent", json=message(model_id="plan:claude:opus")).result(5)
    assert (refused.status_code, refused.json()["code"]) == (403, "disabled")
    for wrong in (None, "claude-opus", "plan:another:x", ["plan:chatgpt:gpt-6"]):
        refused = server.ask(computer, "POST", "agent", json=message(model_id=wrong)).result(5)
        assert (refused.status_code, refused.json()["code"]) == (422, "model_unavailable")
    for models, code in (([{"model_id": "plan:chatgpt:gpt-6"}, {"model_id": "plan:claude:opus"}], "disabled"), ([None], "model_unavailable")):
        refused = server.ask(computer, "POST", "agent", json=message(models=models)).result(5)
        assert refused.json()["code"] == code
    # Nor does it review. Whose answer the open one reads only the computer knows (tests/connect/review.test.mjs).
    review = f"agent/chats/{CHAT}/turns/{FILE}/review"
    refused = server.ask(computer, "POST", review, json=message(model_id="plan:claude:opus")).result(5)
    assert (refused.status_code, refused.json()["code"]) == (403, "disabled")
    refused = server.ask(computer, "POST", f"agent/chats/{CHAT}/shorten", json={"client_request_id": "s1", "model_id": "plan:claude:opus"}).result(5)
    assert (refused.status_code, refused.json()["code"]) == (403, "disabled")
    assert server.client.get("/agent/connect", headers=headers()).json()["devices"][0]["providers"].keys() == {"chatgpt"}
    # None of them reached it: the next request is this one.
    asked = server.ask(computer, "GET", "bookmarks")
    request, _ = computer.request()
    assert request["path"] == "/bookmarks"
    computer.answer(request, {"bookmarks": []})
    assert asked.result(5).status_code == 200


# --- the line itself ----------------------------------------------------------------


def test_a_line_opens_only_for_a_program_with_a_token_and_a_greeting(server):
    computer = server.connected()
    with pytest.raises(InvalidStatus):
        open_socket(server.ws + "/connect/ws", origin="https://www.consens.io",
                    additional_headers={"Authorization": f"Bearer {computer.token}"})
    assert Computer(server, "cns_dev_" + "x" * 43, hello=False).bye() == "revoked"
    assert Computer(server, "", hello=False).bye() == "revoked"
    assert Computer(server, computer.token, hello={"version": "0.1.0"}).bye() == "update_required"
    assert Computer(server, computer.token, hello={"protocol": 1}).bye() == "update_required"
    assert Computer(server, computer.token, hello={"protocol": 3}).bye() == "protocol"
    for bad in ("{", "[]", '{"t": 5}', '{"t":"hello"}', "[" * 5000):
        other = Computer(server, computer.token, hello=False)
        other.socket.send(bad)
        assert other.bye() == "protocol"
    # None of the refused ones took the place of the line that works.
    asked = server.ask(computer, "GET", "bookmarks")
    computer.answer(computer.request()[0], {})
    assert asked.result(5).status_code == 200


def test_the_newest_line_of_a_computer_counts(server):
    computer = server.connected()
    waiting = server.ask(computer, "GET", "bookmarks")
    computer.next("req")
    newer = Computer(server, computer.token)
    assert newer.next("welcome")
    assert computer.bye() == "replaced" and waiting.result(5).json()["code"] == "device_offline"
    newer.id = computer.id
    asked = server.ask(newer, "GET", "bookmarks")
    newer.answer(newer.request()[0], {"bookmarks": [1]})
    assert asked.result(5).json() == {"bookmarks": [1]}


def test_the_pages_of_its_account_hear_that_a_plan_can_be_asked_now_but_not_every_new_number(server, monkeypatch):
    told = account_changes.AccountChanges()
    monkeypatch.setattr(account_changes, "changes", told)
    computer = server.connected()
    line = server.hub.get(UID, computer.id)

    def says(state, used):
        start = told.cursor()
        computer.send(t="providers", providers={"claude": {"state": state, "usage": [{"window": "five_hour", "used": used, "resets_at": "2026-12-25T20:00:00Z"}]}})
        until(lambda: [row["used"] for row in line.providers["claude"]["usage"]] == [used] and line.providers["claude"]["state"] == state)
        time.sleep(0.05)
        return told.since(UID, start)["changes"], told.since(OTHER, start)["changes"]

    says("absent", 0.1)
    assert says("ready", 0.2) == ([{"kind": "computer", "id": computer.id}], [])
    assert says("ready", 0.3) == ([], [])
    assert says("limited", 1.0) == ([{"kind": "computer", "id": computer.id}], [])
    computer.close()


def test_the_pages_of_its_account_hear_that_a_computer_is_back_and_no_others(server, monkeypatch):
    told = account_changes.AccountChanges()
    monkeypatch.setattr(account_changes, "changes", told)
    computer = server.connected()
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    start = told.cursor()
    again = Computer(server, computer.token)
    assert again.next("welcome")
    assert told.since(UID, start)["changes"] == [{"kind": "computer", "id": computer.id}]
    assert told.since(OTHER, start)["changes"] == []
    # One that is turned away at the door is not back.
    start = told.cursor()
    server.hub.closing = True
    refused = Computer(server, computer.token)
    assert refused.bye() == "shutdown" and told.since(UID, start)["changes"] == []
    again.close()


def test_a_silent_line_is_dead_and_a_deleted_account_ends_its_lines(server, monkeypatch):
    computer = server.connected()
    until(lambda: computer.pings)
    server.hub.drop_account(OTHER)
    monkeypatch.setattr(account_deletion, "hub", server.hub)
    account_deletion.FirestoreAccountDeletion(server.db)._delete_connect_devices(UID)
    assert computer.bye() == "revoked"
    assert not [path for path in server.db.documents if path[0].startswith("connect_")]
    second = server.connected()
    monkeypatch.setattr(router_module, "DEAD_SECONDS", 0.2)
    assert second.bye() == "protocol"


def test_a_computer_that_takes_nothing_more_gives_its_place_back(server, monkeypatch):
    computer = server.connected()
    line = server.hub.get(UID, computer.id)

    async def blocked(text):
        await connect_hub.asyncio.Event().wait()

    monkeypatch.setattr(connect_hub, "SEND_SECONDS", 0.05)
    monkeypatch.setattr(line.websocket, "send_text", blocked)
    # The computer itself still holds its end open and says nothing.
    assert server.hub.tell(UID, computer.id, {"t": "ping", "n": 0})
    until(lambda: server.hub.count() == 0)


def test_a_restart_says_so_before_the_line_closes(server):
    computer = server.connected()
    server.hub.begin_shutdown()
    assert computer.bye() == "shutdown"
    assert Computer(server, computer.token, hello=False).bye() == "shutdown"


def test_lines_handed_over_to_the_next_process_leave_the_door_open(server):
    computer = server.connected()
    server.hub.end_all("shutdown")
    assert computer.bye() == "shutdown"
    again = Computer(server, computer.token)
    assert again.next("welcome")
    again.close()


# --- nothing waits for the database that need not --------------------------------


def slowly(function, seconds):
    def slow(*args, **options):
        time.sleep(seconds)
        return function(*args, **options)
    return slow


def test_an_answer_right_after_the_welcome_does_not_wait_for_the_database(server, monkeypatch):
    computer = server.connected()
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    monkeypatch.setattr(server.repo, "current", slowly(server.repo.current, 0.4))
    monkeypatch.setattr(server.repo, "seen", slowly(server.repo.seen, 0.4))
    again = Computer(server, computer.token)
    assert again.next("welcome")
    started = time.monotonic()
    asked = server.ask(computer, "GET", "bookmarks")
    again.answer(again.request()[0], {})
    assert asked.result(5).status_code == 200 and time.monotonic() - started < 0.3
    again.close()


def test_pings_go_on_while_the_database_hangs(server, monkeypatch):
    back = threading.Event()
    monkeypatch.setattr(router_module, "HEARTBEAT_SECONDS", 0.05)
    monkeypatch.setattr(router_module, "_providers_now", lambda uid, before: back.wait(10) and before)
    try:
        computer = server.connected()
        until(lambda: computer.pings >= 5, 3)
    finally:
        back.set()


def test_a_provider_closes_while_the_database_hangs(server, monkeypatch):
    back, reading = threading.Event(), threading.Event()
    # Trigger the read even on a runner whose monotonic clock has not reached the refresh interval.
    monkeypatch.setattr(router_module, "AHEAD_SECONDS", 0)
    monkeypatch.setattr(router_module, "refresh_account_status", lambda uid: reading.set() or back.wait(10))
    computer = server.connected()
    try:
        asked = server.ask(computer, "GET", "bookmarks")
        computer.answer(computer.request()[0], {})
        assert asked.result(5).status_code == 200
        # Somebody uses the line: the account's status is read ahead for the next request.
        assert reading.wait(5)
        monkeypatch.setenv("CONNECT_ACCESS", "off")
        assert computer.bye() == "disabled"
    finally:
        back.set()


def test_a_computer_removed_while_it_connects_gets_no_line(server, monkeypatch):
    """Between the token's check and the open line nobody finds a line to end."""
    computer = server.connected()
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    checked, removed = threading.Event(), threading.Event()
    current = server.repo.current

    def then_removed(token_hash):
        found = current(token_hash)
        checked.set()
        assert removed.wait(5)
        return found

    monkeypatch.setattr(server.repo, "current", then_removed)
    late = Computer(server, computer.token)
    assert checked.wait(5)
    assert server.client.delete(f"/agent/connect/devices/{computer.id}", headers=headers()).status_code == 200
    removed.set()
    assert late.next()["reason"] == "revoked" and server.hub.get(UID, computer.id) is None


def test_the_profile_reads_side_by_side_and_not_again_what_the_line_checked(server, monkeypatch):
    computer = server.connected()
    asked = {"Authorization": f"Bearer {computer.token}"}
    reads = []
    current, snapshot = server.repo.current, router_module.memory_repository.snapshot
    meeting = threading.Barrier(2, timeout=10)

    def together(read):
        """Comes back only once the other reads are under way as well."""
        return lambda *args, **more: meeting.wait() is not None and read(*args, **more)

    monkeypatch.setattr(server.repo, "current", lambda token_hash: reads.append("device") or together(current)(token_hash))
    monkeypatch.setattr(router_module.memory_repository, "snapshot", together(snapshot))
    monkeypatch.setattr(router_module.account_language, "of", together(lambda uid, db: "de"))
    assert server.client.get("/connect/profile", headers=asked).json()["language"] == "de"
    assert not reads
    # A check made long ago is made again, beside the rest.
    monkeypatch.setattr(router_module, "CHECKED_SECONDS", 0)
    meeting = threading.Barrier(3, timeout=10)
    assert server.client.get("/connect/profile", headers=asked).status_code == 200
    assert reads == ["device"]
    meeting = threading.Barrier(1)
    server.inactive.add(UID)
    assert server.client.get("/connect/profile", headers=asked).status_code == 401


def test_a_check_the_database_could_not_answer_ends_no_line_and_vouches_for_nothing(server, monkeypatch):
    computer = server.connected()
    line, asked = server.hub.get(UID, computer.id), {"Authorization": f"Bearer {computer.token}"}
    before, tries = line.checked, []
    monkeypatch.setattr(router_module, "RECHECK_SECONDS", 0.05)
    current = server.repo.current
    monkeypatch.setattr(server.repo, "current", lambda token_hash: tries.append(1) or 1 / 0)
    until(lambda: len(tries) >= 2)
    assert line.checked == before and not line.closed.is_set()
    monkeypatch.setattr(router_module, "CHECKED_SECONDS", 0)
    assert server.client.get("/connect/profile", headers=asked).status_code == 503
    monkeypatch.setattr(server.repo, "current", current)
    until(lambda: line.checked > before)
    server.inactive.add(UID)
    assert computer.bye() == "revoked"


def test_waiting_writes_of_many_computers_hold_no_request_up(server, monkeypatch):
    back = threading.Event()
    monkeypatch.setattr(server.repo, "seen", lambda token_hash, **fields: back.wait(20))
    uids = [f"many-{index}" for index in range(40)]
    monkeypatch.setattr(router_module, "verify_user_token", lambda token: token)
    try:
        computers = [server.connected(uid) for uid in uids]
        asked = server.ask(computers[-1], "GET", "bookmarks", who=uids[-1])
        computers[-1].answer(computers[-1].request()[0], {})
        assert asked.result(3).status_code == 200
    finally:
        back.set()


def test_a_program_that_repeats_itself_writes_nothing(server, monkeypatch):
    monkeypatch.setattr(router_module, "_saved", TTLCache(maxsize=100, ttl=0.5))
    writes, seen = [], server.repo.seen
    monkeypatch.setattr(server.repo, "seen", lambda token_hash, **fields: writes.append(time.monotonic()) or seen(token_hash, **fields))
    computer = server.connected()
    until(lambda: writes)
    for _ in range(12):
        computer.send(t="providers", providers=PROVIDERS)
        time.sleep(0.06)
    assert len(writes) == 1
    # One that says something new each time is written now and then, the last of it included.
    for number in range(12):
        computer.send(t="providers", providers={"chatgpt": {"state": "ready", "plan": f"p{number}"}})
        time.sleep(0.06)
    until(lambda: server.repo.list(UID)[0]["providers"]["chatgpt"]["plan"] == "p11")
    # That a reading is fresh is shown at once and stored with the next thing worth storing.
    time.sleep(0.6)
    count, at = len(writes), ""
    for second in range(12):
        at = f"2026-12-22T10:00:{second:02}+00:00"
        computer.send(t="providers", providers={"chatgpt": {"state": "ready", "plan": "p11", "usage_at": at}})
        time.sleep(0.06)
    until(lambda: server.hub.get(UID, computer.id).providers["chatgpt"]["usage_at"] == at)
    listed = server.client.get("/agent/connect", headers=headers()).json()["devices"][0]
    assert listed["providers"]["chatgpt"]["usage_at"] == at and len(writes) == count
    computer.close()
    until(lambda: server.repo.list(UID)[0]["providers"]["chatgpt"]["usage_at"] == at)
    del writes[count:]
    assert len(writes) <= 4 and all(later - earlier >= 0.4 for earlier, later in zip(writes, writes[1:]))


# --- how many there may be ------------------------------------------------------------


def test_a_full_server_refuses_the_next_computer_and_keeps_the_others(server, monkeypatch):
    monkeypatch.setenv("CONNECT_MAX_LINES", "2")
    first, second = server.connected(), server.connected()
    read, authenticate = [], server.repo.authenticate
    monkeypatch.setattr(server.repo, "authenticate", lambda token: read.append(token) or authenticate(token))
    _, code = server.repo.create_pairing(OTHER)
    _, device, token = server.repo.pair(code, name="Mac", platform="mac", arch="", version="1.0.0")
    # Refused before anything is read, so that knocking costs next to nothing.
    assert [Computer(server, token, hello=False).bye() for _ in range(3)] == ["busy"] * 3 and read == []
    asked = server.ask(second, "GET", "bookmarks")
    request, _ = second.request()
    second.answer(request, {"bookmarks": []})
    assert asked.result(5).status_code == 200
    # A computer that comes back takes its own place, also when its old line looks alive.
    again = Computer(server, first.token)
    assert again.next("welcome") and first.bye() == "replaced"
    assert server.hub.get(OTHER, device["id"]) is None
    again.close()
    until(lambda: server.hub.count() == 1)
    late = Computer(server, token)
    assert late.next("welcome")
    late.close()


def test_two_computers_never_share_the_last_place(monkeypatch):
    """Both found room when they knocked; what counts is who registers first."""
    monkeypatch.setenv("CONNECT_MAX_LINES", "1")
    hub, line = connect_hub.Hub(), lambda name: SimpleNamespace(  # noqa: E731
        device=SimpleNamespace(uid=UID, device_id=name, token_hash=name), closed=threading.Event(),
        loop=SimpleNamespace(call_soon_threadsafe=lambda call: None))
    first, second = line("one"), line("two")
    assert hub.has_room("one") and hub.has_room("two")
    assert hub.register(first, 1.0) is None and hub.register(second, 1.0) == "busy"
    assert hub.get(UID, "one") is first and hub.get(UID, "two") is None
    assert hub.has_room("one") and not hub.has_room("two")
    assert hub.register(line("one"), 1.0) is None
    hub.unregister(first)
    assert hub.count() == 1
    # The process went away while this one stood in the queue.
    hub.begin_shutdown()
    assert hub.register(line("one"), 1.0) == "shutdown"


@pytest.mark.parametrize("value", ["", "0", "-5", "many", "1e3", " 7 "])
def test_a_wrong_limit_is_the_usual_one(monkeypatch, value):
    monkeypatch.setenv("CONNECT_MAX_LINES", value)
    assert connect_hub.most_lines() == (7 if value == " 7 " else connect_hub.MOST_LINES)
    monkeypatch.delenv("CONNECT_MAX_LINES")
    assert connect_hub.most_lines() == connect_hub.MOST_LINES


def test_news_goes_to_the_devices_with_the_chats_address_and_stays_nowhere(server, monkeypatch, caplog):
    # As in production: uvicorn prints frames only at DEBUG.
    caplog.set_level(logging.INFO)
    monkeypatch.setattr(push, "enabled", lambda: True)
    told = []
    monkeypatch.setattr(push, "tell", lambda *news: told.append(news))
    monkeypatch.setattr(push, "over", lambda *news: told.append((*news, "over")))
    computer = server.connected()
    assert computer.welcome["news"] is True
    # What this server cannot read ends no line: a newer program may say more.
    for odd in ({}, {"chat": CHAT}, {"chat": CHAT, "kind": "title"}, {"chat": CHAT, "kind": ["done"]}, {"chat": "../x", "kind": "done"}, {"chat": 7, "kind": "done"}):
        computer.send(t="news", **odd)
    computer.send(t="news", chat=CHAT, kind="waiting", title=MARKER)
    until(lambda: told)
    assert told == [(UID, f"pc_{computer.id}_{CHAT}", "waiting")]
    # The question is answered there.
    computer.send(t="news", chat=CHAT, kind="over")
    until(lambda: len(told) == 2)
    assert told.pop() == (UID, f"pc_{computer.id}_{CHAT}", "over")
    # Whether its changes wait is said of one that is done, and of nothing else.
    for more in ({"kind": "done", "left": True}, {"kind": "done", "left": "yes"}, {"kind": "failed", "left": True}):
        computer.send(t="news", chat=CHAT, **more)
    until(lambda: len(told) == 4)
    assert [news[2] for news in told[1:]] == ["left", "done", "failed"]
    del told[1:]
    assert CHAT not in caplog.text and MARKER not in caplog.text
    kept = repr(server.db.documents)
    assert computer.id in kept and CHAT not in kept and MARKER not in kept
    # One that cannot stop floods nobody's phone.
    monkeypatch.setattr(router_module, "NEWS_PER_MINUTE", 3)
    for _ in range(6):
        computer.send(t="news", chat=CHAT, kind="done")
    computer.send(t="pong", n=0)
    time.sleep(0.3)
    assert len(told) <= 3


def test_what_runs_on_a_computer_reaches_the_iphones_display_until_its_line_is_gone(server, monkeypatch):
    heard = []
    assert "live" not in server.connected().welcome
    monkeypatch.setattr(router_module.apns, "configured", lambda: True)
    monkeypatch.setattr(live_board, "computer", lambda *said: heard.append(said))
    monkeypatch.setattr(live_board, "computer_away", lambda uid, device, now=False: heard.append((uid, device, now)))
    computer = server.connected()
    assert computer.welcome["live"] is True
    runs = [{"chat": CHAT, "name": "Taxes", "state": "working", "age": 3}]
    computer.send(t="live", runs=runs)
    computer.send(t="live")
    until(lambda: len(heard) == 2)
    assert heard == [(UID, computer.id, runs), (UID, computer.id, None)]
    # Another line of the same computer took over: it is not away.
    again = Computer(server, computer.token)
    again.next("welcome")
    computer.close()
    time.sleep(0.2)
    assert len(heard) == 2
    again.close()
    until(lambda: len(heard) == 3)
    assert heard[-1] == (UID, computer.id, False)
    # Removed for good.
    router_module._gone(UID, computer.id)
    assert heard[-1] == (UID, computer.id, True)


def test_helper_news_passes_only_the_opaque_key_for_this_chat(server, monkeypatch):
    told = []
    monkeypatch.setattr(push, "enabled", lambda: True)
    monkeypatch.setattr(push, "tell", lambda *news: told.append(news))
    monkeypatch.setattr(push, "over", lambda *news, last=False: told.append((*news, last)))
    computer = server.connected()
    key = "a" * 32
    for invalid in ("", "word", [], None):
        computer.send(t="news", chat=CHAT, kind="answered", question=invalid)
    computer.send(t="news", chat=CHAT, kind="waiting", question=key, text=MARKER)
    computer.send(t="news", chat=CHAT, kind="answered", question=key)
    computer.send(t="news", chat=CHAT, kind="answered", question="main")
    computer.send(t="news", chat=CHAT, kind="over", question=key)
    until(lambda: len(told) >= 4)
    chat = f"pc_{computer.id}_{CHAT}"
    assert told == [(UID, chat, "waiting", key), (UID, chat, key, False), (UID, chat, "main", False), (UID, chat, key, True)]


def test_a_chat_that_another_one_began_goes_into_the_same_project(server, monkeypatch):
    placed = []
    other = "c" * 32

    def place(db, uid, chat, beside):
        placed.append((uid, chat, beside))
        if chat != CHAT:
            raise RuntimeError("no database")
        return len(placed) > 1

    monkeypatch.setattr(router_module.chat_projects, "place_beside", place)
    monkeypatch.setattr(router_module, "BESIDE_AGAIN_SECONDS", 0)
    computer = server.connected()
    assert computer.welcome["beside"] is True
    for wrong in ({"chat": "x", "of": other}, {"chat": CHAT}, {"chat": CHAT, "of": 7}):
        computer.send(t="beside", **wrong)
    computer.send(t="beside", chat=CHAT, of=other)
    # Said only once it is so: the computer asks again for whatever it did not hear about.
    assert computer.next("beside")["chat"] == CHAT
    # The page may be a moment behind with where the other one stands.
    assert placed == [(UID, CHAT, other)] * 2
    computer.send(t="beside", chat="d" * 32, of=other)
    until(lambda: len(placed) == 3)
    computer.send(t="beside", chat=CHAT, of=other)
    assert computer.next("beside")["chat"] == CHAT
    assert placed == [(UID, CHAT, other)] * 2 + [(UID, "d" * 32, other), (UID, CHAT, other)]


def test_a_task_brings_its_channels_along_and_may_speak_without_a_chat(server, monkeypatch):
    told, written = [], []
    monkeypatch.setattr(push, "tell", lambda *news: told.append(news))
    monkeypatch.setattr(router_module.planned_news, "write", lambda *news: written.append(news))
    computer = server.connected()
    assert computer.welcome["planned_news"] is True
    # Without it the program keeps Full Auto off (connect/runs.mjs rest).
    assert computer.welcome["accounts"] is True
    task = {"run": "b" * 32, "mail": True, "telegram": False}
    # An answer without its task, and a task's own words without one, say nothing.
    computer.send(t="news", chat="", kind="off")
    computer.send(t="news", chat="", kind="done", task=task)
    computer.send(t="news", chat=CHAT, kind="off", task=task)
    computer.send(t="news", chat=CHAT, kind="done", task=task)
    computer.send(t="news", chat="", kind="off", task=task)
    until(lambda: len(written) == 2)
    name = f"pc_{computer.id}_{CHAT}"
    assert told == [(UID, name, "done"), (UID, "", "off")]
    assert [news[2:] for news in written] == [(name, "done", {"run": "b" * 32, "channels": ["email"]}), ("", "off", {"run": "b" * 32, "channels": ["email"]})]


@pytest.mark.parametrize("reason", ["model_unavailable", "signed_out"])
def test_a_failed_planned_run_gives_one_next_step(server, monkeypatch, reason):
    told, written = [], []
    monkeypatch.setattr(push, "tell", lambda *news: told.append(news))
    monkeypatch.setattr(router_module.planned_news, "write", lambda *news: written.append(news))
    computer = server.connected()
    task = {"run": "b" * 32, "mail": True, "reason": reason}
    computer.send(t="news", chat=CHAT, kind="failed", task=task)
    until(lambda: written)
    assert told == [(UID, "", reason)]
    assert written[0][2:] == ("", reason, {"run": task["run"], "channels": ["email"]})


def test_without_keys_the_computer_is_not_asked_for_news(server, monkeypatch):
    monkeypatch.setattr(push, "enabled", lambda: False)
    assert "news" not in server.connected().welcome


def test_after_a_restart_the_computers_come_in_one_by_one(server, monkeypatch):
    """They all return within the same half second. Their checks neither come
    together nor take the threads of the ordinary requests."""
    tokens = []
    for index in range(6):
        _, code = server.repo.create_pairing(f"user-{index}")
        tokens.append(server.repo.pair(code, name="Mac", platform="mac", arch="", version="1.0.0")[2])
    monkeypatch.setattr(router_module, "ADMIT_SECONDS", 0.3)
    monkeypatch.setattr(router_module, "ADMIT_WAIT_SECONDS", 1)
    at, names, authenticate = [], set(), server.repo.authenticate

    def watched(token):
        at.append(time.monotonic())
        names.add(threading.current_thread().name.rsplit("_", 1)[0])
        return authenticate(token)

    monkeypatch.setattr(server.repo, "authenticate", watched)
    computers = [Computer(server, token) for token in tokens]
    said = [computer.next() for computer in computers]
    assert [message["t"] for message in said].count("welcome") == len(at) >= 4
    assert {message.get("reason") for message in said if message["t"] == "bye"} <= {"busy"}
    assert max(at) - min(at) >= 0.5 and names == {"connect-checks"}
    for computer in computers:
        computer.close()


def test_the_queue_at_the_door_has_an_end_and_empties_itself():
    hub = connect_hub.Hub()
    assert [hub.turn(0.3, 1, now=100) for _ in range(6)] == pytest.approx([0, 0.3, 0.6, 0.9, None, None])
    assert hub.turn(0.3, 1, now=100.5) == pytest.approx(0.7) and hub.turn(0.3, 1, now=100.5) == pytest.approx(1)
    assert hub.turn(0.3, 1, now=100.5) is None and hub.turn(0.3, 1, now=200) == 0


def test_the_switch_closes_a_line_while_every_check_hangs(server, monkeypatch):
    computer, held = server.connected(), threading.Event()
    checks = ThreadPoolExecutor(1)
    checks.submit(held.wait, 10)
    monkeypatch.setattr(router_module, "_checks", checks)
    try:
        monkeypatch.setenv("CONNECT_ACCESS", "off")
        assert computer.bye() == "disabled"
    finally:
        held.set()
        checks.shutdown()


# --- passing through ------------------------------------------------------------------


@pytest.mark.parametrize(("method", "path", "body"), [
    ("GET", "bookmarks?cursor=abc&limit=20", None), ("GET", f"bookmarks/{CHAT}/conversation?limit=5", None),
    ("GET", f"bookmarks/{CHAT}/conversation?limit=5&order=newest", None),
    ("PATCH", f"bookmarks/{CHAT}/title", {"title": "Ü"}), ("PATCH", f"bookmarks/{CHAT}/pin", {"pinned": True}),
    ("POST", "chats", {"title": "", "temporary": True}), ("DELETE", f"chats/{CHAT}", None), ("POST", "agent", message()),
    ("GET", f"agent/chats/{CHAT}/live?request_id=r%3A1&after=7", None),
    ("POST", f"agent/chats/{CHAT}/requests/r%3A1/stop", None), ("POST", f"agent/chats/{CHAT}/requests/r.1/notes", {"text": "x"}),
    ("POST", f"agent/chats/{CHAT}/requests/r-1/notes/{NOTE}/now", None), ("GET", f"files/{CHAT}", None),
    ("POST", f"chats/{CHAT}/seen", {}),
    ("POST", f"agent/chats/{CHAT}/turns/{FILE}/review", {"model_id": "plan:claude:opus", "client_request_id": "r1"}),
    ("PATCH", f"agent/chats/{CHAT}/turns/{FILE}/review", {"request_id": "r1"}),
    ("POST", f"agent/chats/{CHAT}/shorten", {"client_request_id": "s1", "model_id": "plan:claude:opus"}),
    ("POST", f"agent/chats/{CHAT}/turns/{FILE}/pick", {"answer": FILE}),
    ("POST", f"agent/chats/{CHAT}/turns/{FILE}/undo", {"back": True, "paths": ["a.txt"]}),
    ("POST", f"agent/chats/{CHAT}/copy/take", {"paths": ["a.txt"]}), ("POST", f"agent/chats/{CHAT}/copy/back", {"take": FILE}),
    ("POST", f"agent/chats/{CHAT}/copy/drop", {"sure": True}),
    ("POST", f"agent/chats/{CHAT}/copy/replace", {"sure": True}), ("POST", f"agent/chats/{CHAT}/copy/merge", {"shown": {"branch": "x"}, "proof": {}}),
    ("POST", "access/folders/0123456789ab/original", {"proof": {}}),
    ("POST", "access/folders/0123456789ab/setups", {"proof": {}}),
    ("POST", "access/folders/0123456789ab/branches", {"proof": {}}),
    ("POST", f"agent/chats/{CHAT}/git", {"proof": {}}), ("POST", f"agent/chats/{CHAT}/git/lines", {"repository": "", "path": "a.js"}),
    ("POST", f"agent/chats/{CHAT}/git/pull", {"repository": ""}), ("POST", f"agent/chats/{CHAT}/file", {"path": "src/a.js:12"}),
    ("POST", f"agent/chats/{CHAT}/git/job", {"number": 7, "job": "a" * 64}),
    ("POST", f"agent/chats/{CHAT}/find", {"words": "app"}), ("POST", "access/folders/0123456789ab/find", {"words": "", "proof": {}}),
    ("POST", "access/folders/0123456789ab/icon", {"proof": {}}),
    ("GET", "planned", None), ("POST", "planned", {"id": CHAT, "text": "x", "proof": {}}), ("PATCH", f"planned/{CHAT}", {"enabled": False}),
    ("POST", f"planned/{CHAT}/run", {"request": FILE, "proof": {}}), ("DELETE", f"planned/{CHAT}", None),
    ("POST", "recovery", {"wait": True, "proof": {}}),
    ("POST", f"agent/chats/{CHAT}/requests/r%3A1/start", {}), ("GET", "load", None), ("GET", "holding", None), ("POST", "load", {"others": True, "proof": {}}), ("POST", "load/free", {"kind": "browser"}), ("POST", "load/easy", {"on": True, "proof": {}}), ("POST", "balance", {"on": True, "lang": "de", "proof": {}}),
    ("POST", "usage", {}), ("POST", "usage/history", {"plan": "claude", "on": True, "revision": "one"}), ("GET", f"access?key={CHAT}", None), ("GET", "access", None),
    ("POST", "computer", {"on": True, "proof": {}}),
    ("POST", "access/ask", {"what": "folder"}), ("POST", "access/devices", {"spki": "x", "name": "iPhone", "proof": {}}),
    ("DELETE", f"access/devices/{CHAT}", None), ("DELETE", "access/folders/0123456789ab", None),
    ("POST", "access/ask", {"what": "tool", "tool": "0123456789ab"}), ("DELETE", "access/tools/0123456789ab", None),
    ("POST", "access/tools/0123456789ab/login", {"provider": "claude"}),
    ("PATCH", f"chats/{CHAT}/access", {"access": "own"}),
    ("POST", f"agent/chats/{CHAT}/requests/r%3A1/hold", {"id": "0123456789ab", "action": "continue", "proof": {"nonce": "x"}}),
    ("GET", f"chats/{CHAT}/turns/{FILE}/changes/199", None),
])
def test_every_route_passes_with_nothing_of_the_browser_but_its_body(server, method, path, body):
    computer = server.connected()
    asked = server.ask(computer, method, path, json=body, headers={"Cookie": "session=s3cret", "X-Extra": "s3cret"})
    request, sent = computer.request()
    fields = {"t", "id", "method", "path", "query", "type", "length"}
    route, _ = connect_paths.match(method, path.split("?")[0].encode("ascii"))
    if route.answer != "stream":
        fields.add("gzip")
        assert request["gzip"] is True
    assert set(request) == fields
    assert request["method"] == method and request["path"] == "/" + path.split("?")[0].replace("%3A", ":")
    assert request["query"].get("request_id", "r:1") == "r:1" and "s3cret" not in json.dumps(request)
    assert json.loads(sent or b"null") == body
    computer.answer(request, {"ok": "ä"}, status=200)
    answer = asked.result(5)
    assert answer.json() == {"ok": "ä"} and answer.headers["content-type"] == "application/json"
    assert answer.headers["cache-control"] == "private, no-store" and answer.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize(("method", "path"), [
    ("GET", ""), ("GET", "bookmarks/"), ("GET", "bookmarks%2F" + CHAT), ("GET", f"files/{CHAT}/..%2f..%2fetc"),
    ("GET", f"files/{CHAT}%252F{FILE}"), ("GET", f"files/{CHAT}/%2e%2e"), ("GET", f"files/{CHAT}//{FILE}"), ("PUT", "bookmarks"),
    ("GET", "usage"), ("POST", "usage/spent"), ("POST", "usage/claude"), ("GET", "files"), ("GET", f"files/{CHAT}/"), ("PUT", f"files/{CHAT}"), ("DELETE", f"files/{CHAT}/{FILE}"),
    ("POST", "bookmarks"), ("GET", "agent"), ("GET", "device.json"), ("POST", f"agent/chats/{CHAT}/requests/a..b/stop"),
    ("GET", f"bookmarks/{CHAT.upper()}/conversation"), ("GET", f"bookmarks/{CHAT}/conversation%00"),
    ("GET", "bookmarks?limit=1&limit=2"), ("GET", "bookmarks?limit=-1"), ("GET", f"agent/chats/{CHAT}/live?request_id=../x"),
    ("GET", f"agent/chats/{CHAT}/turns/{FILE}/review"), ("POST", f"agent/chats/{CHAT}/turns/r1/review"),
    ("GET", f"planned/{CHAT}"), ("POST", "planned/x/run"), ("PUT", "planned"),
    ("PUT", "access"), ("POST", "access"), ("GET", "access?key=x"), ("POST", "access/grant"), ("POST", "access/folders"),
    ("GET", f"agent/chats/{CHAT}/git"), ("POST", f"agent/chats/{CHAT}/git/push"), ("GET", f"agent/chats/{CHAT}/file"),
    ("GET", f"agent/chats/{CHAT}/find"), ("GET", "access/folders/0123456789ab/find"), ("POST", "access/folders/x/find"), ("GET", "access/folders/0123456789ab/icon"), ("POST", "access/folders/x/icon"),
    ("GET", "access/folders/0123456789ab"), ("POST", f"access/devices/{CHAT}"), ("DELETE", "access/folders/..%2f"),
    ("GET", "access/tools"), ("POST", "access/tools/0123456789ab"), ("PUT", "access/tools/0123456789ab"), ("GET", "access/tools/0123456789ab/login"), ("POST", "access/tools/docs/login"), ("DELETE", "access/tools"), ("DELETE", "access/tools/docs"),
    ("POST", f"chats/{CHAT}/access"), ("GET", f"chats/{CHAT}/turns/{FILE}/changes/1000"), ("POST", f"chats/{CHAT}/turns/{FILE}/changes/1"),
])
def test_everything_else_is_404_and_never_reaches_the_computer(server, method, path):
    computer = server.connected()
    # A raw socket: a client library would tidy the path before it leaves.
    with socket.create_connection(("127.0.0.1", server.port)) as raw:
        raw.sendall((f"{method} /connect/d/{computer.id}/{path} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {UID}\r\n"
                     "Content-Length: 0\r\nConnection: close\r\n\r\n").encode())
        assert raw.recv(200).startswith(b"HTTP/1.1 404")
    time.sleep(0.05)
    assert computer.messages.empty()


def test_a_foreign_and_an_unknown_computer_look_the_same(server):
    computer = server.connected()
    foreign = server.ask(computer, "GET", "bookmarks", who=OTHER).result(5)
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    gone = server.ask(computer, "GET", "bookmarks", who=OTHER).result(5)
    unknown = server.client.get(f"/connect/d/{'0' * 16}/bookmarks", headers=headers(OTHER))
    malformed = server.client.get("/connect/d/nonsense/bookmarks", headers=headers(OTHER))
    for answer in (foreign, gone, unknown, malformed):
        assert answer.status_code == 404 and answer.json() == unknown.json()
    # The owner is told it is off, at once.
    started = time.monotonic()
    offline = server.ask(computer, "GET", "bookmarks").result(5)
    assert (offline.status_code, offline.json()["code"]) == (503, "device_offline") and time.monotonic() - started < 1
    # A cookie is no login here: any other site's page would bring it along.
    assert server.client.get(f"/connect/d/{computer.id}/bookmarks", headers={"Cookie": f"session={UID}"}).status_code == 401


@pytest.mark.parametrize(("status", "type", "expected"), [
    (200, "text/html", 502), (200, None, 502), (401, "application/json", 502), (302, "application/json", 502),
    (True, "application/json", 502), (409, "application/json", 409), (204, "", 204), (202, "application/json", 202),
    (200, "text/event-stream", 502),
])
def test_only_known_statuses_and_types_come_back(server, status, type, expected):
    computer = server.connected()
    asked = server.ask(computer, "GET", "bookmarks")
    computer.answer(computer.request()[0], "" if status == 204 else '{"error":"x"}', status=status, type=type)
    answer = asked.result(5)
    assert answer.status_code == expected
    assert answer.headers.get("content-type", "application/json") == "application/json"


def test_the_first_part_of_a_body_waits_for_nobody(server):
    computer = server.connected()
    asked = server.ask(computer, "POST", "agent", json=message())
    request = computer.next("req")
    first, end = computer.next("chunk"), computer.next("end")
    assert json.loads(base64.b64decode(first["data"])) == message() and end["id"] == request["id"]
    computer.answer(request, {})
    assert asked.result(5).status_code == 200

    raw = bytes(range(256)) * 1024
    asked = server.ask(computer, "PUT", f"files/{CHAT}/{FILE}", content=raw)
    request, body = computer.next("req"), b""

    def more():
        nonlocal body
        with pytest.raises(queue.Empty):
            while True:
                part = computer.next(timeout=0.3)
                body += base64.b64decode(part["data"]) if part["t"] == "chunk" else b""
        return len(body)

    assert more() == 64 * 1024
    # What the computer allows comes on top.
    computer.send(t="pull", id=request["id"], bytes=10_000)
    assert more() == 64 * 1024 + 10_000
    computer.send(t="pull", id=request["id"], bytes=len(raw))
    assert more() == len(raw) and body == raw
    computer.answer(request, {"id": FILE}, status=201)
    assert asked.result(5).status_code == 201


def test_a_full_disk_is_said_by_its_name(server):
    """As the answer's status, as the end of an answer, inside a stream and in the list."""
    computer = server.connected(hello={"providers": {"claude": {"state": "error", "detail": "disk_full"}}})
    listed = server.client.get("/agent/connect", headers=headers()).json()
    assert listed["devices"][0]["providers"]["claude"]["detail"] == "disk_full"
    asked = server.ask(computer, "POST", "chats", json={})
    computer.answer(computer.request()[0], {"code": "disk_full"}, status=500)
    assert asked.result(5).status_code == 500 and asked.result().json()["code"] == "disk_full"
    asked = server.ask(computer, "POST", "chats", json={})
    computer.send(t="end", id=computer.request()[0]["id"], error="disk_full")
    refused = asked.result(5)
    assert refused.status_code == 507
    assert refused.json() == {"code": "disk_full", "error": "There is no space left on your computer."}
    start_stream(computer, lambda number: computer.send(t="end", id=number, error="disk_full"))
    with stream(server, computer) as answer:
        assert '"code": "disk_full"' in "".join(answer.iter_text())


def test_what_the_computer_says_about_a_folder_arrives_by_its_name(server):
    computer = server.connected()
    for code in ("folder_gone", "copy_incomplete", "folder_needed", "chat_unsigned", "hold_over"):
        asked = server.ask(computer, "POST", "chats", json={})
        computer.answer(computer.request()[0], {"code": code, "error": "x"}, status=409)
        assert (asked.result(5).status_code, asked.result().json()["code"]) == (409, code)


@pytest.mark.parametrize("code", ["folder_gone", "copy_incomplete"])
def test_folder_failure_reaches_the_chat_before_and_during_streaming(server, code):
    computer = server.connected()
    asked = server.ask(computer, "POST", "chats", json={})
    computer.send(t="end", id=computer.request()[0]["id"], error=code)
    assert (asked.result(5).status_code, asked.result().json()["code"]) == (409, code)
    start_stream(computer, lambda number: computer.send(t="end", id=number, error=code))
    with stream(server, computer) as answer:
        assert f'"code": "{code}"' in "".join(answer.iter_text())


def test_files_go_up_as_bytes_and_come_down_as_downloads(server, monkeypatch):
    computer = server.connected()
    raw = bytes(range(256)) * 1024
    path = f"files/{CHAT}/{FILE}"
    asked = server.ask(computer, "PUT", path, content=raw, headers={"X-File-Name": "B%C3%BCcher.pdf", "Content-Type": "image/png"})
    request, sent = computer.request()
    assert sent == raw and request["length"] == len(raw)
    assert request["query"] == {"name": "B%C3%BCcher.pdf"} and request["type"] == "application/octet-stream"
    computer.answer(request, {"id": FILE}, status=201)
    assert asked.result(5).status_code == 201
    # The answer it came out of, in a conversation from somewhere else.
    for turn, query in ((CHAT, {"name": "a.txt", "turn": CHAT}), ("../x", {"name": "a.txt"})):
        asked = server.ask(computer, "PUT", path, content=b"a", headers={"X-File-Name": "a.txt", "X-File-Turn": turn})
        request, _ = computer.request()
        assert request["query"] == query
        computer.answer(request, {"id": FILE}, status=201)
        asked.result(5)
    too_large = server.ask(computer, "PUT", path, content=b"x" * (connect_paths.FILE_BYTES + 1)).result(5)
    assert too_large.status_code == 413
    for said, told in (("image/png", "image/png"), ("text/html", "application/octet-stream"),
                       ("image/svg+xml", "application/octet-stream"), ("text/plain", "text/plain; charset=utf-8")):
        asked = server.ask(computer, "GET", path)
        request, _ = computer.request()
        computer.send(t="res", id=request["id"], status=200, type=said)
        computer.send(t="chunk", id=request["id"], b64=True, data=base64.b64encode(raw[:60000]).decode())
        computer.send(t="end", id=request["id"])
        answer = asked.result(5)
        assert answer.content == raw[:60000] and answer.headers["content-type"] == told
        assert answer.headers["content-disposition"] == "attachment" and answer.headers["x-content-type-options"] == "nosniff"
    # A JSON file is a file: the limit for the app's own JSON is not its limit.
    large = b'"' + b"x" * (connect_paths.FILE_BYTES - 2) + b'"'
    monkeypatch.setattr(connect_relay, "FRAME_BYTES", 1000)
    monkeypatch.setattr(connect_hub, "WINDOW_BYTES", 2 * connect_paths.FILE_BYTES)
    asked = server.ask(computer, "GET", path)
    request, _ = computer.request()
    computer.send(t="res", id=request["id"], status=200, type="application/json")
    for start in range(0, len(large), 60_000):
        computer.send(t="chunk", id=request["id"], data=large[start:start + 60_000].decode())
    computer.send(t="end", id=request["id"])
    answer = asked.result(10)
    assert answer.status_code == 200 and answer.content == large
    assert answer.headers["content-disposition"] == "attachment"
    # Its refusal is an answer of the app.
    asked = server.ask(computer, "GET", path)
    computer.answer(computer.request()[0], {"code": "file_not_found"}, status=404)
    refused = asked.result(5)
    assert refused.status_code == 404 and refused.json()["code"] == "file_not_found"
    # Half a file is no file.
    asked = server.ask(computer, "GET", path)
    request, _ = computer.request()
    computer.send(t="res", id=request["id"], status=200, type="application/pdf")
    computer.send(t="chunk", id=request["id"], data="half")
    computer.send(t="end", id=request["id"], error="provider_error")
    with pytest.raises(httpx.RemoteProtocolError):
        asked.result(5)


def stream(server, computer):
    return server.client.stream("POST", f"/connect/d/{computer.id}/agent", headers=headers(), json=message())


def start_stream(computer, then):
    """Answers the next request with an event stream, beside the test's own reading."""
    def work():
        request, _ = computer.request()
        computer.send(t="res", id=request["id"], status=200, type="text/event-stream")
        then(request["id"])
    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    return thread


def test_frames_pass_at_once_with_the_headers_and_padding_of_every_stream(server, monkeypatch):
    monkeypatch.setattr(connect_relay, "SSE_KEEPALIVE_INTERVAL_SECONDS", 0.2)
    computer = server.connected()
    seen, numbers = threading.Event(), []

    def frames(number):
        numbers.append(number)
        computer.send(t="chunk", id=number, data='event: accepted\ndata: {"a":1}\n\nevent: del')
        assert seen.wait(5)
        # Longer than a keepalive in the middle of a frame: none may fall into it.
        time.sleep(0.5)
        computer.send(t="chunk", id=number, data='ta\ndata: {"text":"ä"}\n\n')
        computer.send(t="end", id=number)

    start_stream(computer, frames)
    text = ""
    with stream(server, computer) as answer:
        assert answer.headers["content-type"] == "text/event-stream; charset=utf-8"
        assert "no-transform" in answer.headers["cache-control"] and "no-store" in answer.headers["cache-control"]
        assert answer.headers["x-accel-buffering"] == "no"
        for part in answer.iter_text():
            text += part
            if "accepted" in text:
                seen.set()
    assert text.startswith(SSE_PADDING)
    assert ": keepalive\n\n" in text and 'event: delta\ndata: {"text":"ä"}\n\n' in text
    assert text.replace(": keepalive\n\n", "") == (
        SSE_PADDING + 'event: accepted\ndata: {"a":1}\n\nevent: delta\ndata: {"text":"ä"}\n\n')


def test_the_list_of_tasks_is_a_stream_with_nothing_asked_of_a_model(server, monkeypatch):
    monkeypatch.setattr(router_module, "_model_allowed", lambda *_: pytest.fail("no model is asked"))
    computer = server.connected()
    start_stream(computer, lambda number: computer.send(t="chunk", id=number, data='event: tasks\ndata: {"all":true}\n\n')
                 or computer.send(t="end", id=number))
    with server.client.stream("GET", f"/connect/d/{computer.id}/tasks", headers=headers()) as answer:
        assert answer.headers["content-type"].startswith("text/event-stream")
        assert 'event: tasks\ndata: {"all":true}\n\n' in "".join(answer.iter_text())


def test_a_browser_that_leaves_cancels_only_its_request(server):
    computer = server.connected()
    start_stream(computer, lambda number: computer.send(t="chunk", id=number, data="event: accepted\ndata: {}\n\n"))
    with stream(server, computer) as answer:
        next(answer.iter_text())
    cancelled = computer.next("cancel")
    # What was still on its way does no harm.
    computer.send(t="chunk", id=cancelled["id"], data="late")
    computer.send(t="end", id=cancelled["id"])
    asked = server.ask(computer, "GET", "bookmarks")
    computer.answer(computer.request()[0], {})
    assert asked.result(5).status_code == 200
    # Also one that leaves before the answer began.
    with pytest.raises(httpx.ReadTimeout):
        server.client.get(f"/connect/d/{computer.id}/bookmarks", headers=headers(), timeout=0.3)
    assert computer.next("cancel")["id"] > cancelled["id"]


def test_a_broken_line_ends_every_open_request_at_once(server):
    computer = server.connected()
    waiting = server.ask(computer, "GET", "bookmarks")
    computer.next("req")
    start_stream(computer, lambda number: (computer.send(t="chunk", id=number, data="event: accepted\ndata: {}\n\nevent: ha"),
                                           computer.close()))
    text, started = "", time.monotonic()
    with stream(server, computer) as answer:
        for part in answer.iter_text():
            text += part
    assert time.monotonic() - started < 3
    last = text.split("\n\n")[-2]
    assert last.startswith("event: error\n") and json.loads(last.split("data: ")[1])["code"] == "device_offline"
    assert "event: ha" not in text
    assert waiting.result(5).json()["code"] == "device_offline"


def test_a_slow_browser_holds_the_computer_back(server):
    """The computer may send what ``pull`` allowed, and the next allowance
    comes only once the browser took the parts before it."""
    computer = server.connected()
    frame = "data: " + "x" * 60_000 + "\n\n"
    allowed, sent, stop = [0], [0], threading.Event()

    def flood(number):
        while not stop.is_set() and sent[0] < 40_000_000:
            while allowed[0] - sent[0] < len(frame):
                try:
                    pulled = computer.next("pull", timeout=0.5)
                except queue.Empty:
                    return
                allowed[0] += pulled["bytes"]
            computer.send(t="chunk", id=number, data=frame)
            sent[0] += len(frame)

    # request() skips the pulls that came before the answer began.
    original = computer.next

    def counted(kind=None, timeout=5):
        got = original(None, timeout)
        while kind and got["t"] != kind:
            if got["t"] == "pull":
                allowed[0] += got["bytes"]
            got = original(None, timeout)
        if got["t"] == "pull" and kind is None:
            allowed[0] += got["bytes"]
        return got

    computer.next = counted
    worker = start_stream(computer, flood)
    with stream(server, computer) as answer:
        reader = answer.iter_raw()
        next(reader)
        worker.join(20)
        assert not worker.is_alive()
        held = sent[0]
        # The window and what the sockets between the two hold.
        assert 256 * 1024 <= held < 20_000_000
        stop.set()


def test_a_computer_that_ignores_the_limits_loses_the_request_not_the_server(server, monkeypatch):
    computer = server.connected()
    asked = server.ask(computer, "GET", f"files/{CHAT}/{FILE}")
    request, _ = computer.request()
    monkeypatch.setattr(connect_relay.RelayResponse, "_file", lambda self, send: time_forever())
    computer.send(t="res", id=request["id"], status=200, type="application/pdf")
    for _ in range(8):
        computer.send(t="chunk", id=request["id"], data="x" * 60_000)
    line = server.hub.get(UID, computer.id)
    until(lambda: line.exchanges[request["id"]].ended)
    asked.cancel()
    # An end with no code in it breaks off its request, not the line.
    asked = server.ask(computer, "GET", "bookmarks")
    request, _ = computer.request()
    computer.send(t="end", id=request["id"], error={"code": "busy"})
    assert asked.result(5).status_code == 502
    # Endless JSON is no answer either.
    asked = server.ask(computer, "GET", "bookmarks")
    request, _ = computer.request()
    computer.send(t="res", id=request["id"], status=200, type="application/json")
    for _ in range(80):
        computer.send(t="chunk", id=request["id"], data="x" * 60_000)
        time.sleep(0.01)
    assert asked.result(5).status_code in {413, 502}
    # A malformed part ends the line: the two no longer agree on what was said.
    computer.send(t="chunk", id=10_000, data="x")
    assert computer.bye() == "protocol"


def test_packed_answers_keep_the_limits_and_download_headers(server):
    computer = server.connected()
    content = b'"' + b"x" * 800_000 + b'"'
    packed = gzip.compress(content)
    for path, data, status in (
        ("bookmarks", packed, 200),
        (f"files/{CHAT}/{FILE}", packed, 200),
        ("bookmarks", packed[:-1], 502),
        ("bookmarks", packed + b"extra", 502),
        ("bookmarks", b"no gzip", 502),
        ("bookmarks", gzip.compress(b"x" * (connect_relay.FRAME_BYTES + 1)), 413),
        ("tasks", packed, 502),
    ):
        asked = server.ask(computer, "GET", path)
        request, _ = computer.request()
        assert request.get("gzip", False) is (path != "tasks")
        computer.send(t="res", id=request["id"], status=200, type="application/json", gzip=True)
        for part in (data[:3], data[3:]):
            computer.send(t="chunk", id=request["id"], b64=True, data=base64.b64encode(part).decode())
        computer.send(t="end", id=request["id"])
        answer = asked.result(5)
        assert answer.status_code == status
        if status == 200:
            assert answer.content == content
            assert ("content-disposition" in answer.headers) == path.startswith("files/")
    assert not connect_relay.held


def test_a_chat_with_a_long_answer_opens():
    """One turn of 400,000 characters outside Latin is more than a megabyte."""
    import asyncio
    turn = json.dumps({"turns": [{"consensus": "漢" * 400_000}]}, ensure_ascii=False).encode()
    parts = [turn[start:start + 60_000] for start in range(0, len(turn), 60_000)] + [None]

    class Answer:
        async def read(self, seconds):
            return parts.pop(0)

        async def close(self):
            pass

    assert len(turn) > 1024 * 1024
    assert asyncio.run(connect_relay.collected(Answer(), 200)).body == turn


def test_long_answers_together_stay_within_the_memory_of_the_server(monkeypatch):
    """Each may be FRAME_BYTES long, and counts until its browser has it."""
    import asyncio
    monkeypatch.setattr(connect_relay, "HELD_BYTES", 1_000_000)

    class Answer:
        def __init__(self, size):
            self.parts = [b"x" * 50_000] * (size // 50_000) + [None]

        async def read(self, seconds):
            return self.parts.pop(0)

        async def close(self):
            pass

    def read(size):
        return connect_relay.collected(Answer(size), 200)

    async def run():
        first = await read(900_000)
        with pytest.raises(connect_hub.LineError) as refused:
            await read(900_000)
        assert refused.value.code == "busy"
        # A usual answer always has its place.
        assert len((await read(connect_relay.USUAL_BYTES)).body) == connect_relay.USUAL_BYTES // 50_000 * 50_000
        del first
        assert len((await read(900_000)).body) == 900_000
        assert connect_relay.held == 0

    asyncio.run(run())


def test_a_computer_is_read_slower_by_the_work_its_messages_make(monkeypatch):
    import asyncio
    rests = []

    async def rest(seconds):
        rests.append(seconds)

    async def read(work):
        rests.clear()
        pace = connect_hub.Pace(at=1000.0, rested=1000.0)
        for _ in range(100):
            await pace.wait(work)
        return sum(rests)

    monkeypatch.setattr(connect_hub.asyncio, "sleep", rest)
    monkeypatch.setattr(connect_hub.time, "monotonic", lambda: 1000.0)
    # Pieces of a file: a tenth of a millisecond each.
    assert asyncio.run(read(0.0001)) == 0
    # A second and a half of work in one go.
    assert asyncio.run(read(0.015)) > 5


async def time_forever():
    import asyncio
    await asyncio.sleep(3600)


def test_open_requests_of_one_computer_are_limited(server, monkeypatch):
    monkeypatch.setattr(connect_hub, "MAX_OPEN", 16)
    computer = server.connected()
    from concurrent.futures import wait
    pool = ThreadPoolExecutor(17)
    asked = [pool.submit(server.client.get, f"/connect/d/{computer.id}/bookmarks", headers=headers()) for _ in range(17)]
    done, _ = wait(asked, timeout=5, return_when="FIRST_COMPLETED")
    [refused] = done
    assert refused.result().status_code == 429 and refused.result().json()["code"] == "busy"
    computer.close()
    assert {item.result(5).json()["code"] for item in asked} == {"busy", "device_offline"}
    pool.shutdown()


def test_streams_leave_room_to_stop_something():
    import asyncio

    async def fill():
        line = connect_hub.Line(None, None)
        for _ in range(connect_hub.MAX_LASTING):
            line.open(lasting=True)
        with pytest.raises(connect_hub.LineError):
            line.open(lasting=True)
        line.open()

    asyncio.run(fill())


# --- nothing stays --------------------------------------------------------------------


def test_nothing_that_passes_is_stored_or_logged(server, caplog):
    """A marker through the message, the answer, a file and its name, and
    every way a request can fail."""
    caplog.set_level(logging.DEBUG)
    caplog.handler.addFilter(OAuthAccessFilter())
    # What production prints: websockets writes frames only at DEBUG.
    for name in ("uvicorn.error", "httpcore", "httpx", "websockets", "websockets.client", "websockets.server"):
        logging.getLogger(name).setLevel(logging.INFO if name == "uvicorn.error" else logging.WARNING)
    before = {path: dict(data) for path, data in server.db.documents.items()}
    computer = server.connected(hello={"providers": {"chatgpt": {"state": "ready", "detail": MARKER, "error": MARKER}},
                                       "extra": MARKER})

    def good(number):
        computer.send(t="chunk", id=number, data=f"event: final\ndata: {MARKER}\n\n")
        computer.send(t="end", id=number)

    start_stream(computer, good)
    with stream(server, computer) as answer:
        assert MARKER in "".join(answer.iter_text())

    asked = server.ask(computer, "PATCH", f"bookmarks/{CHAT}/title?note={MARKER}", json={"title": MARKER})
    computer.answer(computer.request()[0], {"title": MARKER})
    assert asked.result(5).status_code == 200
    asked = server.ask(computer, "PUT", f"files/{CHAT}/{FILE}", content=MARKER.encode(), headers={"X-File-Name": MARKER})
    computer.answer(computer.request()[0], {"error": MARKER, "code": "provider_error"}, status=500)
    assert asked.result(5).status_code == 500

    asked = server.ask(computer, "GET", f"files/{CHAT}")
    computer.answer(computer.request()[0], {"files": [{"id": FILE, "name": MARKER}]})
    assert asked.result(5).json()["files"][0]["name"] == MARKER

    asked = server.ask(computer, "POST", f"agent/chats/{CHAT}/find", json={"words": MARKER})
    computer.answer(computer.request()[0], {"files": [{"path": MARKER}], "more": False})
    assert asked.result(5).json()["files"][0]["path"] == MARKER

    asked = server.ask(computer, "POST", f"agent/chats/{CHAT}/turns/{FILE}/review", json=message(note=MARKER))
    computer.answer(computer.request()[0], {"review": {"audit": MARKER}})
    assert asked.result(5).json()["review"]["audit"] == MARKER

    broken = [dict(t="res", status=MARKER, type=MARKER), dict(t="res", status=200, type=f"text/{MARKER}"),
              dict(t="end", error=MARKER), dict(t="chunk", data=MARKER)]
    for part in broken:
        asked = server.ask(computer, "GET", f"bookmarks?cursor={MARKER}")
        computer.send(**part, id=computer.request()[0]["id"])
        failed = asked.result(5)
        assert failed.status_code == 502 and MARKER not in failed.text
    assert server.ask(computer, "GET", MARKER).result(5).status_code == 404
    assert server.ask(computer, "POST", "agent", content=f'{{"model_id": "{MARKER}", {MARKER}').result(5).status_code == 422
    computer.socket.send("{" + MARKER)
    assert computer.bye() == "protocol"
    until(lambda: "Connect line closed" in caplog.text)

    assert '"POST /connect/d/[redacted] HTTP/1.1" 200' in caplog.text
    assert "Connect relay" in caplog.text and "route=PATCH:bookmarks/{chat}/title" in caplog.text
    for secret in (MARKER, CHAT, FILE, computer.token, "example.com", "MacBook"):
        assert secret not in caplog.text, secret
    assert MARKER not in repr(server.db.documents) and CHAT not in repr(server.db.documents)
    for path, data in server.db.documents.items():
        if path not in before and path[0] == "connect_pairings":
            assert set(data) == {"uid", "reason", "expires_at"}
            assert data["uid"] == UID and data["reason"] == "used_code"
        else:
            assert path in before or path[0] in {"connect_devices", "connect_device_slots"}


@pytest.mark.parametrize("guided", [True, False])
def test_access_is_visible_while_the_terminal_is_open_and_a_late_ping_cannot_restore_it(server, guided):
    client = server.client
    made = client.post("/agent/connect/pairings", headers=headers()).json()
    body = {"code": made["code"], "guided": True}
    inspected = client.post("/connect/pair/inspect", json=body).json()
    assert inspected["account"] == f"{UID}@example.com"
    assert inspected["pairing_id"] == made["pairing_id"]
    paired = client.post("/connect/pair", json={**body, "guided": guided, "platform": "mac", "version": "1.0.0", "awaiting": "access"}).json()
    auth = {"Authorization": f"Bearer {paired['token']}"}

    def row():
        return client.get("/agent/connect", headers=headers()).json()["devices"][0]

    assert row()["awaiting"] == "access" and not server.mails
    assert client.post("/connect/device/pairing", headers=headers(), json={}).status_code == 401
    assert client.post("/connect/device/pairing", headers=auth, json={"awaiting": "access"}).status_code == 204
    assert client.post("/connect/device/pairing", headers=auth, json={}).status_code == 204
    assert "awaiting" not in row()
    assert client.post("/connect/device/pairing", headers=auth, json={"awaiting": "access"}).status_code == 401
    assert "awaiting" not in row()
    until(lambda: len(server.mails) == 1)
    assert client.post("/connect/pair/inspect", json=body).json()["code"] == "used_code"


def test_decline_checks_the_desktop_proof_and_ends_only_the_named_code(server):
    client = server.client
    verifier = "v" * 43
    made = client.post("/agent/connect/pairings", headers=headers(), json={"challenge": hashlib.sha256(verifier.encode()).hexdigest()}).json()
    another = client.post("/agent/connect/pairings", headers=headers()).json()
    address = "/connect/pair/decline"
    body = {"code": made["code"], "pairing_id": made["pairing_id"]}
    step = {**body, "step": "window"}
    assert client.post("/connect/pair/step", json=step).status_code == 404
    assert client.post("/connect/pair/step", json={**step, "verifier": verifier}).status_code == 204
    assert client.post(address, json=body).status_code == 404
    assert client.post(address, json={**body, "verifier": verifier, "pairing_id": another["pairing_id"]}).status_code == 404
    assert client.post(address, json={**body, "verifier": verifier}).status_code == 204
    assert client.post("/connect/pair/inspect", json={**body, "verifier": verifier}).status_code == 404
    assert client.post("/connect/pair/inspect", json={"code": another["code"]}).status_code == 200
    assert client.get("/agent/connect", headers=headers()).json()["devices"] == []


def test_provider_path_only_reaches_the_owner_while_online(server, caplog):
    path = f"/Users/{MARKER}/Büro/claude"
    target = "ac" * 16
    status = {"state": "error", "detail": "update_required", "path": path, "target": target}
    sign_in = "ad" * 12
    pending = "ab" * 16
    computer = server.connected(hello={"providers": {"claude": status, "chatgpt": {"state": "ready", "sign_in": sign_in, "pending": pending}}})
    own = server.client.get("/agent/connect", headers=headers()).json()
    assert own["devices"][0]["providers"]["claude"]["path"] == path
    assert own["devices"][0]["providers"]["claude"]["target"] == target
    assert own["devices"][0]["providers"]["chatgpt"]["sign_in"] == sign_in
    assert own["devices"][0]["providers"]["chatgpt"]["pending"] == pending
    assert MARKER not in server.client.get("/agent/connect", headers=headers(OTHER)).text
    until(lambda: server.repo.list(UID)[0]["providers"].get("claude"))
    assert target not in str(server.repo.list(UID))
    assert sign_in not in str(server.repo.list(UID))
    assert pending not in str(server.repo.list(UID))
    assert MARKER not in str(server.repo.list(UID))
    assert MARKER not in caplog.text
    computer.send(t="providers", providers={"claude": {"state": "limited", "path": path, "resets_at": 1800000000000}})
    until(lambda: server.hub.get(UID, computer.id).providers["claude"]["state"] == "limited")
    assert server.client.get("/agent/connect", headers=headers()).json()["devices"][0]["providers"]["claude"]["resets_at"] == 1800000000000


def test_rollback_only_on_the_live_line_never_in_the_database(server):
    update = {"result": "rolled_back", "rolledBackAt": int(time.time() * 1000), "rolledBackFrom": "1.18.0"}
    computer = server.connected(hello={"version": "1.17.17", "update": {**update, "extra": MARKER}})

    def shown():
        return server.client.get("/agent/connect", headers=headers()).json()["devices"][0]

    assert shown()["update"] == update
    line = server.hub.get(UID, computer.id)
    line.rollback = {**update, "rolledBackAt": update["rolledBackAt"] - 86_400_000}
    assert shown()["online"] and "update" not in shown()
    line.rollback = update
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    assert not shown()["online"] and "update" not in shown()
    assert "rolledBackFrom" not in str(server.db.documents)
    for wrong in [[], None, {"result": "other"}, {**update, "rolledBackFrom": MARKER}, {**update, "rolledBackAt": True}]:
        assert connect_state.rollback_of(wrong) is None

def test_installation_line_explains_missing_tools_before_trying_to_download(server, tmp_path):
    commands = server.client.post("/agent/connect/pairings", headers=headers()).json()["commands"]
    if shell := shutil.which("sh"):
        result = subprocess.run([shell, "-c", commands["mac"]], capture_output=True, text=True,
                                env={"PATH": str(tmp_path)}, timeout=10)
        assert "curl oder wget" in result.stderr
    if powershell := shutil.which("pwsh") or shutil.which("powershell"):
        script = "$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'; " + commands["windows"]
        result = subprocess.run([powershell, "-NoProfile", "-NonInteractive", "-Command", script],
                                capture_output=True, text=True, timeout=15)
        assert "PowerShell is restricted" in result.stderr and "InvalidOperation" not in result.stderr


def test_pairing_questions_only_report_progress_and_never_approve_a_browser(server):
    client = server.client
    made = client.post("/agent/connect/pairings", headers=headers()).json()
    path = "/agent/connect/pairings/" + made["pairing_id"]
    proof = {"code": made["code"], "pairing_id": made["pairing_id"]}
    info = client.post("/connect/pair/inspect", json={**proof, "guided": True, "steps": True}).json()
    assert info["steps"] and info["service_steps"] and info["seconds"] > 0
    assert len(info["account_key"]) == 24
    for step in ("busy", "answers", "updating", "checking", "window", "access_window", "all_terminal"):
        assert client.post("/connect/pair/step", json={**proof, "step": step}).status_code == 204
        assert client.get(path, headers=headers()).json() == {"status": "waiting", "step": step}
    assert client.post("/connect/pair/step", json={**proof, "step": "allow"}).status_code == 422
    assert client.post("/connect/pair/step", json={**proof, "pairing_id": "a" * 32, "step": "window"}).status_code == 404
    assert client.post("/connect/pair/decline", json=proof).status_code == 204
    assert client.get(path, headers=headers()).json() == {"status": "expired", "reason": "cancelled"}
    assert client.post("/connect/pair/step", json={**proof, "step": "window"}).status_code == 404
    assert client.get("/agent/connect", headers=headers()).json()["devices"] == []
    assert not server.mails


@pytest.mark.parametrize("reason", ["deferred", "stopped"])
def test_postponed_update_ends_the_pairing_without_connecting_a_browser(server, reason):
    client = server.client
    made = client.post("/agent/connect/pairings", headers=headers()).json()
    proof = {"code": made["code"], "pairing_id": made["pairing_id"]}
    info = client.post("/connect/pair/inspect", json={**proof, "guided": True, "steps": True}).json()
    assert info["deferred"] is True
    assert client.post("/connect/pair/decline", json={**proof, "reason": reason}).status_code == 204
    path = "/agent/connect/pairings/" + made["pairing_id"]
    assert client.get(path, headers=headers()).json() == {"status": "expired", "reason": reason}
    assert client.get("/agent/connect", headers=headers()).json()["devices"] == []


@pytest.mark.parametrize("version,installs", [("1.17.17", 2), ("1.17.19", 2), ("1.17.19", 3), ("1.17.19", 4)])
def test_computer_sign_in_is_bound_before_relay_even_with_legacy_programs(server, version, installs):
    status = {"state": "ready", "subscription": "1" * 24}
    if installs >= 3:
        status["sign_in"] = "2" * 24
    computer = server.connected(hello={"version": version, "installs": installs, "providers": {"chatgpt": status}})
    live = server.client.get("/agent/connect", headers=headers()).json()["devices"][0]["providers"]["chatgpt"]
    tag = live["sign_in"]
    assert re.fullmatch("[0-9a-f]{24}", tag)
    if installs >= 4:
        old = server.client.post(f"/agent/connect/devices/{computer.id}/providers/chatgpt/login", headers=headers())
        assert old.status_code == 409 and "reload" in old.text.lower()
    question = {"model_id": "plan:chatgpt:gpt", "question": "test"}
    for sent, code in ((".", "chatgpt_account_new"), ("0" * 24 + ".", "chatgpt_account_changed")):
        rejected = server.ask(computer, "POST", "agent", json={**question, "sign_in": sent}).result(5)
        assert rejected.status_code == 409 and rejected.json()["code"] == code
    accepted = server.ask(computer, "POST", "agent", json={**question, "sign_in": tag})
    request, body = computer.request()
    assert json.loads(body)["sign_in"] == tag
    computer.answer(request, {"status": "ok"})
    assert accepted.result(5).status_code == 200


def test_claudes_account_is_bound_before_relay_and_a_plan_without_one_is_no_switch(server):
    """A program that does not compare by itself: what it reported last decides."""
    known = {"chatgpt": {"state": "ready", "sign_in": "1" * 24, "subscription": "3" * 24},
             "claude": {"state": "ready", "subscription": "2" * 24}}
    computer = server.connected(hello={"installs": 2, "providers": known})
    line = server.hub.get(UID, computer.id)
    shown = f"{line.providers['chatgpt']['sign_in']}.{'2' * 24}"

    def sent(model="plan:claude:opus", sign_in=shown, path="agent"):
        return server.ask(computer, "POST", path, json={"model_id": model, "question": "test", "sign_in": sign_in})

    def passes(**how):
        accepted = sent(**how)
        request, _ = computer.request()
        computer.answer(request, {"status": "ok"})
        return accepted.result(5).status_code == 200

    assert passes()
    computer.send(t="providers", providers={**known, "claude": {"state": "ready", "subscription": "4" * 24}})
    until(lambda: line.providers["claude"]["subscription"] == "4" * 24)
    for model, path in (("plan:claude:opus", "agent"), ("plan:chatgpt:gpt", "agent"), ("plan:claude:opus", "planned")):
        refused = sent(model=model, path=path).result(5)
        assert (refused.status_code, refused.json()["code"]) == (409, "claude_account_changed")
    assert sent(sign_in=shown.split(".")[0] + ".").result(5).json()["code"] == "claude_account_new"

    # Refused or signed out is no other account: the plan gives its own reason where it is used.
    computer.send(t="providers", providers={**known, "chatgpt": {"state": "error", "detail": "not_eligible"}})
    until(lambda: line.providers["chatgpt"]["state"] == "error")
    assert passes()
    computer.send(t="providers", providers={**known, "chatgpt": {"state": "error", "detail": "not_eligible"}, "claude": {"state": "signed_out"}})
    until(lambda: line.providers["claude"]["state"] == "signed_out")
    assert passes()


@pytest.mark.parametrize("installs,check", [(2, 0), (5, 1)])
def test_a_page_of_before_gets_a_hint_it_can_show(server, installs, check):
    """It names no accounts and has no words for a refusal of this kind. Its chat shows the text of an answer."""
    known = {"chatgpt": {"state": "signed_out"}, "claude": {"state": "ready", "subscription": "2" * 24}}
    computer = server.connected(hello={"installs": installs, **({"sign_in_check": 1} if check else {}), "providers": known})
    message = {"model_id": "plan:claude:opus", "question": "test", "client_request_id": "one"}
    path = f"/connect/d/{computer.id}/agent"
    for language, words in (("de", "lade diese Seite neu"), ("en", "reload this page")):
        hint = server.client.post(path, json={**message, "recover_only": False}, headers={**headers(), "Accept-Language": language})
        assert hint.status_code == 200 and hint.headers["content-type"].startswith("text/event-stream")
        frames = [part.split("\n") for part in hint.text.strip().split("\n\n")]
        assert [name for name, _ in frames] == ["event: delta", "event: error"], "nothing says that an answer began"
        assert words in frames[0][1] and json.loads(frames[1][1].removeprefix("data: ")) == {"code": "cancelled"}
    # What waited for the computer takes any event stream for a message that arrived.
    for where, body in (("agent", message), ("planned", {"text": "test"}), ("chats/warm", {"chat": "1" * 32})):
        refused = server.ask(computer, "POST", where, json=body).result(5)
        assert (refused.status_code, refused.json()["code"]) == (409, "page_outdated"), where
        assert refused.json()["error"] == "consens.io was updated. Reload the page to go on."
    # A page of now that knows no account is no page of before. A program that compares by itself says so itself.
    asked = server.ask(computer, "POST", "agent", json={**message, "sign_in": "."})
    if check:
        request, _ = computer.request()
        computer.answer(request, {"code": "claude_account_new"}, status=409)
    assert asked.result(5).json()["code"] == "claude_account_new"


def test_legacy_switch_cannot_pass_a_message_already_on_its_way(server):
    status = {"state": "ready", "subscription": "1" * 24}
    computer = server.connected(hello={"installs": 2, "providers": {"chatgpt": status}})
    line = server.hub.get(UID, computer.id)
    previous = line.providers["chatgpt"]["sign_in"]
    message = {"model_id": "plan:chatgpt:gpt", "question": "test", "sign_in": previous}
    login = f"/agent/connect/devices/{computer.id}/providers/chatgpt/login"
    accepted = server.ask(computer, "POST", "agent", json=message)
    request, _ = computer.request()
    assert server.client.post(login, headers=headers()).status_code == 429
    computer.answer(request, {"status": "ok"})
    assert accepted.result(5).status_code == 200
    assert server.client.post(login, headers=headers()).status_code == 200
    assert computer.next("login")["provider"] == "chatgpt"
    assert server.ask(computer, "POST", "agent", json=message).result(5).status_code == 409
    computer.send(t="providers", providers={"chatgpt": {"state": "signing_in"}})
    until(lambda: line.providers["chatgpt"]["state"] == "signing_in")
    # No current label while an old computer is changing account. Even an
    # unlabelled old tab cannot place a request for the next arrival.
    assert line.changing
    assert server.ask(computer, "POST", "agent", json={**message, "sign_in": None}).result(5).status_code == 409
    computer.send(t="providers", providers={"chatgpt": status})
    until(lambda: line.providers["chatgpt"]["state"] == "ready")
    assert not line.changing
    assert line.providers["chatgpt"]["sign_in"] != previous
    assert server.ask(computer, "POST", "agent", json=message).result(5).status_code == 409


def test_device_keeps_only_the_confirmed_registration_for_offline_delivery(server):
    tag = "1" * 24
    status = {"state": "ready", "sign_in": tag, "pending": "2" * 32}
    computer = server.connected(hello={"installs": 4, "sign_in_check": 1, "instance": "f" * 24,
                                       "providers": {"chatgpt": status}})

    def shown():
        return server.client.get("/agent/connect", headers=headers()).json()["devices"][0]

    computer.close()
    # What it last said is stored just after the line is gone. Ask the store:
    # the page itself answers only 60 times a minute.
    until(lambda: server.repo.list(UID)[0].get("providers"))
    saved = shown()
    assert not saved["online"]
    assert saved["providers"]["chatgpt"].get("sign_in") == tag
    assert "pending" not in saved["providers"]["chatgpt"]
    assert "instance" not in saved and "sign_in_check" not in saved
    assert "f" * 24 not in str(server.repo.list(UID))


LEGACY, LOCAL = {"installs": 2}, {"installs": 5, "sign_in_check": 1}


@pytest.mark.parametrize("program", [LEGACY, LOCAL])
def test_a_short_wake_keeps_whose_plans_they_are_and_writes_no_more_than_that(server, monkeypatch, program):
    """A message written while the computer sleeps again names these accounts."""
    monkeypatch.setattr(router_module, "_saved", TTLCache(maxsize=100, ttl=60))
    writes, seen = [], server.repo.seen
    monkeypatch.setattr(server.repo, "seen", lambda *args, **fields: (writes.append(fields), seen(*args, **fields)))
    computer = server.connected(hello={**program, "providers": {}})
    line = server.hub.get(UID, computer.id)
    # The first one is written in the background, just after it was decided.
    until(lambda: writes)
    known = {"chatgpt": {"state": "ready", "subscription": "3" * 24, **({"sign_in": "1" * 24} if program is LOCAL else {})},
             "claude": {"state": "ready", "subscription": "2" * 24}}

    def says(**more):
        computer.send(t="providers", providers={**known, **more})

    def saved():
        return {plan: said.get("subscription") for plan, said in server.repo.list(UID)[0]["providers"].items()}

    begun = len(writes)
    for used in range(5):
        says(claude={**known["claude"], "usage": [{"window": "five_hour", "used": used / 10, "resets_at": "2027-01-02T10:00:00Z"}]})
    until(lambda: (line.providers.get("claude", {}).get("usage") or [{}])[0].get("used") == 0.4)
    assert len(writes) == begun, "not with every report"
    computer.close()
    until(lambda: saved() == {"chatgpt": "3" * 24, "claude": "2" * 24}, seconds=2)
    assert len(writes) == begun + 1

    # The same accounts, signed out for a moment or not: awake and asleep again writes nothing.
    for more in ({}, {"claude": {"state": "signed_out"}}):
        again = Computer(server, computer.token, hello={**program, "providers": {**known, **more}})
        again.next("welcome")
        again.close()
        until(lambda: server.hub.get(UID, computer.id) is None)
        time.sleep(0.1)
    assert len(writes) == begun + 1 and saved()["claude"] == "2" * 24


@pytest.mark.parametrize("installs", [2, 3])
def test_a_message_outlasts_the_sleep_of_a_program_that_does_not_compare(server, installs):
    """1.17.19 and 1.17.20 (`installs: 2`) name whose plan it is, and nothing of the sign-in to ChatGPT."""
    signed = {} if installs == 2 else {"sign_in": "1" * 24}
    known = {"chatgpt": {"state": "ready", "subscription": "3" * 24, **signed}, "claude": {"state": "ready", "subscription": "2" * 24}}
    computer = server.connected(hello={"installs": installs, "providers": known})

    def row():
        return server.client.get("/agent/connect", headers=headers()).json()["devices"][0]

    def wakes(**more):
        woken = Computer(server, computer.token, hello={"installs": installs, "providers": {**known, **more}})
        woken.id = computer.id
        woken.next("welcome")
        return woken

    def sent(to, sign_in):
        return server.ask(to, "POST", "agent", json={"model_id": "plan:claude:opus", "question": "test", "sign_in": sign_in})

    while_awake = f"{row()['providers']['chatgpt']['sign_in']}.{'2' * 24}"
    computer.close()
    asleep = until(lambda: next((now for now in [row()] if not now["online"] and now["providers"]), None))["providers"]
    assert "sign_in" not in asleep["chatgpt"]
    while_asleep = f"{asleep['chatgpt']['subscription']}.{asleep['claude']['subscription']}"

    woken = wakes()
    for sign_in in (while_awake, while_asleep):
        answer = sent(woken, sign_in)
        request, _ = woken.request()
        woken.answer(request, {"status": "ok"})
        assert answer.result(5).status_code == 200
    woken.close()
    until(lambda: not row()["online"])

    for plan in ("chatgpt", "claude"):
        other = wakes(**{plan: {"state": "ready", "subscription": "7" * 24, **(signed and {"sign_in": "8" * 24})}})
        for sign_in in (while_awake, while_asleep):
            refused = sent(other, sign_in).result(5)
            assert (refused.status_code, refused.json()["code"]) == (409, f"{plan}_account_changed")
        other.close()
        until(lambda: not row()["online"])


def test_a_program_that_compares_by_itself_decides_alone(server):
    """After its update it still knows what the program before it reported. This line does not."""
    known = {"chatgpt": {"state": "ready", "sign_in": "1" * 24, "subscription": "3" * 24}, "claude": {"state": "ready", "subscription": "2" * 24}}
    computer = server.connected(hello={"installs": 5, "sign_in_check": 1, "providers": known})
    asked = server.ask(computer, "POST", "agent", json={"model_id": "plan:claude:opus", "question": "test", "sign_in": f"{'4' * 24}.{'2' * 24}"})
    request, _ = computer.request()
    computer.answer(request, {"code": "chatgpt_account_changed"}, status=409)
    assert asked.result(5).json()["code"] == "chatgpt_account_changed"


@pytest.mark.parametrize("program", [LEGACY, LOCAL])
def test_automatic_fixes_are_switched_on_for_the_account_the_page_shows(server, program):
    known = {"claude": {"state": "ready", "subscription": "2" * 24}}
    computer = server.connected(hello={**program, "providers": known})
    path, body = f"agent/chats/{'1' * 32}/git/checks", {"repository": "", "on": True, "number": 7}

    def passes(sent):
        asked = server.ask(computer, "POST", path, json=sent)
        request, _ = computer.request()
        computer.answer(request, {"fixing": None})
        return asked.result(5).status_code == 200

    assert server.ask(computer, "POST", path, json=body).result(5).json()["code"] == "page_outdated"
    assert passes({**body, "sign_in": f".{'2' * 24}"})
    # Off is off, whatever the page knows.
    assert passes({**body, "on": False})
    if program is LEGACY:
        assert server.ask(computer, "POST", path, json={**body, "sign_in": f".{'5' * 24}"}).result(5).json()["code"] == "claude_account_changed"


def test_where_both_accounts_are_new_the_one_of_the_chosen_model_is_named(server):
    known = {plan: {"state": "ready", "subscription": "2" * 24} for plan in ("chatgpt", "claude")}
    computer = server.connected(hello={"installs": 2, "providers": known})
    for model, plan in (("plan:claude:opus", "claude"), ("plan:chatgpt:gpt", "chatgpt"), (7, "chatgpt")):
        refused = server.ask(computer, "POST", "chats/warm", json={"model_id": model, "sign_in": "."}).result(5)
        assert refused.json()["code"] == f"{plan}_account_new"


def test_program_reports_its_local_registration_check_independently_of_installation(server):
    computer = server.connected(hello={"installs": 4, "sign_in_check": 1, "instance": "e" * 24})
    live = server.client.get("/agent/connect", headers=headers()).json()["devices"][0]
    assert (live.get("sign_in_check"), live.get("instance")) == (1, "e" * 24)
    assert live["id"] == computer.id


def test_switch_requires_local_registration_check(server):
    computer = server.connected(hello={"installs": 4, "providers": {"chatgpt": {"state": "ready", "sign_in": "e" * 24}}})
    reply = server.ask(computer, "POST", "providers/chatgpt/login", json={"action": "start", "id": "a" * 32})
    assert reply.result(2).status_code == 409


def test_cancelled_legacy_attempt_keeps_the_same_confirmed_workspace(server):
    status = {"state": "ready", "subscription": "1" * 24}
    computer = server.connected(hello={"installs": 2, "providers": {"chatgpt": status}})
    line = server.hub.get(UID, computer.id)
    previous = line.providers["chatgpt"]["sign_in"]
    for state in [{"state": "signing_in"}, {"state": "signed_out", "detail": "cancelled"}, status]:
        computer.send(t="providers", providers={"chatgpt": state})
        until(lambda: line.providers["chatgpt"]["state"] == state["state"])
    assert line.providers["chatgpt"]["sign_in"] == previous


def test_diagnostics_respect_local_account_check(server):
    computer = server.connected(hello={"installs": 4, "providers": {"chatgpt": {"state": "ready", "sign_in": "e" * 24}}})
    reply = server.ask(computer, "POST", "doctor/repair", json={"id": "chatgpt.switch"})
    assert reply.result(2).status_code == 409


def test_delayed_start_belongs_to_the_same_program_instance(server):
    computer = server.connected(hello={"installs": 4, "sign_in_check": 1, "instance": "f" * 24})
    start = {"action": "start", "id": "a" * 32, "instance": "e" * 24}
    reply = server.ask(computer, "POST", "providers/chatgpt/login", json=start)
    assert reply.result(2).status_code == 409


def test_registration_arriving_after_hello_survives_an_early_disconnect(server, monkeypatch):
    monkeypatch.setattr(router_module, "_saved", TTLCache(maxsize=100, ttl=60))
    computer = server.connected(hello={"installs": 4, "sign_in_check": 1, "providers": {}})
    line = server.hub.get(UID, computer.id)
    until(lambda: computer.id in router_module._saved)
    tag = "d" * 24
    computer.send(t="providers", providers={"chatgpt": {"state": "ready", "sign_in": tag}})
    until(lambda: line.providers.get("chatgpt", {}).get("sign_in") == tag)
    computer.close()
    until(lambda: server.repo.list(UID)[0]["providers"].get("chatgpt", {}).get("sign_in") == tag, seconds=2)
