"""Firestore-backed lifecycle helpers for Consensus Watch."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from firebase_admin import firestore
from google.cloud.firestore_v1.base_query import FieldFilter

import app.core.config as cfg
from app.core.entitlements import TIER_PRO
from app.core.security import db_firestore
from app.services.source_catalog import canonical_source_url
from app.services import (
    drift_signal, notification_outbox, opinion_map, persistence_guard, share_snapshots,
    source_links, watch_images, watch_symbols,
)


WATCHES_COLLECTION = "watches"
WATCH_INTERVALS = {
    "daily": timedelta(days=1),
    "weekly": timedelta(days=7),
    "monthly": timedelta(days=30),
}
# Statuses an owner can set. "paused_error" (three failed runs) and
# "resolved" (the goal was met on evidence) are set by the scheduler only.
WATCH_STATUSES = {"active", "paused"}
WATCH_STATUS_RESOLVED = "resolved"
WATCH_EMAIL_MODES = {"changes_only", "condition", "every_run"}
WATCH_WEEKDAYS = (
    "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
)
WATCH_CONDITION_MAX_CHARS = 500
# "Details": what the owner wants or rules out ("new, from a shop, no private
# sellers"). Every search and the goal check read it; the goal stays the event.
WATCH_REQUIREMENTS_MAX_CHARS = 500
# Matches the owner turned down with "Not what I wanted"; they never meet the
# goal again. The newest are kept.
WATCH_REJECTED_MAX = 10
WATCH_QUESTION_MIN_CHARS = 8
WATCH_RUN_TIME_RE = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
UNSUBSCRIBE_MAX_AGE_DAYS = 90
WATCH_LEASE_MINUTES = 15
WORKER_LEASE_MINUTES = 29
RUNTIME_COLLECTION = "watch_runtime"
WATCH_HISTORY_POINTS = 16
WATCH_EVENT_CHECKED = "watch.checked"
WATCH_EVENT_CHANGED = "watch.changed"
WATCH_EVENT_CONDITION_MET = "watch.condition_met"
WATCH_EVENT_CONFIRMING = "watch.confirming"
WATCH_EVENT_RUN_FAILED = "watch.run_failed"
WATCH_STATE_COLLECTION = "watch_state"
WATCH_UNIQUES_COLLECTION = "watch_uniques"


def _where_equal(collection, field: str, value):
    """Use the current Firestore filter API with mock-compatible fallback."""
    try:
        return collection.where(filter=FieldFilter(field, "==", value))
    except TypeError:
        return collection.where(field, "==", value)


def _run_transaction(db, operation):
    fake_runner = getattr(db, "run_transaction", None)
    if callable(fake_runner):
        return fake_runner(operation)
    from firebase_admin import firestore

    transaction = db.transaction(max_attempts=12)

    @firestore.transactional
    def run(tx):
        return operation(tx)

    return run(transaction)


def _owner_state_ref(db, uid: str):
    return (
        db.collection("users").document(uid).collection(WATCH_STATE_COLLECTION)
        .document("quota")
    )


def _unique_ref(db, uid: str, uniqueness_key: str):
    digest = hashlib.sha256(
        f"{uid}\0{uniqueness_key}".encode("utf-8")
    ).hexdigest()
    return (
        db.collection("users").document(uid).collection(WATCH_UNIQUES_COLLECTION)
        .document(digest)
    )


def _safe_count(value) -> int:
    return value if isinstance(value, int) and value >= 0 else 0


class WatchError(Exception):
    """``details`` are extra fields of the JSON error (e.g. the ``watch_id``
    of the watch that already asks a question)."""

    def __init__(self, code: str, message: str, *, details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = dict(details or {})


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _watch_id() -> str:
    return secrets.token_urlsafe(18).replace("-", "").replace("_", "")[:24]


def validate_interval(interval, tier) -> str:
    normalized = str(interval or "").strip().lower()
    if normalized not in WATCH_INTERVALS:
        raise WatchError("invalid_interval", "Interval must be daily, weekly, or monthly.")
    if normalized == "daily" and not cfg.is_watch_daily_allowed(tier):
        raise WatchError(
            "pro_required",
            "Daily watches require Plus or Pro."
            if cfg.watch_plus_daily_allowed()
            else "Daily watches require Pro.",
        )
    return normalized


def validate_email_mode(value) -> str:
    normalized = str(value or "changes_only").strip().lower()
    if normalized not in WATCH_EMAIL_MODES:
        raise WatchError(
            "invalid_email_mode",
            "Email mode must be changes_only, condition, or every_run.",
        )
    return normalized


def validate_notification_channel(value, name: str) -> bool:
    if not isinstance(value, bool):
        raise WatchError("invalid_notification_channel", f"{name} must be true or false.")
    return value


def validate_condition(value, *, required=False) -> str:
    condition = " ".join(str(value or "").split()).strip()
    if required and not condition:
        raise WatchError("invalid_condition", "Enter a condition for this watch.")
    if len(condition) > WATCH_CONDITION_MAX_CHARS:
        raise WatchError(
            "invalid_condition",
            f"Condition must be at most {WATCH_CONDITION_MAX_CHARS} characters.",
        )
    return condition


def condition_hash(condition: str) -> str:
    normalized = validate_condition(condition)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest() if normalized else ""


def validate_requirements(value) -> str:
    requirements = " ".join(str(value or "").split()).strip()
    if len(requirements) > WATCH_REQUIREMENTS_MAX_CHARS:
        raise WatchError(
            "invalid_requirements",
            f"Details must be at most {WATCH_REQUIREMENTS_MAX_CHARS} characters.",
        )
    return requirements


def goal_hash(condition: str, requirements: str = "") -> str:
    """Identity of a goal as it is judged: the event plus the owner's details.

    Without details it is ``condition_hash``, so goals stored before details
    existed keep their history. New details make it a new goal: earlier "met"
    verdicts no longer count, and a resolved watch may reopen with them.
    """
    goal = condition_hash(condition)
    details = " ".join(str(requirements or "").split())
    if not goal or not details:
        return goal
    return hashlib.sha256(f"{goal}\0{details}".encode("utf-8")).hexdigest()


def _serialize_rejected(value) -> list[dict]:
    items = []
    for item in value if isinstance(value, list) else []:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        if not url.startswith(("https://", "http://")):
            continue
        items.append({"url": url[:2000], "title": str(item.get("title") or "")[:240]})
    return items[-WATCH_REJECTED_MAX:]


def _with_rejected(existing, sources) -> list[dict]:
    """Add a resolution's sources to the rejected list, newest last, no repeats."""
    merged = {}
    for item in [*_serialize_rejected(existing), *_serialize_rejected(sources)]:
        key = canonical_source_url(item["url"])
        merged.pop(key, None)
        merged[key] = item
    return list(merged.values())[-WATCH_REJECTED_MAX:]


def validate_run_schedule(run_time, timezone_name) -> tuple[str, str]:
    """Validate an optional local HH:MM + IANA timezone pair."""
    run_time = str(run_time or "").strip()
    timezone_name = str(timezone_name or "").strip()
    if not run_time and not timezone_name:
        return "", ""
    if not WATCH_RUN_TIME_RE.fullmatch(run_time):
        raise WatchError("invalid_run_time", "Run time must use HH:MM in 24-hour format.")
    if not timezone_name or len(timezone_name) > 64:
        raise WatchError("invalid_timezone", "A valid timezone is required.")
    try:
        ZoneInfo(timezone_name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise WatchError("invalid_timezone", "A valid IANA timezone is required.") from exc
    return run_time, timezone_name


def validate_run_weekday(value, interval: str, *, has_run_time: bool) -> str:
    """Validate the optional local weekday used by weekly schedules."""
    normalized = str(value or "").strip().lower()
    if not normalized:
        return ""
    if interval != "weekly":
        raise WatchError("invalid_run_weekday", "A run day can only be set for weekly watches.")
    if normalized not in WATCH_WEEKDAYS:
        raise WatchError("invalid_run_weekday", "Run day must be Monday through Sunday.")
    if not has_run_time:
        raise WatchError("invalid_run_weekday", "A weekly run day requires a run time.")
    return normalized


def next_scheduled_run(interval: str, run_time: str, timezone_name: str, run_weekday="", *,
                       now: datetime, previous_scheduled: datetime | None = None) -> datetime:
    """Advance by the existing interval while keeping the selected local time."""
    delta = WATCH_INTERVALS[interval]
    run_time, timezone_name = validate_run_schedule(run_time, timezone_name)
    run_weekday = validate_run_weekday(run_weekday, interval, has_run_time=bool(run_time))
    if not run_time:
        return now + delta
    zone = ZoneInfo(timezone_name)
    reference = previous_scheduled if isinstance(previous_scheduled, datetime) else now
    local_reference = reference.astimezone(zone)
    hour, minute = (int(part) for part in run_time.split(":"))
    if interval == "weekly" and run_weekday:
        target_weekday = WATCH_WEEKDAYS.index(run_weekday)
        days_ahead = (target_weekday - local_reference.weekday()) % 7
        if isinstance(previous_scheduled, datetime) and days_ahead == 0:
            days_ahead = 7
        candidate_date = local_reference.date() + timedelta(days=days_ahead)
        step = timedelta(days=7)
    else:
        candidate_date = (local_reference + delta).date()
        step = delta
    while True:
        local_candidate = datetime.combine(candidate_date, time(hour, minute), tzinfo=zone)
        candidate = local_candidate.astimezone(timezone.utc)
        if candidate > now:
            return candidate
        candidate_date += step


def _serialize_resolution(value) -> dict | None:
    if not isinstance(value, dict) or not value.get("run_id"):
        return None
    at = value.get("at")
    return {
        "run_id": str(value.get("run_id") or ""),
        "at": at.isoformat() if isinstance(at, datetime) else "",
        "condition": str(value.get("condition") or "")[:WATCH_CONDITION_MAX_CHARS],
        "requirements": str(value.get("requirements") or "")[:WATCH_REQUIREMENTS_MAX_CHARS],
        "reason": str(value.get("reason") or "")[:400],
        "sources": _evidence_list(value.get("sources")),
    }


def _serialize_probe(value) -> dict | None:
    if not isinstance(value, dict) or not isinstance(value.get("at"), datetime):
        return None
    return {
        "at": value["at"].isoformat(),
        "outcome": str(value.get("outcome") or "")[:20],
        "summary": str(value.get("summary") or "")[:300],
        "sources": _evidence_list(value.get("sources")),
    }


def _serialize_key_links(value) -> list[dict]:
    """Direktlinks fürs Dashboard: nur http(s), höchstens drei."""
    links = []
    for item in value if isinstance(value, list) else []:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        if not url.startswith(("https://", "http://")):
            continue
        links.append({
            "url": url[:2000],
            "title": str(item.get("title") or "")[:200],
            "domain": str(item.get("domain") or "")[:120],
        })
    return links[:source_links.MAX_CARD_LINKS]


def goal_state(data: dict) -> str:
    """Wie es um das Ziel steht: reached | confirming | not_met | unclear | pending.

    ``last_condition_status`` hält nur ein klares met/not_met. Hat ein Check
    das aktuelle Ziel bewertet, aber keine Antwort gefunden (``unknown``),
    ist es "unclear" -- nicht "pending", denn geprüft wurde es. Leer ohne Ziel.
    """
    goal = str(data.get("condition") or "")
    if not goal:
        return ""
    if data.get("status") == WATCH_STATUS_RESOLVED:
        return "reached"
    status = data.get("last_condition_status")
    if status == "met":
        return "confirming"
    if status == "not_met":
        return "not_met"
    current_goal = goal_hash(goal, data.get("requirements") or "")
    points = data.get("history_points")
    for point in reversed(points if isinstance(points, list) else []):
        if isinstance(point, dict) and point.get("condition_hash") == current_goal:
            # Ein met/not_met hier, aber leerer Status: das Ziel wurde seitdem
            # neu gesetzt (gleicher Text) und noch nicht wieder geprüft.
            return "unclear" if point.get("condition_status") == "unknown" else "pending"
    return "pending"


def _serialize_watch(watch_id: str, data: dict, share: dict | None = None, *,
                     now: datetime | None = None) -> dict:
    def iso(value):
        return value.isoformat() if isinstance(value, datetime) else ""

    now = now or utcnow()
    active = (data.get("status") or "paused") == "active"
    claimed_until = data.get("claimed_until")
    next_run_at = data.get("next_run_at")
    share_id = str(data.get("share_id") or "")
    share = share or {}
    slug = str(share.get("slug") or data.get("share_slug") or "")
    visibility = str(share.get("visibility") or data.get("visibility") or "public")
    baseline_agreement = (share.get("differences_data") or {}).get("agreement") or {}
    baseline_agreement_score = baseline_agreement.get("score")
    return {
        # Google-Listing-Status der Seite (Quelle: Share-Doc) fürs Dashboard.
        "indexed": bool(share.get("indexed")),
        "index_requested": bool(share.get("index_requested")),
        "index_eligible": bool(share.get("index_eligible")),
        "id": watch_id,
        "share_id": share_id,
        "share_path": share_snapshots.share_path("" if visibility == "private" else slug, share_id),
        # The whole question: the page clamps it, so a cut never ends inside
        # a word (creation bounds it to share_snapshots.MAX_QUESTION_CHARS).
        "question": str(share.get("question") or data.get("question") or ""),
        "interval": data.get("interval") or "weekly",
        "model_tier": "free" if data.get("model_tier") == "free" else "account",
        "run_weekday": str(data.get("run_weekday") or ""),
        "run_time": str(data.get("run_time") or ""),
        "timezone": str(data.get("timezone") or ""),
        "email_mode": data.get("email_mode") or "changes_only",
        # Legacy watches predate channel switches and remain e-mail enabled.
        "email_enabled": data.get("email_enabled") is not False,
        "telegram_enabled": data.get("telegram_enabled") is True,
        "telegram_muted_until": iso(data.get("telegram_muted_until")),
        "condition": str(data.get("condition") or ""),
        # Owner-only: the public page shows the goal, never these.
        "requirements": str(data.get("requirements") or ""),
        "rejected_sources": _serialize_rejected(data.get("rejected_sources")),
        "last_condition_status": data.get("last_condition_status"),
        "goal_state": goal_state(data),
        "visibility": visibility,
        "status": data.get("status") or "paused",
        "next_run_at": iso(data.get("next_run_at")),
        # A check holds its lease while it runs; the dashboard says "Checking
        # now" instead of a next check in the past. "due": the time has come
        # and the scheduler will pick it up.
        "checking": bool(
            active and isinstance(claimed_until, datetime) and claimed_until > now
        ),
        "due": bool(active and isinstance(next_run_at, datetime) and next_run_at <= now),
        "last_run_at": iso(data.get("last_run_at")),
        "last_agreement_score": data.get("last_agreement_score"),
        "baseline_agreement_score": (
            baseline_agreement_score
            if isinstance(baseline_agreement_score, (int, float)) else None
        ),
        "last_successful_run_id": str(data.get("last_successful_run_id") or ""),
        "last_trigger": "changed" if data.get("last_trigger") == "changed" else "stable",
        "last_signal": str(data.get("last_signal") or ""),
        "accepted_run_id": standing_run_id(data),
        "last_change_summary": str(data.get("last_change_summary") or "")[:400],
        "last_drift_score": data.get("last_drift_score"),
        "last_event_type": str(data.get("last_event_type") or ""),
        "resolution": _serialize_resolution(data.get("resolution")),
        "last_probe": _serialize_probe(data.get("last_probe")),
        "query_first": data.get("query_first") is True,
        "image": watch_images.image_view(watch_id, data),
        # Woran man die Watch ohne Bild erkennt (nur Dashboard).
        "symbol": watch_symbols.clean_symbol(data.get("symbol")),
        "key_links": _serialize_key_links(data.get("key_links")),
        "awaiting_first_run": bool(
            share.get("awaiting_first_watch_run")
            and not data.get("last_successful_run_id")
        ),
        "created_at": iso(data.get("created_at")),
    }


def _owned_active_share(uid: str, share_id: str, db) -> dict:
    share = share_snapshots.get_share(share_id, db=db)
    if not share or share.get("status") != "active":
        raise WatchError("not_found", "Share not found.")
    if share.get("owner_uid") != uid:
        raise WatchError("forbidden", "You can only watch your own shares.")
    return share


def _check_active_limit(uid: str, tier, db, *, excluding_id: str | None = None):
    count = 0
    for doc in _where_equal(db.collection(WATCHES_COLLECTION), "owner_uid", uid).stream():
        if doc.id == excluding_id:
            continue
        if (doc.to_dict() or {}).get("status") == "active":
            count += 1
    if count >= cfg.get_watch_active_limit(tier):
        raise WatchError("limit_reached", "Active watch limit reached.")


def _ensure_watch_indexes(uid: str, uniqueness_key: str, *, db):
    """Lazily seed counters/uniqueness for watches created before they existed."""
    owner_ref = _owner_state_ref(db, uid)
    unique_ref = _unique_ref(db, uid, uniqueness_key)
    owner_exists = owner_ref.get().exists
    unique_exists = unique_ref.get().exists
    if owner_exists and unique_exists:
        return

    owner_watches = list(
        _where_equal(db.collection(WATCHES_COLLECTION), "owner_uid", uid).stream()
    )
    active_count = sum(
        1 for snapshot in owner_watches
        if (snapshot.to_dict() or {}).get("status") == "active"
    )
    if uniqueness_key.startswith("question:"):
        # One question, one watch: started from an answer or from the
        # question alone. Watches from before that rule seed the key.
        expected = uniqueness_key.removeprefix("question:")
        existing = next(
            (
                snapshot for snapshot in owner_watches
                if str((snapshot.to_dict() or {}).get("question_hash") or "")
                == expected
            ),
            None,
        )
    else:
        expected = uniqueness_key.removeprefix("share:")
        existing = next(
            (
                snapshot for snapshot in owner_watches
                if str((snapshot.to_dict() or {}).get("share_id") or "") == expected
            ),
            None,
        )

    def initialize(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        owner_snapshot = owner_ref.get(transaction=transaction)
        unique_snapshot = unique_ref.get(transaction=transaction)
        if not owner_snapshot.exists:
            transaction.set(owner_ref, {
                "schema_version": 1,
                "active_count": active_count,
                "updated_at": utcnow(),
            })
        if not unique_snapshot.exists and existing is not None:
            existing_data = existing.to_dict() or {}
            transaction.set(unique_ref, {
                "watch_id": existing.id,
                "share_id": str(existing_data.get("share_id") or ""),
                "uniqueness_key": uniqueness_key,
            })

    _run_transaction(db, initialize)


def _question_hash_of(source: dict) -> str:
    """The question identity of a share or pending result ("" without one)."""
    if source.get("question_hash"):
        return str(source["question_hash"])
    question = str(source.get("question") or "").strip()
    return share_snapshots.question_hash(question) if question else ""


def _already_watched(watch_id: str) -> WatchError:
    return WatchError(
        "already_watched", "This question is already watched.",
        details={"watch_id": str(watch_id or "")},
    )


def _raise_if_watched(uid: str, question_hash_value: str, db) -> None:
    """Reads only; create_watch decides again in its transaction."""
    if not question_hash_value:
        return
    for snapshot in _where_equal(db.collection(WATCHES_COLLECTION), "owner_uid", uid).stream():
        if str((snapshot.to_dict() or {}).get("question_hash") or "") == question_hash_value:
            raise _already_watched(snapshot.id)


def create_watch(uid: str, *, interval, tier, email_mode="changes_only",
                 email_enabled=True, telegram_enabled=False,
                 condition="", visibility="public", run_time="", timezone_name="",
                 run_weekday="",
                 result_id=None,
                 share_id=None, question=None, db=None) -> dict:
    db = db if db is not None else db_firestore
    interval = validate_interval(interval, tier)
    email_mode = validate_email_mode(email_mode)
    email_enabled = validate_notification_channel(email_enabled, "email_enabled")
    telegram_enabled = validate_notification_channel(telegram_enabled, "telegram_enabled")
    if not email_enabled and not telegram_enabled:
        raise WatchError("notification_channel_required", "Turn on email or Telegram notifications.")
    condition = validate_condition(condition, required=email_mode == "condition")
    run_time, timezone_name = validate_run_schedule(run_time, timezone_name)
    run_weekday = validate_run_weekday(run_weekday, interval, has_run_time=bool(run_time))
    try:
        visibility = share_snapshots.validate_share_visibility(visibility)
    except share_snapshots.ShareError as exc:
        raise WatchError(exc.code, exc.message) from exc
    if question is not None and not isinstance(question, str):
        raise WatchError("invalid_question", "Question must be text.")
    sources = [bool(result_id), bool(share_id), bool(str(question or "").strip())]
    if sum(sources) != 1:
        raise WatchError(
            "invalid_request",
            "Provide exactly one of result_id, share_id, or question.",
        )
    created_query_share = False
    query_share_doc = None
    if question:
        normalized_question = " ".join(str(question).split()).strip()
        if len(normalized_question) < WATCH_QUESTION_MIN_CHARS:
            raise WatchError("invalid_question", "Enter a complete question for this watch.")
        if len(normalized_question) > share_snapshots.MAX_QUESTION_CHARS:
            raise WatchError(
                "invalid_question",
                f"Question must be at most {share_snapshots.MAX_QUESTION_CHARS} characters.",
            )
        try:
            share_id, query_share_doc = share_snapshots.build_share_for_watch_query(
                uid, normalized_question, visibility=visibility,
            )
        except share_snapshots.ShareError as exc:
            raise WatchError(exc.code, exc.message) from exc
        created_query_share = True
    if result_id:
        # Ask before the page exists: a page made for a question that is
        # already watched would cost a share of the daily quota for nothing.
        pending = share_snapshots.get_pending_result(uid, str(result_id), db=db)
        if pending:
            _raise_if_watched(uid, _question_hash_of(pending), db)
        try:
            created = share_snapshots.create_share_from_pending(
                uid, str(result_id), db=db, visibility=visibility,
            )
        except share_snapshots.ShareError as exc:
            raise WatchError(exc.code, exc.message) from exc
        share_id = created["share_id"]

    share_id = str(share_id)
    share = query_share_doc or _owned_active_share(uid, share_id, db)
    share_visibility = str(share.get("visibility") or "public")
    if share_visibility != visibility:
        raise WatchError("invalid_visibility", "The selected page visibility does not match this page.")
    watch_id = _watch_id()
    now = utcnow()
    agreement = (share.get("differences_data") or {}).get("agreement") or {}
    score = agreement.get("score")
    doc = {
        "owner_uid": uid,
        "share_id": share_id,
        "question_hash": _question_hash_of(share),
        "interval": interval,
        # Only the retired Publisher pinned "free"; it stays readable on those
        # legacy watches, new ones always run on the owner's tier.
        "model_tier": "",
        "run_weekday": run_weekday,
        "run_time": run_time,
        "timezone": timezone_name,
        "email_mode": email_mode,
        "email_enabled": email_enabled,
        "telegram_enabled": telegram_enabled,
        "telegram_muted_until": None,
        "condition": condition,
        "last_condition_status": None,
        "last_condition_hash": None,
        "visibility": visibility,
        "status": "active",
        "next_run_at": next_scheduled_run(
            interval, run_time, timezone_name, run_weekday, now=now,
        ),
        "claimed_until": None,
        "consecutive_failures": 0,
        "created_at": now,
        "last_run_at": None,
        "last_agreement_score": score if isinstance(score, (int, float)) else None,
        "last_successful_run_id": "",
        "last_trigger": "stable",
        "last_change_summary": "",
        "last_drift_score": None,
        "last_event_type": "",
        "query_first": created_query_share,
        # Direktlinks fürs Dashboard aus der Antwort, aus der die Watch entsteht.
        "key_links": source_links.card_links(share.get("sources"), share.get("consensus_md")),
    }
    from app.services import watch_probe

    doc["next_probe_at"] = watch_probe.next_probe_after(doc, now)
    uniqueness_key = _watch_uniqueness_key(doc)
    _ensure_watch_indexes(uid, uniqueness_key, db=db)
    watch_ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    owner_ref = _owner_state_ref(db, uid)
    unique_ref = _unique_ref(db, uid, uniqueness_key)
    query_share_ref = (
        db.collection(share_snapshots.SHARES_COLLECTION).document(share_id)
        if query_share_doc is not None else None
    )

    def create(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        owner_snapshot = owner_ref.get(transaction=transaction)
        unique_snapshot = unique_ref.get(transaction=transaction)
        existing_snapshot = None
        unique_data = unique_snapshot.to_dict() if unique_snapshot.exists else {}
        existing_id = str((unique_data or {}).get("watch_id") or "")
        if existing_id:
            existing_snapshot = db.collection(WATCHES_COLLECTION).document(
                existing_id
            ).get(transaction=transaction)

        if existing_snapshot is not None and existing_snapshot.exists:
            raise _already_watched(existing_id)

        owner_state = owner_snapshot.to_dict() if owner_snapshot.exists else {}
        active_count = _safe_count((owner_state or {}).get("active_count"))
        if active_count >= cfg.get_watch_active_limit(tier):
            raise WatchError("limit_reached", "Active watch limit reached.")

        if query_share_ref is not None:
            transaction.set(query_share_ref, query_share_doc)
        transaction.set(watch_ref, doc)
        transaction.set(unique_ref, {
            "watch_id": watch_id,
            "share_id": share_id,
            "uniqueness_key": uniqueness_key,
        })
        transaction.set(owner_ref, {
            "schema_version": 1,
            "active_count": active_count + 1,
            "updated_at": now,
        })
        return watch_id, doc

    stored_watch_id, stored_doc = _run_transaction(db, create)
    return _serialize_watch(stored_watch_id, stored_doc, share)


def creation_outlook(uid: str, question: str, tier, db=None) -> dict:
    """Whether a query-first watch of ``question`` could start now. Reads only.

    create_watch stays the only writer and decides again in its transaction.
    "Already watched" is any of the user's watches with the same question
    (question_hash, any status, also one started from a consensus):
    create_watch would allow a second query-first watch next to such a one,
    but two watches of one question are never what the user means.
    """
    db = db if db is not None else db_firestore
    expected = share_snapshots.question_hash(question)
    active = 0
    watched = False
    for snapshot in _where_equal(db.collection(WATCHES_COLLECTION), "owner_uid", uid).stream():
        data = snapshot.to_dict() or {}
        active += data.get("status") == "active"
        watched = watched or str(data.get("question_hash") or "") == expected
    limit = cfg.get_watch_active_limit(tier)
    return {"already_watched": watched, "active_count": active, "active_limit": limit,
            "limit_reached": active >= limit, "daily_allowed": cfg.is_watch_daily_allowed(tier)}


def serialize_history_points(points, max_items=WATCH_HISTORY_POINTS) -> list[dict]:
    """Compact, JSON-safe view of the newest history points (ascending).

    The trigger is recomputed from the full series here instead of read from
    the stored field: checks written before the drift rule tightened carry a
    trigger that marked every wording difference as movement.
    """
    serialized = []
    for point in drift_signal.annotate_points(points)[-max_items:]:
        ts = point.get("ts")
        serialized.append({
            "run_id": str(point.get("run_id") or ""),
            "ts": ts.isoformat() if isinstance(ts, datetime) else "",
            "agreement_score": point.get("agreement_score"),
            "changed": bool(point.get("changed")),
            "severity": str(point.get("severity") or ""),
            "change_summary": str(point.get("change_summary") or ""),
            "trigger": point.get("trigger") if point.get("trigger") in {"changed", "stable"} else "stable",
            "signal": str(point.get("signal") or ""),
            "accepted": bool(point.get("accepted")),
            "confirmed_by_recheck": bool(point.get("confirmed_by_recheck")),
            "cause": str(point.get("cause") or ""),
            "held_summary": str(point.get("held_summary") or ""),
            "evidence_sources": _evidence_list(point.get("evidence_sources")),
            "condition_status": str(point.get("condition_status") or ""),
            "restated": bool(point.get("restated")),
            "event_type": str(point.get("event_type") or ""),
            "baseline_changed": bool(point.get("baseline_changed")),
            "baseline_severity": str(point.get("baseline_severity") or ""),
            "baseline_summary": str(point.get("baseline_summary") or ""),
            "has_snapshot": bool(point.get("has_snapshot")),
            "opinion_map": opinion_map.sanitize_opinion_map(point.get("opinion_map")),
        })
    return serialized


def list_watches(uid: str, db=None, include_history=False) -> list[dict]:
    db = db if db is not None else db_firestore
    watch_docs = list(
        _where_equal(db.collection(WATCHES_COLLECTION), "owner_uid", uid).stream()
    )
    share_ids = [str((doc.to_dict() or {}).get("share_id") or "") for doc in watch_docs]
    shares = _get_shares_by_id(db, share_ids)
    items = []
    for doc in watch_docs:
        data = doc.to_dict() or {}
        share_id = str(data.get("share_id") or "")
        share = shares.get(share_id) or {}
        item = _serialize_watch(doc.id, data, share)
        if include_history:
            points = data.get("history_points")
            history_status = "ok"
            if not isinstance(points, list):
                try:
                    points = share_snapshots.list_watch_history(
                        share_id, db=db, max_items=WATCH_HISTORY_POINTS,
                    )
                    # One-time lazy backfill: subsequent dashboard loads no
                    # longer issue a history query per Watch.
                    doc.reference.update({"history_points": points[-WATCH_HISTORY_POINTS:]})
                except Exception:
                    logging.warning("Watch history unavailable for watch_id=%s", doc.id)
                    points = []
                    history_status = "unavailable"
            item["history"] = serialize_history_points(points)
            item["history_status"] = history_status
            if item["history"]:
                latest_map = item["history"][-1].get("opinion_map") or {}
                item["last_drift_score"] = latest_map.get("shift_score")
        items.append(item)
    items.sort(key=lambda item: item["created_at"], reverse=True)
    return items


def _get_shares_by_id(db, share_ids: list[str]) -> dict[str, dict]:
    unique_ids = list(dict.fromkeys(share_id for share_id in share_ids if share_id))
    refs = [db.collection(share_snapshots.SHARES_COLLECTION).document(share_id) for share_id in unique_ids]
    if not refs:
        return {}
    if hasattr(db, "get_all"):
        snapshots = list(db.get_all(refs))
        return {
            snapshot.id: (snapshot.to_dict() or {})
            for snapshot in snapshots
            if snapshot.exists
        }
    else:
        snapshots = [ref.get() for ref in refs]
        return {
            ref.id: (snapshot.to_dict() or {})
            for ref, snapshot in zip(refs, snapshots)
            if snapshot.exists
        }


def list_watches_for_admin_page(*, db=None, cursor="", max_items=100) -> dict:
    """Return one bounded operational page with batched Share reads."""
    db = db if db is not None else db_firestore
    max_items = max(1, min(200, int(max_items)))
    collection = db.collection(WATCHES_COLLECTION)
    try:
        query = collection.order_by(
            "created_at", direction=firestore.Query.DESCENDING
        )
        if cursor:
            cursor_snapshot = collection.document(str(cursor)).get()
            if cursor_snapshot.exists:
                query = query.start_after(cursor_snapshot)
        docs = list(query.limit(max_items + 1).stream())
    except (AttributeError, TypeError):
        # Compatibility for local unit doubles; production Firestore always
        # executes the bounded ordered query above.
        docs = list(collection.stream())
        docs.sort(
            key=lambda doc: (doc.to_dict() or {}).get("created_at")
            or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        if cursor:
            ids = [doc.id for doc in docs]
            docs = docs[ids.index(cursor) + 1:] if cursor in ids else docs
        docs = docs[:max_items + 1]
    has_more = len(docs) > max_items
    page = docs[:max_items]
    shares = _get_shares_by_id(
        db, [str((doc.to_dict() or {}).get("share_id") or "") for doc in page]
    )
    items = []
    for doc in page:
        data = doc.to_dict() or {}
        share = shares.get(str(data.get("share_id") or "")) or {}
        item = _serialize_watch(doc.id, data, share)
        item.update({
            "owner_uid": str(data.get("owner_uid") or ""),
            "consecutive_failures": int(data.get("consecutive_failures") or 0),
            "claimed_until": (
                data["claimed_until"].isoformat()
                if isinstance(data.get("claimed_until"), datetime) else ""
            ),
        })
        items.append(item)
    return {
        "items": items,
        "has_more": has_more,
        "next_cursor": page[-1].id if has_more and page else None,
    }


def list_watches_for_admin(db=None) -> list[dict]:
    return list_watches_for_admin_page(db=db, max_items=200)["items"]


def find_watch_for_share(share_id: str, db=None, *, share=None) -> dict | None:
    db = db if db is not None else db_firestore
    for doc in _where_equal(db.collection(WATCHES_COLLECTION), "share_id", share_id).stream():
        data = doc.to_dict() or {}
        resolved_share = (
            share if isinstance(share, dict)
            else share_snapshots.get_share(share_id, db=db) or {}
        )
        return {
            **_serialize_watch(doc.id, data, resolved_share),
            "owner_uid": data.get("owner_uid") or "",
        }
    return None


def set_watch_status_admin(watch_id: str, status: str, *, db=None) -> dict:
    """Admin-only service primitive; deliberately changes no share/index fields."""
    db = db if db is not None else db_firestore
    ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    snap = ref.get()
    data = snap.to_dict() if snap.exists else None
    if not data:
        raise WatchError("not_found", "Watch not found.")
    requested = str(status or "").strip().lower()
    if requested not in {"active", "paused"}:
        raise WatchError("invalid_status", "Status must be active or paused.")
    if data.get("status") == requested:
        share = share_snapshots.get_share(str(data.get("share_id") or ""), db=db) or {}
        return _serialize_watch(watch_id, data, share)
    updates = {"status": requested}
    if requested == "active":
        now = utcnow()
        updates.update(
            next_run_at=next_scheduled_run(
                data.get("interval") or "weekly",
                data.get("run_time") or "",
                data.get("timezone") or "",
                data.get("run_weekday") or "",
                now=now,
            ),
            consecutive_failures=0,
        )
    data = _apply_watch_updates(
        str(data.get("owner_uid") or ""),
        watch_id,
        updates,
        tier=TIER_PRO,
        bypass_active_limit=data.get("model_tier") == "free",
        db=db,
    )
    share = share_snapshots.get_share(str(data.get("share_id") or ""), db=db) or {}
    return _serialize_watch(watch_id, data, share)


def queue_watch_run(watch_id: str, *, now=None, db=None) -> dict:
    """Make an active watch due for the normal leased scheduler path."""
    db = db if db is not None else db_firestore
    now = now or utcnow()
    ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    snap = ref.get()
    data = snap.to_dict() if snap.exists else None
    if not data:
        raise WatchError("not_found", "Watch not found.")
    if data.get("status") != "active":
        raise WatchError("invalid_status", "Only an active watch can be queued.")
    claimed_until = data.get("claimed_until")
    if isinstance(claimed_until, datetime) and claimed_until > now:
        raise WatchError("already_claimed", "This watch is currently running.")
    ref.update({"next_run_at": now})
    data["next_run_at"] = now
    share = share_snapshots.get_share(str(data.get("share_id") or ""), db=db) or {}
    return _serialize_watch(watch_id, data, share)


def _owned_watch(uid: str, watch_id: str, db):
    ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    snap = ref.get()
    data = snap.to_dict() if snap.exists else None
    if not data:
        raise WatchError("not_found", "Watch not found.")
    if data.get("owner_uid") != uid:
        raise WatchError("forbidden", "You can only manage your own watches.")
    return ref, data


def _watch_uniqueness_key(data: dict) -> str:
    """One watch per question and owner, however it was started. Only a
    watch without a question identity falls back to its page."""
    question_hash_value = str(data.get("question_hash") or "")
    if question_hash_value:
        return f"question:{question_hash_value}"
    return f"share:{str(data.get('share_id') or '')}"


def _apply_watch_updates(
    uid: str,
    watch_id: str,
    updates: dict,
    *,
    tier,
    bypass_active_limit: bool = False,
    share_updates: dict | None = None,
    accept_delivery=None,
    db,
) -> dict:
    """``share_updates`` change the watch's page in the same transaction
    (its visibility): a watch and its page never disagree."""
    initial_ref, initial = _owned_watch(uid, watch_id, db)
    _ensure_watch_indexes(uid, _watch_uniqueness_key(initial), db=db)
    owner_ref = _owner_state_ref(db, uid)
    share_ref = (
        db.collection(share_snapshots.SHARES_COLLECTION).document(str(initial.get("share_id") or ""))
        if share_updates else None
    )

    def mutate(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        watch_snapshot = initial_ref.get(transaction=transaction)
        owner_snapshot = owner_ref.get(transaction=transaction)
        share_snapshot = share_ref.get(transaction=transaction) if share_ref is not None else None
        current = watch_snapshot.to_dict() if watch_snapshot.exists else None
        if not current or current.get("owner_uid") != uid:
            raise WatchError("not_found", "Watch not found.")
        if share_snapshot is not None:
            page = share_snapshot.to_dict() if share_snapshot.exists else None
            if not page or page.get("owner_uid") != uid or page.get("status") != "active":
                raise WatchError("not_found", "The page of this watch is no longer available.")
        if accept_delivery:
            accept_delivery(transaction, current)
            # Even a redundant tap must not take effect after a later change.
            if updates.get("status") == current.get("status"):
                return current
        old_active = current.get("status") == "active"
        new_active = updates.get("status", current.get("status")) == "active"
        owner_state = owner_snapshot.to_dict() if owner_snapshot.exists else {}
        active_count = _safe_count((owner_state or {}).get("active_count"))
        if (
            new_active
            and not old_active
            and not bypass_active_limit
            and active_count >= cfg.get_watch_active_limit(tier)
        ):
            raise WatchError("limit_reached", "Active watch limit reached.")
        delta = int(new_active) - int(old_active)
        # Every owner/admin configuration change starts a new configuration
        # generation. A run claimed under an older generation may still
        # historize its result, but its schedule and alert rules are then
        # taken from the current document instead of the stale claim.
        committed = dict(updates)
        committed["config_generation"] = (
            _safe_count(current.get("config_generation")) + 1
        )
        if updates.get("status", current.get("status")) != current.get("status"):
            # A status transition always revokes the running claim. The old
            # worker's completion/failure is then fenced by current_run_id and
            # can neither reactivate a paused watch nor move its schedule.
            committed["claimed_until"] = None
            committed["current_run_id"] = None
        transaction.update(initial_ref, committed)
        if share_ref is not None:
            transaction.update(share_ref, dict(share_updates))
        if delta:
            transaction.set(owner_ref, {
                "schema_version": 1,
                "active_count": max(0, active_count + delta),
                "updated_at": utcnow(),
            })
        return {**current, **committed}

    stored = _run_transaction(db, mutate)
    if share_ref is not None:
        share_snapshots.invalidate_share_cache(str(initial.get("share_id") or ""))
    return stored


def _visibility_change(uid: str, data: dict, requested, db) -> tuple[dict, dict]:
    """(watch updates, page updates) for a new page visibility; same check
    as creating a watch. A private page leaves Google's index and its
    request for it; follower mails stop by themselves (they need a public
    page) and start again if it turns public again."""
    try:
        visibility = share_snapshots.validate_share_visibility(requested)
    except share_snapshots.ShareError as exc:
        raise WatchError(exc.code, exc.message) from exc
    share = share_snapshots.get_share(str(data.get("share_id") or ""), db=db)
    if not share or share.get("owner_uid") != uid or share.get("status") != "active":
        raise WatchError("not_found", "The page of this watch is no longer available.")
    if str(share.get("visibility") or "public") == visibility:
        return {}, {}
    page = {"visibility": visibility}
    if visibility == "private":
        page.update(indexed=False, index_requested=False)
    return {"visibility": visibility}, page


def update_watch(uid: str, watch_id: str, changes: dict, tier, db=None, *, accept_delivery=None) -> dict:
    db = db if db is not None else db_firestore
    ref, data = _owned_watch(uid, watch_id, db)
    allowed_changes = {
        "interval", "status", "email_mode", "email_enabled", "telegram_enabled",
        "condition", "requirements", "run_weekday", "run_time", "timezone", "reject_match",
        "visibility",
    }
    if not changes or any(key not in allowed_changes for key in changes):
        raise WatchError(
            "invalid_request",
            "Only interval, status, alert rule, channels, condition, details, run day, run time, "
            "timezone, and page visibility can be changed.",
        )
    reject_match = changes.get("reject_match", False)
    if not isinstance(reject_match, bool):
        raise WatchError("invalid_request", "reject_match must be true or false.")
    if reject_match and (
        data.get("status") != WATCH_STATUS_RESOLVED
        or str(changes.get("status") or "").strip().lower() != "active"
    ):
        raise WatchError(
            "invalid_request",
            "Only a reached goal can be marked as not what you wanted, and the watch then runs again.",
        )
    updates = {}
    share_updates = {}
    if "visibility" in changes:
        visibility_updates, share_updates = _visibility_change(uid, data, changes["visibility"], db)
        updates.update(visibility_updates)
    now = utcnow()
    effective_interval = data.get("interval") or "weekly"
    if "interval" in changes:
        interval = validate_interval(changes["interval"], tier)
        effective_interval = interval
        updates["interval"] = interval
    schedule_changed = any(
        key in changes for key in {"interval", "run_weekday", "run_time", "timezone"}
    )
    if schedule_changed:
        effective_run_time = changes.get("run_time", data.get("run_time") or "")
        effective_timezone = changes.get("timezone", data.get("timezone") or "")
        effective_run_time, effective_timezone = validate_run_schedule(
            effective_run_time, effective_timezone,
        )
        requested_weekday = changes.get("run_weekday", data.get("run_weekday") or "")
        if effective_interval != "weekly" and "run_weekday" not in changes:
            requested_weekday = ""
        effective_run_weekday = validate_run_weekday(
            requested_weekday, effective_interval, has_run_time=bool(effective_run_time),
        )
        updates.update(
            run_weekday=effective_run_weekday,
            run_time=effective_run_time,
            timezone=effective_timezone,
            next_run_at=next_scheduled_run(
                effective_interval, effective_run_time, effective_timezone,
                effective_run_weekday, now=now,
            ),
        )
    if "email_mode" in changes:
        updates["email_mode"] = validate_email_mode(changes["email_mode"])
    for channel in ("email_enabled", "telegram_enabled"):
        if channel in changes:
            updates[channel] = validate_notification_channel(changes[channel], channel)
    effective_email = updates.get("email_enabled", data.get("email_enabled") is not False)
    effective_telegram = updates.get("telegram_enabled", data.get("telegram_enabled") is True)
    if not effective_email and not effective_telegram:
        raise WatchError("notification_channel_required", "Keep at least one notification channel enabled.")
    if "condition" in changes:
        updates["condition"] = validate_condition(changes["condition"])
        if updates["condition"] != str(data.get("condition") or ""):
            updates["last_condition_status"] = None
            updates["last_condition_hash"] = None
    if "requirements" in changes:
        updates["requirements"] = validate_requirements(changes["requirements"])
        if updates["requirements"] != str(data.get("requirements") or ""):
            # A verdict reached under other details is not a verdict on these.
            updates["last_condition_status"] = None
            updates["last_condition_hash"] = None
    effective_mode = updates.get("email_mode") or data.get("email_mode") or "changes_only"
    effective_condition = updates.get("condition", str(data.get("condition") or ""))
    if effective_mode == "condition":
        updates["condition"] = validate_condition(effective_condition, required=True)
        if data.get("email_mode") != "condition" and "last_condition_status" not in updates:
            updates["last_condition_status"] = None
            updates["last_condition_hash"] = None
    if "status" in changes:
        status = str(changes["status"] or "").strip().lower()
        if status not in WATCH_STATUSES:
            raise WatchError("invalid_status", "Status must be active or paused.")
        if status == "active" and data.get("status") != "active":
            if data.get("model_tier") != "free":
                _check_active_limit(uid, tier, db, excluding_id=watch_id)
            interval = updates.get("interval") or data.get("interval") or "weekly"
            validate_interval(interval, tier)
            run_time = updates.get("run_time", data.get("run_time") or "")
            timezone_name = updates.get("timezone", data.get("timezone") or "")
            run_weekday = updates.get("run_weekday", data.get("run_weekday") or "")
            updates.update(
                next_run_at=next_scheduled_run(
                    interval, run_time, timezone_name, run_weekday, now=now,
                ),
                consecutive_failures=0,
            )
        if status == "active" and data.get("status") == WATCH_STATUS_RESOLVED:
            resolution = data.get("resolution") if isinstance(data.get("resolution"), dict) else {}
            if reject_match:
                # "Not what I wanted": the same goal goes on, and the sources
                # that closed it can never close it again.
                updates["rejected_sources"] = _with_rejected(
                    data.get("rejected_sources"), resolution.get("sources"),
                )
            else:
                # Watching on after a goal was reached needs a new goal, new
                # details or no goal: the old one would resolve again at once.
                reached = goal_hash(
                    resolution.get("condition") or data.get("condition") or "",
                    resolution.get("requirements") or "",
                )
                next_goal = goal_hash(
                    updates.get("condition", data.get("condition") or ""),
                    updates.get("requirements", data.get("requirements") or ""),
                )
                if reached and next_goal == reached:
                    raise WatchError(
                        "goal_reached",
                        "This goal was already reached. Set a new goal or clear it to keep watching.",
                    )
            updates.update(resolution=None, last_condition_status=None, last_condition_hash=None)
        # The claim is revoked inside the transaction only when the status
        # really changes; re-sending the current status must not free the
        # lease of a running check and let a second worker start it.
        updates["status"] = status
    if schedule_changed or "status" in updates or "condition" in updates:
        # The goal decides whether the daily probe applies at all.
        from app.services import watch_probe

        updates["next_probe_at"] = watch_probe.next_probe_after({**data, **updates}, now)
    data = _apply_watch_updates(
        uid,
        watch_id,
        updates,
        tier=tier,
        bypass_active_limit=data.get("model_tier") == "free",
        share_updates=share_updates or None,
        accept_delivery=accept_delivery,
        db=db,
    )
    share = share_snapshots.get_share(str(data.get("share_id") or ""), db=db) or {}
    return _serialize_watch(watch_id, data, share)


def _delete_watch_record(
    watch_id: str,
    *,
    expected_uid: str = "",
    allow_account_deletion: bool = False,
    db=None,
) -> bool:
    db = db if db is not None else db_firestore
    watch_ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    snapshot = watch_ref.get()
    initial = snapshot.to_dict() if snapshot.exists else None
    if not initial:
        return False
    uid = str(initial.get("owner_uid") or "")
    if expected_uid and uid != expected_uid:
        raise WatchError("forbidden", "You can only manage your own watches.")
    uniqueness_key = _watch_uniqueness_key(initial)
    # Normal mutations lazily backfill legacy indexes. Account-deletion cleanup
    # must never do that: a retry can run after the watch-index area was already
    # acknowledged, and recreating those documents would leave personal data
    # behind a completed cleanup marker.
    if not allow_account_deletion:
        _ensure_watch_indexes(uid, uniqueness_key, db=db)
    owner_ref = _owner_state_ref(db, uid)
    unique_ref = _unique_ref(db, uid, uniqueness_key)
    share_id = str(initial.get("share_id") or "")
    # Watches from before the one-question rule hold their page's key.
    legacy_unique_ref = (
        _unique_ref(db, uid, f"share:{share_id}")
        if share_id and uniqueness_key != f"share:{share_id}" else None
    )
    share_ref = db.collection(share_snapshots.SHARES_COLLECTION).document(share_id)
    image_ref = db.collection(watch_images.WATCH_IMAGES_COLLECTION).document(watch_id)

    def remove(transaction):
        if not allow_account_deletion:
            persistence_guard.ensure_account_write_allowed(
                uid=uid, db=db, transaction=transaction
            )
        watch_snapshot = watch_ref.get(transaction=transaction)
        owner_snapshot = owner_ref.get(transaction=transaction)
        unique_snapshot = unique_ref.get(transaction=transaction)
        legacy_snapshot = (
            legacy_unique_ref.get(transaction=transaction)
            if legacy_unique_ref is not None else None
        )
        current = watch_snapshot.to_dict() if watch_snapshot.exists else None
        if not current:
            return False, False
        if expected_uid and current.get("owner_uid") != expected_uid:
            raise WatchError("forbidden", "You can only manage your own watches.")
        revoke_query_share = bool(
            current.get("query_first")
            and not current.get("last_successful_run_id")
        )
        share_snapshot = (
            share_ref.get(transaction=transaction) if revoke_query_share else None
        )
        owner_state = owner_snapshot.to_dict() if owner_snapshot.exists else {}
        active_count = _safe_count((owner_state or {}).get("active_count"))
        was_active = current.get("status") == "active"
        transaction.delete(watch_ref)
        transaction.delete(image_ref)
        unique_data = unique_snapshot.to_dict() if unique_snapshot.exists else {}
        if str((unique_data or {}).get("watch_id") or "") == watch_id:
            transaction.delete(unique_ref)
        if legacy_snapshot is not None and legacy_snapshot.exists and str(
            (legacy_snapshot.to_dict() or {}).get("watch_id") or ""
        ) == watch_id:
            transaction.delete(legacy_unique_ref)
        if was_active and owner_snapshot.exists:
            transaction.set(owner_ref, {
                "schema_version": 1,
                "active_count": max(0, active_count - 1),
                "updated_at": utcnow(),
            })
        revoked = False
        if share_snapshot is not None and share_snapshot.exists:
            share = share_snapshot.to_dict() or {}
            if share.get("awaiting_first_watch_run"):
                transaction.update(share_ref, {"status": "revoked", "indexed": False})
                revoked = True
        return True, revoked

    deleted, revoked = _run_transaction(db, remove)
    watch_images.forget(watch_id)
    if revoked:
        share_snapshots.invalidate_share_cache(share_id)
    return deleted


def delete_watch(uid: str, watch_id: str, db=None):
    db = db if db is not None else db_firestore
    if not _delete_watch_record(watch_id, expected_uid=uid, db=db):
        raise WatchError("not_found", "Watch not found.")


def dismiss_watch_image(uid: str, watch_id: str, db=None) -> None:
    """Der Owner nimmt das Bild weg; für diese Watch wird nie wieder eins gesucht."""
    db = db if db is not None else db_firestore
    ref, _data = _owned_watch(uid, watch_id, db)
    image_ref = db.collection(watch_images.WATCH_IMAGES_COLLECTION).document(watch_id)

    def dismiss(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        snapshot = ref.get(transaction=transaction)
        current = snapshot.to_dict() if snapshot.exists else None
        if not current or current.get("owner_uid") != uid:
            raise WatchError("not_found", "Watch not found.")
        transaction.delete(image_ref)
        transaction.update(ref, {"image": {
            "status": watch_images.STATUS_DISMISSED, "dismissed_at": utcnow(),
        }})

    _run_transaction(db, dismiss)
    watch_images.forget(watch_id)


def pause_watch(uid: str, watch_id: str, db=None, *, accept_delivery=None) -> dict:
    """Pause an owned watch from a signed-in surface or Telegram callback."""
    db = db if db is not None else db_firestore
    data = _apply_watch_updates(
        uid,
        watch_id,
        {"status": "paused", "claimed_until": None, "current_run_id": None},
        tier=TIER_PRO,
        accept_delivery=accept_delivery,
        db=db,
    )
    share = share_snapshots.get_share(str(data.get("share_id") or ""), db=db) or {}
    return _serialize_watch(watch_id, data, share)


def _unsubscribe_secret() -> bytes:
    secret = os.environ.get("WATCH_UNSUBSCRIBE_SECRET", "").strip()
    if not secret:
        raise RuntimeError("WATCH_UNSUBSCRIBE_SECRET is not configured")
    return secret.encode("utf-8")


def sign_token_payload(payload: dict, *, now=None, max_age_days=UNSUBSCRIBE_MAX_AGE_DAYS) -> str:
    """HMAC-signed, URL-safe token around a small JSON payload (adds ``exp``)."""
    now = now or utcnow()
    payload = dict(payload)
    payload["exp"] = int((now + timedelta(days=max_age_days)).timestamp())
    encoded = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()).rstrip(b"=")
    signature = hmac.new(_unsubscribe_secret(), encoded, hashlib.sha256).digest()
    return (encoded + b"." + base64.urlsafe_b64encode(signature).rstrip(b"=")).decode("ascii")


def parse_token_payload(token: str, *, now=None) -> dict:
    try:
        encoded, signature = str(token or "").encode("ascii").split(b".", 1)
        expected = hmac.new(_unsubscribe_secret(), encoded, hashlib.sha256).digest()
        actual = base64.urlsafe_b64decode(signature + b"=" * (-len(signature) % 4))
        if not hmac.compare_digest(actual, expected):
            raise ValueError("bad signature")
        payload = json.loads(base64.urlsafe_b64decode(encoded + b"=" * (-len(encoded) % 4)))
        if int(payload["exp"]) < int((now or utcnow()).timestamp()):
            raise WatchError("expired_token", "This link has expired.")
        return payload
    except WatchError:
        raise
    except Exception as exc:
        raise WatchError("invalid_token", "This link is invalid.") from exc


def make_unsubscribe_token(watch_id: str, *, now=None, max_age_days=UNSUBSCRIBE_MAX_AGE_DAYS) -> str:
    return sign_token_payload({"wid": watch_id}, now=now, max_age_days=max_age_days)


def parse_unsubscribe_token(token: str, *, now=None) -> str:
    payload = parse_token_payload(token, now=now)
    watch_id = payload.get("wid")
    if (not isinstance(watch_id, str) or not watch_id
            or any(key in payload for key in ("tt", "sid", "tid", "em", "un", "rs"))):
        raise WatchError("invalid_token", "This link is invalid.")
    return watch_id


def make_resume_token(watch_id: str, *, now=None, max_age_days=UNSUBSCRIBE_MAX_AGE_DAYS) -> str:
    """The "Resume watch" link of the paused mail and the pause page. Its own
    kind: a pause link never resumes and a resume link never pauses."""
    return sign_token_payload({"wid": watch_id, "rs": 1}, now=now, max_age_days=max_age_days)


def parse_resume_token(token: str, *, now=None) -> str:
    payload = parse_token_payload(token, now=now)
    watch_id = payload.get("wid")
    if (type(payload.get("rs")) is not int or payload["rs"] != 1
            or not isinstance(watch_id, str) or not watch_id
            or any(key in payload for key in ("tt", "sid", "tid", "em", "un"))):
        raise WatchError("invalid_token", "This link is invalid.")
    return watch_id


def watch_link_view(watch_id: str, db=None) -> dict:
    """What a page behind a mail link names: the question and the state of
    the watch. Reads only; {} when the watch is gone."""
    db = db if db is not None else db_firestore
    snap = db.collection(WATCHES_COLLECTION).document(str(watch_id or "")).get()
    data = snap.to_dict() if snap.exists else None
    if not data:
        return {}
    share = share_snapshots.get_share(str(data.get("share_id") or ""), db=db) or {}
    return {
        "watch_id": str(watch_id),
        "question": " ".join(str(share.get("question") or data.get("question") or "").split()),
        "status": str(data.get("status") or "paused"),
    }


def unsubscribe(token: str, db=None) -> dict:
    db = db if db is not None else db_firestore
    watch_id = parse_unsubscribe_token(token)
    ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    snap = ref.get()
    data = snap.to_dict() if snap.exists else None
    if not data:
        raise WatchError("not_found", "This watch no longer exists.")
    if data.get("status") != WATCH_STATUS_RESOLVED:
        # A reached goal already stopped the watch; "paused" would hide that.
        _apply_watch_updates(
            str(data.get("owner_uid") or ""),
            watch_id,
            {"status": "paused", "claimed_until": None, "current_run_id": None},
            tier=TIER_PRO,
            db=db,
        )
    return {"watch_id": watch_id}


def resume_from_token(token: str, tier_for, db=None) -> dict:
    """Resume a paused watch from its mail link, under the owner's limits.

    ``tier_for(uid)`` returns the owner's tier: the active-watch limit and
    the allowed intervals apply as in the app. A reached goal is not resumed
    here -- it needs a new goal, which only the app can ask for."""
    db = db if db is not None else db_firestore
    watch_id = parse_resume_token(token)
    snap = db.collection(WATCHES_COLLECTION).document(watch_id).get()
    data = snap.to_dict() if snap.exists else None
    if not data:
        raise WatchError("not_found", "This watch no longer exists.")
    status = data.get("status")
    if status == "active":
        return {"watch_id": watch_id, "status": "active"}
    if status == WATCH_STATUS_RESOLVED:
        raise WatchError(
            "goal_reached",
            "This watch reached its goal. Open it to watch for something new.",
        )
    uid = str(data.get("owner_uid") or "")
    watch = update_watch(uid, watch_id, {"status": "active"}, tier_for(uid), db=db)
    return {"watch_id": watch_id, "status": watch["status"]}


def delete_watches_for_share(
    share_id: str, db=None, *, allow_account_deletion: bool = False
) -> int:
    db = db if db is not None else db_firestore
    deleted = 0
    docs = list(
        _where_equal(db.collection(WATCHES_COLLECTION), "share_id", share_id).stream()
    )
    for doc in docs:
        if _delete_watch_record(
            doc.id, db=db, allow_account_deletion=allow_account_deletion
        ):
            deleted += 1
    return deleted


def delete_watches_for_owner(uid: str, db=None) -> int:
    db = db if db is not None else db_firestore
    docs = list(
        _where_equal(db.collection(WATCHES_COLLECTION), "owner_uid", uid).stream()
    )
    deleted = 0
    for doc in docs:
        if _delete_watch_record(
            doc.id,
            expected_uid=uid,
            allow_account_deletion=True,
            db=db,
        ):
            deleted += 1
    return deleted


def get_public_watch_meta(share_id: str, db=None) -> dict | None:
    """Public, text-free status metadata for a share's current watch."""
    db = db if db is not None else db_firestore
    candidates = []
    for doc in _where_equal(db.collection(WATCHES_COLLECTION), "share_id", share_id).stream():
        data = doc.to_dict() or {}
        if data.get("status") not in {"active", "paused", "paused_error", WATCH_STATUS_RESOLVED}:
            continue
        candidates.append((doc.id, data))
    if not candidates:
        return None
    candidates.sort(
        key=lambda item: item[1].get("created_at") if isinstance(item[1].get("created_at"), datetime) else datetime.min.replace(tzinfo=timezone.utc),
        reverse=True,
    )
    watch_id, data = candidates[0]
    return {
        "status": data.get("status") or "paused",
        "interval": data.get("interval") or "weekly",
        "run_weekday": str(data.get("run_weekday") or ""),
        "run_time": str(data.get("run_time") or ""),
        "timezone": str(data.get("timezone") or ""),
        "last_run_at": data.get("last_run_at"),
        "next_run_at": data.get("next_run_at"),
        "created_at": data.get("created_at"),
        "last_successful_run_id": str(data.get("last_successful_run_id") or ""),
        "accepted_run_id": standing_run_id(data),
        "last_trigger": "changed" if data.get("last_trigger") == "changed" else "stable",
        "last_change_summary": str(data.get("last_change_summary") or "")[:400],
        "last_drift_score": data.get("last_drift_score"),
        "last_event_type": str(data.get("last_event_type") or ""),
        # The goal is part of the page the owner chose to publish; private
        # pages are never rendered for anyone else.
        "condition": str(data.get("condition") or "")[:WATCH_CONDITION_MAX_CHARS],
        # The details a goal was judged under stay with the owner.
        "resolution": (
            {key: value for key, value in data["resolution"].items() if key != "requirements"}
            if isinstance(data.get("resolution"), dict) else None
        ),
        # Nur die Vorschau aus den Quellen; nie Teil von OG-Karte oder JSON-LD.
        "image": watch_images.image_view(watch_id, data),
    }


def _claim_in_transaction(tx, watch_ref, budget_ref, now: datetime, daily_limit: int, *, db=None):
    """Pure transaction body, kept directly testable with the Firestore seam."""
    watch_snap = watch_ref.get(transaction=tx)
    data = watch_snap.to_dict() if watch_snap.exists else None
    if not data or data.get("status") != "active":
        return None, "not_due"
    if db is not None and data.get("owner_uid"):
        persistence_guard.ensure_account_write_allowed(uid=data["owner_uid"], db=db, transaction=tx, now=now)
    next_run = data.get("next_run_at")
    claimed_until = data.get("claimed_until")
    if not isinstance(next_run, datetime) or next_run > now:
        return None, "not_due"
    if isinstance(claimed_until, datetime) and claimed_until > now:
        return None, "claimed"

    budget_snap = budget_ref.get(transaction=tx)
    budget = budget_snap.to_dict() if budget_snap.exists else {}
    count = budget.get("count", 0)
    count = count if isinstance(count, int) and count >= 0 else 0
    if count >= daily_limit:
        return None, "budget"

    run_id = secrets.token_hex(12)
    lease = now + timedelta(minutes=WATCH_LEASE_MINUTES)
    tx.update(watch_ref, {"claimed_until": lease, "current_run_id": run_id})
    tx.set(budget_ref, {"date": now.strftime("%Y-%m-%d"), "count": count + 1})
    claimed = dict(data)
    claimed.update({"claimed_until": lease, "current_run_id": run_id})
    return claimed, "claimed"


def claim_watch(watch_id: str, *, now=None, db=None):
    from firebase_admin import firestore

    db = db if db is not None else db_firestore
    now = now or utcnow()
    watch_ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    budget_ref = db.collection(RUNTIME_COLLECTION).document("daily_" + now.strftime("%Y%m%d"))
    tx = db.transaction()

    @firestore.transactional
    def consume(transaction):
        return _claim_in_transaction(transaction, watch_ref, budget_ref, now, cfg.get_watch_max_runs_per_day(), db=db)

    return consume(tx)


def renew_watch_lease(
    watch_id: str, run_id: str, *, now=None, db=None
) -> bool:
    """Extend a lease only while the caller still owns ``current_run_id``."""
    db = db if db is not None else db_firestore
    now = now or utcnow()
    ref = db.collection(WATCHES_COLLECTION).document(watch_id)

    def renew(transaction):
        snapshot = ref.get(transaction=transaction)
        data = snapshot.to_dict() if snapshot.exists else None
        if (
            not data
            or data.get("status") != "active"
            or str(data.get("current_run_id") or "") != str(run_id or "")
        ):
            return False
        transaction.update(ref, {
            "claimed_until": now + timedelta(minutes=WATCH_LEASE_MINUTES)
        })
        return True

    return _run_transaction(db, renew)


def list_due_watch_ids(*, now=None, db=None, max_items=200) -> list[str]:
    db = db if db is not None else db_firestore
    now = now or utcnow()
    collection = db.collection(WATCHES_COLLECTION)
    try:
        query = (
            collection
            .where(filter=FieldFilter("status", "==", "active"))
            .where(filter=FieldFilter("next_run_at", "<=", now))
        )
    except TypeError:
        query = collection.where("status", "==", "active")
        if not hasattr(query, "where"):
            docs = [
                doc for doc in query.stream()
                if isinstance((doc.to_dict() or {}).get("next_run_at"), datetime)
                and (doc.to_dict() or {})["next_run_at"] <= now
            ]
            docs.sort(key=lambda doc: (doc.to_dict() or {})["next_run_at"])
            return [doc.id for doc in docs[:max_items]]
        query = query.where("next_run_at", "<=", now)
    if not hasattr(query, "order_by"):
        docs = list(query.stream())
        docs.sort(key=lambda doc: (doc.to_dict() or {})["next_run_at"])
        return [doc.id for doc in docs[:max_items]]
    query = query.order_by("next_run_at").limit(max(1, min(500, int(max_items))))
    return [doc.id for doc in query.stream()]


def earliest_next_run_at(*, db=None) -> datetime | None:
    """When the next active watch is due, or None. One read on the index of
    list_due_watch_ids; the scheduler sleeps until then.

    No retries and a short deadline: the loop falls back to its normal
    rhythm when Firestore is slow instead of waiting out a retry series."""
    db = db if db is not None else db_firestore
    query = (
        db.collection(WATCHES_COLLECTION)
        .where(filter=FieldFilter("status", "==", "active"))
        .order_by("next_run_at")
        .limit(1)
    )
    try:
        docs = query.stream(retry=None, timeout=3.0)
    except TypeError:  # lightweight test doubles
        docs = query.stream()
    for doc in docs:
        value = (doc.to_dict() or {}).get("next_run_at")
        return value if isinstance(value, datetime) else None
    return None


def _worker_lease_ref(db):
    return db.collection(RUNTIME_COLLECTION).document("global_worker")


def _worker_lease_transaction(tx, ref, now: datetime, owner: str = ""):
    """Grant the global scheduler lease to ``owner`` when it is free.

    The owner token is the fencing value: only the process that holds it may
    renew or release the lease. A legacy document without an owner is
    treated like any other holder and simply expires.
    """
    snap = ref.get(transaction=tx)
    data = snap.to_dict() if snap.exists else {}
    until = (data or {}).get("claimed_until")
    if isinstance(until, datetime) and until > now:
        return False
    tx.set(ref, {
        "claimed_until": now + timedelta(minutes=WORKER_LEASE_MINUTES),
        "owner": str(owner or ""),
        "acquired_at": now,
    })
    return True


def acquire_worker_lease(*, now=None, db=None) -> str:
    """Return a fresh owner token on success, ``""`` when another worker holds it."""
    db = db if db is not None else db_firestore
    now = now or utcnow()
    ref = _worker_lease_ref(db)
    owner = secrets.token_hex(16)

    def acquire(transaction):
        return _worker_lease_transaction(transaction, ref, now, owner)

    return owner if _run_transaction(db, acquire) else ""


def renew_worker_lease(owner: str, *, now=None, db=None) -> bool:
    """Extend the global lease only while ``owner`` still holds it."""
    db = db if db is not None else db_firestore
    now = now or utcnow()
    ref = _worker_lease_ref(db)
    owner = str(owner or "")

    def renew(transaction):
        snap = ref.get(transaction=transaction)
        data = snap.to_dict() if snap.exists else None
        until = (data or {}).get("claimed_until")
        if (
            not owner
            or not data
            or str(data.get("owner") or "") != owner
            or not isinstance(until, datetime)
            or until <= now
        ):
            return False
        transaction.update(ref, {
            "claimed_until": now + timedelta(minutes=WORKER_LEASE_MINUTES),
        })
        return True

    return bool(_run_transaction(db, renew))


def release_worker_lease(owner: str = "", *, db=None) -> bool:
    """Release the global lease only if ``owner`` still holds it.

    A worker whose lease expired and was taken over must never clear the new
    holder's lease; otherwise a third worker could start next to the second.
    """
    db = db if db is not None else db_firestore
    ref = _worker_lease_ref(db)
    owner = str(owner or "")

    def release(transaction):
        snap = ref.get(transaction=transaction)
        data = snap.to_dict() if snap.exists else None
        if not owner or not data or str(data.get("owner") or "") != owner:
            return False
        transaction.update(ref, {"claimed_until": None, "owner": ""})
        return True

    return bool(_run_transaction(db, release))


# Owner-editable fields that a run must read from the current document when it
# commits, instead of from the (possibly stale) snapshot taken at claim time.
WATCH_CONFIG_FIELDS = (
    "status", "interval", "run_weekday", "run_time", "timezone", "email_mode",
    "email_enabled", "telegram_enabled", "telegram_muted_until", "condition",
    "requirements", "rejected_sources",
    "last_condition_status", "last_condition_hash", "config_generation",
)
WATCH_SCHEDULE_FIELDS = ("interval", "run_weekday", "run_time", "timezone")


def effective_watch(claimed: dict, current: dict) -> dict:
    """The claim merged with the current configuration (current wins)."""
    effective = dict(claimed)
    for key in WATCH_CONFIG_FIELDS:
        if key in (current or {}):
            effective[key] = current[key]
    return effective


def _next_run_after(claimed: dict, current: dict, now: datetime) -> datetime:
    """Advance the schedule without overwriting a change made during the run."""
    schedule_changed = any(
        str((current or {}).get(key) or "") != str(claimed.get(key) or "")
        for key in WATCH_SCHEDULE_FIELDS
    )
    if schedule_changed:
        # update_watch already computed next_run_at from the new settings.
        current_next = (current or {}).get("next_run_at")
        if isinstance(current_next, datetime) and current_next > now:
            return current_next
        interval = current.get("interval") if current.get("interval") in WATCH_INTERVALS else "weekly"
        return next_scheduled_run(
            interval, current.get("run_time") or "", current.get("timezone") or "",
            current.get("run_weekday") or "", now=now,
        )
    interval = claimed.get("interval") if claimed.get("interval") in WATCH_INTERVALS else "weekly"
    return next_scheduled_run(
        interval, claimed.get("run_time") or "", claimed.get("timezone") or "",
        claimed.get("run_weekday") or "",
        now=now, previous_scheduled=claimed.get("next_run_at"),
    )


def standing_run_id(watch: dict) -> str:
    """The run whose answer currently stands; the next check is compared with it.

    Watches written before the evidence model have no pointer: their newest
    successful run stands.
    """
    return str(watch.get("accepted_run_id") or watch.get("last_successful_run_id") or "")


_SOURCE_FIELDS = ("id", "title", "url")


def _evidence_list(value) -> list[dict]:
    items = []
    for item in value or []:
        if isinstance(item, dict) and str(item.get("url") or "").startswith(("http://", "https://")):
            items.append({key: str(item.get(key) or "")[:300] for key in _SOURCE_FIELDS})
    return items[:4]


def run_point(result: dict, *, condition: str = "", requirements: str = "",
              run_id: str = "", ts=None) -> dict:
    """The fields of one check that the drift rule and the goal rule read."""
    score = result.get("agreement_score")
    judged_goal = goal_hash(condition or "", requirements or "")
    status = str(result.get("condition_status") or "") if judged_goal else ""
    status = status if status in {"met", "not_met", "unknown"} else ""
    return {
        "run_id": str(run_id or ""),
        "ts": ts,
        "agreement_score": int(score) if isinstance(score, (int, float)) else None,
        "changed": bool(result.get("changed")),
        "severity": str(result.get("severity") or "minor")[:10],
        "cause": drift_signal.normalize_cause(result.get("cause")),
        "change_summary": str(result.get("change_summary") or "")[:400],
        "held_summary": str(result.get("held_summary") or "")[:240],
        "evidence_sources": _evidence_list(result.get("evidence_sources")),
        "condition_status": status,
        "condition_verified": bool(result.get("condition_verified")) and status == "met",
        "condition_hash": judged_goal,
    }


def run_outcome(watch: dict, result: dict, *, condition: str | None = None,
                requirements: str | None = None) -> dict:
    """What one check means for its watch: drift signal, goal and re-check.

    A goal resolves when the check says it was met and either cites a source
    for it or repeats a "met" for the same goal from the check before. A first
    unsourced "met" and a reassessment that still needs confirming ask for a
    prompt re-check instead of the regular schedule.
    """
    points = watch.get("history_points")
    points = points if isinstance(points, list) else []
    condition = str(watch.get("condition") or "") if condition is None else condition
    requirements = (
        str(watch.get("requirements") or "") if requirements is None else requirements
    )
    point = run_point(result, condition=condition, requirements=requirements)
    latest = drift_signal.classify_latest(points, point)
    met = point["condition_status"] == "met"
    previous = points[-1] if points else {}
    resolved = met and (
        point["condition_verified"]
        or (
            previous.get("condition_status") == "met"
            and previous.get("condition_hash") == point["condition_hash"]
        )
    )
    return {
        "signal": latest["signal"],
        "trigger": latest["trigger"],
        "accepted": latest["accepted"],
        "resolved": resolved,
        "recheck": not resolved and (
            latest["signal"] in drift_signal.RECHECK_SIGNALS or met
        ),
    }


_COMPACT_HISTORY_FIELDS = {
    "run_id", "ts", "agreement_score", "changed", "severity", "cause",
    "change_summary", "held_summary", "evidence_sources", "condition_status",
    "condition_verified", "condition_hash", "trigger", "event_type",
    "baseline_changed", "baseline_severity", "baseline_summary", "opinion_map",
}


def complete_watch_run(watch_id: str, claimed: dict, result: dict, *, now=None,
                       db=None, notifications=None):
    """Persist one immutable Watch version, then advance the live pointers.

    ``notifications`` is an optional callable ``(effective_watch, outcome)``
    whose outbox items are staged in the same transaction as the result.
    Completion is fenced by ``current_run_id``: a pause, resume or newer claim
    revokes the run, so a stale worker can neither reactivate a paused watch
    nor overwrite a schedule changed during the run.

    Returns the persisted history entry with its ``outcome``, or None when the
    run was fenced out.
    """
    db = db if db is not None else db_firestore
    now = now or utcnow()
    run_id = str(claimed["current_run_id"])
    evaluated_condition = str(claimed.get("condition") or "")
    evaluated_requirements = str(claimed.get("requirements") or "")
    evaluated_condition_hash = goal_hash(evaluated_condition, evaluated_requirements)
    point = run_point(
        result, condition=evaluated_condition, requirements=evaluated_requirements,
        run_id=run_id, ts=now,
    )
    history = {
        key: value for key, value in point.items() if key != "run_id"
    }
    history.update({
        "schema_version": 3,
        "verdict": str(result.get("verdict") or "")[:80],
        "condition_reason": str(result.get("condition_reason") or "")[:400],
        "condition_sources": _evidence_list(result.get("condition_sources")),
        "baseline_changed": bool(result.get("baseline_changed")),
        "baseline_severity": str(result.get("baseline_severity") or "minor")[:10],
        "baseline_summary": str(result.get("baseline_summary") or "")[:400],
        "previous_run_id": str(claimed.get("last_successful_run_id") or ""),
        "standing_run_id": standing_run_id(claimed),
        "consensus_md": str(result.get("consensus") or "")[:share_snapshots.MAX_CONSENSUS_CHARS],
        "differences_data": share_snapshots.sanitize_differences_data(
            result.get("differences_data")
        ),
        "differences_text": str(result.get("differences_text") or "")[
            :share_snapshots.MAX_DIFFERENCES_TEXT_CHARS
        ],
        "sources": share_snapshots.sanitize_sources(result.get("sources")),
        "included_models": list(result.get("included_models") or [])[:6],
        "consensus_model": str(result.get("consensus_model") or "")[:80],
    })
    position_map = opinion_map.sanitize_opinion_map(result.get("opinion_map"))
    if position_map:
        history["opinion_map"] = position_map
    share_ref = db.collection("shares").document(claimed["share_id"])
    history_ref = share_ref.collection("watch_history").document(run_id)
    watch_ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    uid = str(claimed.get("owner_uid") or "")
    owner_ref = _owner_state_ref(db, uid) if uid else None
    # Frische-Signal für SEO (dateModified/sitemap-lastmod) direkt am Share.
    share_updates = {
        "last_watch_run_at": now,
        "latest_watch_run_id": run_id,
    }
    if claimed.get("initial_watch_run"):
        # A query-first Watch has no manual Consensus snapshot.  Its first
        # scheduled result becomes the immutable baseline used by all later
        # comparisons and keeps the page useful if the Watch is deleted.
        share_updates.update({
            "consensus_md": history["consensus_md"],
            "differences_data": history["differences_data"],
            "differences_text": history["differences_text"],
            "sources": history["sources"],
            "included_models": history["included_models"],
            "consensus_model": history["consensus_model"],
            "answered_at": now.isoformat(),
            "awaiting_first_watch_run": False,
            "index_eligible": share_snapshots.compute_index_eligible(
                claimed.get("question") or "",
                history["consensus_md"], history["sources"], history["included_models"],
            ),
        })

    def persist(transaction):
        if uid:
            persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=transaction, now=now)
        current_snapshot = watch_ref.get(transaction=transaction)
        owner_snapshot = (
            owner_ref.get(transaction=transaction) if owner_ref is not None else None
        )
        current = current_snapshot.to_dict() if current_snapshot.exists else None
        if (
            not current
            or str(current.get("current_run_id") or "")
            != str(claimed.get("current_run_id") or "")
        ):
            return None
        effective = effective_watch(claimed, current)
        existing_points = current.get("history_points")
        existing_points = existing_points if isinstance(existing_points, list) else []
        # A goal or its details edited while this run judged the old ones is
        # not judged at all.
        goal_current = goal_hash(
            current.get("condition") or "", current.get("requirements") or "",
        ) == evaluated_condition_hash
        outcome = run_outcome(
            {"history_points": existing_points}, result,
            condition=evaluated_condition if goal_current else "",
            requirements=evaluated_requirements if goal_current else "",
        )
        trigger = outcome["trigger"]
        if outcome["resolved"]:
            event_type = WATCH_EVENT_CONDITION_MET
        elif outcome["recheck"]:
            event_type = WATCH_EVENT_CONFIRMING
        else:
            event_type = WATCH_EVENT_CHANGED if trigger == "changed" else WATCH_EVENT_CHECKED
        updates = {
            "claimed_until": None,
            "current_run_id": None,
            "consecutive_failures": 0,
            "last_run_at": now,
            "last_agreement_score": history["agreement_score"],
            "last_successful_run_id": run_id,
            "last_trigger": trigger,
            "last_signal": outcome["signal"],
            "last_drift_score": (
                position_map.get("shift_score") if isinstance(position_map, dict) else None
            ),
            "last_event_type": event_type,
            "next_run_at": (
                now + drift_signal.CONFIRMATION_DELAY if outcome["recheck"]
                else _next_run_after(claimed, current, now)
            ),
        }
        if outcome["accepted"]:
            updates["accepted_run_id"] = run_id
        if outcome["accepted"] or not current.get("accepted_run_id"):
            # Die Direktlinks folgen der Antwort, die die Watch-Seite zeigt.
            updates["key_links"] = source_links.card_links(history["sources"], history["consensus_md"])
        from app.services import watch_probe

        updates["next_probe_at"] = watch_probe.next_probe_after(effective, now)
        if trigger == "changed":
            updates["last_change_summary"] = history["change_summary"]
        if goal_current and point["condition_status"] in {"met", "not_met"}:
            updates["last_condition_status"] = point["condition_status"]
            updates["last_condition_hash"] = evaluated_condition_hash
        resolves = outcome["resolved"] and current.get("status") == "active"
        if resolves:
            updates.update({
                "status": WATCH_STATUS_RESOLVED,
                "next_run_at": None,
                "next_probe_at": None,
                "resolution": {
                    "run_id": run_id,
                    "at": now,
                    "condition": evaluated_condition,
                    "requirements": evaluated_requirements,
                    "reason": history["condition_reason"],
                    "sources": history["condition_sources"],
                },
            })
        compact = {
            key: value
            for key, value in {
                **history, "run_id": run_id, "trigger": trigger, "event_type": event_type,
            }.items()
            if key in _COMPACT_HISTORY_FIELDS
        }
        updates["history_points"] = (existing_points + [compact])[-WATCH_HISTORY_POINTS:]
        transaction.set(history_ref, {**history, "trigger": trigger, "event_type": event_type})
        transaction.update(watch_ref, updates)
        transaction.update(share_ref, share_updates)
        if resolves and owner_snapshot is not None and owner_snapshot.exists:
            # A resolved watch no longer runs, so it frees its active slot.
            # Publisher watches never reach this: they carry no goal.
            transaction.set(owner_ref, {
                "schema_version": 1,
                "active_count": max(
                    0, _safe_count((owner_snapshot.to_dict() or {}).get("active_count")) - 1
                ),
                "updated_at": now,
            })
        # Durable outbox items commit together with the result. The
        # builder sees the CURRENT alert rules and channels, not the claim.
        for item in (notifications(effective, outcome) if notifications else []) or []:
            notification_outbox.stage(transaction, db, item)
        return {"outcome": outcome, "trigger": trigger, "event_type": event_type}

    committed = _run_transaction(db, persist)
    if not committed:
        return None
    share_snapshots.invalidate_share_cache(claimed["share_id"])
    return {**history, **committed, "run_id": run_id}


def fail_watch_run(watch_id: str, claimed: dict, *, now=None, db=None,
                   notifications=None) -> bool | None:
    """Record no history; pause after the third consecutive failure.

    Returns None when the run was fenced out (paused, resumed or reclaimed
    meanwhile), True when this failure paused the watch. ``notifications``
    optionally builds the "paused" outbox items, staged atomically.
    """
    db = db if db is not None else db_firestore
    now = now or utcnow()
    ref = db.collection(WATCHES_COLLECTION).document(watch_id)
    uid = str(claimed.get("owner_uid") or "")
    if uid:
        _ensure_watch_indexes(uid, _watch_uniqueness_key(claimed), db=db)
    owner_ref = _owner_state_ref(db, uid) if uid else None

    def fail(transaction):
        if uid:
            persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=transaction, now=now)
        snapshot = ref.get(transaction=transaction)
        owner_snapshot = (
            owner_ref.get(transaction=transaction) if owner_ref is not None else None
        )
        current = snapshot.to_dict() if snapshot.exists else None
        if (
            not current
            or str(current.get("current_run_id") or "")
            != str(claimed.get("current_run_id") or "")
        ):
            return None
        failures = _safe_count(current.get("consecutive_failures")) + 1
        was_active = current.get("status") == "active"
        paused = failures >= 3 and was_active
        # Only an active watch can be moved by a failure. Any other status is
        # an owner/admin decision this worker must never overwrite; the
        # counter transaction below then stays consistent with the status.
        if paused:
            status = "paused_error"
        else:
            status = current.get("status") or "active"
        transaction.update(ref, {
            "status": status,
            "next_run_at": _next_run_after(claimed, current, now),
            "claimed_until": None,
            "current_run_id": None,
            "consecutive_failures": failures,
            "last_run_at": now,
            "last_event_type": WATCH_EVENT_RUN_FAILED,
        })
        if paused and notifications is not None:
            for item in notifications(effective_watch(claimed, current)) or []:
                notification_outbox.stage(transaction, db, item)
        if paused and owner_ref is not None:
            owner_state = (
                owner_snapshot.to_dict() if owner_snapshot and owner_snapshot.exists else {}
            )
            transaction.set(owner_ref, {
                "schema_version": 1,
                "active_count": max(
                    0, _safe_count((owner_state or {}).get("active_count")) - 1
                ),
                "updated_at": now,
            })
        return paused

    return _run_transaction(db, fail)
