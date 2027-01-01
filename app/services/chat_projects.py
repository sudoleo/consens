"""Projects: named groups of chats in the sidebar.

One document per account, ``users/{uid}/chat_state/projects``, holds the
list (``{id, name, created_at, instructions}``, in the order they were
made; ``instructions``: whether it has some). One that began with a message
has ``auto`` until the title of its chat has become its name: a name the
person gave is never written over (rename). One that stands in the sidebar
has ``pinned_at``, which is also its place there (pin). A chat joins
a project through ``project_id`` on its bookmark (routers/bookmarks.py);
every later save of the chat is a merge and keeps it, like a pin. The
account's deletion sweeps ``chat_state`` (ChatStore.delete_all_chats), so
the list leaves with the account.

What the user wants the agent to know in every chat of a project is a text
of its own document (``project_{id}`` beside the list, instructions_ref): the
sidebar loads the list with every page view and 100 long texts would not fit
in it. A run reads it by the chat's project (routers/agent.py
_project_instructions).

A chat on the user's own computer has no bookmark at consens. Which project
it stands in is kept beside the list, ``plan_chats``: the chat's id on that
computer -> project id, and nothing else of the chat (no title, no computer).
The id outlives a computer that is disconnected and connected again. The map
goes with its project in the same write, and with the account like the list.

A deleted project takes none of its chats along: its removal from the list
comes first, then its chats lose their ``project_id`` (clear_bookmarks). A
chat that still names a project the list does not hold is an ordinary chat
to the browser, so an interrupted clean-up shows nothing wrong.
"""

from __future__ import annotations

import json
import logging
import re
import secrets
import unicodedata
from datetime import datetime, timezone

from google.cloud.firestore_v1.base_query import FieldFilter
from pydantic import BaseModel, Field

from app.core.observability import safe_exception
from app.services import persistence_guard

DOC = "projects"
FIELD = "project_id"
MAX_PROJECTS = 100
MAX_NAME_CHARS = 80
MAX_INSTRUCTIONS_CHARS = 8_000
PLAN_FIELD = "plan_chats"
# About 55 bytes each: the document stays far below Firestore's 1 MiB and
# comes with every first page.
MAX_PLAN_CHATS = 2_000
PLAN_CHAT_RE = re.compile(r"[0-9a-f]{32}")
# Bookmarks a project lists and its deletion clears: the bookmark cap, so
# no chat of a project is ever left out.
MAX_PROJECT_BOOKMARKS = persistence_guard.MAX_BOOKMARKS_PER_USER
PROJECT_ID_RE = re.compile(r"p_[A-Za-z0-9]{12}")
_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
_CONTROL = re.compile(r"[\u0000-\u001f\u007f-\u009f​-‏ -‮⁠-⁤﻿]")
# Firestore's limit per batch is 500 writes; fewer keep a batch's request small.
_CLEAR_BATCH = 400


class ProjectNotFound(LookupError):
    """The account has no project with that id (deleted, or never made)."""


class ProjectLimitReached(RuntimeError):
    """The account has MAX_PROJECTS projects already."""


class PlanChatLimitReached(RuntimeError):
    """MAX_PLAN_CHATS chats of the user's computers stand in projects already."""


def ref(db, uid: str):
    return db.collection("users").document(uid).collection("chat_state").document(DOC)


def instructions_ref(db, uid: str, project_id: str):
    return db.collection("users").document(uid).collection("chat_state").document(f"project_{project_id}")


def clean_instructions(raw) -> str:
    """The text as stored: trimmed, "" for none. Raises ValueError for one
    that is too long or cannot be sent as UTF-8 (a lone surrogate)."""
    if not isinstance(raw, str):
        raise ValueError("Project instructions must be text.")
    text = raw.strip()
    text.encode("utf-8")
    if len(text) > MAX_INSTRUCTIONS_CHARS:
        raise ValueError(f"Project instructions exceed {MAX_INSTRUCTIONS_CHARS} characters.")
    return text


def clean_name(raw) -> str:
    """A project's name as stored: one line, no invisible marks, at most
    MAX_NAME_CHARS. "" where nothing is left."""
    if not isinstance(raw, str):
        return ""
    text = _CONTROL.sub(" ", unicodedata.normalize("NFC", raw))
    return " ".join(text.split())[:MAX_NAME_CHARS].strip()


def valid_id(value) -> bool:
    return isinstance(value, str) and bool(PROJECT_ID_RE.fullmatch(value))


def _entries(data) -> list[dict]:
    projects = []
    seen = set()
    for entry in (data or {}).get("projects") or []:
        if not isinstance(entry, dict) or not valid_id(entry.get("id")) or entry["id"] in seen:
            continue
        name = clean_name(entry.get("name"))
        if not name:
            continue
        seen.add(entry["id"])
        projects.append({"id": entry["id"], "name": name, "created_at": str(entry.get("created_at") or ""),
                         "instructions": entry.get("instructions") is True, **({"auto": True} if entry.get("auto") is True else {}),
                         **({"pinned_at": entry["pinned_at"]} if isinstance(entry.get("pinned_at"), str) and entry["pinned_at"] else {})})
    return projects[:MAX_PROJECTS]


def _plan_chats(data, projects) -> dict[str, str]:
    raw = (data or {}).get(PLAN_FIELD)
    known = {entry["id"] for entry in projects}
    return {chat: project for chat, project in raw.items()
            if isinstance(chat, str) and PLAN_CHAT_RE.fullmatch(chat) and project in known} if isinstance(raw, dict) else {}


def overview(db, uid: str) -> tuple[list[dict], dict[str, str]]:
    """The projects and where the chats of the user's computers stand in
    them, in the one read both come from."""
    snapshot = ref(db, uid).get()
    data = snapshot.to_dict() if snapshot.exists else {}
    projects = _entries(data)
    return projects, _plan_chats(data, projects)


def list_projects(db, uid: str) -> list[dict]:
    return overview(db, uid)[0]


def ids_in(db, uid: str, transaction) -> set[str]:
    """The account's project ids as ``transaction`` reads them, so a write
    that names a project fails over once the project is gone."""
    snapshot = persistence_guard._get(ref(db, uid), transaction)
    return {entry["id"] for entry in _entries(snapshot.to_dict() if snapshot.exists else {})}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _change(db, uid: str, change):
    """Runs ``change(projects, transaction) -> result`` on the account's list
    in one transaction fenced against the account's deletion, and stores the
    list ``change`` leaves, with the chats of the user's computers that stand
    in a project of it. ``change`` may write further documents."""
    return _change_all(db, uid, lambda projects, _, transaction: change(projects, transaction))


def _change_all(db, uid: str, change):
    from app.services import account_changes
    doc = ref(db, uid)
    told = {}

    def operation(transaction):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=transaction)
        snapshot = persistence_guard._get(doc, transaction)
        data = snapshot.to_dict() if snapshot.exists else {}
        projects, before = _entries(data), _entries(data)
        plan_chats = _plan_chats(data, projects)
        placed = dict(plan_chats)
        result = change(projects, plan_chats, transaction)
        # A project that is gone says it for its chats, too.
        moved = {chat: plan_chats.get(chat) for chat in {**placed, **plan_chats} if placed.get(chat) != plan_chats.get(chat)}
        kept = {entry["id"] for entry in projects}
        plan_chats = {chat: project for chat, project in plan_chats.items() if project in kept}
        persistence_guard._set(transaction, doc, {"projects": projects, "updated_at": _now(),
                                                  **({PLAN_FIELD: plan_chats} if plan_chats else {})})
        told.update(projects=projects if projects != before else None, moved=moved)
        return result

    result = persistence_guard._run_transaction(db, operation)
    if told["projects"] is not None:
        account_changes.changes.projects_changed(uid, told["projects"])
    for chat, project_id in told["moved"].items():
        account_changes.changes.place_changed(uid, chat, project_id)
    return result


def create(db, uid: str, name: str, *, project_id: str | None = None, auto: bool = False) -> dict:
    """``project_id``: the browser chose it, so that the project stands on the page before this is over, and a request
    that is sent again after a lost answer makes no second one. ``auto``: the name is only the beginning of a message."""
    name = clean_name(name)
    if not name:
        raise ValueError("A project needs a name.")
    project = {"id": project_id or "p_" + "".join(secrets.choice(_ID_ALPHABET) for _ in range(12)),
               "name": name, "created_at": _now(), "instructions": False, **({"auto": True} if auto else {})}

    def change(projects, _):
        for entry in projects:
            if entry["id"] == project["id"]:
                return dict(entry)
        if len(projects) >= MAX_PROJECTS:
            raise ProjectLimitReached("Project limit reached.")
        projects.append(project)
        return project

    return _change(db, uid, change)


def rename(db, uid: str, project_id: str, name: str, *, auto: bool = False) -> dict:
    """``auto``: the title of its chat, which counts only as long as nobody has named the project."""
    name = clean_name(name)
    if not name:
        raise ValueError("A project needs a name.")

    def change(projects, _):
        entry = _entry(projects, project_id)
        if not auto or entry.get("auto"):
            entry["name"] = name
            entry.pop("auto", None)
        return dict(entry)

    return _change(db, uid, change)


def name_by_first_chat(db, uid: str, project_id: str, bookmark_id: str, topic: str) -> bool:
    """``topic``: what this chat is about. It counts only while the project
    has no name of its own and holds no other chat, of either kind."""
    projects, plan_chats = overview(db, uid)
    if not any(entry["id"] == project_id and entry.get("auto") for entry in projects) or project_id in plan_chats.values():
        return False
    if any(chat.id != bookmark_id for chat in bookmarks_query(db, uid, project_id).limit(2).stream()):
        return False
    rename(db, uid, project_id, topic, auto=True)
    return True


def pin(db, uid: str, project_id: str, pinned: bool) -> dict:
    """Puts the project into the sidebar, below those already there, or takes
    it out. Asked again, a pinned one keeps its place."""
    def change(projects, _):
        entry = _entry(projects, project_id)
        if not pinned:
            entry.pop("pinned_at", None)
        elif not entry.get("pinned_at"):
            entry["pinned_at"] = _now()
        return dict(entry)

    return _change(db, uid, change)


def _entry(projects, project_id):
    for entry in projects:
        if entry["id"] == project_id:
            return entry
    raise ProjectNotFound("Project not found")


def valid_plan_chat(value) -> bool:
    return isinstance(value, str) and bool(PLAN_CHAT_RE.fullmatch(value))


def move_plan_chats(db, uid: str, chats: list[str], project_id: str | None) -> None:
    """Puts chats of the user's computers into a project, or (``None``) back
    among the others. Whether a computer still has them is not known here."""
    def change(projects, plan_chats, _):
        if project_id is None:
            for chat in chats:
                plan_chats.pop(chat, None)
            return
        _entry(projects, project_id)
        plan_chats.update(dict.fromkeys(chats, project_id))
        if len(plan_chats) > MAX_PLAN_CHATS:
            raise PlanChatLimitReached("Plan chat limit reached.")

    _change_all(db, uid, change)


def place_beside(db, uid: str, chat: str, other: str) -> bool:
    """Puts a chat of a user's computer into the project of the chat that
    began it. One that stands in a project already stays there. Returns whether
    that chat stands in one: False for a folder, but also before the page of a
    new chat has said where it belongs."""
    def change(projects, plan_chats, _):
        if other in plan_chats and chat not in plan_chats and len(plan_chats) < MAX_PLAN_CHATS:
            plan_chats[chat] = plan_chats[other]

    _, placed = overview(db, uid)
    if other in placed and chat not in placed:
        _change_all(db, uid, change)
    return other in placed


def load_instructions(db, uid: str, project_id: str) -> str:
    """"" for a project without any, also for one that is gone: its text
    leaves in the same transaction."""
    snapshot = instructions_ref(db, uid, project_id).get()
    text = (snapshot.to_dict() or {}).get("instructions") if snapshot.exists else ""
    return text if isinstance(text, str) else ""


def save_instructions(db, uid: str, project_id: str, text: str) -> dict:
    """Stores the project's text, or removes it when empty; returns the
    project's entry."""
    text = clean_instructions(text)
    doc = instructions_ref(db, uid, project_id)

    def change(projects, transaction):
        entry = _entry(projects, project_id)
        entry["instructions"] = bool(text)
        if text:
            persistence_guard._set(transaction, doc, {"instructions": text, "updated_at": _now()})
        else:
            persistence_guard._delete(transaction, doc)
        return dict(entry)

    return _change(db, uid, change)


def delete(db, uid: str, project_id: str) -> None:
    """Removes the project and its instructions, then lets its chats go back
    to the others (clear_bookmarks). Its chats stay."""
    def change(projects, transaction):
        projects.remove(_entry(projects, project_id))
        persistence_guard._delete(transaction, instructions_ref(db, uid, project_id))

    _change(db, uid, change)
    clear_bookmarks(db, uid, project_id)


def instructions_prompt(text: str | None) -> str:
    """The block of a run's system prompt for load_instructions' ``text``;
    None: they could not be read. "" leaves the prompt as it is without."""
    from app.services.prompt_defaults import AGENT_PROJECT_PROMPT, AGENT_PROJECT_UNAVAILABLE_PROMPT
    if text is None:
        return AGENT_PROJECT_UNAVAILABLE_PROMPT
    return AGENT_PROJECT_PROMPT.replace("{instructions}", text) if text else ""


class ProjectPageChat(BaseModel):
    title: str = Field(max_length=200)
    # A chat on a computer: consens' own agent cannot read it.
    chat_id: str | None = Field(default=None, max_length=32)
    gist: str = Field(default="", max_length=300)


class ProjectPage(BaseModel):
    name: str = Field(max_length=200)
    chats: list[ProjectPageChat] = Field(default_factory=list, max_length=5)


def page_note(page: ProjectPage) -> str:
    """What the user has before them where a chat of a project begins: "show
    me" means nothing without it. A computer's agent reads the same
    (connect/guide.mjs pageNote)."""
    from app.services.prompt_defaults import AGENT_PROJECT_PAGE_CHATS, AGENT_PROJECT_PAGE_PROMPT

    def quoted(words):
        return json.dumps(" ".join(words.split()), ensure_ascii=False)

    note = AGENT_PROJECT_PAGE_PROMPT.replace("{name}", quoted(page.name))
    if not page.chats:
        return note
    chats = "\n".join(
        f"- {quoted(chat.title)}" + (" (on the user's computer)" if chat.chat_id else "")
        + (f", its answer begins: {quoted(chat.gist)}" if chat.gist else "") for chat in page.chats)
    return note + AGENT_PROJECT_PAGE_CHATS.replace("{chats}", chats)


def of_chat(db, uid: str, chat_id: str) -> str | None:
    """The project a chat sits in, by its id alone (a side question knows
    the chat it is asked beside, not that chat's sidebar entry)."""
    query = (db.collection("users").document(uid).collection("bookmarks")
             .where(filter=FieldFilter("chat_id", "==", chat_id)).select([FIELD]).limit(1))
    for snapshot in query.stream():
        project_id = (snapshot.to_dict() or {}).get(FIELD)
        return project_id if valid_id(project_id) else None
    return None


def bookmarks_query(db, uid: str, project_id: str):
    """The bookmarks of one project: one equality filter, which Firestore's
    automatic single-field index serves (no ordering, see the router)."""
    return (db.collection("users").document(uid).collection("bookmarks")
            .where(filter=FieldFilter(FIELD, "==", project_id)))


def clear_bookmarks(db, uid: str, project_id: str) -> int:
    """Takes ``project_id`` off every bookmark that still names it; returns
    how many. Never raises: a chat left naming a deleted project shows among
    the others anyway (module docstring). An update, never a set: a chat
    deleted meanwhile is not made again."""
    try:
        snapshots = list(bookmarks_query(db, uid, project_id).select([FIELD]).limit(MAX_PROJECT_BOOKMARKS).stream())
    except Exception as exc:
        logging.warning("Project bookmarks not cleared category=%s", safe_exception(exc))
        return 0
    cleared = 0
    batch_of = getattr(db, "batch", None)
    for start in range(0, len(snapshots), _CLEAR_BATCH):
        chunk = snapshots[start:start + _CLEAR_BATCH]
        if callable(batch_of):
            try:
                batch = batch_of()
                for snapshot in chunk:
                    batch.update(snapshot.reference, {FIELD: None})
                batch.commit()
                cleared += len(chunk)
                continue
            except Exception as exc:
                # One chat deleted meanwhile fails the whole batch: each on its own.
                logging.info("Project bookmarks batch fell back category=%s", safe_exception(exc))
        for snapshot in chunk:
            try:
                snapshot.reference.update({FIELD: None})
                cleared += 1
            except Exception as exc:
                logging.info("Project bookmark not cleared category=%s", safe_exception(exc))
    return cleared
