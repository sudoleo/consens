"""The user's chats that are kept at consens, for the AI of a chat on their own
computer (docs/connect.md "Chats schreiben sich"; account_chats.py).

The computer's token alone opens nothing: only while an answer is written there
to a message the browser of the account sent for it (``allow``), and at most
MOST_CALLS times for one answer. Whose chats they are follows from the token.
Nothing can be changed this way.

Logs get the outcome by its code, never a word of a chat or of what was looked for.
"""
from __future__ import annotations

from datetime import datetime, timezone
import logging

from app.core.observability import safe_exception
from app.services import account_chats
from app.services.agent_chat_search import review_told
from app.services.connect_allowance import Allowances

MOST_CALLS = 100
MOST_CHATS = 100
TITLE_CHARS = 200
QUESTION_CHARS = 500
# Below what one call hands to a model there (connect/chats_tool.mjs), with several messages at once.
ANSWER_CHARS = 40_000
WHOLE_CHARS = 800_000


class Refused(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _at(value) -> str:
    return value.astimezone(timezone.utc).isoformat() if isinstance(value, datetime) else ""


def _chat(chat) -> dict:
    return {"chat_id": chat["chat_id"], "title": chat["title"][:TITLE_CHARS], "started": _at(chat["started"]),
            "last_used": _at(chat["last_used"]), "messages": chat["messages"], "latest_question": chat["latest_question"][:QUESTION_CHARS]}


def _message(turn, most) -> dict:
    settings = turn.get("agent_settings") if isinstance(turn.get("agent_settings"), dict) else {}
    answer = str(turn.get("assistant_response") or turn.get("consensus") or "")
    question = str(turn.get("question") or "")
    return {"position": int(turn.get("position") or 0), "at": _at(turn.get("created_at")), "status": str(turn.get("status") or ""),
            "question": question[:most], "answer": answer[:most], "cut": max(len(question), len(answer)) > most,
            "model": str(settings.get("label") or turn.get("consensus_model") or "")[:TITLE_CHARS], **review_told(turn)}


class ConnectChats(Allowances):
    def search(self, uid, device_id, run, words, since, until, most, *, store) -> dict:
        def work():
            try:
                first, last = account_chats.day(since), account_chats.day(until)
            except ValueError:
                raise Refused("invalid_day") from None
            found = account_chats.find(store.db, uid, words, since=first, until=last, most=min(most, MOST_CHATS))
            return {"status": "found", "total": found["total"], "complete": found["complete"], "chats": [
                {**_chat(chat), "whole": chat["whole"], "words": chat["words"], "first_question": chat["first_question"][:QUESTION_CHARS],
                 **({"found": chat["found"]} if "found" in chat else {})} for chat in found["chats"]]}
        return self._said("search", (uid, device_id, run), work)

    def read(self, uid, device_id, run, chat_id, message, *, store) -> dict:
        def work():
            chat, turns = account_chats.read(store, uid, chat_id, message=message)
            return {"status": "read", "chat": _chat(chat), "messages": [
                _message(turn, WHOLE_CHARS if message else ANSWER_CHARS) for turn in turns]}
        return self._said("read", (uid, device_id, run), work)

    def _said(self, what, key, work) -> dict:
        try:
            self._count(key)
            said = work()
            # Nothing goes to an answer that ended meanwhile.
            if self._open(key) is None:
                raise Refused("not_allowed")
            code = said["status"]
        except Refused as exc:
            code = exc.code
        except account_chats.GoogleChat:
            code = "google_data"
        except account_chats.NoChat:
            code = "not_found"
        except Exception as exc:
            logging.warning("Connect chats unavailable category=%s", safe_exception(exc))
            code = "unavailable"
        logging.info("Connect chats device=%s %s=%s", key[1], what, code)
        return said if code in ("found", "read") else {"status": "refused", "code": code}

    def _count(self, key) -> None:
        allowance = self._open(key)
        if allowance is None:
            raise Refused("not_allowed")
        with self._lock:
            calls = allowance.counted.get("calls", 0)
            if calls >= MOST_CALLS:
                raise Refused("limit")
            allowance.counted["calls"] = calls + 1


connect_chats = ConnectChats()
