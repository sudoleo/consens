"""What the sidebar as an inbox knows of a chat: news nobody has read yet.

A finished or failed answer marks its chat's sidebar entry in the write that
saves it (routers/agent.py _save_bookmark), so it costs no write of its own.
The page that shows the answer to somebody takes the mark away
(persistence_guard.mark_bookmark_seen), and with it on every other device.
That a chat runs or waits for an answer is not stored: account_changes.runs
says so for as long as the run lives.

INBOX_ACCESS=all opens it to every account; otherwise only admins have it. An
account without it gets no marks: nobody could take them away, and all of its
chats would stand there as unread on the day it opens.
"""
from __future__ import annotations

import logging
import os

from app.core.observability import safe_exception
from app.core.security import is_user_admin
from app.services import persistence_guard
from app.services.agent_quota import ALLOWANCE_CODES
from app.services.public_markdown import markdown_to_plaintext

DONE, FAILED = "done", "failed"
# consens' own allowance, and the plan of a user's computer.
SPENT_CODES = ALLOWANCE_CODES | {"limit_reached"}
GIST_CHARS = 200
# How much of an answer is looked through for its first line.
GIST_SOURCE_CHARS = 4_000
# More unread chats than this come with their own page of the list.
MAX_NEWS = 100


def open_to(uid: str) -> bool:
    if os.getenv("INBOX_ACCESS", "").strip().lower() == "all":
        return True
    try:
        return bool(is_user_admin(uid))
    except Exception as exc:  # noqa: BLE001 - an answer is saved and a list shown without it
        logging.warning("Inbox access unknown category=%s", safe_exception(exc))
        return False


def gist(answer) -> str:
    """The first line of an answer that says something, as plain text."""
    fenced = heading = False
    for raw in str(answer or "")[:GIST_SOURCE_CHARS].splitlines():
        line = raw.strip()
        if line.startswith("```"):
            fenced = not fenced
            continue
        if fenced or not line or line[0] in "|<" or not line.strip("-*_= "):
            continue
        text = markdown_to_plaintext(line, limit=GIST_CHARS)
        if not line.startswith("#"):
            if text:
                return text
        elif not heading:
            heading = text
    return heading or ""


def news(turn: dict) -> str:
    """What a saved turn is to somebody who was not there. A stop is none:
    whoever pressed it knows."""
    if turn.get("status") != "failed":
        return DONE
    return "" if (turn.get("agent_failure") or {}).get("code") == "cancelled" else FAILED


def mark(uid: str, turn: dict) -> dict:
    """The fields of the chat's entry for ``turn``, {} without the inbox."""
    if not open_to(uid):
        return {}
    kind = news(turn)
    return {
        persistence_guard.NEWS_FIELD: kind,
        persistence_guard.NEWS_KEY_FIELD: f"{turn['id']}:{kind}",
        persistence_guard.NEWS_GIST_FIELD: gist(turn.get("consensus")) if kind == DONE else "",
        persistence_guard.NEWS_SPENT_FIELD: kind == FAILED and (turn.get("agent_failure") or {}).get("code") in SPENT_CODES,
    }


def meta(data: dict) -> dict:
    """The same for the browser: only what there is to say."""
    kind = data.get(persistence_guard.NEWS_FIELD)
    seen = data.get(persistence_guard.SEEN_AT_FIELD)
    turn_id = str(data.get(persistence_guard.NEWS_KEY_FIELD) or "").partition(":")[0]
    return {
        **({"news": kind, "news_turn": turn_id, "gist": str(data.get(persistence_guard.NEWS_GIST_FIELD) or "")}
           if kind in (DONE, FAILED) else {}),
        **({"news_spent": True} if kind == FAILED and data.get(persistence_guard.NEWS_SPENT_FIELD) is True else {}),
        **({"seen_at": seen} if seen else {}),
        **({persistence_guard.SNOOZE_FIELD: data.get(persistence_guard.SNOOZE_FIELD),
            persistence_guard.SNOOZE_VERSION: data[persistence_guard.SNOOZE_VERSION]}
           if persistence_guard.SNOOZE_VERSION in data else {}),
    }


def wake(uid, bookmark_id, db, *, version=None):
    """A question needs the person even with every page closed. A new
    message wakes only the reminder that preceded it, never one set while
    the answer is being written."""
    def applies(current):
        return bool(current.get(persistence_guard.SNOOZE_FIELD)) and (
            version is None or current.get(persistence_guard.SNOOZE_VERSION) == version)

    try:
        persistence_guard.write_bookmark(
            uid=uid, db=db, current_guard=applies,
            doc_ref=db.collection("users").document(uid).collection("bookmarks").document(bookmark_id),
            patch={persistence_guard.SNOOZE_FIELD: None})
    except persistence_guard.PersistenceConflictError:
        pass
    except Exception as exc:  # noqa: BLE001 - never interrupt the run over its sidebar entry
        logging.warning("Chat reminder could not be cleared category=%s", safe_exception(exc))
