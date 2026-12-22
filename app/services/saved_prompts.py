"""Saved prompts: texts an account keeps to use again in the message field.

One document per account, ``users/{uid}/chat_state/saved_prompts``, holds the
list (``{id, name, text}``, in the order they were made). The browser keeps a
copy of it and reads it again once per visit, so the list travels whole. The
account's deletion sweeps ``chat_state`` (ChatStore.delete_all_chats).

A text goes into the message field and is sent from there like typed words:
the server never puts one into a prompt itself.
"""

from __future__ import annotations

import re
import secrets
from datetime import datetime, timezone

from app.services import persistence_guard
from app.services.chat_projects import clean_name

DOC = "saved_prompts"
MAX_PROMPTS = 50
MAX_TEXT_CHARS = 8_000
# All names and texts together: well under Firestore's 1 MiB per document.
MAX_TOTAL_BYTES = 400_000
PROMPT_ID_RE = re.compile(r"sp_[A-Za-z0-9_-]{16}")
_INVISIBLE = re.compile(r"[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u2060-\u2064\ufeff]")


class PromptNotFound(LookupError):
    """The account has no saved prompt with that id."""


class PromptLimitReached(RuntimeError):
    """MAX_PROMPTS prompts, or MAX_TOTAL_BYTES of text."""


def ref(db, uid: str):
    return db.collection("users").document(uid).collection("chat_state").document(DOC)


def valid_id(value) -> bool:
    return isinstance(value, str) and bool(PROMPT_ID_RE.fullmatch(value))


def clean_text(raw) -> str:
    """The text as stored: its lines and spaces stay, invisible marks go."""
    if not isinstance(raw, str):
        return ""
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    return _INVISIBLE.sub("", text).strip()[:MAX_TEXT_CHARS]


def _entries(data) -> list[dict]:
    prompts, seen = [], set()
    for entry in (data or {}).get("prompts") or []:
        if not isinstance(entry, dict) or not valid_id(entry.get("id")) or entry["id"] in seen:
            continue
        name, text = clean_name(entry.get("name")), clean_text(entry.get("text"))
        if name and text:
            seen.add(entry["id"])
            prompts.append({"id": entry["id"], "name": name, "text": text})
    return prompts[:MAX_PROMPTS]


def list_prompts(db, uid: str) -> list[dict]:
    snapshot = ref(db, uid).get()
    return _entries(snapshot.to_dict() if snapshot.exists else {})


def _change(db, uid: str, change):
    """Runs ``change(prompts)`` on the list in one transaction fenced against
    the account's deletion and stores the list it leaves."""
    doc = ref(db, uid)

    def operation(transaction):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=transaction)
        snapshot = persistence_guard._get(doc, transaction)
        prompts = _entries(snapshot.to_dict() if snapshot.exists else {})
        result = change(prompts)
        if sum(len((entry["name"] + entry["text"]).encode()) for entry in prompts) > MAX_TOTAL_BYTES:
            raise PromptLimitReached("Saved prompts are full.")
        persistence_guard._set(transaction, doc, {
            "prompts": prompts, "updated_at": datetime.now(timezone.utc).isoformat()})
        return result

    return persistence_guard._run_transaction(db, operation)


def _values(name, text) -> dict:
    values = {"name": clean_name(name), "text": clean_text(text)}
    if not values["name"] or not values["text"]:
        raise ValueError("A saved prompt needs a name and a text.")
    return values


def create(db, uid: str, name: str, text: str) -> dict:
    prompt = {"id": "sp_" + secrets.token_urlsafe(12), **_values(name, text)}

    def change(prompts):
        if len(prompts) >= MAX_PROMPTS:
            raise PromptLimitReached("Saved prompts are full.")
        prompts.append(prompt)
        return prompt

    return _change(db, uid, change)


def update(db, uid: str, prompt_id: str, name: str, text: str) -> dict:
    values = _values(name, text)

    def change(prompts):
        for entry in prompts:
            if entry["id"] == prompt_id:
                entry.update(values)
                return dict(entry)
        raise PromptNotFound("Prompt not found")

    return _change(db, uid, change)


def delete(db, uid: str, prompt_id: str) -> None:
    def change(prompts):
        kept = [entry for entry in prompts if entry["id"] != prompt_id]
        if len(kept) == len(prompts):
            raise PromptNotFound("Prompt not found")
        prompts[:] = kept

    _change(db, uid, change)
