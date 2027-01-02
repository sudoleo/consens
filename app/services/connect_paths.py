"""What may pass through to the user's computer, and what may come back.

Both ends hold the same list (docs/connect.md "Schnittstelle des Programms").
A request is matched against the bytes the client sent, not the decoded path:
an encoded slash or a double encoding is no spelling of anything here.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

JSON_TYPE = "application/json"
EVENT_STREAM = "text/event-stream"
BINARY_TYPE = "application/octet-stream"
JSON_BYTES = 1024 * 1024
# As the attachments of the other chats (agent_files.AgentFiles.save).
FILE_BYTES = 5 * 1024 * 1024
# What a file from the computer may be called: types no browser runs. An SVG
# or an HTML page is a page with the site's rights, so it is only bytes here;
# the app shows both through its own guarded preview.
FILE_TYPES = frozenset({
    "image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf", "text/plain", "text/csv",
    "text/markdown", BINARY_TYPE,
})
# No 401: the page would take it for its own login and sign the user out. No
# redirect: the computer names no address the browser then opens.
STATUSES = frozenset({200, 201, 202, 204, 400, 403, 404, 409, 410, 413, 415, 422, 429, 500, 502, 503})

# A name as encodeURIComponent writes it, for the computer to read as text.
FILE_NAME = re.compile(r"[A-Za-z0-9._~!*'()%-]{0,900}")

_ID = r"[0-9a-f]{32}"
_PARTS = {"chat": _ID, "file": _ID, "turn": _ID, "note": r"[0-9a-f]{12,32}",
          # A browser's key, a folder on the computer, a skill or server there and a file's place in a list of changes.
          "key": _ID, "folder": r"[0-9a-f]{12}", "tool": r"[0-9a-f]{12}", "index": r"[0-9]{1,3}",
          # A program that goes on after its answer.
          "project": r"[0-9a-f]{16}",
          # What the computer does at set times.
          "task": _ID,
          # The browser's own request identity (AgentRequest.client_request_id).
          "request": r"[A-Za-z0-9](?:[A-Za-z0-9_:-]|\.(?!\.)){0,127}"}
_CURSOR, _NUMBER = re.compile(r"[A-Za-z0-9_=.:-]{0,512}"), re.compile(r"[0-9]{1,16}")
REQUEST, _KEY, TURN = re.compile(_PARTS["request"]), re.compile(_ID), re.compile(_ID)


@dataclass(frozen=True)
class Route:
    method: str
    pattern: str
    query: dict = field(default_factory=dict)
    body: str = ""            # "json", "file" or none
    answer: str = "json"      # "json", "stream" (or JSON) or "file"

    @property
    def regex(self):
        return _REGEXES[self]

    @property
    def body_limit(self) -> int:
        return {"json": JSON_BYTES, "file": FILE_BYTES}.get(self.body, 0)

    def __hash__(self):
        return hash((self.method, self.pattern))


_PAGE = {"cursor": _CURSOR, "limit": _NUMBER}
ROUTES = (
    Route("GET", "bookmarks", _PAGE),
    Route("POST", "bookmarks/search", body="json"),
    Route("GET", "bookmarks/archived", _PAGE),
    Route("GET", "bookmarks/{chat}/conversation", {**_PAGE, "order": re.compile("newest")}),
    Route("PATCH", "bookmarks/{chat}/title", body="json"),
    Route("PATCH", "bookmarks/{chat}/pin", body="json"),
    Route("PATCH", "bookmarks/{chat}/archive", body="json"),
    Route("POST", "chats", body="json"),
    # The program of a plan opens while the message is still being written (connect/runs.mjs warmUp).
    Route("POST", "chats/warm", body="json"),
    # A conversation that began somewhere else goes on there (connect/carried.mjs).
    Route("POST", "chats/carried", body="json"),
    # The user stops a project: all of its chats that are at work (connect/coordinate.mjs).
    Route("POST", "chats/stop", body="json"),
    Route("DELETE", "chats/{chat}"),
    Route("POST", "chats/{chat}/seen", body="json"),
    Route("GET", "tasks", answer="stream"),
    Route("POST", "agent", body="json", answer="stream"),
    Route("GET", "agent/chats/{chat}/live", {"request_id": REQUEST, "after": _NUMBER}),
    Route("POST", "agent/chats/{chat}/requests/{request}/stop", body="json"),
    Route("POST", "agent/chats/{chat}/requests/{request}/start", body="json"),
    Route("POST", "agent/chats/{chat}/requests/{request}/notes", body="json"),
    Route("POST", "agent/chats/{chat}/requests/{request}/notes/{note}/now", body="json"),
    Route("DELETE", "agent/chats/{chat}/requests/{request}/notes/{note}"),
    Route("POST", "agent/chats/{chat}/branch", body="json"),
    Route("GET", "agent/chats/{chat}/side"),
    Route("POST", "agent/chats/{chat}/side", body="json"),
    Route("POST", "agent/chats/{chat}/shorten", body="json", answer="stream"),
    Route("POST", "agent/chats/{chat}/turns/{turn}/review", body="json", answer="stream"),
    Route("PATCH", "agent/chats/{chat}/turns/{turn}/review", body="json"),
    Route("POST", "agent/chats/{chat}/resume", body="json"),
    Route("POST", "agent/chats/{chat}/later", body="json"),
    Route("DELETE", "agent/chats/{chat}/later", {"turn": TURN}),
    # The person closes questions an answer left open (connect/questions.mjs).
    Route("POST", "agent/chats/{chat}/questions", body="json"),
    Route("POST", "later", body="json"),
    Route("POST", "agent/chats/{chat}/turns/{turn}/pick", body="json"),
    Route("POST", "agent/chats/{chat}/turns/{turn}/undo", body="json"),
    # `preview`: this page also understands a list that is still being checked.
    Route("GET", "agent/chats/{chat}/changes", {"preview": re.compile("1")}),
    Route("POST", "agent/chats/{chat}/changes/look", body="json"),
    Route("POST", "agent/chats/{chat}/copy/take", body="json"),
    Route("POST", "agent/chats/{chat}/copy/back", body="json"),
    # The branch of a chat's worktree goes into the project (connect/projects.mjs merge).
    Route("POST", "agent/chats/{chat}/copy/merge", body="json"),
    Route("POST", "agent/chats/{chat}/copy/drop", body="json"),
    Route("POST", "agent/chats/{chat}/copy/replace", body="json"),
    Route("GET", "agent/chats/{chat}/folder"),
    Route("POST", "agent/chats/{chat}/folder/open", body="json"),
    Route("POST", "agent/chats/{chat}/git", body="json"),
    Route("POST", "agent/chats/{chat}/git/lines", body="json"),
    Route("POST", "agent/chats/{chat}/git/pull", body="json"),
    Route("POST", "agent/chats/{chat}/git/job", body="json"),
    Route("POST", "agent/chats/{chat}/git/review", body="json"),
    Route("POST", "agent/chats/{chat}/git/checks", body="json"),
    Route("POST", "agent/chats/{chat}/find", body="json"),
    Route("POST", "agent/chats/{chat}/file", body="json"),
    Route("GET", "agent/chats/{chat}/projects"),
    # The browser of the chat, for services/connect_screens.py.
    Route("POST", "agent/chats/{chat}/browser/open", body="json"),
    Route("POST", "agent/chats/{chat}/simulator/open", body="json"),
    Route("POST", "agent/chats/{chat}/projects/{project}/open", body="json"),
    Route("POST", "agent/chats/{chat}/projects/{project}/close", body="json"),
    Route("POST", "agent/chats/{chat}/projects/{project}/again", body="json"),
    Route("POST", "agent/chats/{chat}/projects/{project}/stop", body="json"),
    Route("POST", "usage", body="json"),
    # How much of the computer is free, for the window Limits (connect/gauges.mjs).
    Route("GET", "load"),
    # What an update of the program there still waits for (connect/app.mjs).
    Route("GET", "holding"),
    Route("GET", "doctor", {"key": _KEY, "id": re.compile(r"[a-z.]{1,40}")}),
    Route("POST", "doctor/repair", body="json"),
    # Sums of what the plans used on this computer (connect/spent.mjs).
    Route("POST", "usage/history", body="json"),
    # What holds the computer's memory, and ending what no chat stands for (connect/load.mjs).
    Route("POST", "load", body="json"),
    Route("POST", "load/free", body="json"),
    Route("POST", "recovery", body="json"),
    # Whether the person wants the computer spared (connect/easy.mjs).
    Route("POST", "load/easy", body="json"),
    # Whether the AI may use the computer itself (connect/computer_leave.mjs).
    Route("POST", "computer", body="json"),
    # Whether ChatGPT answers fast there (connect/fast.mjs).
    Route("POST", "fast", body="json"),
    # Whether the app picks among the user's own plans (connect/balancer.mjs).
    Route("POST", "balance", body="json"),
    Route("POST", "schedules", body="json"),
    Route("POST", "schedules/open", body="json"),
    Route("GET", "planned"),
    Route("POST", "planned", body="json"),
    Route("PATCH", "planned/{task}", body="json"),
    Route("POST", "planned/{task}/run", body="json"),
    Route("DELETE", "planned/{task}"),
    Route("POST", "providers/claude/install", body="json"),
    Route("POST", "providers/gemini/install", body="json"),
    Route("POST", "providers/gemini/login", body="json"),
    Route("POST", "providers/chatgpt/login", body="json"),
    Route("POST", "providers/claude/check", body="json"),
    Route("POST", "providers/claude/login", body="json"),
    # Working on real projects. None of these grants anything: that happens at
    # the computer, and it checks each signature itself (connect/access.mjs).
    Route("GET", "access", {"key": _KEY}),
    Route("POST", "access/auto", body="json"),
    Route("POST", "access/ask", body="json"),
    Route("POST", "access/devices", body="json"),
    Route("DELETE", "access/devices/{key}"),
    Route("DELETE", "access/folders/{folder}"),
    Route("POST", "access/folders/{folder}/original", body="json"),
    Route("POST", "access/folders/{folder}/setups", body="json"),
    Route("POST", "access/folders/{folder}/find", body="json"),
    Route("POST", "access/folders/{folder}/icon", body="json"),
    # What a new worktree of it can begin with.
    Route("POST", "access/folders/{folder}/branches", body="json"),
    Route("DELETE", "access/tools/{tool}"),
    Route("POST", "access/tools/{tool}/login", body="json"),
    Route("PATCH", "chats/{chat}/access", body="json"),
    Route("PATCH", "chats/{chat}/auto", body="json"),
    Route("POST", "agent/chats/{chat}/requests/{request}/hold", body="json"),
    Route("GET", "chats/{chat}/turns/{turn}/changes/{index}"),
    Route("GET", "files/{chat}"),
    Route("PUT", "files/{chat}/{file}", body="file"),
    Route("GET", "files/{chat}/{file}", answer="file"),
)
_REGEXES = {route: re.compile(re.sub(r"\{(\w+)\}", lambda match: _PARTS[match[1]], route.pattern)) for route in ROUTES}


def match(method: str, raw_path: bytes) -> tuple[Route, str] | None:
    """The route of a path below ``/connect/d/{device_id}/`` and that path as
    the computer gets it, or None. Of all encodings only the colon's is
    undone: encodeURIComponent writes it so in a request identity."""
    try:
        path = raw_path.decode("ascii").replace("%3A", ":").replace("%3a", ":")
    except UnicodeDecodeError:
        return None
    if "%" in path or len(path) > 400:
        return None
    return next(((route, path) for route in ROUTES if route.method == method and route.regex.fullmatch(path)), None)


def clean_query(route: Route, items) -> dict | None:
    """The query the route knows; None when a value is not in its form or a
    name comes twice (two ends could then read two different requests)."""
    query = {}
    for name, value in items:
        if name not in route.query:
            continue
        if name in query or not route.query[name].fullmatch(value):
            return None
        query[name] = value
    return query


def answer_type(route: Route, value: object) -> str | None:
    """The type the browser is told, None for one this route never answers with."""
    kind = value.split(";", 1)[0].strip().lower() if isinstance(value, str) else ""
    if route.answer == "file":
        # An error comes as JSON. Every other unknown type is only bytes.
        return kind if kind in FILE_TYPES or kind == JSON_TYPE else BINARY_TYPE
    if kind == JSON_TYPE or (kind == EVENT_STREAM and route.answer == "stream"):
        return kind
    return None
