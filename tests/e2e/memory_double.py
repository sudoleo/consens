"""An in-memory double of the memory API for writer-free browser tests.

It answers like users.py, memory_connections.py and the import endpoints
(the contract the Settings › Memory panel is built against): one revision
for the profile document, one for the list, a 30-day change log with
``undoable``, connections with a token shown once. Routed per page with
``MemoryDouble(...).route(page)``. The server rules themselves (secrets,
migration, undo checks) are tested in tests/test_agent_memory.py and
friends; this only keeps the browser honest about the shapes.
"""
from __future__ import annotations

import json
import secrets
from datetime import datetime, timedelta, timezone

GROUPS = ["role", "focus", "style", "constraints"]
IMPORTED_FROM = ("chat_assistant", "claude_code", "codex", "notes")
LIMITS = {"items": 100, "item_chars": 300, "field_chars": 250, "notes_chars": 12000,
          "profile_chars": 13200, "import_chars": 24000}


def _now():
    return datetime.now(timezone.utc)


def _iso(value):
    return value.isoformat() if isinstance(value, datetime) else value


def _reply(route, payload, status=200, headers=None):
    route.fulfill(status=status, content_type="application/json", body=json.dumps(payload),
                  headers=headers or {})


def _refuse(route, status, code, message, **fields):
    _reply(route, {"error": message, "code": code, "error_code": code, **fields}, status)


class MemoryDouble:
    def __init__(self, items=None, *, enabled=True, auto=False, fields=None, notes="", connections=None,
                 changes=None, import_proposals=None, import_delay_ms=0):
        self.profile = {"schema_version": 2, "enabled": enabled, "auto_memory": auto,
                        "role": "", "focus": "", "style": "", "constraints": "", "notes": notes,
                        **(fields or {})}
        self.revision = 3
        self.items = [dict(item) for item in (items or [])]
        self.items_revision = 5
        self.changes = list(changes or [])
        self.connections = [dict(connection) for connection in (connections or [])]
        self.last_review = None
        self.import_proposals = import_proposals
        self.import_delay_ms = import_delay_ms
        self.calls = []
        self.fail_next = {}

    # -- answers ---------------------------------------------------------------
    def listing(self):
        return {"items": [dict(item) for item in self.items], "items_revision": self.items_revision,
                "last_review": self.last_review, "groups": GROUPS}

    def full(self):
        return {"status": "success", "memory": dict(self.profile), "revision": self.revision,
                "groups": GROUPS, **self.listing(), "limits": dict(LIMITS)}

    def _log(self, source, ops, **extra):
        change = {"id": secrets.token_hex(8), "at": _now().isoformat(), "source": source, "undone": False,
                  "undoable": source != "migration", "ops": ops, **extra}
        self.changes.insert(0, change)
        return change

    # -- routes ----------------------------------------------------------------
    def route(self, page):
        page.route("**/api/my/memory", self._memory)
        page.route("**/api/my/memory/items", self._items)
        page.route("**/api/my/memory/changes", self._changes)
        page.route("**/api/my/memory/changes/*/undo", self._undo)
        page.route("**/api/my/memory/import/preview", self._import_preview)
        page.route("**/api/my/memory/import", self._import)
        page.route("**/api/my/memory/connections", self._connections)
        page.route("**/api/my/memory/connections/*", self._connection)
        return self

    def _failed(self, route, name):
        failure = self.fail_next.pop(name, None)
        if failure:
            _refuse(route, *failure)
            return True
        return False

    def _memory(self, route):
        request = route.request
        self.calls.append((request.method, "/api/my/memory", request.post_data_json if request.method != "GET" else None))
        if self._failed(route, "memory_" + request.method.lower()):
            return
        if request.method == "PUT":
            body = request.post_data_json
            if body.get("expected_revision") != self.revision:
                return _refuse(route, 409, "revision_conflict",
                               "Memory changed in another tab or through Remember/Correct memory. "
                               "Your draft was not saved.", revision=self.revision)
            for key in ("enabled", "auto_memory", "role", "focus", "style", "constraints"):
                if key in body and body[key] is not None:
                    self.profile[key] = body[key]
            if body.get("notes") is not None:
                self.profile["notes"] = body["notes"]
            self.revision += 1
            payload = self.full()
            for key in ("items", "items_revision", "last_review"):
                payload.pop(key, None)
            return _reply(route, payload)
        _reply(route, self.full())

    def _items(self, route):
        request = route.request
        body = request.post_data_json if request.method == "POST" else None
        self.calls.append((request.method, "/api/my/memory/items", body))
        if self._failed(route, "items_" + request.method.lower()):
            return
        if request.method == "DELETE":
            self.items = []
            self.changes = []
            self.items_revision += 1
            return _reply(route, {"status": "success", "result": "cleared", **self.listing()})
        if body.get("expected_revision") != self.items_revision:
            return _refuse(route, 409, "revision_conflict", "Memory changed in the meantime.",
                           revision=self.items_revision)
        ops, imported = [], False
        for change in body["changes"]:
            if change.get("group") is not None and change["group"] not in GROUPS:
                return _refuse(route, 422, "invalid_group", "Unknown group. Use role, focus, style or constraints.")
            if change["op"] == "add":
                if len(self.items) >= LIMITS["items"]:
                    return _refuse(route, 409, "memory_full", "Memory is full (100 memories). Delete a memory first.")
                imported = imported or change.get("origin") == "import"
                stamp = _now().isoformat()
                item = {"id": "m" + secrets.token_hex(3), "text": change["text"].strip(),
                        "origin": "import" if change.get("origin") == "import" else "user",
                        "group": change.get("group"), "created_at": stamp, "updated_at": stamp}
                self.items.append(item)
                ops.append({"op": "add", "item_id": item["id"], "before": None,
                            "after": {"text": item["text"], "group": item["group"]}})
            elif change["op"] == "update":
                item = next(item for item in self.items if item["id"] == change["id"])
                before = {"text": item["text"], "group": item["group"]}
                if change.get("text"):
                    item["text"] = change["text"].strip()
                    item["origin"] = "user"
                    item["updated_at"] = _now().isoformat()
                if "group" in change:
                    item["group"] = change["group"]
                ops.append({"op": "update", "item_id": item["id"], "before": before,
                            "after": {"text": item["text"], "group": item["group"]}})
            elif change["op"] == "delete":
                item = next(item for item in self.items if item["id"] == change["id"])
                self.items.remove(item)
                ops.append({"op": "delete", "item_id": item["id"],
                            "before": {"text": item["text"], "group": item["group"]}, "after": None})
        self.items_revision += 1
        change = self._log("import" if imported else "user", ops)
        _reply(route, {"status": "success", "result": "applied", "change_id": change["id"], **self.listing()})

    def _changes(self, route):
        self.calls.append(("GET", "/api/my/memory/changes", None))
        if self._failed(route, "changes_get"):
            return
        _reply(route, {"changes": self.changes})

    def _undo(self, route):
        change_id = route.request.url.rsplit("/", 2)[-2]
        self.calls.append(("POST", f"/api/my/memory/changes/{change_id}/undo", None))
        change = next((change for change in self.changes if change["id"] == change_id), None)
        if change is None:
            return _refuse(route, 404, "not_found", "This memory change is no longer available.")
        if not change["undoable"]:
            return _refuse(route, 409, "undo_conflict", "This memory was changed again afterwards, so it can no "
                           "longer be undone here. Edit it in Settings instead.")
        for op in reversed(change["ops"]):
            current = next((item for item in self.items if item["id"] == op["item_id"]), None)
            if op["op"] == "add" and current:
                self.items.remove(current)
            elif op["op"] == "update" and current:
                current.update(text=op["before"]["text"], group=op["before"]["group"])
            elif op["op"] == "delete" and current is None:
                stamp = _now().isoformat()
                self.items.append({"id": op["item_id"], "text": op["before"]["text"], "origin": "user",
                                   "group": op["before"]["group"], "created_at": stamp, "updated_at": stamp})
        if change.get("note_cleared"):
            self.profile["notes"] = change.get("_note", "")
            self.revision += 1
        change["undone"], change["undoable"] = True, False
        self.items_revision += 1
        _reply(route, {"status": "success", "result": "undone", **self.listing()})

    def _import_preview(self, route):
        body = route.request.post_data_json
        self.calls.append(("POST", "/api/my/memory/import/preview", body))
        if self._failed(route, "import_preview"):
            return
        if self.import_delay_ms:
            import time
            time.sleep(self.import_delay_ms / 1000)
        if body.get("imported_from") not in (None, *IMPORTED_FROM) or (
                body.get("source") == "note" and body.get("imported_from") is not None):
            return _refuse(route, 422, "invalid_request", "Send either the text to import or source \"note\".")
        text = self.profile["notes"] if body.get("source") == "note" else body.get("text", "")
        if body.get("source") == "note" and not text.strip():
            return _refuse(route, 422, "no_note", "There is no note to turn into memories.")
        if not text.strip():
            return _refuse(route, 422, "invalid_request", "Paste some text first.")
        if len(text) > LIMITS["import_chars"]:
            return _refuse(route, 422, "text_too_long", "That’s more than consens.io can read at once.")
        proposals = self.import_proposals
        if proposals is None:
            proposals = [{"text": line.strip(" -•*"), "group": None}
                         for line in text.splitlines() if line.strip(" -•*")]
        room = LIMITS["items"] - len(self.items)
        _reply(route, {"status": "success", "proposals": proposals, "skipped": {"duplicates": 1, "secrets": 1},
                       "truncated": False, "room": room, "items_revision": self.items_revision,
                       "memory_revision": self.revision})

    def _import(self, route):
        body = route.request.post_data_json
        self.calls.append(("POST", "/api/my/memory/import", body))
        if self._failed(route, "import"):
            return
        stale = body.get("expected_revision") != self.items_revision or (
            body.get("clear_note") and body.get("expected_memory_revision") != self.revision)
        if stale:
            return _refuse(route, 409, "revision_conflict", "Memory changed in the meantime.",
                           items_revision=self.items_revision, memory_revision=self.revision)
        if len(self.items) + len(body["items"]) > LIMITS["items"]:
            return _refuse(route, 409, "memory_full", "Memory is full (100 memories). Delete a memory first.")
        source = body.get("imported_from")
        if source not in (None, *IMPORTED_FROM):
            return _refuse(route, 422, "invalid_request", "Unknown source.")
        ops = []
        for proposal in body["items"]:
            stamp = _now().isoformat()
            item = {"id": "m" + secrets.token_hex(3), "text": proposal["text"], "origin": "import",
                    "group": proposal.get("group"), "created_at": stamp, "updated_at": stamp,
                    **({"imported_from": source} if source else {})}
            self.items.append(item)
            ops.append({"op": "add", "item_id": item["id"], "before": None,
                        "after": {"text": item["text"], "group": item["group"]}})
        extra = {"imported_from": source} if source else {}
        if body.get("clear_note"):
            extra.update(note_cleared=True, _note=self.profile["notes"])
            self.profile["notes"] = ""
            self.revision += 1
        self.items_revision += 1
        change = self._log("import", ops, **extra)
        _reply(route, {"status": "success", "result": "applied", "change_id": change["id"], **self.listing(),
                       "note_cleared": bool(extra.get("note_cleared"))})

    def _connections(self, route):
        request = route.request
        body = request.post_data_json if request.method == "POST" else None
        self.calls.append((request.method, "/api/my/memory/connections", body))
        if self._failed(route, "connections_" + request.method.lower()):
            return
        if request.method == "POST":
            name = " ".join(str(body.get("name", "")).split())
            if not 1 <= len(name) <= 60:
                return _refuse(route, 422, "invalid_name", "Give the connection a name of up to 60 characters.")
            if len(self.connections) >= 10:
                return _refuse(route, 409, "limit_reached", "You can have up to 10 connections. Remove one first.")
            connection = {"id": secrets.token_hex(6), "name": name, "created_at": _now().isoformat(),
                          "last_used_at": None}
            self.connections.insert(0, connection)
            return _reply(route, {"connection": connection, "token": "cns_mem_" + secrets.token_urlsafe(32)}, 201)
        _reply(route, {"connections": self.connections, "limit": 10})

    def _connection(self, route):
        connection_id = route.request.url.rsplit("/", 1)[-1]
        self.calls.append((route.request.method, f"/api/my/memory/connections/{connection_id}", None))
        before = len(self.connections)
        self.connections = [connection for connection in self.connections if connection["id"] != connection_id]
        if len(self.connections) == before:
            return _refuse(route, 404, "not_found", "This connection no longer exists.")
        _reply(route, {"status": "success"})


def sample_items(count=None):
    """A believable profile: a nurse writing a thesis, in four groups plus
    two memories the tidy-up has not sorted yet."""
    now = _now()
    rows = [
        ("Nurse on a cardiology ward in Hamburg", "user", "role", 9),
        ("Works night shifts, usually three in a row", "agent", "role", 2),
        ("Writing a master’s thesis on sleep and shift work", "user", "focus", 20),
        ("Compares guidelines from Germany and the UK for the thesis", "agent", "focus", 1),
        ("When coding: wants a short plan before changes to several files", "import", "style", 2),
        ("Short answers, conclusion first", "user", "style", 12),
        ("Answers in German unless the question is in English", "import", "style", 30),
        ("Metric units, 24-hour times", "user", "constraints", 12),
        ("Name the source and its year for every clinical claim", "agent", "constraints", 3),
        ("Has a cat called Miso", "agent", None, 0),
        ("Prefers examples from hospital practice over textbook cases", "agent", None, 0),
    ]
    extra = [
        ("Reads papers on a tablet during breaks", "agent", "role", 5),
        ("Supervisor is strict about citation style (APA 7)", "user", "focus", 6),
        ("Uses Zotero for references", "import", "focus", 30),
        ("Dislikes bullet-point padding", "user", "style", 7),
        ("Explain statistics with a worked example", "agent", "style", 4),
        ("Flag anything that only applies outside Germany", "user", "constraints", 8),
        ("Plans to apply for a PhD position next year", "agent", "focus", 2),
    ]
    if count and count > len(rows):
        rows = rows + extra[:count - len(rows)]
    items = []
    for index, (text, origin, group, days) in enumerate(rows):
        stamp = (now - timedelta(days=days, minutes=index)).isoformat()
        items.append({"id": f"m{index:06x}", "text": text, "origin": origin, "group": group,
                      "created_at": stamp, "updated_at": stamp,
                      **({"imported_from": "claude_code"} if text.startswith("When coding:") else {})})
    return items


def sample_changes(items):
    """Agent, the tidy-up, an import and the move from the profile fields."""
    now = _now()
    by_text = {item["text"]: item for item in items}
    cat = by_text["Has a cat called Miso"]
    shifts = by_text["Works night shifts, usually three in a row"]
    guide = by_text["Compares guidelines from Germany and the UK for the thesis"]
    coding = by_text["When coding: wants a short plan before changes to several files"]
    return [
        {"id": "c" + "1" * 15, "at": (now - timedelta(hours=3)).isoformat(), "source": "agent", "undone": False,
         "undoable": True, "chat_id": "a" * 32,
         "ops": [{"op": "add", "item_id": cat["id"], "before": None, "after": {"text": cat["text"], "group": None}}]},
        {"id": "c" + "2" * 15, "at": (now - timedelta(days=1, hours=2)).isoformat(), "source": "review",
         "undone": False, "undoable": True,
         "ops": [{"op": "update", "item_id": shifts["id"],
                  "before": {"text": "Works night shifts", "group": "role"},
                  "after": {"text": shifts["text"], "group": "role"}},
                 {"op": "update", "item_id": guide["id"],
                  "before": {"text": guide["text"], "group": None},
                  "after": {"text": guide["text"], "group": "focus"}},
                 {"op": "delete", "item_id": "m0000ff",
                  "before": {"text": "Is preparing for an exam in March", "group": "focus"}, "after": None}]},
        {"id": "c" + "5" * 15, "at": (now - timedelta(days=2)).isoformat(), "source": "import",
         "imported_from": "claude_code", "undone": False, "undoable": True,
         "ops": [{"op": "add", "item_id": coding["id"], "before": None,
                  "after": {"text": coding["text"], "group": "style"}}]},
        {"id": "c" + "3" * 15, "at": (now - timedelta(days=12)).isoformat(), "source": "user", "undone": True,
         "undoable": False,
         "ops": [{"op": "delete", "item_id": "m0000fe",
                  "before": {"text": "Lives in Berlin", "group": "role"}, "after": None}]},
        {"id": "c" + "4" * 15, "at": (now - timedelta(days=30)).isoformat(), "source": "migration",
         "undone": False, "undoable": False,
         "ops": [{"op": "add", "item_id": by_text["Short answers, conclusion first"]["id"], "before": None,
                  "after": {"text": "Short answers, conclusion first", "group": "style"}}]},
    ]
