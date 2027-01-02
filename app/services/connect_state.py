"""What a computer says about itself and its plans, checked before anyone sees it.

The computer is the user's, its words are still input: each field that is not
in its form is dropped, so one odd model or usage row never costs the rest.
"""

from __future__ import annotations

import hashlib
import math
import re
from datetime import datetime, timezone

from app.services.connect_access import PROVIDERS
from app.services.connect_hub import ERROR_CODES
from app.services.memory_connections import clean_name

# Older programs are told to update instead of being served.
MINIMUM_VERSION = "1.0.0"
MAX_MODELS = 30
MAX_EFFORTS = 10
STATES = frozenset({"absent", "installing", "signed_out", "signing_in", "ready", "limited", "error"})
# Only Gemini's sign-in can ask for a second step. These are not failures of a chat.
_GEMINI_SIGN_IN = frozenset({"account_unnamed", "verification_required", "verification_pending",
                             "verification_closed", "verification_expired"})
_SETUP = frozenset({"models_empty", "models_unavailable", "network_unreachable", "login_expired", "browser_failed"})
_CLAUDE_WINDOW = frozenset({"opening", "open", "closed", "locked", "computer_busy", "unavailable"})
_CLAUDE_SETUP = frozenset({"claude_missing", "claude_broken", "claude_free", "claude_plan_unknown", "claude_models_unconfirmed", "claude_api", "update_manual", "update_failed"})
WINDOWS = ("five_hour", "seven_day")
_PLATFORMS = {"mac": "mac", "macos": "mac", "darwin": "mac", "linux": "linux", "windows": "windows", "win32": "windows"}
_VERSION = re.compile(r"(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-[0-9A-Za-z.]{1,20})?")
_WORD = re.compile(r"[a-z0-9_-]{1,24}")
_MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._\[\]:/-]{0,99}")


def account_key(uid: str) -> str:
    """The name a computer files this account's chats under. The address can
    change, and the uid is nothing a computer needs to know."""
    return hashlib.sha256(f"connect-account:{uid}".encode()).hexdigest()[:24]


def platform_of(value: object) -> str:
    return _PLATFORMS.get(value.strip().lower(), "") if isinstance(value, str) else ""


def version_of(value: object) -> str:
    return value if isinstance(value, str) and _VERSION.fullmatch(value) else ""


def rollback_of(value: object) -> dict | None:
    if isinstance(value, dict) and value.get("result") == "rolled_back":
        version, at = version_of(value.get("rolledBackFrom")), value.get("rolledBackAt")
        if version and type(at) is int and 10**12 <= at < 10**13:
            return {"result": "rolled_back", "rolledBackFrom": version, "rolledBackAt": at}
    return None


def access_of(value: object) -> int:
    """Which form of "working on real projects" the program knows, 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def checks_of(value: object) -> int:
    """How far the program can have answers checked by itself (connect/checks.mjs):
    1 the answer, 2 also the work once it is done. 0: not at all."""
    return value if type(value) is int and 0 < value < 100 else 0


def chats_of(value: object) -> int:
    """Which form of "the plans' chats can do what consens' own can" the program
    knows: search, archive, a branch, a side question and a message taken back
    (docs/connect.md). 0: none of it."""
    return value if type(value) is int and 0 < value < 100 else 0


def projects_of(value: object) -> int:
    """Which form of "a running project in the chat's view" the program knows
    (connect/view.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def undo_of(value: object) -> int:
    """Which form of "what an answer changed goes back" the program knows
    (connect/undo.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def copies_of(value: object) -> int:
    """Which form of "a chat has a copy of the project of its own" the program
    knows (connect/projects.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def schedules_of(value: object) -> int:
    """Which form of "what Claude and ChatGPT do on a schedule" the program can
    read (connect/schedules.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def later_of(value: object) -> int:
    """Which form of "a chat goes on once its plan is free again" the program
    knows (connect/later.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def shorten_of(value: object) -> int:
    """Which form of "a long chat is summarized on a click" the program knows
    (connect/shorten.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def guides_of(value: object) -> int:
    """Which form of "a message brings the instructions of its project at
    consens" the program knows (connect/guide.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def coordinates_of(value: object) -> int:
    """Which form of "a chat has others do the work on a project" the program
    knows (connect/coordinate.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def installs_of(value: object) -> int:
    """Which form of "put a plan's program on this computer" the program knows
    (connect/vendor.mjs), 0 for none: 1 Claude Code, 2 also Google's, 3 signed updates and registration-bound sessions, 4 sign-in controls, 5 Claude Code in a terminal."""
    return value if type(value) is int and 0 < value < 100 else 0


def git_of(value: object) -> int:
    """Which form of "how the project stands in Git" the program can tell
    (connect/repository.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def carried_of(value: object) -> int:
    """Which form of "a conversation from somewhere else goes on here" the
    program knows (connect/carried.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def simulator_of(value: object) -> int:
    """Which form of "the iOS simulator beside the chat" the program knows
    (connect/simulator.mjs), 0 for a computer without one."""
    return value if type(value) is int and 0 < value < 100 else 0


def browser_of(value: object) -> int:
    """Which form of "the browser of the AI beside the chat" the program knows
    (connect/screen.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def usage_of(value: object) -> int:
    """Which form of "what the plans used on this computer" the program can tell
    (connect/spent.mjs), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def warm_of(value: object) -> int:
    """Which form of "opened while the message is still being written" the
    program knows (connect/runs.mjs warmUp), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def auto_of(value: object) -> int:
    """Which form of "nobody is asked in this chat any more" the program knows
    (connect/runs.mjs auto), 0 for none."""
    return value if type(value) is int and 0 < value < 100 else 0


def balance_of(value: object) -> int:
    """Which form of balancing the user's own plans the program knows
    (connect/balancer.mjs), 0 for none: then "plan:auto" means nothing there."""
    return value if type(value) is int and 0 < value < 100 else 0


def load_of(value: object) -> int:
    """Which form of "how much of this computer is free" the program can tell
    (connect/gauges.mjs), 0 for none. From 2 on the person can have it spared
    (connect/easy.mjs)."""
    return value if type(value) is int and 0 < value < 100 else 0


def outdated(version: object, *, before: str = MINIMUM_VERSION) -> bool:
    match = _VERSION.fullmatch(version) if isinstance(version, str) else None
    minimum = _VERSION.fullmatch(before)
    return match is None or tuple(map(int, match.groups())) < tuple(map(int, minimum.groups()))


def _word(value) -> str:
    return value if isinstance(value, str) and _WORD.fullmatch(value) else ""


def _moment(value) -> str:
    if not isinstance(value, str) or len(value) > 40:
        return ""
    try:
        moment = datetime.fromisoformat(value)
        return (moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).isoformat()
    except (ValueError, OverflowError):
        return ""


def _account(value) -> str:
    # The computer shortens the address itself. One that arrives whole is not
    # shown and not stored.
    name = clean_name(value)
    # maskAccount in connect/text.mjs keeps one or three letters and an optional final letter.
    part = r"[^@…\s]"
    mask = rf"(?:{part}|{part}{{3}})…{part}?@{part}…{part}?\.[^@….\s]+"
    return name if len(name) <= 80 and re.fullmatch(mask, name) else ""


def _rows(value) -> list[dict]:
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def _models(value) -> list[dict]:
    models, seen = [], set()
    for row in _rows(value)[:MAX_MODELS * 2]:
        name = row.get("id")
        if not isinstance(name, str) or not _MODEL.fullmatch(name) or name in seen or len(models) == MAX_MODELS:
            continue
        seen.add(name)
        efforts = row.get("efforts") if isinstance(row.get("efforts"), list) else []
        models.append({"id": name, "label": clean_name(row.get("label"))[:80] or name,
                       "efforts": list(dict.fromkeys(filter(None, map(_word, efforts[:MAX_EFFORTS])))),
                       "default": row.get("default") is True})
    return models


def _usage(value) -> list[dict]:
    rows = {}
    for row in _rows(value)[:10]:
        used = row.get("used")
        # A whole number of the line may be too large for any float.
        if row.get("window") in WINDOWS and (type(used) is int or type(used) is float and math.isfinite(used)):
            rows[row["window"]] = {"window": row["window"], "used": float(min(1, max(0, used))),
                                   "resets_at": _moment(row.get("resets_at"))}
    return [rows[name] for name in WINDOWS if name in rows]


def _program(value: object) -> bool:
    # A path is copied into a command. Never shorten it or strip a character
    # out of it: that could select another program.
    return (isinstance(value, str) and 1 < len(value) <= 1024 and value.isprintable()
            and bool(re.match(r"^(?:/(?!/)|[A-Za-z]:[\\/])", value)))


def providers_of(value: object) -> dict:
    """The ``providers`` of a computer (docs/connect.md ``Provider``)."""
    value = value if isinstance(value, dict) else {}
    result = {}
    for name in PROVIDERS:
        raw = value.get(name)
        if not isinstance(raw, dict):
            continue
        state, detail = raw.get("state"), raw.get("detail")
        details = ERROR_CODES | _SETUP
        if name == "gemini" and state == "signed_out":
            details |= _GEMINI_SIGN_IN
        elif name == "claude":
            details |= _CLAUDE_SETUP
        elif name == "chatgpt":
            details |= {"plan_permission"}
        result[name] = {
            "state": state if isinstance(state, str) and state in STATES else "error",
            "detail": detail if isinstance(detail, str) and detail in details else "",
            "account": _account(raw.get("account")), "plan": _word(raw.get("plan")),
            "models": _models(raw.get("models")), "usage": _usage(raw.get("usage")),
            "usage_at": _moment(raw.get("usage_at")),
        }
        if name in ("claude", "gemini") and state != "absent" and _program(raw.get("path")):
            result[name]["path"] = raw["path"]
        target = raw.get("target")
        if (name == "claude" and detail in ("update_required", "update_failed")
                and isinstance(target, str) and re.fullmatch(r"[a-f0-9]{32}", target)):
            result[name]["target"] = target
        if raw.get("host") in ("desktop", "terminal"):
            result[name]["host"] = raw["host"]
        if raw.get("models_stale") is True and result[name]["models"]:
            result[name]["models_stale"] = True
        if name == "claude" and state == "signed_out" and isinstance(raw.get("attempt"), dict):
            when, window = raw["attempt"].get("at"), raw["attempt"].get("window")
            if type(when) is int and 10**12 <= when < 10**13 and isinstance(window, str) and window in _CLAUDE_WINDOW:
                result[name]["attempt"] = {"at": when, "window": window}
        if name == "chatgpt":
            if raw.get("busy") is True:
                result[name]["busy"] = True
            pending = raw.get("pending")
            if isinstance(pending, str) and re.fullmatch(r"[a-f0-9]{32}", pending):
                result[name]["pending"] = pending
                if raw.get("downloading") is True:
                    result[name]["downloading"] = True
            sign_in = raw.get("sign_in")
            if state in ("ready", "limited") and isinstance(sign_in, str) and re.fullmatch(r"[a-f0-9]{24}", sign_in):
                result[name]["sign_in"] = sign_in
            attempt = raw.get("attempt")
            if isinstance(attempt, dict):
                outcome, reason, when = attempt.get("result"), attempt.get("detail"), attempt.get("at")
                if (outcome in ("rejected", "canceled", "failed") and isinstance(reason, str) and reason in details
                        and type(when) is int and 10**12 <= when < 10**13):
                    result[name]["attempt"] = {"result": outcome, "detail": reason, "at": when}
                    if isinstance(attempt.get("id"), str) and re.fullmatch(r"[a-f0-9]{32}", attempt["id"]):
                        result[name]["attempt"]["id"] = attempt["id"]
        at = raw.get("resets_at")
        if state == "limited" and type(at) is int and 10**12 <= at < 10**13:
            result[name]["resets_at"] = at
        size = raw.get("download_mb")
        if name == "chatgpt" and state == "installing" and type(size) is int and 0 < size <= 10000:
            result[name]["download_mb"] = size
        subscription = raw.get("subscription")
        if isinstance(subscription, str) and re.fullmatch(r"[a-f0-9]{24}", subscription):
            result[name]["subscription"] = subscription
    return result


def same_states(before: dict, after: dict) -> bool:
    """Setup can change while a plan's state stays the same."""
    def states(providers):
        return {name: (said["state"], said["detail"], said.get("subscription"), said.get("path"), said.get("target"),
                       said.get("resets_at"), said.get("models"), said.get("models_stale"),
                       said.get("pending"), said.get("downloading"), said.get("attempt"), said.get("sign_in"), said.get("busy")) for name, said in providers.items()}
    return states(before) == states(after)


def same_news(before: dict, after: dict) -> bool:
    """Whether ``after`` says nothing new but that it is fresh. ``usage_at``
    moves with every look at the plans and alone is not worth a write."""
    def news(providers):
        return {name: {**said, "usage_at": ""} for name, said in providers.items()}
    return news(before) == news(after)
