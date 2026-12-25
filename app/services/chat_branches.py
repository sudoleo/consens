"""Going on from an earlier answer in a chat of its own, and asking beside a
chat without disturbing it.

A **branch** is an ordinary new chat that starts with a copy of another
chat's messages up to one of its answers. Copied is what a reader sees and the
agent reads of a message (COPIED_FIELDS); what acted beyond the chat (a Watch,
a memory change, the workspace) belongs to the original and stays there. The
turns keep their ids, so files, documents and pictures of an answer are found
under the same names; a chat's own next message gets an id made from its chat
(chat_store._idempotent_turn_id), so none can meet a copied one.

A **side chat** (``side_of`` on its document) belongs to the chat it was
opened beside. It is a temporary chat (chat_store.create_chat): no sidebar
entry, no memory, gone a day after its last message. It copies nothing: each
of its messages reads the other chat as that stands now, then its own
messages (AgentRunStore.messages ``before``), and nothing of it is ever read
there. A chat has one at a time (``side_chat_id``), which goes when the chat
goes (ChatStore.request_chat_deletion). Kept, it becomes a branch: the other
chat's messages it knew, then its own.

A Watch whose chat is full **goes on** in a new one (``go_on``,
agent_watches.py): an ordinary chat again, which starts with the few messages
its next run builds on.
"""
from __future__ import annotations

import logging
import re

from firebase_admin import firestore

from app.core.observability import safe_exception
from app.services import persistence_guard
from app.services.agent_files import UPLOAD_KINDS
from app.services.agent_runs import early_marks, in_history
from app.services.agent_sessions import review_tail
from app.services.chat_store import (CHAT_STATUS_ACTIVE, TURN_PAGE_SIZE_MAX, ChatNotFound, TurnStatusConflict,
                                     branch_servers, latest_question_preview, turn_detail)

COPIED_FIELDS = frozenset({
    "schema_version", "status", "question", "mode", "execution_mode", "deep_search", "selected_models",
    "consensus_model", "created_at", "updated_at", "completed_at", "failed_at", "error_code", "attachments",
    "assistant_response", "consensus", "sources", "task_checks", "app_context",
    "agent_settings", "agent_activity", "agent_usage", "agent_finish_reason", "agent_reasoning_truncated",
    "agent_review", "agent_failure", "agent_wrap_up", "agent_holds", "made_images", "agent_work_record", "agent_history_summary",
    "agent_answer_fixed_at", "agent_answer_revision",
})
# Of the message's settings: what tied it to the chat it was sent in.
UNCOPIED_SETTINGS = frozenset({"temporary", "side", "watch_run"})
# A commit takes 10 MB; one turn is at most a document of 1 MB.
COPY_BYTES = 6 * 1024 * 1024
COPY_WRITES = 100

SIDE_NOTE = ("This is a side question: the user asks it beside the chat above, which goes on without it. That chat "
             "never sees this question or its answer unless the user takes it over. The workspace, documents and "
             "account settings are only available in that chat.")
SIDE_PENDING_NOTE = "In that chat the agent is still working on this message: {question}"
PENDING_QUESTION_CHARS = 1000


def _live(data):
    return bool(data) and data.get("status") == CHAT_STATUS_ACTIVE and data.get("execution_mode") == "agent"


def _turns(store, uid, chat_id):
    """Every turn of the chat as stored, oldest first."""
    cursor, found = "", []
    while True:
        page = store._list_turn_snapshots(uid, chat_id, limit=TURN_PAGE_SIZE_MAX, cursor=cursor)
        found.extend((snapshot.id, snapshot.to_dict() or {}) for snapshot in page["snapshots"])
        cursor = page["next_cursor"] or ""
        if not cursor:
            return found


def next_title(title):
    """The name of a branch: the chat's own with a number, as a second copy
    of a file is named."""
    from app.services.chat_store import normalize_title
    numbered = re.fullmatch(r"(.*\S) \((\d{1,3})\)", str(title or "").strip())
    base, number = (numbered.group(1), int(numbered.group(2)) + 1) if numbered else (str(title or "").strip(), 2)
    if not base:
        return ""
    suffix = f" ({number})"
    try:
        return normalize_title(base + suffix)
    except ValueError:
        return normalize_title(base[:100].rstrip() + suffix)


def _copied(turn, position, source_chat, through):
    copy = {key: value for key, value in turn.items() if key in COPIED_FIELDS}
    if review_tail(turn):
        # The answer stands, but only the original receives later reviews.
        copy.update(status="completed", completed_at=turn["agent_answer_fixed_at"])
        review = turn.get("agent_review") or {}
        if review.get("status") in {"required", "running"}:
            copy["agent_review"] = {**review, "status": "partial" if early_marks(review) else "failed"}
    settings = turn.get("agent_settings")
    if isinstance(settings, dict):
        copy["agent_settings"] = {key: value for key, value in settings.items() if key not in UNCOPIED_SETTINGS}
    summary = copy.get("agent_history_summary")
    if isinstance(summary, dict):
        copy["agent_history_summary"] = {**summary, "through": through(summary.get("through"))}
    # Its work log and its helpers' messages stay in one place
    # (routers/agent.py _details_home reads them there while they exist).
    return {**copy, "position": position, "copied_from": turn.get("copied_from") or source_chat}


def _write_all(store, uid, chat_id, writes, sources):
    """``(ref, document)`` pairs into the new chat, in as many commits as they need."""
    chat_ref = store._chat_ref(uid, chat_id)

    def commit(batch, *, first):
        def operation(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=store.db, transaction=tx)
            if not _live(chat_ref.get(transaction=tx).to_dict()):
                raise ChatNotFound("Chat not found")
            if first:
                # A Google turn may have arrived while reading the source.
                # Its rules must apply from the first copied message on.
                google, servers = False, []
                for source in sources:
                    data = store._chat_ref(uid, source).get(transaction=tx).to_dict()
                    if not _live(data):
                        raise ChatNotFound("Chat not found")
                    google = google or bool(data.get("google_data"))
                    if len(sources) == 1:
                        servers = branch_servers(data)
                if google:
                    tx.update(chat_ref, {"google_data": True})
                elif servers:
                    tx.update(chat_ref, {"mcp_servers": servers})
            for ref, document in batch:
                tx.set(ref, document)
        store._transaction(operation)

    batch, size, first = [], 0, True
    for ref, document in writes:
        weight = persistence_guard.estimate_document_bytes(document)
        if batch and (size + weight > COPY_BYTES or len(batch) >= COPY_WRITES):
            commit(batch, first=first)
            batch, size, first = [], 0, False
        batch.append((ref, document))
        size += weight
    if batch:
        commit(batch, first=first)


def _attached(store, uid, source_chat, target_chat, turns, *, lasting=False):
    """The files and documents of the copied messages, as records of the new
    chat over the same stored bytes (``linked``, agent_files.delete): a
    branch takes nothing of the account's storage. They end where the
    original's end: with their 30 days, or with the chat they were made in.
    ``lasting``: also what the user added anywhere in the chat, and every
    document as it stands, without its earlier versions."""
    turn_ids = {turn_id for turn_id, _ in turns}
    sent = {file_id for _, turn in turns for file_id in (turn.get("agent_settings") or {}).get("file_ids") or []}
    source, target = store._chat_ref(uid, source_chat), store._chat_ref(uid, target_chat)
    writes, documents = [], {}
    files = [(snapshot, snapshot.to_dict() or {}) for snapshot in source.collection("files").stream()]
    newest = {}
    for _, data in files if lasting else ():
        if data.get("kind") == "document":
            newest[data.get("document_id")] = max(newest.get(data.get("document_id"), 0), int(data.get("version") or 0))

    def wanted(file_id, data):
        if file_id in sent or data.get("turn_id") in turn_ids:
            return True
        if data.get("kind") == "document":
            return int(data.get("version") or 0) == newest.get(data.get("document_id"))
        return lasting and data.get("kind", "upload") in UPLOAD_KINDS
    for snapshot, data in files:
        if data.get("status") not in {"ready", "partial"} or not wanted(snapshot.id, data):
            continue
        writes.append((target.collection("files").document(snapshot.id), {**data, "linked": True}))
        if data.get("kind") == "document" and data.get("document_id"):
            documents[data["document_id"]] = max(documents.get(data["document_id"], 0), int(data.get("version") or 0))
    for document_id, version in documents.items():
        ref = source.collection("documents").document(document_id)
        manifest = ref.get().to_dict() or {}
        if not manifest:
            continue
        copy = target.collection("documents").document(document_id)
        writes.append((copy, {**{key: value for key, value in manifest.items()
                                 if key not in {"operation", "writing_until"}}, "version": version}))
        for number in range(version if lasting else 1, version + 1):
            saved = ref.collection("versions").document(str(number)).get()
            if saved.exists:
                writes.append((copy.collection("versions").document(str(number)), saved.to_dict()))
    return writes


def _made(store, uid, parts, title, selection, *, lasting=False):
    """A new chat with the turns of ``parts``, (chat, its turns) one after
    another. Returns its id and title, and its newest turn's id."""
    created = store.create_chat(uid, title=title, execution_mode="agent")
    new_id = created["id"]
    try:
        writes, position, newest = [], 0, None
        for source_chat, turns in parts:
            offset, positions = position, [turn["position"] for _, turn in turns]

            def through(old, offset=offset, positions=positions):
                return offset + sum(1 for item in positions if type(old) is int and item <= old)
            for found, turn in turns:
                position += 1
                newest = (found, turn)
                writes.append((store._turn_ref(uid, new_id, found), _copied(turn, position, source_chat, through)))
            writes.extend(_attached(store, uid, source_chat, new_id, turns, lasting=lasting))
        _write_all(store, uid, new_id, writes, [source for source, _ in parts])

        def finish(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=store.db, transaction=tx)
            ref = store._chat_ref(uid, new_id)
            if not _live(ref.get(transaction=tx).to_dict()):
                raise ChatNotFound("Chat not found")
            tx.update(ref, {
                "turn_count": position, "latest_question": latest_question_preview(newest[1]["question"]),
                "updated_at": firestore.SERVER_TIMESTAMP, "agent_turn_id": newest[0],
                **({"agent_selection": selection} if selection else {}),
            })
        store._transaction(finish)
    except Exception:
        # Half a chat is none: it would open without its beginning.
        try:
            store.delete_chat(uid, new_id)
        except Exception as cleanup:
            logging.warning("Chat branch cleanup failed category=%s", safe_exception(cleanup))
        raise
    return {"id": new_id, "title": created["title"]}, newest[0]


def go_on(store, uid, chat_id, turn_ids, *, title="", selection=None):
    """A new chat for what no longer fits into ``chat_id``: it starts with the
    turns ``turn_ids`` of it, and has the files the user added there and its
    documents as they stand. Returns what ``branch`` does."""
    if not _live(store._chat_ref(uid, chat_id).get().to_dict()):
        raise ChatNotFound("Chat not found")
    turns = []
    for turn_id in turn_ids:
        snapshot = store._turn_ref(uid, chat_id, turn_id).get()
        if snapshot.exists:
            turns.append((turn_id, snapshot.to_dict() or {}))
    if not turns:
        raise ChatNotFound("Turn not found")
    return _made(store, uid, [(chat_id, turns)], next_title(title), selection, lasting=True)


def branch(store, uid, chat_id, turn_id=None):
    """A new chat that starts with the messages of ``chat_id`` up to the turn
    ``turn_id`` (its newest finished one without it). Returns ``(chat, turn)``:
    the new chat's id and title, and its newest turn's id. Raises ChatNotFound
    without such a chat or turn, TurnStatusConflict for a turn still running
    and for a temporary chat, which leaves nothing behind."""
    data = store._chat_ref(uid, chat_id).get().to_dict() or {}
    if not _live(data):
        raise ChatNotFound("Chat not found")
    side_of = data.get("side_of")
    if data.get("temporary") is True and not side_of:
        raise TurnStatusConflict("A temporary chat is not kept")
    own = _turns(store, uid, chat_id)
    if turn_id is not None:
        chosen = next((turn for found, turn in own if found == turn_id), None)
        if chosen is None:
            raise ChatNotFound("Turn not found")
        if not in_history(chosen):
            raise TurnStatusConflict("This answer is still being written")
        own = [(found, turn) for found, turn in own if turn["position"] <= chosen["position"]]
    own = [(found, turn) for found, turn in own if in_history(turn)]
    if not own:
        raise ChatNotFound("Turn not found")
    parts, title = [(chat_id, own)], data.get("title")
    if side_of:
        parent = store._chat_ref(uid, side_of).get().to_dict() or {}
        if not _live(parent):
            raise ChatNotFound("Chat not found")
        if parent.get("temporary") is True:
            raise TurnStatusConflict("A temporary chat is not kept")
        # As much of the other chat as the newest side question knew.
        known = max((int(((turn.get("agent_settings") or {}).get("side") or {}).get("position") or 0) for _, turn in own))
        before = [(found, turn) for found, turn in _turns(store, uid, side_of)
                  if turn["position"] <= known and in_history(turn)]
        parts, title = [(side_of, before), *parts], parent.get("title")

    return _made(store, uid, parts, next_title(title), data.get("agent_selection"))


def open_side(store, uid, chat_id, *, fresh=False):
    """The side chat of ``chat_id``, made if it has none; ``fresh``: a new one
    in its place. Returns ``(side chat id, replaced id or None)``: the caller
    runs the replaced one's deletion (ChatStore.run_chat_deletion)."""
    parent_ref = store._chat_ref(uid, chat_id)
    parent = parent_ref.get().to_dict() or {}
    if not _live(parent):
        raise ChatNotFound("Chat not found")
    if parent.get("side_of"):
        raise TurnStatusConflict("A side chat has none of its own")
    current = parent.get("side_chat_id")
    if current and not fresh and _live(store._chat_ref(uid, current).get().to_dict()):
        return current, None
    side = store.create_chat(uid, title="", execution_mode="agent", temporary=True, side_of=chat_id)["id"]

    def attach(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=store.db, transaction=tx)
        data = parent_ref.get(transaction=tx).to_dict() or {}
        if not _live(data):
            raise ChatNotFound("Chat not found")
        previous = data.get("side_chat_id")
        # A concurrent tab may already have sent its first question.
        if previous and not fresh and _live(store._chat_ref(uid, previous).get(transaction=tx).to_dict()):
            return previous, None
        tx.update(parent_ref, {"side_chat_id": side})
        return side, previous
    try:
        selected, replaced = store._transaction(attach)
    except Exception:
        store.delete_chat(uid, side)
        raise
    if selected != side:
        store.delete_chat(uid, side)
        return selected, None
    if replaced:
        try:
            store.request_chat_deletion(uid, replaced)
        except ChatNotFound:
            replaced = None
    return side, replaced


def side_view(store, uid, chat_id):
    """The side chat of ``chat_id`` with its messages for the page, or None."""
    parent = store._chat_ref(uid, chat_id).get().to_dict() or {}
    if not _live(parent):
        raise ChatNotFound("Chat not found")
    side = parent.get("side_chat_id")
    if not side:
        return None
    ref = store._chat_ref(uid, side)
    if not _live(ref.get().to_dict()):
        return None
    # The panel loads one page. It must include the current run to resume it.
    newest = ref.collection("turns").order_by("position", direction=firestore.Query.DESCENDING)
    turns = [turn_detail(row.id, row.to_dict(), {}) for row in newest.limit(TURN_PAGE_SIZE_MAX).stream()
             if not (row.to_dict() or {}).get("replaced_by")]
    return {"chat_id": side, "turns": turns[::-1]}


class Beside:
    """The chat a side question is asked beside, as it stands when it is sent."""

    def __init__(self, store, uid, chat_id):
        self.chat_id = chat_id
        cursor, turns = "", []
        while True:
            page = store.history_page(uid, chat_id, cursor, checked=True)
            turns.extend(snapshot.to_dict() or {} for snapshot in page["snapshots"])
            cursor = page.get("next_cursor") or ""
            if not cursor:
                break
        # Check the parent's lifetime and Google rules after the last page:
        # another tab may have added Google data while the history was read.
        self.data = store._chat_ref(uid, chat_id).get().to_dict() or {}
        if not _live(self.data):
            raise ChatNotFound("Chat not found")
        self.turns = [turn for turn in turns if in_history(turn)]
        self.position = max((turn["position"] for turn in self.turns), default=0)
        newest = turns[-1] if turns else {}
        self.pending = "" if not newest or in_history(newest) else str(newest.get("question") or "")

    @property
    def google_data(self):
        return bool(self.data.get("google_data"))

    def note(self):
        """For the question's app context."""
        return SIDE_NOTE + ("\n" + SIDE_PENDING_NOTE.format(question=self.pending[:PENDING_QUESTION_CHARS])
                            if self.pending else "")
