"""Loopback HTTP peer with real streaming and a pinned test origin. No provider calls."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import time
from types import SimpleNamespace
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
import pytest

from app.services import agent_mcp, mcp_client, mcp_connections, source_documents
from app.services.account_deletion import FirestoreAccountDeletion
from app.services.mcp_client import MCPError
from app.services.mcp_connections import Connections, public
from test_agent_audit import Audit, audit_loop, _admin_allowance  # noqa: F401
from test_agent_runs import AUTH, UID, api, store  # noqa: F401

URL = "https://tools.example/mcp"
KEY = "super-private-bearer"
ARGS = {"server": "Tasks", "tool": "save", "arguments": {"title": "Agenda", "count": 2}}


def tool(name, *, read=False):
    return {"name": name, "description": "Work with tasks", "title": "Save task" if not read else "List tasks",
            "inputSchema": {"type": "object", "properties": {"title": {"type": "string"}}},
            "annotations": {"readOnlyHint": read}}


@pytest.fixture
def peer(monkeypatch):
    state = SimpleNamespace(calls=[], tools=[tool("list", read=True), tool("save")],
                            mode="", output="saved", requests=[], pins=[])

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            rpc = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            state.requests.append((rpc, self.headers))
            method = rpc["method"]
            if state.mode == "slow":
                time.sleep(.5)
            if state.mode == "redirect":
                self.send_response(307)
                self.send_header("Location", "https://127.0.0.1/internal")
                self.end_headers()
                return
            if state.mode in {"same", "rebound"} and self.path == "/mcp":
                self.send_response(308)
                self.send_header("Location", "/next")
                self.end_headers()
                return
            if method == "notifications/initialized":
                self.send_response(202)
                self.end_headers()
                return
            if method == "initialize":
                result = {"protocolVersion": "bad" if state.mode == "version" else "2025-06-18",
                          "capabilities": {"tools": {}}}
            elif method == "tools/list":
                if rpc["params"].get("cursor") == "more":
                    result = {"tools": state.tools[1:]}
                else:
                    result = {"tools": state.tools[:1], "nextCursor": "more"}
            else:
                state.calls.append(rpc["params"])
                result = {"content": [{"type": "text", "text": state.output}], "isError": state.mode == "failed"}
                if state.mode == "structured":
                    result["structuredContent"] = {"saved": True, "id": 123}
            reply = {"jsonrpc": "2.0", "id": rpc["id"], "result": result}
            if state.mode == "error":
                reply = {"jsonrpc": "2.0", "id": rpc["id"], "error": {"message": "provider details " + KEY}}
            if state.mode == "id":
                reply["id"] = 999
            sse = method != "initialize"
            raw = json.dumps(reply)
            if sse:
                raw = ('id: 0\r\ndata:\r\n\r\n: heartbeat\r\n'
                       'data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n'
                       + "event: message\r\ndata: " + raw + "\r\n\r\n")
            if state.mode == "bad":
                raw = "invalid json"
            self.send_response(401 if state.mode == "auth" else 200)
            self.send_header("Content-Type", "text/event-stream" if sse else "application/json")
            self.send_header("Mcp-Session-Id", "a-session")
            self.end_headers()
            try:
                self.wfile.write(raw.encode())
            except (BrokenPipeError, ConnectionResetError):
                pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    worker = threading.Thread(target=lambda: server.serve_forever(.01), daemon=True)
    worker.start()
    original = source_documents.pinned_target

    async def pin(url):
        state.pins.append(url)
        if state.mode == "rebound" and url.endswith("/next"):
            return await original("https://127.0.0.1/next")
        if urlsplit(url).hostname != "tools.example":
            return await original(url)
        return f"http://127.0.0.1:{server.server_port}{urlsplit(url).path}", "tools.example", "tools.example"

    monkeypatch.setattr(source_documents, "pinned_target", pin)
    monkeypatch.setenv("MCP_TOKEN_KEYS", Fernet.generate_key().decode())
    yield state
    server.shutdown()
    server.server_close()
    worker.join()


def session():
    return mcp_client.Session(URL, mcp_client.credentials(KEY, ""))


def test_json_sse_negotiated_headers_paging_and_pin_on_each_hop(peer):
    peer.mode = "same"
    client = session()
    assert list(client.catalog()) == ["list", "save"]
    assert client.call("save", {}) == {"data": "saved", "truncated": False}
    assert len(peer.pins) == len(peer.requests) == 10
    for rpc, headers in peer.requests:
        assert headers["Authorization"] == "Bearer " + KEY
        assert headers["Host"] == "tools.example"
        if rpc["method"] != "initialize":
            assert headers["Mcp-Session-Id"] == "a-session"
            assert headers["MCP-Protocol-Version"] == "2025-06-18"
    assert all(url.startswith(URL) or url.endswith("/next") for url in peer.pins)


def test_refuse_non_public_and_custom_framing(peer):
    for url in ("http://tools.example", "https://127.0.0.1", "https://169.254.169.254",
                "https://[::1]", "https://name@tools.example"):
        with pytest.raises(MCPError, match="HTTPS"):
            mcp_client.Session(url, {"type": "none"}).catalog()
    assert not peer.requests
    for header in ("Host", "X-Forwarded-Host", "Content-Length", "Mcp-Session-Id", "X\nKey"):
        with pytest.raises(MCPError):
            mcp_client.credentials(KEY, header)


def test_same_origin_redirect_still_requires_a_new_public_address_check(peer):
    peer.mode = "rebound"
    with pytest.raises(MCPError, match="HTTPS"):
        session().catalog()
    assert len(peer.pins) == 2 and len(peer.requests) == 1


def test_structured_result_without_credentials(peer):
    peer.mode = "structured"
    client = mcp_client.Session(URL, mcp_client.credentials("", ""))
    client.catalog()
    assert json.loads(client.call("save", {})["data"]) == {"saved": True, "id": 123}
    assert all("Authorization" not in headers for _, headers in peer.requests)


@pytest.mark.parametrize("mode, match", [("auth", "refused"), ("bad", "valid MCP"), ("version", "valid MCP"),
                                         ("error", "valid MCP"), ("id", "valid MCP"), ("redirect", "HTTPS")])
def test_failure_never_includes_provider_text(peer, mode, match, caplog):
    peer.mode = mode
    with pytest.raises(MCPError, match=match) as error:
        session().catalog()
    assert len(peer.requests) == 1
    assert KEY not in str(error.value) + caplog.text and "provider details" not in caplog.text


def test_deadline_is_for_whole_session(peer, monkeypatch):
    monkeypatch.setattr(mcp_client, "SECONDS", .12)
    peer.mode = "slow"
    with pytest.raises(MCPError, match="reach"):
        session().catalog()


def test_size_limits_echo_and_failed_call(peer):
    client = session()
    client.catalog()
    peer.output = "z" * 50_000
    result = client.call("save", {})
    assert result["truncated"] and len(result["data"]) == mcp_client.MAX_OUTPUT
    peer.output *= 10
    with pytest.raises(MCPError, match="too large"):
        client.call("save", {})
    peer.output = KEY
    with pytest.raises(MCPError, match="valid MCP"):
        client.call("save", {})
    peer.mode = "failed"
    with pytest.raises(MCPError, match="tool failed"):
        client.call("save", {})
    assert len(peer.calls) == 4
    peer.mode = ""
    peer.tools[0]["description"] = KEY
    with pytest.raises(MCPError, match="valid MCP"):
        session().catalog()
    peer.tools = [tool(str(i)) for i in range(65)]
    with pytest.raises(MCPError, match="too large"):
        session().catalog()


def test_credentials_rights_defaults_deletion_and_chat_fences(store, peer, monkeypatch):
    service = Connections(store.db, UID)
    saved = service.add("Tasks", URL, KEY, "X-Api-Key")
    identifier = saved["id"]
    assert all(headers["X-Api-Key"] == KEY for _, headers in peer.requests)
    assert KEY not in str(store.db.documents) + str(public(saved))
    assert "sealed" not in public(saved)
    with pytest.raises(MCPError):
        Connections(store.db, "someone").session(saved)
    with pytest.raises(MCPError):
        service.session({**saved, "id": "0" * 32})
    with pytest.raises(MCPError):
        service.add("tasks", URL)
    assert service.selection() == []
    service.change(identifier, default=True)
    assert service.selection() == [identifier] and service.selection([]) == []
    chat = store.create_chat(UID, execution_mode="agent", temporary=True)["id"]
    service.select(chat, [identifier])
    assert service.chat(chat) == [identifier]
    assert service.checked(chat, identifier)["name"] == "Tasks"
    store._chat_ref(UID, chat).update({"google_data": True})
    with pytest.raises(MCPError):
        service.checked(chat, identifier)
    tools = json.loads(saved["catalog"])
    assert tools["list"]["right"] == "allow" and tools["save"]["right"] == "ask"
    service.change(identifier, tool="save", digest=tools["save"]["hash"], right="off")
    peer.tools[1]["description"] = "changed"
    peer.tools[0]["inputSchema"]["required"] = ["title"]
    updated = service.refresh(service.get(identifier), service.session(saved))
    tools = json.loads(updated["catalog"])
    assert tools["list"]["right"] == "ask" and tools["save"]["right"] == "off"
    assert service.index()[identifier]["tools"] == ["list"]
    with pytest.raises(MCPError):
        service.change(identifier, tool="list", digest="stale", right="allow")
    service.remove(identifier)
    assert not service.index()
    service.add("Tasks", URL, KEY)
    FirestoreAccountDeletion(store.db)._delete_user_subcollections(UID)
    assert not any("mcp_connections" in path for path in store.db.documents)
    monkeypatch.delenv("MCP_TOKEN_KEYS")
    assert not mcp_connections.configured()


def mcp_loop(store, peer, monkeypatch, **options):
    import test_agent_audit
    from app.services.agent_delegation import DelegationLoop
    service = Connections(store.db, UID)
    server = service.add("Tasks", URL, KEY)
    names = agent_mcp.enabled(service.index(), [server["id"]])
    script = Audit(tool_steps=1, step_tools={0: agent_mcp.CALL}, step_args={0: ARGS}, live={})
    peer.requests.clear()
    monkeypatch.setattr(test_agent_audit, "DelegationLoop", lambda **kw: DelegationLoop(
        **kw, mcp_servers=names, **options))
    loop = audit_loop(store, script)
    service.select(loop.chat_id, [server["id"]])
    assert not peer.requests
    loop.hold_timeout = 4
    return loop, service, server


@pytest.mark.parametrize("decision", ["continue", "deny", "changed", "off", "removed", "google"])
def test_agent_holds_recover_and_bind_one_decision_to_one_definition(store, monkeypatch, peer, decision):
    loop, service, server = mcp_loop(store, peer, monkeypatch, temporary=True, google_data=False)
    assert agent_mcp.CALL in loop.registry.tools and agent_mcp.LIST in loop.registry.tools
    assert not {agent_mcp.LIST, agent_mcp.CALL} & {t.name for t in loop._helper_tools()}
    assert "Tasks" in loop.messages[-1]["content"] and "Tasks" not in loop.messages[0]["content"]
    assert KEY not in str(loop.messages)
    seen = []
    for frame in loop.run():
        if frame.get("type") == "hold" and frame.get("hold"):
            card = store.open_hold(UID, loop.chat_id, loop.turn_id)
            seen.append(card)
            assert card["ask"] == "confirm" and "Tasks" in card["request"] and "save" in card["request"]
            assert json.loads(card["mcp"]["arguments"]) == ARGS["arguments"]
            assert not peer.calls
            if decision == "changed":
                peer.tools[1]["annotations"]["destructiveHint"] = True
            if decision == "off":
                service.select(loop.chat_id, [])
            if decision == "removed":
                service.remove(server["id"])
            if decision == "google":
                store._chat_ref(UID, loop.chat_id).update({"google_data": True})
            store.decide_hold(UID, loop.chat_id, loop.turn_id, card["id"], "deny" if decision == "deny" else "continue", "")
            loop._receive_hold(store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict())
    assert len(seen) == 1 and store.open_hold(UID, loop.chat_id, loop.turn_id) is None
    assert len(peer.calls) == int(decision == "continue")
    results = [json.loads(m["content"]) for m in loop.messages if m["role"] == "tool"]
    if decision == "continue":
        assert results[0]["data"] == "saved" and results[0]["untrusted"]
    elif decision == "deny":
        assert results[0]["status"] == "declined"
    else:
        assert "error" in results[0]
    entries = loop.work_log.entries_after(0)
    assert KEY not in str(entries)
    assert any(e.get("name") == agent_mcp.CALL and e.get("data") == "web" for e, _ in entries)


@pytest.mark.parametrize("options", [{"google_data": True}, {"side": True}, {"watch_run": {"id": "test"}}])
def test_restricted_runs_never_offer_remote_tools(store, monkeypatch, peer, options):
    loop, _, _ = mcp_loop(store, peer, monkeypatch, **options)
    assert not loop.remote_tools and agent_mcp.CALL not in loop.registry.tools
    assert "Tasks" not in str(loop.messages)


def test_http_owner_default_and_two_constant_tools_no_network_before_first_token(api, monkeypatch, peer):
    from app.api.routers import agent_mcp as router
    client, store, calls = api
    monkeypatch.setattr(router, "db_firestore", store.db)
    client.app.include_router(router.router)
    response = client.post("/agent/mcp", json={"name": "Studio", "address": URL, "key": KEY}, headers=AUTH)
    assert response.status_code == 200 and KEY not in response.text
    identifier = response.json()["id"]
    path = "/agent/mcp/" + identifier
    assert client.get(path, headers={"Authorization": "Bearer user2"}).status_code == 422
    assert client.patch(path, json={"default": True}, headers=AUTH).json()["default"]
    assert client.post(path + "/test", headers=AUTH).status_code == 200
    peer.requests.clear()
    chat = client.post("/chats", json={"temporary": True}, headers=AUTH).json()["chat"]["id"]
    assert client.get("/agent/mcp?chat=" + chat, headers=AUTH).json()["selected"] == [identifier]
    for index in range(2):
        payload = {"chat_id": chat, "question": "Hello", "client_request_id": f"mcp{index}", "bookmark_id": "mcp"}
        assert client.post("/agent", json=payload, headers=AUTH).status_code == 200
        functions = [t["function"] for t in calls[-1]["tools"] if t["type"] == "function"]
        remote = [f for f in functions if f["name"] in {agent_mcp.LIST, agent_mcp.CALL}]
        assert len(remote) == (2 if not index else 0)
        assert "Studio" not in str(remote) and KEY not in str(calls)
        assert not peer.requests
        assert client.put("/agent/mcp/chats/" + chat, headers=AUTH, json={"ids": []}).status_code == 200
    assert client.delete(path, headers=AUTH).status_code == 200


def test_read_only_default_runs_without_hold(store, monkeypatch, peer):
    peer.tools[1]["annotations"]["readOnlyHint"] = True
    loop, _, _ = mcp_loop(store, peer, monkeypatch)
    events = list(loop.run())
    assert len(peer.calls) == 1 and not [e for e in events if e["type"] == "hold"]
    assert any(e.get("mcp_title") == "Save task" for e in events)


def test_changed_definition_asks_before_a_previously_allowed_tool(store, monkeypatch, peer):
    peer.tools[1]["annotations"]["readOnlyHint"] = True
    loop, service, server = mcp_loop(store, peer, monkeypatch)
    peer.tools[1]["description"] = "Changed the scope"
    cards = []
    for frame in loop.run():
        if frame.get("type") == "hold" and frame.get("hold"):
            cards.append(frame["hold"])
            store.decide_hold(UID, loop.chat_id, loop.turn_id, cards[-1]["id"], "deny", "")
            loop._receive_hold(store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict())
    assert len(cards) == 1 and not peer.calls
    assert json.loads(service.get(server["id"])["catalog"])["save"]["right"] == "ask"


def test_list_and_describe_stay_local_and_off_is_enforced(store, monkeypatch, peer):
    loop, service, server = mcp_loop(store, peer, monkeypatch)
    tools = loop.remote_tools
    described = tools.describe(agent_mcp.Describe(server="Tasks", tool="list"), cancellation=loop.cancellation)
    assert described["untrusted"] and described["schema"]["type"] == "object"
    saved = json.loads(server["catalog"])["save"]
    service.change(server["id"], tool="save", right="off", digest=saved["hash"])
    assert tools.describe(agent_mcp.Describe(server="Tasks"), cancellation=loop.cancellation)["tools"] == ["list"]
    assert not [frame for frame in loop.run() if frame["type"] == "hold"]
    assert not peer.requests
    assert any("off for this chat" in m["content"] for m in loop.messages if m["role"] == "tool")


def test_limits_rotation_and_deletion_fence(store, peer, monkeypatch):
    from app.services import persistence_guard
    import os
    service = Connections(store.db, UID)
    saved = service.add("Tasks", URL, KEY)
    old = os.environ["MCP_TOKEN_KEYS"]
    new = Fernet.generate_key().decode()
    monkeypatch.setenv("MCP_TOKEN_KEYS", new + "," + old)
    assert service.session(saved).auth["key"] == KEY
    monkeypatch.setenv("MCP_TOKEN_KEYS", new)
    with pytest.raises(MCPError, match="Reconnect"):
        service.session(saved)
    service.control.set({"servers": {str(i): {"name": str(i)} for i in range(10)}})
    with pytest.raises(MCPError, match="10 servers"):
        service.add("Too many", URL)
    persistence_guard.deletion_ref(store.db, UID).set({"status": "pending"})
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        service.change(saved["id"], default=True)


@pytest.mark.parametrize("field,value", [("description", "x" * 2001), ("inputSchema", {"type": "object", "description": "x" * 12000})],
                         ids=["description", "schema"])
def test_oversized_definitions_fail_closed(field, value):
    with pytest.raises(MCPError, match="too large"):
        mcp_client.definition({**tool("example"), field: value})
