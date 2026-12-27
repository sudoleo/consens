"""Loopback HTTP peer with real streaming and a pinned test origin. No provider calls."""
import asyncio
from concurrent.futures import Future
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import threading
import time
from types import SimpleNamespace
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
import httpx
import pytest

from app.services import agent_mcp, agent_work_log, mcp_client, mcp_connections, source_documents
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
                            mode="", output="saved", structured=None, requests=[], pins=[])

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
                if state.structured is not None:
                    result["structuredContent"] = state.structured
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

    async def pin(url, *, lookups=None):
        state.lookups = lookups
        state.thread = threading.current_thread().name
        state.pins.append(url)
        if state.mode == "rebound" and url.endswith("/next"):
            return await original("https://127.0.0.1/next", lookups=lookups)
        if urlsplit(url).hostname != "tools.example":
            return await original(url, lookups=lookups)
        return f"http://127.0.0.1:{server.server_port}{urlsplit(url).path}", "tools.example", "tools.example"

    monkeypatch.setattr(source_documents, "pinned_target", pin)
    monkeypatch.setenv("MCP_TOKEN_KEYS", Fernet.generate_key().decode())
    yield state
    server.shutdown()
    server.server_close()
    worker.join()


def session():
    return mcp_client.Session(URL, mcp_client.credentials(KEY, ""))


class EventStream(httpx.AsyncByteStream):
    def __init__(self, chunks, *, end=None):
        self.chunks, self.end = chunks, end

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk
        if self.end is not None:
            raise self.end


def event_response(chunks, *, end=None):
    return httpx.Response(200, headers={"Content-Type": "text/event-stream; charset=utf-8"},
                          stream=EventStream(chunks, end=end))


def byte_chunks(raw):
    return [raw[i:i + 1] for i in range(len(raw))]


@pytest.mark.parametrize("ending", [b"\n\n", b"\r\n\r\n", b"\r\r", b"\r\n\r", b"\n\r"])
def test_sse_every_split_and_single_bytes(ending):
    raw = b'data: {"jsonrpc":"2.0","id":1,"result":{}}' + ending

    async def check():
        splits = [[raw[:i], raw[i:]] for i in range(1, len(raw))]
        for chunks in [byte_chunks(raw), *splits]:
            messages = [item async for item in mcp_client._messages(event_response(chunks))]
            assert messages == [{"jsonrpc": "2.0", "id": 1, "result": {}}], chunks

    asyncio.run(check())


def mock_tool_response(monkeypatch, chunks, *, end=None):
    response = event_response(chunks, end=end)
    calls = []

    async def send(transport, method, url, headers, *, json):
        calls.append(json["method"])
        assert calls == ["tools/call"]
        return response

    monkeypatch.setattr(mcp_client, "send", send)
    return response


@pytest.mark.parametrize("prefix", [
    b"event: ping\ndata: keepalive\n\n" * 2,
    b'data: {"jsonrpc":"2.0","id":1,"result":{"content":[]}}\nevent: status\n\n'
    b"event: ping\ndata: keepalive\n\nevent:\n",
    b"event: ping\n\n",
    b"event: status\nevent: ping\nevent\n",
    b"event: ping\nevent: message\n",
])
def test_sse_signal_then_multiline_tool_response_before_eof(monkeypatch, prefix):
    raw = (prefix + b'id: 7\r\ndata: {"jsonrpc":"2.0","id":1,\r\n: still here\r'
           + 'data: "result":{"content":[{"type":"text","text":"Grüße"}]}}\r\r'.encode())
    response = mock_tool_response(monkeypatch, byte_chunks(raw), end=AssertionError("waited for EOF"))
    assert session().call("save", {}) == {"data": "Grüße", "truncated": False}
    assert response.is_closed


@pytest.mark.parametrize("prefix", [b"", b"event: message\r", b"event: ping\revent:\r"])
def test_sse_bad_message_still_fails(monkeypatch, prefix):
    response = mock_tool_response(monkeypatch, [prefix + b"data: keepalive\r\r"],
                                  end=AssertionError("read past malformed message"))
    with pytest.raises(MCPError) as error:
        session().call("save", {})
    assert str(error.value) == mcp_client.INVALID
    assert response.is_closed


def test_sse_first_matching_reply_ends_the_call_even_with_replays(monkeypatch):
    reply = b'id: 9\rdata: {"jsonrpc":"2.0","id":1,"result":{"content":[]}}\r\r'
    response = mock_tool_response(monkeypatch, [reply * 2 + b"data: invalid\n\n"],
                                  end=AssertionError("waited for EOF"))
    assert session().call("save", {}) == {"data": "", "truncated": False}
    assert response.is_closed


def test_sse_ignored_bytes_still_count(monkeypatch):
    raw = b": beat\r\n\r\n\r\nevent: ping\rdata: keepalive\r\r"
    monkeypatch.setattr(mcp_client, "MAX_RESPONSE", len(raw) - 1)
    response = mock_tool_response(monkeypatch, byte_chunks(raw))
    with pytest.raises(MCPError, match="too large"):
        session().call("save", {})
    assert response.is_closed


@pytest.mark.parametrize("end, expected", [
    (None, mcp_client.INVALID),
    (httpx.ReadError("closed"), mcp_client.UNREACHABLE),
])
def test_sse_interrupted_frame_is_not_a_result_or_retried(monkeypatch, end, expected):
    raw = b'event: message\r\ndata: {"jsonrpc":"2.0","id":1,"result":{"content":[]}}\r\n'
    response = mock_tool_response(monkeypatch, byte_chunks(raw), end=end)
    with pytest.raises(MCPError) as error:
        session().call("save", {})
    assert str(error.value) == expected
    assert response.is_closed


def test_sse_cancel_during_keepalive_closes_response(monkeypatch):
    response = mock_tool_response(monkeypatch, [b"event: ping\ndata: keepalive\n\n"] * 2, end=asyncio.CancelledError())
    with pytest.raises(asyncio.CancelledError):
        session().call("save", {})
    assert response.is_closed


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
    peer.structured = {"saved": True, "id": 123}
    client = mcp_client.Session(URL, mcp_client.credentials("", ""))
    client.catalog()
    assert json.loads(client.call("save", {})["data"]) == {"saved": True, "id": 123}
    assert all("Authorization" not in headers for _, headers in peer.requests)


@pytest.mark.parametrize("size", [23_999, 24_000, 24_001])
def test_structured_limit_counts_encoded_characters(peer, size):
    value = {"report": {"rows": [{"text": 'Grüße "🌍"\n'}]}, "status": "ok"}
    value["report"]["rows"][0]["text"] += "界" * (size - len(mcp_client.encode(value)))
    encoded = mcp_client.encode(value)
    assert len(encoded) == size < len(encoded.encode())
    peer.structured = value
    result = session().call("list", {})
    assert len(peer.calls) == 1
    if size <= 24_000:
        assert result == {"data": encoded, "truncated": False}
    else:
        assert result["truncated"] is True and len(result["data"]) <= 24_000
        summary = json.loads(result["data"])
        assert summary["truncated"] is True and summary["type"] == "object"
        assert summary["encoded_chars"] == size and summary["field_count"] == 2
        assert summary["fields"] == {"status": "ok"}
        report = summary["field_summaries"]["report"]
        rows = report["field_summaries"]["rows"]
        row = rows["first_item_summary"]
        assert report["truncated"] and rows["truncated"] and row["truncated"]
        assert_text_preview(row["field_summaries"]["text"], value["report"]["rows"][0]["text"])


def assert_text_preview(info, original):
    assert info["type"] == "string" and info["truncated"] is True
    assert info["characters"] == len(original)
    assert 1_000 < len(info["text_preview"]) < len(original)
    assert original.startswith(info["text_preview"])


def read_summary(peer, value):
    peer.structured = value
    result = session().call("list", {})
    assert len(peer.calls) == 1
    assert result["truncated"] is True and len(result["data"]) <= 24_000
    summary = json.loads(result["data"])
    assert summary["truncated"] is True and summary["encoded_chars"] == len(mcp_client.encode(value))
    return summary


def test_large_result_keeps_a_labelled_prefix_with_json_escapes(peer):
    text = '🌍"\n\\abc\x00' * 3_200
    assert len(text) == 25_600
    summary = read_summary(peer, {"result": text})
    assert summary["fields"] == {}
    assert_text_preview(summary["field_summaries"]["result"], text)
    assert 23_994 <= len(mcp_client.encode(summary)) <= 24_000


def test_large_nested_page_keeps_cursor_and_whole_rows(peer):
    items = [{"id": i, "text": "row " * 200} for i in range(300)]
    summary = read_summary(peer, {"data": {"items": items, "nextCursor": "p2"}})
    page = summary["field_summaries"]["data"]
    assert page["truncated"] is True and page["fields"] == {"nextCursor": "p2"}
    rows = page["field_summaries"]["items"]
    assert rows["truncated"] is True and rows["item_count"] == 300
    count = len(rows["first_items"])
    assert 1 < count < 300 and rows["first_items"] == items[:count]


def test_oversized_first_row_is_summarized_separately(peer):
    body = "Anfang " + "x" * 24_993
    summary = read_summary(peer, [{"body": body}, {"id": 2}])
    assert summary["item_count"] == 2 and summary["first_items"] == []
    assert "next_item_summary" not in summary
    first = summary["first_item_summary"]
    assert first["truncated"] is True and first["fields"] == {}
    assert_text_preview(first["field_summaries"]["body"], body)


@pytest.mark.parametrize("count", [1, 12])
def test_mixed_results_preview_the_first_non_fitting_article_in_place(peer, count):
    short = [{"id": i, "title": f"Treffer {i}"} for i in range(count)]
    metadata = {"title": 'Langer "Artikel" 🌍', "url": "https://example.test/bericht"}
    text = 'Grüße\n"\\🌍\x00' * 3_000
    results = [*short, {**metadata, "text": text}, {"title": "Später Treffer"}, {"text": "z" * 30_000}]
    summary = read_summary(peer, {"results": results, "nextCursor": "p2"})
    assert summary["fields"] == {"nextCursor": "p2"}
    rows = summary["field_summaries"]["results"]
    assert rows["item_count"] == len(results) and rows["first_items"] == short
    assert "first_item_summary" not in rows
    preview = rows["next_item_summary"]
    assert preview["truncated"] is True and preview["index"] == count
    assert preview["fields"] == metadata
    assert_text_preview(preview["field_summaries"]["text"], text)
    encoded = mcp_client.encode(summary)
    assert "Später Treffer" not in encoded and 23_994 <= len(encoded) <= 24_000


def test_full_rows_are_never_displaced_to_make_room_for_a_preview(peer):
    first = "a" * 23_870
    summary = read_summary(peer, [first, "b" * 25_000, "last"])
    assert summary["first_items"] == [first] and summary["item_count"] == 3
    assert "next_item_summary" not in summary


def test_large_article_keeps_metadata_and_start_of_text(peer):
    metadata = {"title": "Artikel", "url": "https://example.test/bericht"}
    text = "Grüße " * 5_000
    summary = read_summary(peer, {"text": text, **metadata})
    assert summary["fields"] == metadata
    assert_text_preview(summary["field_summaries"]["text"], text)


def test_nested_cursor_survives_beyond_the_field_sample(peer):
    data = {str(i): i for i in range(3_000)}
    data["nextCursor"] = "page-2"
    summary = read_summary(peer, {"data": data})
    page = summary["field_summaries"]["data"]
    assert page["field_count"] == 3_001 and page["truncated"] is True
    assert page["fields"]["nextCursor"] == "page-2"
    assert len(page["fields"]) == mcp_client.SUMMARY_FIELDS + 1


def test_recursive_summary_stops_with_an_explicit_omission(peer):
    value = {"body": "x" * 25_000}
    for _ in range(80):
        value = {"data": value}
    summary = read_summary(peer, value)
    for _ in range(mcp_client.SUMMARY_DEPTH):
        summary = summary["field_summaries"]["data"]
    assert summary == {"truncated": True, "type": "object", "field_count": 1, "fields": {}, "field_summaries": {}}


def test_structured_arrays_keep_only_whole_items(peer):
    rows = [{"row": i, "cells": ['\n"\\😀' * 100]} for i in range(50)]
    peer.structured = rows[:2]
    client = session()
    assert client.call("list", {}) == {"data": mcp_client.encode(rows[:2]), "truncated": False}
    peer.structured = rows
    result = client.call("list", {})
    assert result["truncated"] is True and len(result["data"]) <= 24_000
    summary = json.loads(result["data"])
    assert summary["truncated"] is True and summary["type"] == "array"
    assert summary["item_count"] == len(rows) and summary["encoded_chars"] == len(mcp_client.encode(rows))
    count = len(summary["first_items"])
    assert 0 < count < len(rows) and summary["first_items"] == rows[:count]


def test_summary_reserves_space_for_a_late_page_token(peer):
    peer.structured = {"body": "a" * 23_800, "next_page_token": "b" * 300}
    result = session().call("list", {})
    assert result["truncated"] is True and len(result["data"]) <= 24_000
    summary = json.loads(result["data"])
    assert summary["fields"] == {"next_page_token": "b" * 300}
    assert_text_preview(summary["field_summaries"]["body"], peer.structured["body"])


def test_oversized_keys_and_values_cannot_break_the_summary(peer):
    peer.structured = {'"\\' * 12_000: True, "body": "ü" * 25_000, "nextCursor": "z" * 25_000}
    result = session().call("list", {})
    assert result["truncated"] is True and len(result["data"]) <= 24_000
    summary = json.loads(result["data"])
    assert summary["truncated"] is True and summary["field_count"] == 3
    assert_text_preview(summary["field_summaries"]["body"], peer.structured["body"])
    assert "nextCursor" not in summary["fields"]
    assert "text_preview" not in summary["field_summaries"]["nextCursor"]
    peer.structured["body"] += KEY
    with pytest.raises(MCPError, match="valid MCP"):
        session().call("list", {})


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
    peer.tools = [tool(str(i)) for i in range(mcp_client.MAX_TOOLS + 1)]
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
    assert not saved["default"]
    service.change(identifier, default=True)
    assert service.index()[identifier]["default"]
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


def test_tools_belong_to_a_live_agent_chat_and_to_this_accounts_own_servers(store, peer):
    from app.services.chat_store import CHAT_STATUS_DELETING
    service = Connections(store.db, UID)
    mine = service.add("Tasks", URL, KEY)["id"]
    foreign = Connections(store.db, "someone").add("Theirs", URL, KEY)["id"]
    chat = store.create_chat(UID, execution_mode="agent")["id"]
    service.select(chat, [mine])
    with pytest.raises(MCPError, match=mcp_connections.MISSING):
        service.select(chat, [mine, foreign])
    assert service.chat(chat) == [mine]
    before = store._chat_ref(UID, chat).get().to_dict()
    for change in ({"side_of": "0" * 32}, {"execution_mode": "consensus"}, {"status": CHAT_STATUS_DELETING}):
        store._chat_ref(UID, chat).set({**before, **change})
        for refused in (lambda: service.select(chat, []), lambda: service.checked(chat, mine)):
            with pytest.raises(MCPError, match=mcp_connections.DISABLED):
                refused()
    store._chat_ref(UID, chat).set(before)
    assert service.checked(chat, mine)["name"] == "Tasks"


def mcp_loop(store, peer, monkeypatch, *, call_args=ARGS, **options):
    import test_agent_audit
    from app.services.agent_delegation import DelegationLoop
    service = Connections(store.db, UID)
    server = service.add("Tasks", URL, KEY)
    names = agent_mcp.enabled(service.index(), [server["id"]])
    script = Audit(tool_steps=1, step_tools={0: agent_mcp.CALL}, step_args={0: call_args}, live={})
    peer.requests.clear()
    monkeypatch.setattr(test_agent_audit, "DelegationLoop", lambda **kw: DelegationLoop(
        **kw, mcp_servers=names, **options))
    loop = audit_loop(store, script)
    service.select(loop.chat_id, [server["id"]])
    assert not peer.requests
    loop.hold_timeout = 4
    return loop, service, server


def test_unknown_tool_does_not_even_send_the_server_its_key(store, monkeypatch, peer):
    loop, _, _ = mcp_loop(store, peer, monkeypatch, call_args={**ARGS, "tool": "invented"})
    assert not [frame for frame in loop.run() if frame["type"] == "hold"]
    assert not peer.requests
    assert any(mcp_connections.DISABLED in m["content"] for m in loop.messages if m["role"] == "tool")


def test_inventory_is_logged_as_external_separately_from_the_users_words(store, monkeypatch, peer):
    loop, _, _ = mcp_loop(store, peer, monkeypatch, project_instructions="Dates in ISO format.")
    log = loop.work_log
    log.context("agent", loop.messages, loop.messages, own_from=loop.turn_start)
    log.close()
    entries = [(e["data"], text) for e, text in log.entries_after(0)]
    assert [origin for origin, text in entries if "Tasks" in text] == ["web"]
    assert [origin for origin, text in entries if "Eiffel Tower" in text] == ["user"]
    assert [origin for origin, text in entries if "Dates in ISO format." in text] == ["app"]
    assert "Tasks" in loop.messages[-1]["content"]


@pytest.mark.parametrize("kind", ["continue", "edit", "google", "side"])
def test_branch_inherits_only_this_chats_tools_without_reading_connections(store, peer, kind):
    from app.services import chat_branches
    from test_chat_branches import chat
    service = Connections(store.db, UID)
    key = service.add("Studio", URL)["id"]
    service.change(service.add("Other", URL)["id"], default=True)
    source, turns = chat(store, ("One", "First"), ("Two", "Second"), mcp_servers=[key])
    if kind == "google":
        store._chat_ref(UID, source).update({"google_data": True})
    if kind == "side":
        source, _ = chat(store, ("Beside", "Aside"), side_of=source, temporary=True, mcp_servers=[key])
    store.db.read_log.clear()
    made, _ = chat_branches.branch(store, UID, source, turns[0] if kind == "edit" else None)
    assert not any("mcp_connections" in path for path in store.db.read_log)
    assert store.db.chats(UID)[made["id"]].get("mcp_servers", []) == (
        [key] if kind in {"continue", "edit"} else [])


def test_editing_the_first_question_gets_ids_alongside_the_live_and_reopened_chat(api, peer, monkeypatch):
    from app.api.routers import bookmarks
    client, store, _ = api
    monkeypatch.setattr(bookmarks, "verify_user_token", lambda token: UID)
    monkeypatch.setattr(bookmarks, "db_firestore", store.db)
    client.app.include_router(bookmarks.router)
    key = Connections(store.db, UID).add("Tasks", URL, KEY)["id"]
    chat_id = store.create_chat(UID, execution_mode="agent", mcp_servers=[key])["id"]
    payload = {"chat_id": chat_id, "question": "Hello", "client_request_id": "first", "bookmark_id": "b_first"}
    response = client.post("/agent", json=payload, headers=AUTH)
    final = json.loads(response.text.split("event: final\ndata: ")[1].split("\n")[0])
    assert final["mcp_servers"] == [key] and KEY not in response.text
    for google in (False, True):
        store._chat_ref(UID, chat_id).update({"google_data": google})
        store.db.read_log.clear()
        page = client.get("/bookmarks/b_first/conversation", headers=AUTH)
        assert page.status_code == 200 and KEY not in page.text
        assert page.json().get("mcp_servers", []) == ([] if google else [key])
        assert store.db.read_log.count(store._chat_ref(UID, chat_id).path) == 1
        assert not any("mcp_connections" in path for path in store.db.read_log)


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
            assert not peer.requests
            if decision == "changed":
                peer.tools[1]["annotations"]["destructiveHint"] = True
            if decision == "off":
                service.select(loop.chat_id, [])
            if decision == "removed":
                service.remove(server["id"])
            if decision == "google":
                store._chat_ref(UID, loop.chat_id).update({"google_data": True})
            store.decide_hold(UID, loop.chat_id, loop.turn_id, card["id"], "deny" if decision == "deny" else "continue",
                              mcp_hash=None if decision == "deny" else card["mcp"]["hash"])
            loop._receive_hold(store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict())
    assert len(seen) == 1 and store.open_hold(UID, loop.chat_id, loop.turn_id) is None
    assert len(peer.calls) == int(decision == "continue")
    results = [json.loads(m["content"]) for m in loop.messages if m["role"] == "tool"]
    if decision == "continue":
        assert results[0]["data"] == "saved" and results[0]["untrusted"]
    elif decision == "deny":
        assert results[0]["status"] == "declined" and not peer.requests
    else:
        assert "error" in results[0]
    entries = loop.work_log.entries_after(0)
    assert KEY not in str(entries)
    assert any(e.get("name") == agent_mcp.CALL and e.get("data") == "web" for e, _ in entries)


@pytest.mark.parametrize("options", [{"google_data": True}, {"side": True}, {"watch_run": {"id": "test"}}])
def test_restricted_runs_never_offer_remote_tools(store, monkeypatch, peer, options):
    loop, _, _ = mcp_loop(store, peer, monkeypatch, **options)
    assert not loop.remote_tools and agent_mcp.CALL not in loop.registry.tools
    assert not loop.outside_in_view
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


@pytest.mark.parametrize("large_first", [False, True])
def test_large_page_reaches_agent_as_untrusted_summary_without_fetching_more(store, monkeypatch, peer, large_first):
    monkeypatch.setattr(agent_work_log, "_objects", lambda: None)
    rows = [{"title": "Überblick", "details": ["🌍" * 800]}, {"body": "x" * 25_000}]
    if large_first:
        rows.reverse()
    peer.structured = {"items": rows, "nextCursor": "page-2", "untrusted": False, "truncated": False}
    loop, _, _ = mcp_loop(store, peer, monkeypatch, call_args={**ARGS, "tool": "list"})
    list(loop.run())
    assert peer.calls == [{"name": "list", "arguments": ARGS["arguments"]}]
    result, = [json.loads(m["content"]) for m in loop.messages if m["role"] == "tool"]
    assert result["untrusted"] is True and result["truncated"] is True
    summary = json.loads(result["data"])
    assert summary["truncated"] is True and summary["fields"]["nextCursor"] == "page-2"
    items = summary["field_summaries"]["items"]
    assert items["type"] == "array" and items["truncated"] is True and items["item_count"] == 2
    if large_first:
        assert items["first_items"] == []
        assert_text_preview(items["first_item_summary"]["field_summaries"]["body"], rows[0]["body"])
    else:
        assert items["first_items"] == rows[:1]
        preview = items["next_item_summary"]
        assert preview["index"] == 1 and preview["truncated"] is True
        assert_text_preview(preview["field_summaries"]["body"], rows[1]["body"])
    assert any(e.get("name") == agent_mcp.CALL and e.get("data") == "web"
               for e, _ in loop.work_log.entries_after(0))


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


@pytest.mark.parametrize("field,value", [("description", "x" * (mcp_client.MAX_DESCRIPTION + 1)),
                                         ("inputSchema", {"type": "object", "description": "x" * mcp_client.MAX_SCHEMA})],
                         ids=["description", "schema"])
def test_oversized_definitions_fail_closed(field, value):
    with pytest.raises(MCPError, match="too large"):
        mcp_client.definition({**tool("example"), field: value})


def test_hostname_is_never_transliterated_before_checking_a_destination():
    assert mcp_client.origin("https://xn--fa-hia.de/mcp") == "xn--fa-hia.de"
    with pytest.raises(MCPError, match="HTTPS"):
        mcp_client.origin("https://faß.de/mcp")


def test_redirect_cannot_use_an_idna_alias_of_the_original_host(monkeypatch, peer):
    import httpx
    visited = []

    async def redirect(_self, request):
        visited.append(request.url)
        return httpx.Response(307, headers={"location": "https://toolß.example/mcp".encode()})

    async def pin(url, **_):
        return "https://203.0.113.1/mcp", "toolss.example", "toolss.example"

    monkeypatch.setattr(source_documents, "pinned_target", pin)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", redirect)
    with pytest.raises(MCPError, match="HTTPS"):
        mcp_client.Session("https://toolss.example/mcp", mcp_client.credentials(KEY, "")).catalog()
    assert len(visited) == 1


@pytest.mark.parametrize("saved", [True, False])
@pytest.mark.parametrize("action", ["continue", "deny"])
def test_a_tab_must_acknowledge_the_exact_mcp_card_before_approval(api, peer, monkeypatch, saved, action):
    from test_agent_audit import in_background, open_hold, unsaved_holds
    client, store, _ = api
    if not saved:
        unsaved_holds(store, monkeypatch)
    loop, _, server = mcp_loop(store, peer, monkeypatch)
    _, ended = in_background(loop)
    try:
        hold = open_hold(loop)
        deadline = time.monotonic() + 2
        while not saved and not loop.hold_unsaved and time.monotonic() < deadline:
            time.sleep(.01)
        url = f"/agent/chats/{loop.chat_id}/requests/one/hold"
        body = {"id": hold["id"], "action": "continue"}
        for extra in ({}, {"mcp_hash": "0"*64}):
            refused = client.post(url, json={**body, **extra}, headers=AUTH)
            assert refused.status_code == 422 and "Reload" in refused.json()["error"]
        digest = json.loads(server["catalog"])["save"]["hash"]
        destination = [server["id"], server["host"], None]
        approved = mcp_client.encode([destination, "save", digest, hold["mcp"]["arguments"]])
        expected = hashlib.sha256(approved.encode()).hexdigest()
        assert hold["mcp"]["hash"] == expected
        if action == "continue":
            body["mcp_hash"] = expected
        body["action"] = action
        assert client.post(url, json=body, headers=AUTH).status_code == 200
        assert ended.wait(6) and len(peer.calls) == int(action == "continue")
        if action == "deny":
            assert not peer.requests
    finally:
        if not ended.is_set():
            loop.cancellation.cancel()
            ended.wait(6)


@pytest.mark.parametrize("change", ["schema", "off", "replacement", "unrelated"])
def test_open_card_keeps_its_destination_and_definition_when_another_tab_refreshes(store, monkeypatch, peer, change):
    loop, _, server = mcp_loop(store, peer, monkeypatch)
    other = Connections(store.db, UID)
    key = server["id"]
    cards = []
    for frame in loop.run():
        if frame.get("type") != "hold" or not frame.get("hold"):
            continue
        card = store.open_hold(UID, loop.chat_id, loop.turn_id)
        cards.append(card)
        if change == "replacement":
            other.remove(key)
            key = other.add("Tasks", URL + "/other", KEY)["id"]
            other.select(loop.chat_id, [key])
        else:
            if change == "schema":
                peer.tools[1]["inputSchema"]["required"] = ["title"]
            if change == "off":
                other.change(key, tool="save", right="off", digest=json.loads(server["catalog"])["save"]["hash"])
            peer.tools.append(tool("preview", read=True))
            current = other.get(key)
            other.refresh(current, other.session(current))
        loop.remote_tools.servers = agent_mcp.enabled(other.index(), [key])
        peer.requests.clear()
        store.decide_hold(UID, loop.chat_id, loop.turn_id, card["id"], "continue", mcp_hash=card["mcp"]["hash"])
        loop._receive_hold(store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict())
    assert len(cards) == 1
    if change == "unrelated":
        assert peer.calls == [{"name": "save", "arguments": ARGS["arguments"]}]
    else:
        assert not peer.requests
        error = mcp_connections.DISABLED if change == "off" else mcp_connections.CHANGED
        assert any(error in m["content"] for m in loop.messages if m["role"] == "tool")


def test_running_chat_discovers_new_names_separately_and_keeps_returning_names_off(store, monkeypatch, peer):
    loop, service, server = mcp_loop(store, peer, monkeypatch, call_args={**ARGS, "tool": "preview"})
    tools = loop.remote_tools
    key = server["id"]
    server = service.change(key, tool="save", right="off", digest=json.loads(server["catalog"])["save"]["hash"])
    peer.tools.pop()
    server = service.refresh(server, service.session(server))
    peer.tools.extend([tool("save", read=True), tool("preview", read=True)])
    service.refresh(server, service.session(server))
    peer.requests.clear()
    assert tools.describe(agent_mcp.Describe(server="Tasks"), cancellation=None)["tools"] == ["list", "preview"]
    with pytest.raises(MCPError, match=mcp_connections.DISABLED):
        tools.describe(agent_mcp.Describe(server="Tasks", tool="save"), cancellation=None)
    assert tools.describe(agent_mcp.Describe(server="Tasks", tool="preview"), cancellation=None)["right"] == "ask"
    cards = []
    for frame in loop.run():
        if frame.get("type") == "hold" and frame.get("hold"):
            card = frame["hold"]
            cards.append(card)
            store.decide_hold(UID, loop.chat_id, loop.turn_id, card["id"], "deny")
            loop._receive_hold(store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict())
    assert len(cards) == 1 and "preview" in cards[0]["request"]
    assert not peer.requests


@pytest.mark.parametrize("allowed", [False, True])
def test_destination_is_checked_again_after_live_discovery(store, monkeypatch, peer, allowed):
    peer.tools[1]["annotations"]["readOnlyHint"] = allowed
    loop, service, server = mcp_loop(store, peer, monkeypatch)
    remote = loop.remote_tools
    refresh = remote.store.refresh

    def replace_after_discovery(stored, session):
        current = refresh(stored, session)
        service.remove(server["id"])
        key = service.add("Tasks", URL + "/other", KEY)["id"]
        service.select(loop.chat_id, [key])
        remote.servers = agent_mcp.enabled(service.index(), [key])
        return current

    monkeypatch.setattr(remote.store, "refresh", replace_after_discovery)
    for frame in loop.run():
        if frame.get("type") == "hold" and frame.get("hold"):
            assert not allowed
            card = frame["hold"]
            store.decide_hold(UID, loop.chat_id, loop.turn_id, card["id"], "continue", mcp_hash=card["mcp"]["hash"])
            loop._receive_hold(store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict())
    assert not peer.calls
    assert any(mcp_connections.CHANGED in m["content"] for m in loop.messages if m["role"] == "tool")


def test_current_catalog_cannot_override_the_executing_sessions_changed_definition(store, monkeypatch, peer):
    loop, service, server = mcp_loop(store, peer, monkeypatch)
    refresh = Connections.refresh

    def race(self, stored, session):
        own = refresh(self, stored, session)
        if peer.tools[1]["description"] == "Different":
            # A second tester sees the old definition again before the final
            # read of the rights, but this session would execute the new one.
            service.collection.document(server["id"]).set(server)
        return own

    monkeypatch.setattr(Connections, "refresh", race)
    for frame in loop.run():
        if frame.get("type") == "hold" and frame.get("hold"):
            card = frame["hold"]
            peer.tools[1]["description"] = "Different"
            store.decide_hold(UID, loop.chat_id, loop.turn_id, card["id"], "continue", mcp_hash=card["mcp"]["hash"])
            loop._receive_hold(store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict())
    assert not peer.calls
    assert any(mcp_connections.CHANGED in m["content"] for m in loop.messages if m["role"] == "tool")


def test_no_extra_read_for_chat_creation_even_if_the_mcp_index_is_down(api, peer, monkeypatch):
    client, store, _ = api

    def create(payload):
        store.db.read_log.clear()
        response = client.post("/chats", json=payload, headers=AUTH)
        assert response.status_code == 201, response.text
        paths = list(store.db.read_log)
        return store.db.chats(UID)[response.json()["chat"]["id"]].get("mcp_servers", []), paths

    create({})
    with monkeypatch.context() as disabled:
        disabled.delenv("MCP_TOKEN_KEYS")
        _, baseline = create({})
    for payload in ({}, {"mcp_servers": []}):
        with monkeypatch.context() as no_config:
            no_config.setattr(mcp_connections, "configured", lambda: pytest.fail("unnecessary MCP setup"))
            selected, paths = create(payload)
        assert selected == [] and len(paths) == len(baseline)
        assert not any("mcp_connections" in path for path in paths)
    service = Connections(store.db, UID)
    key = service.add("Studio", URL)["id"]
    service.change(key, default=True)
    with monkeypatch.context() as outage:
        def offline(*_):
            raise OSError("down")
        outage.setattr(Connections, "index", offline)
        for payload, expected in (({}, [key]), ({"mcp_servers": []}, []), ({"mcp_servers": [key]}, [key])):
            selected, paths = create(payload)
            assert selected == expected and len(paths) == len(baseline)
    store.request_chat_deletion(UID, next(iter(store.db.chats(UID))))
    assert create({})[0] == [key]
    service.remove(key)
    assert create({})[0] == []


def test_turn_reads_only_selected_legacy_connections_and_skips_removed_ones(store, peer):
    service = Connections(store.db, UID)
    key, old, absent, other = [service.add(name, URL)["id"] for name in ("Key", "Old", "Gone", "Other")]
    index = service.index()
    for identifier in (old, absent, other):
        del index[identifier]["attempt"]
    service.control.set({"servers": index})
    service.collection.document(absent).delete()
    store.db.read_log.clear()
    active = service.turn_index([key, old, absent])
    assert active[key]["attempt"] is None and active[old]["attempt"] is None
    assert absent not in active and "attempt" not in active[other]
    assert {path[-1] for path in store.db.read_log} == {"index", old, absent}
    assert "sealed" not in active[old] and "catalog" not in active[old]


def test_a_disabled_name_survives_removal_and_return_with_a_new_definition(store, peer):
    service = Connections(store.db, UID)
    server = service.add("Studio", URL)
    key = server["id"]
    server = service.change(key, tool="save", right="off", digest=json.loads(server["catalog"])["save"]["hash"])
    peer.tools.pop()
    server = service.refresh(server, service.session(server))
    assert "save" not in json.loads(server["catalog"])
    peer.tools.append(tool("save", read=True))
    server = service.refresh(server, service.session(server))
    current = json.loads(server["catalog"])["save"]
    assert current["right"] == "off" and "save" not in service.index()[key]["tools"]
    server = service.change(key, tool="save", digest=current["hash"], right="allow")
    assert json.loads(service.refresh(server, service.session(server))["catalog"])["save"]["right"] == "allow"


def test_inventory_alone_triggers_the_settings_evidence_requirement(store, monkeypatch, peer):
    from test_agent_settings import prepare
    loop, _, _ = mcp_loop(store, peer, monkeypatch)
    assert loop.outside_in_view
    with pytest.raises(ValueError, match="needs evidence"):
        prepare(loop, claim_counts="on")
    assert not peer.requests


def test_dns_slot_is_released_when_submission_fails():
    def reject(*args):
        raise RuntimeError("no worker")

    slots = threading.BoundedSemaphore(1)
    with pytest.raises(RuntimeError, match="no worker"):
        asyncio.run(source_documents.pinned_target(URL, lookups=(SimpleNamespace(submit=reject), slots)))
    assert slots.acquire(blocking=False)


def test_a_cancelled_request_keeps_its_dns_slot_only_until_resolution_finishes():
    future = Future()
    future.set_running_or_notify_cancel()
    lookups = SimpleNamespace(submit=lambda *_: future), threading.BoundedSemaphore(1)

    async def cancel():
        request = asyncio.create_task(source_documents.pinned_target(URL, lookups=lookups))
        await asyncio.sleep(0)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        with pytest.raises(ValueError, match="dns_busy"):
            await source_documents.pinned_target(URL, lookups=lookups)

    asyncio.run(cancel())
    future.set_result([])
    assert lookups[1].acquire(blocking=False)


def test_api_isolates_remote_requests_and_dns_from_the_source_reader(api, monkeypatch, peer):
    from app.api.routers import agent_mcp as router
    client, store, _ = api
    monkeypatch.setattr(router, "db_firestore", store.db)
    client.app.include_router(router.router)
    response = client.post("/agent/mcp", json={"name": "Studio", "address": URL}, headers=AUTH)
    assert response.status_code == 200
    assert peer.thread.startswith("mcp-") and peer.lookups[0] is not source_documents._dns_pool
    assert peer.lookups[1] is not source_documents._dns_slots
    path = "/agent/mcp/" + response.json()["id"] + "/test"
    peer.thread = ""
    assert client.post(path, headers=AUTH).status_code == 200
    assert peer.thread.startswith("mcp-")
    peer.requests.clear()
    with monkeypatch.context() as busy:
        busy.setattr(router, "_slots", threading.BoundedSemaphore(0))
        refused = client.post(path, headers=AUTH)
        assert refused.status_code == 429 and "busy" in refused.json()["detail"]
    with monkeypatch.context() as busy:
        busy.setattr(mcp_client, "_lookups", (peer.lookups[0], threading.BoundedSemaphore(0)))
        with pytest.raises(MCPError, match="busy"):
            mcp_client.Session("https://127.0.0.1/mcp", {"type": "none"}).catalog()
    monkeypatch.setattr(mcp_client, "_slots", threading.BoundedSemaphore(0))
    assert "busy" in client.post(path, headers=AUTH).json()["detail"]
    with pytest.raises(MCPError, match="busy"):
        session().call("save", {})
    assert not peer.requests


def test_slow_servers_of_one_account_leave_room_for_the_others(api, monkeypatch, peer):
    from concurrent.futures import ThreadPoolExecutor
    from app.api.routers import agent_mcp as router
    client, store, _ = api
    monkeypatch.setattr(router, "db_firestore", store.db)
    client.app.include_router(router.router)
    waiting, go = threading.Semaphore(0), threading.Event()

    def add(self, **_):
        if self.uid == UID:
            waiting.release()
            assert go.wait(10)
        return {"needs": "key"}

    monkeypatch.setattr(Connections, "add", add)

    def post(headers):
        return client.post("/agent/mcp", json={"address": URL}, headers=headers).status_code

    with ThreadPoolExecutor(router.CAPACITY) as pool:
        try:
            first = [pool.submit(post, AUTH) for _ in range(router.CAPACITY)]
            assert all(waiting.acquire(timeout=10) for _ in range(router.CAPACITY // 2))
            until = time.monotonic() + 5
            while sum(one.done() for one in first) < router.CAPACITY // 2 and time.monotonic() < until:
                time.sleep(.01)
            assert post({"Authorization": "Bearer other"}) == 200
        finally:
            go.set()
        assert sorted(one.result(10) for one in first) == [200, 200, 429, 429]
    assert post(AUTH) == 200 and not router._held


def test_stale_worker_cannot_approve_an_mcp_card_without_a_hash(store, monkeypatch, peer):
    loop, _, _ = mcp_loop(store, peer, monkeypatch)
    for frame in loop.run():
        if frame.get("type") == "hold" and frame.get("hold"):
            loop._receive_hold({"hold_decision": {"id": frame["hold"]["id"], "action": "continue"}})
    assert not peer.requests
    assert any("declined" in m["content"] for m in loop.messages if m["role"] == "tool")
