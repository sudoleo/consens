"""Transactional quotas for user-controlled Firestore persistence.

The counters are deliberately stored outside user documents.  They bound both
the number of bookmark documents and their estimated serialized size, and make
feedback cooldowns survive process restarts and multi-instance deployments.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
from datetime import datetime, timedelta, timezone

from firebase_admin import firestore
from google.cloud.firestore_v1.base_query import FieldFilter


USAGE_COLLECTION = "persistence_usage"
# A backstop, not the limit users meet: that is the chat cap
# (chat_store.MAX_CHATS_PER_OWNER, one bookmark per chat), which refuses a new
# chat up front with a clear message. This one only refuses when the answer is
# already paid for, so it must sit well above the chat cap: bookmarks without a
# chat (Compare saves, older answers) count too. At 250 an account with 181
# chats and 87 older bookmarks got no sidebar entry for a finished Agent
# answer.
MAX_BOOKMARKS_PER_USER = 5000
MAX_BOOKMARK_DOCUMENT_BYTES = 750_000
# A daily user's bookmarks average about 14 kB, so 5000 of them need some
# 70 MB; the byte cap must not be the wall the count cap no longer is.
MAX_BOOKMARK_BYTES_PER_USER = 250_000_000
FEEDBACK_COOLDOWN_SECONDS = 30
MAX_FEEDBACK_PER_UTC_DAY = 10
VOTES_COLLECTION = "model_votes"
ACCOUNT_DELETION_JOBS_COLLECTION = "account_deletion_jobs"


class PersistenceLimitError(RuntimeError):
    """A per-account write limit. ``retry_after`` (whole seconds) is set for
    a limit that lifts by itself (the feedback cooldown and daily cap)."""

    def __init__(self, code: str, message: str, *, retry_after: int | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retry_after = None if retry_after is None else max(1, int(retry_after))


class AccountDeletionInProgress(RuntimeError):
    """Raised when a user-owned write races full-account deletion."""


class PersistenceConflictError(RuntimeError):
    """Raised when an optimistic resource-version guard no longer matches."""


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _owner_key(kind: str, uid: str) -> str:
    digest = hashlib.sha256(str(uid).encode("utf-8")).hexdigest()
    return f"{kind}-{digest}"


def _json_default(value):
    if isinstance(value, datetime):
        return value.isoformat()
    return "<server-value>"


def estimate_document_bytes(data: dict) -> int:
    return len(
        json.dumps(
            data,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            default=_json_default,
        ).encode("utf-8")
    )


def _deep_merge(current: dict, incoming: dict) -> dict:
    merged = dict(current)
    for key, value in incoming.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge(merged[key], value)
        else:
            merged[key] = value
    return merged


def _get(ref, transaction=None):
    try:
        return ref.get(transaction=transaction)
    except TypeError:
        # Compatibility for deliberately small unit-test doubles.  The real
        # Firestore DocumentReference accepts ``transaction=`` and returns one
        # DocumentSnapshot.  Transaction.get(ref), in contrast, returns a
        # generator in google-cloud-firestore 2.20.x and must not be used as a
        # snapshot.
        return ref.get()


def _get_together(refs, transaction):
    """``refs`` in one round trip inside the transaction, in their order."""
    from app.services.chat_store import read_together
    if getattr(transaction, "get_all", None) is None:
        return [_get(ref, transaction) for ref in refs]
    return read_together(refs, transaction)


def _set(transaction, ref, data, *, merge=False):
    if transaction is None:
        ref.set(data, merge=merge)
        return
    try:
        transaction.set(ref, data, merge=merge)
    except TypeError:
        transaction.set(ref, data)


def _delete(transaction, ref):
    if transaction is None:
        ref.delete()
    else:
        transaction.delete(ref)


def _run_transaction(db, operation):
    if hasattr(db, "run_transaction"):
        return db.run_transaction(operation)
    if not hasattr(db, "transaction"):
        # Lightweight unit fakes from older suites have no transaction API.
        return operation(None)
    # One completed browser run can enqueue up to six model snapshots followed by
    # the authoritative consensus snapshot. They all touch the same bookmark
    # and owner quota document, so the Firestore default retry budget is too
    # small when older clients still issue those writes concurrently.
    transaction = db.transaction(max_attempts=12)

    @firestore.transactional
    def run(tx):
        return operation(tx)

    return run(transaction)


def deletion_ref(db, uid: str):
    """The account's deletion tombstone, for a transaction that reads it
    together with its own documents (ensure_account_write_allowed)."""
    return db.collection(ACCOUNT_DELETION_JOBS_COLLECTION).document(str(uid or "").strip())


def ensure_account_write_allowed(
    *, uid: str, db, transaction=None, now: datetime | None = None, snapshot=None
) -> None:
    """Fence a user-owned write against the durable deletion tombstone.

    The tombstone read must share the Firestore transaction used for the
    mutation. If the write commits first, the later deletion sweep observes
    it; if deletion commits first, Firestore retries this transaction against
    the tombstone and the mutation is rejected. ``snapshot``: the tombstone
    (deletion_ref) as this transaction already read it, in one batch with
    its other documents.
    """
    uid = str(uid or "").strip()
    if not uid:
        raise ValueError("uid must not be empty")
    if snapshot is None:
        snapshot = _get(deletion_ref(db, uid), transaction)
    if not snapshot.exists:
        return
    deletion = snapshot.to_dict() or {}
    status = deletion.get("status")
    if status == "pending":
        raise AccountDeletionInProgress("Account deletion is in progress")
    if status != "completed":
        return
    expires_at = deletion.get("tombstone_expires_at")
    current = (now or utcnow()).astimezone(timezone.utc)
    if (
        not isinstance(expires_at, datetime)
        or expires_at.tzinfo is None
        or expires_at.astimezone(timezone.utc) > current
    ):
        raise AccountDeletionInProgress("Account deletion is in progress")


def _bookmark_bootstrap(bookmarks) -> tuple[int, int]:
    count = total_bytes = 0
    for snapshot in bookmarks.stream():
        data = snapshot.to_dict() or {}
        count += 1
        total_bytes += int(data.get("_quota_bytes") or estimate_document_bytes(data))
    return count, total_bytes


# Sidebar names that outlive later saves: generated (chat_titles.py) or
# given by the person (rename in the sidebar, bookmarks.py rename_bookmark).
KEPT_TITLE_SOURCES = ("generated", "user")


def _keep_generated_title(current: dict, patch: dict) -> dict:
    """A generated or user-given sidebar title outlives later saves.

    Every save of a run merges the opening question as ``title`` again; the
    title request can land between them. Checked inside the write so no
    interleaving can put the question back.
    """
    if current.get("title_source") in KEPT_TITLE_SOURCES and "title" in patch and "title_source" not in patch:
        return {key: value for key, value in patch.items() if key != "title"}
    return patch


# A settled chat (bookmarks.py settle_bookmark) leaves the sidebar list for
# the archive; ``archived_at`` orders the archive.
ARCHIVED_FIELD = "archived"
ARCHIVED_AT_FIELD = "archived_at"


# The inbox (chat_inbox.py): "done" or "failed" until somebody has read it,
# which turn it speaks of, how its answer begins, whether it failed because an
# allowance or a plan was used up, and when it was read.
NEWS_FIELD = "inbox_news"
NEWS_KEY_FIELD = "inbox_key"
NEWS_GIST_FIELD = "inbox_gist"
NEWS_SPENT_FIELD = "inbox_spent"
SEEN_AT_FIELD = "inbox_seen_at"
SNOOZE_FIELD = "snooze_until"
SNOOZE_VERSION = "snooze_version"
# What an answer left to the user to decide (agent_questions.py).
QUESTIONS_FIELD = "agent_questions"


def is_archived(data: dict) -> bool:
    return data.get(ARCHIVED_FIELD) is True


def archive_patch(archived: bool) -> dict:
    """Settling a chat also ends its news: somebody has dealt with it."""
    if not archived:
        return {ARCHIVED_FIELD: False, ARCHIVED_AT_FIELD: None}
    return {ARCHIVED_FIELD: True, ARCHIVED_AT_FIELD: utcnow(), NEWS_FIELD: ""}


def _keep_read(current: dict, patch: dict) -> dict:
    """One answer is saved more than once (when it stands, after its review,
    when it is recovered): read once, it stays read."""
    if patch.get(NEWS_KEY_FIELD) and patch[NEWS_KEY_FIELD] == current.get(NEWS_KEY_FIELD):
        return {key: value for key, value in patch.items() if key != NEWS_FIELD}
    return patch


def _answer_stood(current: dict, patch: dict) -> bool:
    """Whether the entry already holds an answer of the turn ``patch`` saves.
    A turn's entry is first made without one, when it starts."""
    responses = current.get("responses") if isinstance(current.get("responses"), dict) else {}
    return bool(patch.get("turn_id") and patch["turn_id"] == current.get("turn_id")
                and str(responses.get("consensus") or "").strip())


def _reopen_settled(current: dict, patch: dict) -> dict:
    """New content brings a settled chat back into the list.

    Only a save with an answer moves the chat's ``timestamp`` (the list's
    order); a pin, a move or a name does not. A follow-up asked from the
    archive, or an answer that lands after Settle, would otherwise go on in
    a chat the list does not show. An answer that already stood is saved
    again after its review and when it is recovered: nothing new. Checked
    inside the write, like the title.
    """
    if (is_archived(current) and "timestamp" in patch and ARCHIVED_FIELD not in patch
            and not _answer_stood(current, patch)):
        return {**patch, ARCHIVED_FIELD: False, ARCHIVED_AT_FIELD: None}
    return patch


# The sidebar list reads only these fields (bookmarks.py), never the up to
# 750 kB of answers. ``list_summary`` carries the counts it would otherwise
# derive from them and is rebuilt from the merged document on every write.
BOOKMARK_LIST_SUMMARY_FIELD = "list_summary"
_LIST_SUMMARY_IGNORED_RESPONSES = frozenset(
    # Older bookmarks still carry a source_verification report.
    {"consensus", "differences", "differences_data", "source_verification"}
)


def bookmark_list_summary(data: dict) -> dict:
    """Sidebar counts of one full bookmark document."""
    responses = data.get("responses") if isinstance(data.get("responses"), dict) else {}
    sources = data.get("sources")
    attachments = data.get("attachments")
    return {
        "has_consensus": bool(str(responses.get("consensus") or "").strip()),
        "model_count": sum(
            1 for key, value in responses.items()
            if key not in _LIST_SUMMARY_IGNORED_RESPONSES and str(value or "").strip()
        ),
        "source_count": len(sources) if isinstance(sources, list) else 0,
        "attachment_count": len(attachments) if isinstance(attachments, list) else 0,
    }


def stored_bookmark_list_summary(data: dict) -> dict | None:
    """The stored summary, or None for bookmarks written before it existed."""
    summary = data.get(BOOKMARK_LIST_SUMMARY_FIELD)
    if not isinstance(summary, dict) or not isinstance(summary.get("has_consensus"), bool):
        return None
    counts = ("model_count", "source_count", "attachment_count")
    if not all(isinstance(summary.get(key), int) and summary[key] >= 0 for key in counts):
        return None
    return {"has_consensus": summary["has_consensus"], **{key: summary[key] for key in counts}}


def _with_list_summary(current: dict, patch: dict) -> dict:
    merged = _deep_merge(current, patch)
    return {**patch, BOOKMARK_LIST_SUMMARY_FIELD: bookmark_list_summary(merged)}


def _effective_patch(current: dict, patch: dict) -> dict:
    patch = _keep_read(current, _reopen_settled(current, _keep_generated_title(current, patch)))
    # An ordinary completion can wait. A new failure or Settle invalidates
    # even an Undo that is still on its way from another device.
    if current.get(SNOOZE_FIELD) and (is_archived(patch) or patch.get(NEWS_FIELD) == "failed"):
        patch = {**patch, SNOOZE_FIELD: None}
    if SNOOZE_FIELD in patch:
        patch = {**patch, SNOOZE_VERSION: current.get(SNOOZE_VERSION, 0) + 1}
    return patch


def _merged_bookmark(current: dict, patch: dict) -> tuple[dict, int, int]:
    """``patch`` as one bookmark stores it, with the document's size before
    and after it."""
    effective = _with_list_summary(current, _effective_patch(current, patch))
    old_size = int(current.get("_quota_bytes") or estimate_document_bytes(current)) if current else 0
    merged = _deep_merge(current, effective)
    merged.pop("_quota_bytes", None)
    new_size = estimate_document_bytes(merged)
    if new_size > MAX_BOOKMARK_DOCUMENT_BYTES:
        raise PersistenceLimitError("bookmark_too_large", "Bookmark is too large.")
    return {**effective, "_quota_bytes": new_size}, old_size, new_size


class _UsageUnknown(Exception):
    """The account's bookmarks were never counted."""


def _tell_pages(uid: str, bookmark_id: str, data: dict | None) -> None:
    """The account's other open pages learn of a bookmark as it is stored now
    (None: deleted). It costs no read, and a save never fails over it."""
    from app.core.observability import safe_exception
    from app.services import account_changes
    try:
        if data is None:
            account_changes.changes.chat_gone(uid, bookmark_id)
        else:
            account_changes.changes.chat_changed(uid, bookmark_id, data)
    except Exception as exc:  # noqa: BLE001
        logging.warning("Open pages not told of a chat category=%s", safe_exception(exc))


def write_bookmark(*, uid: str, doc_ref, patch: dict, db, current_guard=None,
                   transaction_guard=None, guarded_ref=None) -> dict:
    """Merge one bookmark while enforcing persistent count/byte quotas.

    ``transaction_guard`` gets the transaction, and with ``guarded_ref`` that
    document as the transaction read it: named here it costs no round trip of
    its own."""
    stored = _write_bookmark(uid=uid, doc_ref=doc_ref, patch=patch, db=db, current_guard=current_guard,
                             transaction_guard=transaction_guard, guarded_ref=guarded_ref)
    _tell_pages(uid, doc_ref.id, stored)
    return stored


def _write_bookmark(*, uid: str, doc_ref, patch: dict, db, current_guard, transaction_guard, guarded_ref) -> dict:
    if not hasattr(db, "transaction") and not hasattr(db, "run_transaction"):
        # Explicit seam for the route-level tiny fakes. Production Firestore
        # always exposes transactions; quota-access failures on a capable
        # client are deliberately not caught and therefore fail closed.
        current_snapshot = _get(doc_ref)
        current = current_snapshot.to_dict() or {} if current_snapshot.exists else {}
        if current_guard is not None and not current_guard(current):
            raise PersistenceConflictError("Bookmark changed during the operation.")
        doc_ref.set(_with_list_summary(current, _effective_patch(current, patch)), merge=True)
        return _get(doc_ref).to_dict() or {}
    bookmarks = db.collection("users").document(uid).collection("bookmarks")
    usage_ref = db.collection(USAGE_COLLECTION).document(_owner_key("bookmarks", uid))
    bootstrap = None

    def persist(tx):
        deletion, current_snapshot, usage_snapshot, *guarded = _get_together(
            [deletion_ref(db, uid), doc_ref, usage_ref, *([guarded_ref] if guarded_ref is not None else [])], tx)
        ensure_account_write_allowed(uid=uid, db=db, transaction=tx, snapshot=deletion)
        if transaction_guard is not None:
            transaction_guard(tx, *guarded)
        if bootstrap is None and not usage_snapshot.exists:
            raise _UsageUnknown
        counted, counted_bytes = bootstrap or (0, 0)
        current = current_snapshot.to_dict() or {} if current_snapshot.exists else {}
        if current_guard is not None and not current_guard(current):
            raise PersistenceConflictError("Bookmark changed during the operation.")
        patch_with_size, old_size, new_size = _merged_bookmark(current, patch)
        usage = usage_snapshot.to_dict() or {} if usage_snapshot.exists else {}
        count = int(usage.get("bookmark_count") or counted)
        total = int(usage.get("bookmark_bytes") or counted_bytes)
        new_count = count + (0 if current_snapshot.exists else 1)
        new_total = max(0, total - old_size + new_size)
        if new_count > MAX_BOOKMARKS_PER_USER:
            raise PersistenceLimitError("bookmark_count_limit", "Bookmark limit reached.")
        if new_total > MAX_BOOKMARK_BYTES_PER_USER:
            raise PersistenceLimitError("bookmark_storage_limit", "Bookmark storage limit reached.")
        _set(tx, doc_ref, patch_with_size, merge=True)
        _set(tx, usage_ref, {
            "schema_version": 1,
            "bookmark_count": new_count,
            "bookmark_bytes": new_total,
            "updated_at": utcnow(),
        })

    try:
        _run_transaction(db, persist)
    except _UsageUnknown:
        bootstrap = _bookmark_bootstrap(bookmarks)
        _run_transaction(db, persist)
    # Firestore resolves transforms such as SERVER_TIMESTAMP only when the
    # transaction commits.  Returning the in-memory merge from ``persist``
    # would leak the Sentinel object into FastAPI's response encoder.  Read the
    # authoritative document after commit, matching the bookmark endpoint's
    # pre-quota contract and returning only persisted, JSON-safe values.
    stored_snapshot = _get(doc_ref)
    if not stored_snapshot.exists:
        raise RuntimeError("Bookmark disappeared after the transaction committed.")
    return stored_snapshot.to_dict() or {}


def mark_bookmark_seen(*, uid: str, doc_ref, turn_id: str, db) -> bool:
    """Somebody has the answer of ``turn_id`` in front of them. False where
    there is nothing to read any more, or something newer than that."""
    def apply(tx):
        ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        snapshot = _get(doc_ref, tx)
        current = snapshot.to_dict() or {} if snapshot.exists else {}
        if not current.get(NEWS_FIELD) or str(current.get(NEWS_KEY_FIELD) or "").partition(":")[0] != turn_id:
            return None
        patch = {NEWS_FIELD: "", SEEN_AT_FIELD: utcnow()}
        _set(tx, doc_ref, patch, merge=True)
        return {**current, **patch}

    stored = _run_transaction(db, apply)
    if stored is not None:
        _tell_pages(uid, doc_ref.id, stored)
    return stored is not None


# Whole bookmarks (up to MAX_BOOKMARK_DOCUMENT_BYTES each) are read for their
# size: this many at once keep a transaction's memory and time small.
BOOKMARKS_PER_TRANSACTION = 20


def mark_bookmarks(*, uid: str, doc_refs: list, patch: dict, db, transaction_guard=None) -> set[str]:
    """Merge one small ``patch`` (archived, a project) into up to
    BOOKMARKS_PER_TRANSACTION bookmarks at once, by write_bookmark's rules.
    Returns the ids it found; a bookmark deleted meanwhile is not made again."""
    from app.services.chat_store import read_together
    bookmarks = db.collection("users").document(uid).collection("bookmarks")
    usage_ref = db.collection(USAGE_COLLECTION).document(_owner_key("bookmarks", uid))
    bootstrap = _bookmark_bootstrap(bookmarks) if not _get(usage_ref).exists else (0, 0)

    def persist(tx):
        ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        if transaction_guard is not None:
            transaction_guard(tx)
        usage_snapshot, *snapshots = read_together([usage_ref, *doc_refs], tx)
        usage = usage_snapshot.to_dict() or {} if usage_snapshot.exists else {}
        found, grown, writes = {}, 0, []
        for ref, snapshot in zip(doc_refs, snapshots):
            if not snapshot.exists:
                continue
            current = snapshot.to_dict() or {}
            stored, old_size, new_size = _merged_bookmark(current, patch)
            grown += new_size - old_size
            found[ref.id] = _deep_merge(current, stored)
            writes.append((ref, stored))
        total = max(0, int(usage.get("bookmark_bytes") or bootstrap[1]) + grown)
        if total > MAX_BOOKMARK_BYTES_PER_USER:
            raise PersistenceLimitError("bookmark_storage_limit", "Bookmark storage limit reached.")
        for ref, stored in writes:
            _set(tx, ref, stored, merge=True)
        if writes:
            _set(tx, usage_ref, {
                "schema_version": 1,
                "bookmark_count": int(usage.get("bookmark_count") or bootstrap[0]),
                "bookmark_bytes": total,
                "updated_at": utcnow(),
            })
        return found

    found = _run_transaction(db, persist)
    for bookmark_id, stored in found.items():
        _tell_pages(uid, bookmark_id, stored)
    return set(found)


def delete_bookmark(*, uid: str, doc_ref, db) -> dict | None:
    deleted = _delete_bookmark(uid=uid, doc_ref=doc_ref, db=db)
    _tell_pages(uid, doc_ref.id, None)
    return deleted


def _delete_bookmark(*, uid: str, doc_ref, db) -> dict | None:
    if not hasattr(db, "transaction") and not hasattr(db, "run_transaction"):
        snapshot = _get(doc_ref)
        current = snapshot.to_dict() or {} if snapshot.exists else None
        doc_ref.delete()
        return current
    bookmarks = db.collection("users").document(uid).collection("bookmarks")
    usage_ref = db.collection(USAGE_COLLECTION).document(_owner_key("bookmarks", uid))
    usage_exists = _get(usage_ref).exists
    bootstrap = _bookmark_bootstrap(bookmarks) if not usage_exists else (0, 0)

    def remove(tx):
        ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        snapshot = _get(doc_ref, tx)
        if not snapshot.exists:
            return None
        current = snapshot.to_dict() or {}
        usage_snapshot = _get(usage_ref, tx)
        usage = usage_snapshot.to_dict() or {} if usage_snapshot.exists else {}
        size = int(current.get("_quota_bytes") or estimate_document_bytes(current))
        _delete(tx, doc_ref)
        _set(tx, usage_ref, {
            "schema_version": 1,
            "bookmark_count": max(
                0, int(usage.get("bookmark_count") or bootstrap[0]) - 1
            ),
            "bookmark_bytes": max(
                0, int(usage.get("bookmark_bytes") or bootstrap[1]) - size
            ),
            "updated_at": utcnow(),
        })
        return current

    return _run_transaction(db, remove)


def create_pro_beta_request(*, uid: str, doc_ref, payload: dict, db) -> bool:
    """Create one owner-bound waitlist row exactly once behind the delete fence."""

    def persist(tx):
        ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        if _get(doc_ref, tx).exists:
            return False
        _set(tx, doc_ref, payload)
        return True

    return bool(_run_transaction(db, persist))


def create_feedback(*, uid: str, feedback: dict, db, now: datetime | None = None) -> None:
    now = now or utcnow()
    day = now.astimezone(timezone.utc).date().isoformat()
    state_ref = db.collection(USAGE_COLLECTION).document(_owner_key("feedback", uid))
    feedback_ref = db.collection("feedback").document()

    def persist(tx):
        ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        snapshot = _get(state_ref, tx)
        state = snapshot.to_dict() or {} if snapshot.exists else {}
        last = state.get("last_submitted_at")
        if isinstance(last, datetime) and (now - last).total_seconds() < FEEDBACK_COOLDOWN_SECONDS:
            raise PersistenceLimitError(
                "feedback_cooldown", "Please wait before sending feedback again.",
                retry_after=math.ceil(FEEDBACK_COOLDOWN_SECONDS - (now - last).total_seconds()),
            )
        count = int(state.get("day_count") or 0) if state.get("day") == day else 0
        if count >= MAX_FEEDBACK_PER_UTC_DAY:
            midnight = datetime.combine(now.astimezone(timezone.utc).date() + timedelta(days=1),
                                        datetime.min.time(), tzinfo=timezone.utc)
            raise PersistenceLimitError(
                "feedback_daily_limit", "Daily feedback limit reached.",
                retry_after=math.ceil((midnight - now).total_seconds()),
            )
        _set(tx, feedback_ref, feedback)
        _set(tx, state_ref, {
            "schema_version": 1,
            "day": day,
            "day_count": count + 1,
            "last_submitted_at": now,
            "updated_at": now,
        })

    _run_transaction(db, persist)


def agent_best_model_choice(review) -> tuple[str | None, list[str]]:
    """The comparison model whose answer the judge found closest to an Agent
    answer, as a Model Pulse family label, plus the families that judge
    compared; (None, []) when there is no pick.

    Only a checked answer counts: the review succeeded or partly succeeded,
    and the pick comes from the check of the widest comparison (most answers)
    that names one. Such a pick is the Model Pulse vote (``source: "agent"``)
    of an Agent turn its judges checked; judges check no new Agent answers,
    and scripts/backfill_model_pulse.py reads the saved ones with this.
    """
    from app.core import config as cfg

    if not isinstance(review, dict) or review.get("status") not in {"succeeded", "partial"}:
        return None, []
    comparisons = {c.get("id"): c.get("answers") or [] for c in review.get("comparisons") or []}
    best, widest, field = None, -1, []
    for check in review.get("checks") or []:
        data = check.get("differences_data") if check.get("status") in {"succeeded", "partial"} else None
        model = str((data or {}).get("best_model") or "").strip()
        answers = comparisons.get(check.get("comparison_id"), [])
        if model and len(answers) >= 2 and len(answers) > widest:
            best, widest = model, len(answers)
            field = [str(a.get("provider_label") or a.get("provider") or "")
                     for a in answers if isinstance(a, dict)]
    if not best:
        return None, []
    best = cfg.LEADERBOARD_MODEL_ALIASES.get(best, best)
    return (best, field) if best in cfg.VALID_LEADERBOARD_MODELS else (None, [])


def _hash_uid(uid: str) -> str:
    return hashlib.sha256(str(uid).encode("utf-8")).hexdigest()


def delete_owner_data(uid: str, *, db) -> None:
    """Remove retry-safe quota state and per-run vote markers on deletion."""
    for kind in ("bookmarks", "feedback"):
        db.collection(USAGE_COLLECTION).document(_owner_key(kind, uid)).delete()
    # Das persistente AI-Memory-Edit-Budget liegt absichtlich ausserhalb des
    # User-Dokuments, wird bei der Kontoloeschung aber genauso entfernt.
    db.collection("memory_edit_usage").document(_hash_uid(uid)).delete()
    owner_hash = _hash_uid(uid)
    try:
        query = db.collection(VOTES_COLLECTION).where(
            filter=FieldFilter("owner_hash", "==", owner_hash)
        )
    except (AttributeError, TypeError):
        query = db.collection(VOTES_COLLECTION).where("owner_hash", "==", owner_hash)
    for snapshot in query.stream():
        snapshot.reference.delete()
