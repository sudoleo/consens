"""The shapes the program on the user's computer has to answer in.

`connect/` is JavaScript and the page reads its answers like the server's own
(docs/connect.md). `tests/fixtures/connect_shapes.json` holds those shapes as
this code makes them; tests/connect/shapes.test.mjs holds the program to it.
After a wanted change: CONNECT_SHAPES_WRITE=1 pytest tests/test_connect_shapes.py,
then bring connect/frames.mjs along.
"""
import json
import os
import re
from pathlib import Path

from app.api.routers import bookmarks
from app.services import connect_hub, connect_paths
from app.services.agent_live import AgentLiveBuffers
from app.services.chat_store import _idempotent_turn_id, chat_metadata, turn_detail
from app.services.llm.agent_client import AgentCompletion

FIXTURE = Path(__file__).parent / "fixtures" / "connect_shapes.json"
CHAT, REQUEST, AT = "ab" * 16, "req-1", "2026-12-22T10:00:00+00:00"


def shapes():
    completion = AgentCompletion()
    completion.step_id = "completion:0"
    settings = {"model_id": "m", "model": "m", "label": "Model", "reasoning_effort": "low", "file_ids": [],
                "selection": {"model_id": "m", "reasoning_effort": "low"}}
    activity = [completion.event("status", "completion:0/started", status="working", settings=settings,
                                 clear_response=False),
                completion.event("status", "completion:0/responding", status="responding")]
    turn_id = _idempotent_turn_id(CHAT, REQUEST)
    document = {
        "schema_version": 1, "position": 1, "status": "completed", "question": "Hello?", "mode": "Agent",
        "execution_mode": "agent", "deep_search": False, "selected_models": ["m"], "consensus_model": "m",
        "created_at": AT, "updated_at": AT, "completed_at": AT, "client_request_id": REQUEST,
        "attachments": [{"id": "cd" * 16, "name": "a.txt", "mime": "text/plain", "size": 3}],
        "assistant_response": "Hi", "agent_settings": settings, "agent_activity": completion.activity,
        "agent_usage": {"input_tokens": 1, "output_tokens": 1}, "agent_finish_reason": "stop",
        "agent_reasoning_truncated": False,
        "agent_failure": {"code": "cancelled", "error": "This response was stopped."},
    }
    buffers = AgentLiveBuffers(max_events=2)
    run = buffers.open("u", CHAT, REQUEST)
    for kind, data in [("accepted", {"chat_id": CHAT, "turn_id": turn_id}), ("delta", {"type": "delta", "text": "a"}),
                       ("delta", {"type": "delta", "text": "b"}), ("delta", {"type": "delta", "text": "c"})]:
        buffers.record(run, kind, data)
    return json.loads(json.dumps({
        "chat_id": CHAT, "request_id": REQUEST, "turn_id": turn_id,
        "turn": turn_detail(turn_id, document, {}),
        "chat": chat_metadata(CHAT, {"title": "Hello", "status": "active", "created_at": AT, "updated_at": AT,
                                     "turn_count": 0, "latest_question": "", "execution_mode": "agent"}),
        "bookmark": bookmarks._bookmark_meta("b", {
            "query": "Hello?", "title": "Hello", "mode": "Agent", "consensus_model": "m", "timestamp": AT,
            "responses": {"consensus": "Hi"}, "sources": [], "attachments": []}),
        "activity": activity,
        "live": {"behind": buffers.read("u", CHAT, REQUEST, 0), "level": buffers.read("u", CHAT, REQUEST, 3),
                 "unknown": buffers.read("u", CHAT, "other", 7)},
    }))


def test_the_fixture_still_shows_what_the_server_sends():
    current = shapes()
    if os.environ.get("CONNECT_SHAPES_WRITE"):
        FIXTURE.write_text(json.dumps(current, indent=1, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == current


def test_the_program_knows_every_route_the_server_lets_through_and_no_other():
    source = (Path(__file__).parents[1] / "connect" / "api.mjs").read_text(encoding="utf-8")
    known = [(method, re.compile(path.replace("${chat}", "[0-9a-f]{32}").replace("${part}", "[^/]{1,200}")
                                 .replace("?<", "?P<").replace("\\\\", "\\")))
             for method, path in re.findall(r"""\["([A-Z]+)", ["`]([^"`]+)["`], this\.""", source)]
    parts = {"request": "r-1", "note": "c" * 32, "folder": "0123456789ab", "tool": "0123456789ab", "index": "7", "project": "0123456789abcdef"}
    paths = [(route.method, "/" + re.sub(r"\{(\w+)\}", lambda match: parts.get(match[1], "ab" * 16), route.pattern))
             for route in connect_paths.ROUTES]
    for method, path in paths:
        assert any(verb == method and known_path.fullmatch(path) for verb, known_path in known), (method, path)
    for verb, known_path in known:
        assert any(verb == method and known_path.fullmatch(path) for method, path in paths), (verb, known_path.pattern)


def test_contract_program_and_server_know_the_same_failures():
    """What an answer can end with. A refusal of a request (409 folder_needed, chat_unsigned and the like) passes
    through as its body, unread, so the server lists none of those."""
    root = Path(__file__).parents[1]
    contract = (root / "docs" / "connect.md").read_text(encoding="utf-8")
    listed, helpers = re.search(
        r"Fehler als `\{error, code\}`, Codes: `([a-z_|\s]+)`, bei einem Helfer von consens auch\s+`([a-z_|\s]+)`", contract
    ).groups()
    program = re.search(r"FAILURES = \{(.+?)\n\};", (root / "connect" / "frames.mjs").read_text(encoding="utf-8"), re.S)[1]
    codes = {code.strip() for code in listed.split("|")}
    # A helper at consens is no line to a computer, so its own two ends never pass the server's list.
    own = {code.strip() for code in helpers.split("|")}
    assert codes | own == set(re.findall(r"^  (\w+):", program, re.M))
    # Only a review, a halt and what was ordered for later end with these, and never the line itself.
    later = {"account_changed", "task_changed", "model_changed", "models_unavailable", "clock_changed", "source_unreadable", "source_overtaken", "too_late", "checkout_changed"}
    assert codes == connect_hub.ERROR_CODES | {"review_unreadable", "hold_timeout"} | later
