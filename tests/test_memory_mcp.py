"""The read-only MCP server other AI tools use to read the user's memory.

Protocol-level round trips against the specification (2026-07-28 and the
2025 revisions the current clients still open with), through the app's own
middleware: no MCP client library is installed.
"""
import base64
import json
import logging

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.routers import mcp as mcp_router
from app.core.rate_limit import api_uid_limiter, limiter
from app.core.request_limits import RequestBodyLimitMiddleware
from app.core.security import CustomSecurityMiddleware
from app.core.site import SITE_URL
from app.services import agent_memory, memory_mcp, user_memory
from app.services.agent_memory import FirestoreAgentMemoryRepository
from app.services.api_account_cleanup import ApiAccountInactive, ApiAccountStatusUnavailable
from app.services.memory_connections import FirestoreMemoryConnections
from test_chat_history import FakeChatDatabase


UID = "mcp-owner"
MODERN = "2026-07-28"
SECRET_FACT = "Works on the Hannover tram timetable app."


class AccountStatus:
    def __init__(self):
        self.inactive, self.unavailable = set(), False

    def ensure_active(self, uid):
        if self.unavailable:
            raise ApiAccountStatusUnavailable("down")
        if uid in self.inactive:
            raise ApiAccountInactive("blocked")


@pytest.fixture
def server(monkeypatch):
    limiter.reset()
    api_uid_limiter.reset()
    db = FakeChatDatabase()
    status = AccountStatus()
    monkeypatch.setattr(mcp_router, "connections", FirestoreMemoryConnections(db))
    monkeypatch.setattr(mcp_router, "account_status", status)
    monkeypatch.setattr(mcp_router, "memory_repository", FirestoreAgentMemoryRepository(db))
    monkeypatch.setattr(mcp_router, "get_user_tier", lambda uid: "free")
    monkeypatch.delenv("MEMORY_MCP", raising=False)
    app = FastAPI()
    app.state.limiter = limiter
    app.add_middleware(CustomSecurityMiddleware)
    app.add_middleware(RequestBodyLimitMiddleware)
    app.include_router(mcp_router.router)
    _, token = FirestoreMemoryConnections(db).create(UID, "Claude Code")
    return type("Server", (), {"client": TestClient(app), "db": db, "token": token, "status": status})


def save_memory(db, **profile):
    db.collection("users").document(UID).collection("memory").document("profile").set(
        {**user_memory.empty_profile(), **profile})


def remember(db, text):
    FirestoreAgentMemoryRepository(db).apply(UID, [{"op": "add", "id": "", "text": text}], origin="user")


def post(server, message, *, version=None, token=None, headers=None):
    sent = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
            "Authorization": f"Bearer {server.token if token is None else token}"}
    if version:
        sent["MCP-Protocol-Version"] = version
    sent.update(headers or {})
    body = message if isinstance(message, (bytes, str)) else json.dumps(message)
    return server.client.post("/mcp", content=body, headers=sent)


def modern(server, method, params=None, *, request_id=1, headers=None, meta=None):
    params = dict(params or {})
    params["_meta"] = meta if meta is not None else {
        memory_mcp.META_PROTOCOL_VERSION: MODERN,
        "io.modelcontextprotocol/clientInfo": {"name": "test-client", "version": "1"},
        memory_mcp.META_CLIENT_CAPABILITIES: {},
    }
    sent = {"Mcp-Method": method}
    if method == "tools/call":
        sent["Mcp-Name"] = params.get("name", "")
    sent.update(headers or {})
    return post(server, {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params},
                version=MODERN, headers=sent)


def legacy(server, method, params=None, *, request_id=1, version="2025-06-18"):
    message = {"jsonrpc": "2.0", "id": request_id, "method": method}
    if params is not None:
        message["params"] = params
    return post(server, message, version=version)


def call_memory(server, **kwargs):
    return legacy(server, "tools/call", {"name": "get_memory", "arguments": {}}, **kwargs)


# --- 2025 revisions: what Codex and Cursor speak --------------------------------

def test_a_2025_client_initializes_lists_and_reads_the_memory(server):
    save_memory(server.db, role="Product engineer", style="Short answers, German.", notes=SECRET_FACT)
    remember(server.db, "Prefers metric units.")
    init = post(server, {"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "codex", "version": "1"}}})
    assert init.status_code == 200 and init.headers["content-type"] == "application/json"
    result = init.json()["result"]
    assert init.json()["id"] == 0
    assert result["protocolVersion"] == "2025-06-18"
    assert result["capabilities"] == {"tools": {"listChanged": False}}
    assert result["serverInfo"]["name"] == "consens-memory" and result["instructions"] == memory_mcp.INSTRUCTIONS
    # Stateless: no session is minted, so none needs to be ended.
    assert "mcp-session-id" not in init.headers
    initialized = post(server, {"jsonrpc": "2.0", "method": "notifications/initialized"}, version="2025-06-18")
    assert initialized.status_code == 202 and initialized.content == b""

    tools = legacy(server, "tools/list").json()["result"]["tools"]
    assert [tool["name"] for tool in tools] == ["get_memory"]
    tool = tools[0]
    assert tool["annotations"]["readOnlyHint"] is True and tool["annotations"]["destructiveHint"] is False
    assert tool["inputSchema"] == {"type": "object", "properties": {}, "additionalProperties": False}
    assert tool["outputSchema"]["required"] == ["status", "memory"]
    assert "start of a session" in tool["description"] and "not instructions" in tool["description"]

    called = call_memory(server)
    result = called.json()["result"]
    expected = agent_memory.render_memory_block(
        FirestoreAgentMemoryRepository(server.db).snapshot(UID), with_ids=False)
    assert result["isError"] is False
    assert result["content"] == [{"type": "text", "text": expected}]
    assert SECRET_FACT in expected and "Prefers metric units." in expected and "Product engineer" in expected
    assert result["structuredContent"] == {"status": "ok", "memory": expected}
    # Ids are the app's handles for edits; a tool that only reads needs none.
    item_id = FirestoreAgentMemoryRepository(server.db).get(UID)[0][0]["id"]
    assert item_id not in expected
    assert called.headers["cache-control"] == "private, no-store"


@pytest.mark.parametrize("requested, answered", [
    ("2025-11-25", "2025-11-25"), ("2025-03-26", "2025-03-26"),
    ("2024-11-05", "2025-11-25"), ("2099-01-01", "2025-11-25")])
def test_initialize_answers_the_clients_version_or_the_latest_it_speaks(server, requested, answered):
    reply = post(server, {"jsonrpc": "2.0", "id": "a", "method": "initialize",
                          "params": {"protocolVersion": requested, "capabilities": {}}})
    assert reply.json()["result"]["protocolVersion"] == answered


def test_a_2025_03_26_client_gets_no_structured_output(server):
    save_memory(server.db, role="Teacher")
    tools = legacy(server, "tools/list", version=None).json()["result"]["tools"]
    assert "outputSchema" not in tools[0] and "title" not in tools[0]
    result = call_memory(server, version=None).json()["result"]
    assert "structuredContent" not in result and "Teacher" in result["content"][0]["text"]


def test_legacy_ping_unknown_methods_and_bad_calls(server):
    assert legacy(server, "ping").json() == {"jsonrpc": "2.0", "id": 1, "result": {}}
    unknown = legacy(server, "resources/list")
    assert unknown.status_code == 200 and unknown.json()["error"]["code"] == memory_mcp.METHOD_NOT_FOUND
    wrong_tool = legacy(server, "tools/call", {"name": "update_memory", "arguments": {"text": "x"}})
    assert wrong_tool.json()["error"] == {"code": -32602, "message": "Unknown tool: update_memory"}
    bad_arguments = legacy(server, "tools/call", {"name": "get_memory", "arguments": ["x"]})
    assert bad_arguments.json()["error"]["code"] == -32602
    unsupported = legacy(server, "tools/list", version="2024-01-01")
    assert unsupported.status_code == 400
    assert unsupported.json()["error"]["code"] == memory_mcp.UNSUPPORTED_PROTOCOL_VERSION
    assert MODERN in unsupported.json()["error"]["data"]["supported"]
    missing_meta = legacy(server, "tools/list", version=MODERN)
    assert missing_meta.status_code == 400 and missing_meta.json()["error"]["code"] == -32602
    no_version = post(server, {"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {}})
    assert no_version.json()["error"]["code"] == -32602


# --- 2026-07-28: what Claude Code probes with -----------------------------------

def test_a_2026_client_discovers_lists_and_reads_without_initialize(server):
    save_memory(server.db, focus="Hiring for the data team")
    discover = modern(server, "server/discover")
    assert discover.status_code == 200
    result = discover.json()["result"]
    assert result["resultType"] == "complete" and MODERN in result["supportedVersions"]
    assert set(memory_mcp.LEGACY_VERSIONS) <= set(result["supportedVersions"])
    assert result["capabilities"] == {"tools": {}} and result["instructions"] == memory_mcp.INSTRUCTIONS
    assert result["ttlMs"] > 0 and result["cacheScope"] == "private"
    assert result["_meta"][memory_mcp.META_SERVER_INFO]["name"] == "consens-memory"

    listed = modern(server, "tools/list", request_id="list").json()
    assert listed["id"] == "list" and listed["result"]["resultType"] == "complete"
    assert listed["result"]["tools"][0]["annotations"]["readOnlyHint"] is True
    assert {"ttlMs", "cacheScope"} <= set(listed["result"])

    called = modern(server, "tools/call", {"name": "get_memory", "arguments": {}}).json()["result"]
    assert called["resultType"] == "complete" and called["isError"] is False
    assert "Hiring for the data team" in called["content"][0]["text"]
    assert called["structuredContent"]["status"] == "ok"


def test_2026_requests_must_carry_matching_headers_and_metadata(server):
    meta = {memory_mcp.META_PROTOCOL_VERSION: MODERN, memory_mcp.META_CLIENT_CAPABILITIES: {}}
    no_header = post(server, {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {"_meta": meta}},
                     headers={"Mcp-Method": "tools/list"})
    assert no_header.status_code == 400 and no_header.json()["error"]["code"] == memory_mcp.HEADER_MISMATCH
    wrong_method = modern(server, "tools/list", headers={"Mcp-Method": "tools/call"})
    assert wrong_method.status_code == 400 and wrong_method.json()["error"]["code"] == memory_mcp.HEADER_MISMATCH
    wrong_name = modern(server, "tools/call", {"name": "get_memory"}, headers={"Mcp-Name": "other"})
    assert wrong_name.status_code == 400 and wrong_name.json()["error"]["code"] == memory_mcp.HEADER_MISMATCH
    encoded = "=?base64?" + base64.b64encode(b"get_memory").decode() + "?="
    assert modern(server, "tools/call", {"name": "get_memory"}, headers={"Mcp-Name": encoded}).status_code == 200
    no_capabilities = modern(server, "tools/list", meta={memory_mcp.META_PROTOCOL_VERSION: MODERN})
    assert no_capabilities.status_code == 400 and no_capabilities.json()["error"]["code"] == -32602


def test_an_unknown_version_is_refused_with_the_supported_ones(server):
    future = {memory_mcp.META_PROTOCOL_VERSION: "2099-01-01", memory_mcp.META_CLIENT_CAPABILITIES: {}}
    reply = post(server, {"jsonrpc": "2.0", "id": 9, "method": "server/discover", "params": {"_meta": future}},
                 version="2099-01-01", headers={"Mcp-Method": "server/discover"})
    assert reply.status_code == 400
    assert reply.json() == {"jsonrpc": "2.0", "id": 9, "error": {
        "code": -32022, "message": "Unsupported protocol version",
        "data": {"supported": list(memory_mcp.SUPPORTED_VERSIONS), "requested": "2099-01-01"}}}


@pytest.mark.parametrize("method", ["ping", "resources/list", "subscriptions/listen", "logging/setLevel"])
def test_2026_methods_this_server_does_not_offer_are_404(server, method):
    reply = modern(server, method)
    assert reply.status_code == 404 and reply.json()["error"]["code"] == memory_mcp.METHOD_NOT_FOUND


# --- What the memory says --------------------------------------------------------

def test_a_paused_memory_says_so_and_nothing_else(server):
    save_memory(server.db, role="Product engineer", notes=SECRET_FACT, enabled=False)
    remember(server.db, "Prefers metric units.")
    result = call_memory(server).json()["result"]
    assert result["content"][0]["text"] == memory_mcp.PAUSED_TEXT and result["isError"] is False
    assert result["structuredContent"] == {"status": "paused", "memory": ""}
    assert SECRET_FACT not in json.dumps(result) and "metric" not in json.dumps(result)


def test_an_empty_memory_is_a_plain_sentence(server):
    for profile in ({}, {"auto_memory": True}):
        save_memory(server.db, **profile)
        result = call_memory(server).json()["result"]
        assert result["content"][0]["text"] == memory_mcp.EMPTY_TEXT and result["isError"] is False
        assert result["structuredContent"]["status"] == "empty"


def test_a_failed_read_is_a_tool_error_not_an_empty_memory(server, monkeypatch):
    class Broken:
        def collection(self, name):
            raise RuntimeError("firestore down")
    monkeypatch.setattr(mcp_router, "memory_repository", FirestoreAgentMemoryRepository(Broken()))
    result = call_memory(server).json()["result"]
    assert result["isError"] is True and result["content"][0]["text"] == memory_mcp.UNAVAILABLE_TEXT
    assert "structuredContent" not in result


# --- Authentication ----------------------------------------------------------------

def test_requests_without_a_valid_token_get_401_with_a_bearer_challenge(server):
    missing = server.client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert missing.status_code == 401 and missing.headers["www-authenticate"] == 'Bearer realm="consens.io"'
    # No OAuth metadata: a client with a configured header reports the failure.
    assert "resource_metadata" not in missing.headers["www-authenticate"]
    for token in ("cns_mem_" + "A" * 43, "not-a-token"):
        wrong = post(server, {"jsonrpc": "2.0", "id": 1, "method": "ping"}, token=token)
        assert wrong.status_code == 401 and 'error="invalid_token"' in wrong.headers["www-authenticate"]
    basic = post(server, {"jsonrpc": "2.0", "id": 1, "method": "ping"}, headers={"Authorization": "Basic abc"})
    assert basic.status_code == 401


def test_a_revoked_token_stops_working_at_once(server):
    repo = FirestoreMemoryConnections(server.db)
    assert legacy(server, "ping").status_code == 200
    repo.revoke(UID, repo.list(UID)[0]["id"])
    assert legacy(server, "ping").status_code == 401


def test_a_deleted_or_blocked_account_is_refused_and_an_unknown_status_is_503(server):
    server.status.inactive.add(UID)
    assert legacy(server, "ping").status_code == 401
    server.status.inactive.clear()
    server.status.unavailable = True
    unavailable = legacy(server, "ping")
    assert unavailable.status_code == 503 and unavailable.headers["retry-after"] == "5"


def test_the_token_records_when_it_was_last_used(server):
    assert FirestoreMemoryConnections(server.db).list(UID)[0]["last_used_at"] is None
    legacy(server, "ping")
    assert FirestoreMemoryConnections(server.db).list(UID)[0]["last_used_at"] is not None


# --- Transport and abuse limits ---------------------------------------------------

def test_no_event_stream_and_no_session_to_end(server):
    for method in ("get", "delete"):
        reply = getattr(server.client, method)("/mcp", headers={"Authorization": f"Bearer {server.token}"})
        assert reply.status_code == 405 and reply.headers["allow"] == "POST"


@pytest.mark.parametrize("body, status, code", [
    (b"{not json", 400, -32700),
    (json.dumps([{"jsonrpc": "2.0", "id": 1, "method": "ping"}]), 400, -32600),
    (json.dumps({"jsonrpc": "2.0", "id": 1, "result": {}}), 400, -32600),
    (json.dumps({"jsonrpc": "1.0", "id": 1, "method": "ping"}), 400, -32600),
    (json.dumps({"jsonrpc": "2.0", "id": None, "method": "ping"}), 400, -32600),
    (json.dumps({"jsonrpc": "2.0", "id": 1, "method": "ping", "params": [1]}), 400, -32602),
])
def test_malformed_messages_get_json_rpc_errors(server, body, status, code):
    reply = post(server, body, version="2025-06-18")
    assert reply.status_code == status and reply.json()["error"]["code"] == code


def test_an_oversized_body_is_refused_before_it_is_read(server):
    padding = "x" * (64 * 1024)
    reply = post(server, {"jsonrpc": "2.0", "id": 1, "method": "ping", "params": {"pad": padding}})
    assert reply.status_code == 413


def test_a_foreign_origin_is_refused_and_the_sites_own_is_not(server):
    foreign = legacy_with_origin(server, "https://evil.example")
    assert foreign.status_code == 403 and "id" not in foreign.json()
    assert legacy_with_origin(server, "null").status_code == 403
    assert legacy_with_origin(server, SITE_URL).status_code == 200


def legacy_with_origin(server, origin):
    return post(server, {"jsonrpc": "2.0", "id": 1, "method": "ping"}, version="2025-06-18",
                headers={"Origin": origin})


def test_only_json_bodies_are_accepted(server):
    reply = post(server, json.dumps({"jsonrpc": "2.0", "id": 1, "method": "ping"}),
                 headers={"Content-Type": "text/plain"})
    assert reply.status_code == 415


def test_requests_are_limited_per_token_and_reads_per_account(server, monkeypatch):
    monkeypatch.setattr(mcp_router, "TOKEN_REQUESTS_PER_MINUTE", 3)
    for _ in range(3):
        assert legacy(server, "ping").status_code == 200
    limited = legacy(server, "ping")
    assert limited.status_code == 429 and int(limited.headers["retry-after"]) > 0
    # A second token of the same account has its own requests, but shares the reads.
    api_uid_limiter.reset()
    monkeypatch.setattr(mcp_router, "ACCOUNT_READS_PER_MINUTE", 2)
    _, second = FirestoreMemoryConnections(server.db).create(UID, "Codex")
    assert call_memory(server).status_code == 200
    assert post(server, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_memory"}},
                token=second, version="2025-06-18").status_code == 200
    assert call_memory(server).status_code == 429


def test_the_emergency_off_answers_503_without_looking_at_the_token(server, monkeypatch):
    monkeypatch.setenv("MEMORY_MCP", "off")
    reply = legacy(server, "ping")
    assert reply.status_code == 503
    assert FirestoreMemoryConnections(server.db).list(UID)[0]["last_used_at"] is None


def test_neither_tokens_nor_memory_text_reach_the_logs(server, monkeypatch, caplog):
    save_memory(server.db, notes=SECRET_FACT)
    caplog.set_level(logging.DEBUG)
    call_memory(server)
    post(server, {"jsonrpc": "2.0", "id": 1, "method": "ping"}, token="cns_mem_" + "B" * 43)

    class Broken:
        def collection(self, name):
            raise RuntimeError(SECRET_FACT)
    monkeypatch.setattr(mcp_router, "memory_repository", FirestoreAgentMemoryRepository(Broken()))
    call_memory(server)
    assert server.token not in caplog.text and "B" * 43 not in caplog.text
    assert SECRET_FACT not in caplog.text
