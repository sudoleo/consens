"""A webhook authorizes one immutable Watch. No delivery text enters the prompt."""
from __future__ import annotations

import hashlib
import json
import re
import secrets
from datetime import datetime, timezone

from app.services import persistence_guard, watch_service

INTERVAL = "event"
FIELDS = {"next_run_at": "event_at", "running": "event_running"}
STATES = {"active": "listening", "paused": "muted"}
PROFILE = "web-read-v1"
TOOLS = frozenset({"web_search", "read_source"})
MAX_PENDING = 32
TYPE = r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$"
RECEIPTS = "agent_watch_deliveries"


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _revision(watch_id, data):
    return _digest(json.dumps([watch_id, data["uid"], data["task"], data["event_type"], PROFILE]))


def setup(watch_id, data, event_type, key):
    data.update(event_type=event_type, event_key=_digest(key), event_profile=PROFILE,
                email_enabled=False, telegram_enabled=False, next_run_at=None)
    data["event_version"] = _revision(watch_id, data)


def current(watch_id, data):
    return (data.get("interval") == INTERVAL and data.get("event_profile") == PROFILE
            and data.get("event_version") == _revision(watch_id, data))


def accepted_at(event):
    # A missing timestamp must never grant a fresh window on resume or recovery.
    value = event.get("accepted_at")
    return datetime.fromisoformat(value) if value else datetime.min.replace(tzinfo=timezone.utc)


def authorized(watch, run, question):
    from app.services import agent_watches as watches
    running = watch.get("running") or {}
    return (current(run["watch_id"], watch) and watch["status"] == "active"
            and not running.get("rescheduled") and running.get("event") == run.get("event")
            and (run.get("event") or {}).get("version") == watch["event_version"]
            and watches.utcnow() - accepted_at(run["event"]) < watches.LATE_AFTER
            and running.get("request_id") == run.get("request_id") and question == watch["task"])


def receipts(db, uid):
    return db.collection("users").document(uid).collection(RECEIPTS)


def deliver(db, token, event_type, delivery_id, *, now):
    from app.services import agent_watches as watches
    if not re.fullmatch(r"[a-f0-9]{32}\.[a-f0-9]{64}", token):
        return "denied"
    watch_id, key = token.split(".")
    ref = db.collection(watches.COLLECTION).document(watch_id)

    def operation(tx):
        data = watches.watch_data(ref.get(transaction=tx))
        if (not current(watch_id, data) or data.get("status") != watches.STATUS_ACTIVE
                or not secrets.compare_digest(_digest(key), data.get("event_key", ""))):
            return "denied"
        if event_type != data["event_type"]:
            return "filtered"
        uid = data["uid"]
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        # One source per Watch. No raw delivery identifier in the permanent receipt.
        receipt = receipts(db, uid).document(_digest(watch_id + "." + delivery_id))
        if receipt.get(transaction=tx).exists:
            return "duplicate"
        # A long outage must not let expired deliveries block the next one.
        expired = watches._expired_events(data, now)
        queue = expired.get("event_queue", data.get("event_queue")) or []
        if len(queue) >= MAX_PENDING:
            return "busy"
        event = {"id": delivery_id, "accepted_at": now.isoformat(), "version": data["event_version"]}
        tx.set(receipt, {"at": now})
        due = expired.get("next_run_at", data.get("next_run_at")) or now
        watches._change(tx, db, watch_id, data, {**expired, "event_queue": [*queue, event], "next_run_at": due})
        return "queued"

    result = watch_service._run_transaction(db, operation)
    if result == "queued":
        watches._wake_scheduler()
    return result
