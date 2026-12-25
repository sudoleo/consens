"""What a server from before there were one-time tasks does with the records in
``agent_watches``: its functions as they were (test_agent_watch_versions.py),
without their words. Left as it is; it is not the app's code."""
from __future__ import annotations
import asyncio
import calendar
import logging
import secrets
import threading
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
from google.cloud.firestore_v1.base_query import FieldFilter
from app.core import config as cfg
from app.core.observability import record_metric, safe_exception
from app.core.security import db_firestore
from app.services import notification_outbox as outbox
from app.services import persistence_guard, watch_service
COLLECTION = "agent_watches"
STATE_COLLECTION = "agent_watch_state"
DAYS_COLLECTION = "agent_watch_days"
STATUS_ACTIVE = "active"
STATUS_PAUSED = "paused"
STATUS_DONE = "done"
GOAL_MAX_CHARS = 200
FINDING_MAX_CHARS = 600
REASON_MAX_CHARS = 300
URL_MAX_CHARS = 2000
INTERVALS = {
    "hourly": timedelta(hours=1),
    "every_6_hours": timedelta(hours=6),
    "daily": timedelta(days=1),
    "weekdays": timedelta(days=1),
    "weekly": timedelta(days=7),
    "monthly": timedelta(days=28),
}
ORDER = ("hourly", "every_6_hours", "daily", "weekdays", "weekly", "monthly")
TIMED = frozenset({"daily", "weekdays", "weekly", "monthly"})
SCHEDULE = ("interval", "run_time", "run_weekday", "run_day", "timezone")
DEFAULT_RUN_TIME = "08:00"
LATE_AFTER = timedelta(hours=2)
OVERDUE_AFTER = LATE_AFTER + timedelta(hours=1)
FAILED_LOOKS = frozenset({"failed", "not_started", "cannot_run"})
BUSY_RETRY = timedelta(minutes=10)
DUE_BATCH = 100
RUN_STALE_AFTER = timedelta(hours=2)
LOST_RUN_AFTER = timedelta(minutes=5)
LOOKS_KEPT = 30
LOOK_SUMMARY_CHARS = 280
_running: dict[str, str] = {}
_running_lock = threading.Lock()


class AgentWatchError(ValueError):

    def __init__(self, code: str, message: str, *, status: int = 422):
        super().__init__(message)
        self.code = code
        self.status = status


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _db(db):
    return db if db is not None else db_firestore


def _ref(db, watch_id: str):
    return db.collection(COLLECTION).document(watch_id)


def _slots_ref(db, uid: str):
    return db.collection("users").document(uid).collection(STATE_COLLECTION).document("slots")


def _line(value, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def active_limit(tier) -> int:
    return cfg.get_agent_watch_active_limit(tier)


def allowed_intervals(tier) -> list[str]:
    shortest = timedelta(hours=cfg.get_agent_watch_min_hours(tier))
    return [name for name in ORDER if INTERVALS[name] >= shortest]


def fit_interval(interval: str, tier) -> str:
    allowed = allowed_intervals(tier)
    if interval in allowed:
        return interval
    return allowed[0] if allowed else "weekly"


def validate_schedule(interval, run_time="", weekday="", timezone_name="", day=0, *, now: datetime | None = None) -> dict:
    interval = str(interval or "")
    if interval not in INTERVALS:
        raise AgentWatchError("invalid_interval", "Choose how often the Watch runs.")
    zone = str(timezone_name or "").strip() or "UTC"
    try:
        if interval in TIMED:
            run_time, zone = watch_service.validate_run_schedule(run_time or DEFAULT_RUN_TIME, zone)
            weekday = watch_service.validate_run_weekday(weekday if interval == "weekly" else "", interval, has_run_time=True)
        else:
            _time, zone = watch_service.validate_run_schedule(DEFAULT_RUN_TIME, zone)
            run_time = weekday = ""
        if interval != "monthly":
            day = 0
        elif not day:
            day = (now or utcnow()).astimezone(ZoneInfo(zone)).day
        elif not isinstance(day, int) or not 1 <= day <= 31:
            raise AgentWatchError("invalid_run_day", "Choose a day of the month from 1 to 31.")
    except watch_service.WatchError as exc:
        raise AgentWatchError(exc.code, exc.message) from None
    return {"interval": interval, "run_time": run_time, "run_weekday": weekday, "run_day": day, "timezone": zone}


def _on_its_days(schedule: dict, *, after: datetime) -> datetime:
    zone = ZoneInfo(schedule["timezone"])
    clock = time(*(int(part) for part in schedule["run_time"].split(":")))
    date = after.astimezone(zone).date()
    while True:
        if schedule["interval"] == "weekdays":
            fits = date.weekday() < 5
        else:
            fits = date.day == min(int(schedule.get("run_day") or 1), calendar.monthrange(date.year, date.month)[1])
        moment = datetime.combine(date, clock, tzinfo=zone).astimezone(timezone.utc)
        if fits and moment > after:
            return moment
        date += timedelta(days=1)


def next_run(schedule: dict, *, now: datetime, previous: datetime | None = None) -> datetime:
    interval = schedule["interval"]
    if interval in {"weekdays", "monthly"}:
        return _on_its_days(schedule, after=max(now, previous or now))
    if interval in TIMED:
        weekday = schedule.get("run_weekday") or ""
        if previous is None and not weekday:
            return watch_service.next_scheduled_run(
                "daily", schedule["run_time"], schedule["timezone"], "", now=now,
                previous_scheduled=now - timedelta(days=1))
        return watch_service.next_scheduled_run(
            interval, schedule["run_time"], schedule["timezone"], weekday,
            now=now, previous_scheduled=previous)
    step = INTERVALS[interval]
    candidate = (previous or now) + step
    while candidate <= now:
        candidate += step
    return candidate


def serialize(watch_id: str, data: dict) -> dict:
    from app.services import watch_images
    last = data.get("last_run") if isinstance(data.get("last_run"), dict) else {}
    nxt = data.get("next_run_at")
    created = data.get("created_at")
    return {
        "id": watch_id, "chat_id": data.get("chat_id") or "", "turn_id": data.get("turn_id") or "",
        "bookmark_id": data.get("bookmark_id") or "",
        # None for a Watch from before the field (watch-dashboard.js, chatPending).
        "own_chat": data["own_chat"] if isinstance(data.get("own_chat"), bool) else None,
        "task": data.get("task") or "",
        "goal": data.get("goal") or "", "status": data.get("status") or STATUS_DONE,
        "interval": data.get("interval") or "", "run_time": data.get("run_time") or "",
        "run_weekday": data.get("run_weekday") or "", "run_day": int(data.get("run_day") or 0),
        "timezone": data.get("timezone") or "",
        "next_run_at": nxt.isoformat() if isinstance(nxt, datetime) else None,
        "created_at": created.isoformat() if isinstance(created, datetime) else None,
        "runs": int(data.get("runs") or 0),
        "last_run": {"at": last["at"].isoformat() if isinstance(last.get("at"), datetime) else None,
                     "outcome": last.get("outcome") or "", "summary": last.get("summary") or "",
                     "evidence_url": last.get("evidence_url") or ""} if last else None,
        "looks": _looks_view(data),
        # A run is going right now (claim noted it, its end has not come yet).
        "looking": _looking(data),
        "ended": data.get("ended") or "",
        # A finding, a question or the goal the user has not looked at yet (``seen``).
        "unread": data.get("unread") is True,
        # email_enabled, telegram_enabled: the switch of every channel.
        **{switch: outbox.channel_on(data, channel, defaults=outbox.AGENT_WATCH_CHANNEL_DEFAULTS)
           for channel, switch in outbox.CHANNEL_SWITCHES.items()},
        "image": watch_images.image_view(watch_id, data),
    }


def _look(outcome: str, at: datetime, summary="") -> dict:
    look = {"at": at, "outcome": str(outcome or "")}
    line = _line(summary, LOOK_SUMMARY_CHARS + 1)
    if line:
        look["summary"] = line if len(line) <= LOOK_SUMMARY_CHARS else line[:LOOK_SUMMARY_CHARS - 1].rstrip() + "…"
    return look


def _legacy_look(data: dict) -> list[dict]:
    last = data.get("last_run") if isinstance(data.get("last_run"), dict) else {}
    if not isinstance(last.get("at"), datetime) or not last.get("outcome") or last.get("outcome") == "already_ran":
        return []
    return [_look(last["outcome"], last["at"], last.get("summary") or "")]


def _with_look(data: dict, look: dict) -> list[dict]:
    kept = [item for item in (data.get("looks") or []) if isinstance(item, dict) and isinstance(item.get("at"), datetime)]
    if "looks" not in data:
        # A Watch from before ``looks``: its last run stays its first look.
        kept = _legacy_look(data)
    return [*kept, look][-LOOKS_KEPT:]


def _looks_view(data: dict) -> list[dict]:
    looks = [item for item in (data.get("looks") or []) if isinstance(item, dict) and isinstance(item.get("at"), datetime)]
    if not looks:
        looks = _legacy_look(data)
    return [{"at": item["at"].isoformat(), "outcome": str(item.get("outcome") or ""),
             "summary": str(item.get("summary") or "")} for item in looks[-LOOKS_KEPT:]]


def _looking(data: dict, now: datetime | None = None) -> bool:
    running = data.get("running") if isinstance(data.get("running"), dict) else {}
    started = running.get("started_at")
    return (data.get("status") == STATUS_ACTIVE and isinstance(started, datetime)
            and (now or utcnow()) - started < RUN_STALE_AFTER)


def failing(data: dict) -> bool:
    looks = _looks_view(data)
    return data.get("status") == STATUS_ACTIVE and bool(looks) and looks[-1]["outcome"] in FAILED_LOOKS


def overdue(data: dict, *, now: datetime) -> bool:
    scheduled = data.get("next_run_at")
    return (data.get("status") == STATUS_ACTIVE and not _looking(data, now)
            and isinstance(scheduled, datetime) and now - scheduled > OVERDUE_AFTER)


def outlook(uid: str, chat_id: str, tier, *, db=None) -> dict:
    db = _db(db)
    snapshot = _slots_ref(db, uid).get()
    active = dict((snapshot.to_dict() or {}).get("active") or {}) if snapshot.exists else {}
    limit = active_limit(tier)
    return {"already_watched": chat_id in active.values(), "active_count": len(active),
            "active_limit": limit, "limit_reached": len(active) >= limit,
            "intervals": allowed_intervals(tier)}


def _bookmark_id(db, uid: str, chat_id: str) -> str:
    query = (db.collection("users").document(uid).collection("bookmarks")
             .where(filter=FieldFilter("chat_id", "==", chat_id)).limit(1))
    for snapshot in query.stream():
        return snapshot.id
    return ""


def _owned(tx, db, uid: str, watch_id: str) -> dict:
    snapshot = _ref(db, watch_id).get(transaction=tx)
    data = (snapshot.to_dict() or {}) if snapshot.exists else {}
    if data.get("uid") != uid:
        raise AgentWatchError("not_found", "This Watch no longer exists.", status=404)
    return data


def _pause(tx, db, watch_id: str, data: dict, *, now: datetime) -> dict:
    slots_ref = _slots_ref(db, data["uid"])
    slots = slots_ref.get(transaction=tx)
    active = dict((slots.to_dict() or {}).get("active") or {}) if slots.exists else {}
    active.pop(watch_id, None)
    tx.set(slots_ref, {"active": active, "updated_at": now})
    # A busy run's retry (retry_of) ends here: after the resume, late counts from the new time.
    return {"status": STATUS_PAUSED, "next_run_at": None, "retry_of": None, "updated_at": now}


def pause(uid: str, watch_id: str, *, db=None, now: datetime | None = None) -> dict:
    db = _db(db)
    now = now or utcnow()

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        if data.get("status") != STATUS_ACTIVE:
            return data
        patch = _pause(tx, db, watch_id, data, now=now)
        tx.update(_ref(db, watch_id), patch)
        return {**data, **patch}

    return serialize(watch_id, watch_service._run_transaction(db, operation))


def resume(uid: str, watch_id: str, *, tier, db=None, now: datetime | None = None) -> dict:
    db = _db(db)
    now = now or utcnow()
    limit = active_limit(tier)

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        if data.get("status") != STATUS_PAUSED:
            return data
        slots_ref = _slots_ref(db, uid)
        slots = slots_ref.get(transaction=tx)
        active = dict((slots.to_dict() or {}).get("active") or {}) if slots.exists else {}
        if data.get("chat_id") in active.values():
            raise AgentWatchError("already_watched", "This chat already has a Watch.", status=409)
        if len(active) >= limit:
            raise AgentWatchError("limit_reached", "All your Watches are in use. End one first.", status=429)
        interval = fit_interval(data.get("interval") or "daily", tier)
        schedule = {"interval": interval,
                    "run_time": (data.get("run_time") or DEFAULT_RUN_TIME) if interval in TIMED else "",
                    "run_weekday": (data.get("run_weekday") or "") if interval == "weekly" else "",
                    "run_day": int(data.get("run_day") or 1) if interval == "monthly" else 0,
                    "timezone": data.get("timezone") or "UTC"}
        patch = {"status": STATUS_ACTIVE, **schedule, "next_run_at": next_run(schedule, now=now), "retry_of": None,
                 "updated_at": now}
        tx.update(_ref(db, watch_id), patch)
        tx.set(slots_ref, {"active": {**active, watch_id: data.get("chat_id")}, "updated_at": now})
        return {**data, **patch}

    return serialize(watch_id, watch_service._run_transaction(db, operation))


def seen(uid: str, watch_id: str, *, db=None, now: datetime | None = None) -> dict:
    db = _db(db)
    now = now or utcnow()

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        if data.get("unread") is True:
            tx.update(_ref(db, watch_id), {"unread": False, "seen_at": now})
            data = {**data, "unread": False}
        return data

    return serialize(watch_id, watch_service._run_transaction(db, operation))


def update(uid: str, watch_id: str, *, tier=None, email: bool | None = None, telegram: bool | None = None,
           goal: str | None = None, interval: str | None = None, run_time: str | None = None,
           weekday: str | None = None, day: int | None = None, timezone_name: str | None = None, db=None,
           now: datetime | None = None) -> dict:
    db = _db(db)
    now = now or utcnow()
    channels = {key: value for key, value in (("email_enabled", email), ("telegram_enabled", telegram))
                if isinstance(value, bool)}
    if goal is not None:
        goal = _line(goal, GOAL_MAX_CHARS + 1)
        if len(goal) > GOAL_MAX_CHARS:
            raise AgentWatchError("invalid_goal", "Keep the goal to one short sentence.")
    reschedules = any(value is not None for value in (interval, run_time, weekday, day, timezone_name))

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        patch = dict(channels)
        if (goal is not None or reschedules) and data.get("status") not in {STATUS_ACTIVE, STATUS_PAUSED}:
            raise AgentWatchError("ended", "This Watch has ended.", status=409)
        if goal is not None:
            patch["goal"] = goal
        if reschedules:
            wanted = str(interval or data.get("interval") or "daily")
            schedule = validate_schedule(
                wanted, data.get("run_time") if run_time is None else run_time,
                ((data.get("run_weekday") if weekday is None else weekday) or "") if wanted == "weekly" else "",
                data.get("timezone") if timezone_name is None else timezone_name,
                data.get("run_day") if day is None else day, now=now)
            stored = {key: data.get(key) or ("" if key != "run_day" else 0) for key in schedule}
            # Saved as it stands (the panel's Save without a change): nothing
            # moves, an hourly Watch's next run is not pushed out by an hour.
            if schedule != stored:
                if schedule["interval"] not in allowed_intervals(tier):
                    raise AgentWatchError("interval_not_allowed", "Runs this often need a higher plan.", status=403)
                patch.update(schedule)
                if data.get("status") == STATUS_ACTIVE:
                    patch.update({"next_run_at": next_run(schedule, now=now), "retry_of": None})
        if patch:
            tx.update(_ref(db, watch_id), {**patch, "updated_at": now})
        return {**data, **patch}

    return serialize(watch_id, watch_service._run_transaction(db, operation))


def list_for(uid: str, *, chat_id: str = "", db=None) -> list[dict]:
    db = _db(db)
    query = db.collection(COLLECTION).where(filter=FieldFilter("uid", "==", uid))
    items = [serialize(snapshot.id, snapshot.to_dict() or {}) for snapshot in query.stream()]
    if chat_id:
        items = [item for item in items if item["chat_id"] == chat_id]
    return sorted(items, key=lambda item: (item["status"] != STATUS_ACTIVE, item["next_run_at"] or ""))


def _drop_images(db, watch_ids) -> None:
    from app.services import watch_images
    for watch_id in watch_ids:
        db.collection(watch_images.WATCH_IMAGES_COLLECTION).document(watch_id).delete()
        watch_images.forget(watch_id)


def _end(tx, db, watch_id: str, data: dict, *, reason: str, now: datetime) -> None:
    slots_ref = _slots_ref(db, data["uid"])
    slots = slots_ref.get(transaction=tx)
    active = dict((slots.to_dict() or {}).get("active") or {}) if slots.exists else {}
    tx.update(_ref(db, watch_id), {"status": STATUS_DONE, "next_run_at": None, "ended": reason,
                                   "ended_at": now, "updated_at": now})
    if watch_id in active:
        active.pop(watch_id)
        tx.set(slots_ref, {"active": active, "updated_at": now})


def stop(uid: str, watch_id: str, *, db=None, now: datetime | None = None) -> dict:
    db = _db(db)
    now = now or utcnow()
    ref = _ref(db, watch_id)
    unrun = {}

    def operation(tx):
        snapshot = ref.get(transaction=tx)
        data = (snapshot.to_dict() or {}) if snapshot.exists else {}
        if data.get("uid") != uid:
            raise AgentWatchError("not_found", "This Watch no longer exists.", status=404)
        # Never claimed (claim counts runs): no run can start in its chat any more.
        unrun["ended"] = data.get("status") in {STATUS_ACTIVE, STATUS_PAUSED} and not int(data.get("runs") or 0)
        if data.get("status") in {STATUS_ACTIVE, STATUS_PAUSED}:
            _end(tx, db, watch_id, data, reason="user", now=now)
            data = {**data, "status": STATUS_DONE, "next_run_at": None, "ended": "user"}
        return data

    data = watch_service._run_transaction(db, operation)
    if unrun.get("ended") and not data.get("turn_id"):
        _drop_unused_chat(db, uid, str(data.get("chat_id") or ""))
    return serialize(watch_id, data)


def _drop_unused_chat(db, uid: str, chat_id: str) -> None:
    from app.services.agent_runs import AgentRunStore
    store = AgentRunStore(db)
    try:
        if not chat_id or _bookmark_id(db, uid, chat_id):
            return
        if int(store.get_chat(uid, chat_id).get("turn_count") or 0):
            return
        store.delete_chat(uid, chat_id)
    except Exception as exc:
        logging.warning("Unused agent watch chat not removed category=%s", safe_exception(exc))


def delete_for_chat(db, uid: str, chat_id: str) -> int:
    db = _db(db)
    query = db.collection(COLLECTION).where(filter=FieldFilter("uid", "==", uid))
    ids = [snapshot.id for snapshot in query.stream() if (snapshot.to_dict() or {}).get("chat_id") == chat_id]
    if not ids:
        return 0

    def operation(tx):
        slots_ref = _slots_ref(db, uid)
        slots = slots_ref.get(transaction=tx)
        active = dict((slots.to_dict() or {}).get("active") or {}) if slots.exists else {}
        for watch_id in ids:
            tx.delete(_ref(db, watch_id))
            active.pop(watch_id, None)
        if slots.exists:
            tx.set(slots_ref, {"active": active, "updated_at": utcnow()})

    watch_service._run_transaction(db, operation)
    _drop_images(db, ids)
    return len(ids)


def delete_for_account(db, uid: str) -> int:
    db = _db(db)
    ids = []
    for snapshot in db.collection(COLLECTION).where(filter=FieldFilter("uid", "==", uid)).stream():
        snapshot.reference.delete()
        ids.append(snapshot.id)
    _slots_ref(db, uid).delete()
    _drop_images(db, ids)
    _forget_in_days(db, uid)
    return len(ids)


def _forget_in_days(db, uid: str) -> None:
    for snapshot in db.collection(DAYS_COLLECTION).stream():
        if uid not in dict((snapshot.to_dict() or {}).get("accounts") or {}):
            continue

        def operation(tx, ref=snapshot.reference):
            day = ref.get(transaction=tx)
            accounts = dict(((day.to_dict() or {}) if day.exists else {}).get("accounts") or {})
            if accounts.pop(uid, None) is not None:
                tx.update(ref, {"accounts": accounts})
        watch_service._run_transaction(db, operation)


def _stream(query):
    try:
        return query.stream(retry=None, timeout=3.0)
    except TypeError:  # lightweight test doubles
        return query.stream()


def _waited_since(data: dict) -> datetime:
    last = data.get("last_run") if isinstance(data.get("last_run"), dict) else {}
    at = last.get("at")
    return at if isinstance(at, datetime) else datetime.min.replace(tzinfo=timezone.utc)


def due(*, now: datetime | None = None, db=None, max_items: int = DUE_BATCH) -> list[tuple[str, str]]:
    db = _db(db)
    now = now or utcnow()
    query = (db.collection(COLLECTION).where(filter=FieldFilter("next_run_at", "<=", now))
             .order_by("next_run_at").limit(max_items))
    found = [(snapshot.id, snapshot.to_dict() or {}) for snapshot in _stream(query)]
    found.sort(key=lambda item: (item[1].get("next_run_at") if isinstance(item[1].get("next_run_at"), datetime)
                                 else now, _waited_since(item[1])))
    return [(watch_id, str(data.get("uid") or "")) for watch_id, data in found]


def earliest_next_run_at(*, db=None) -> datetime | None:
    db = _db(db)
    query = (db.collection(COLLECTION).where(filter=FieldFilter("next_run_at", "<=", datetime.max.replace(tzinfo=timezone.utc)))
             .order_by("next_run_at").limit(1))
    for snapshot in _stream(query):
        value = (snapshot.to_dict() or {}).get("next_run_at")
        return value if isinstance(value, datetime) else None
    return None


def _day_ref(db, now: datetime):
    return db.collection(DAYS_COLLECTION).document(now.date().isoformat())


def claim(watch_id: str, *, now: datetime | None = None, db=None, tier=None) -> tuple[dict | None, str]:
    db = _db(db)
    now = now or utcnow()
    ref = _ref(db, watch_id)
    day_ref = _day_ref(db, now)
    cap, account_cap = cfg.get_agent_watch_max_runs_per_day(), cfg.get_agent_watch_max_runs_per_account_day()

    def operation(tx):
        snapshot, day = ref.get(transaction=tx), day_ref.get(transaction=tx)
        data = (snapshot.to_dict() or {}) if snapshot.exists else {}
        attempt = data.get("next_run_at")
        if data.get("status") != STATUS_ACTIVE or not isinstance(attempt, datetime) or attempt > now:
            return None, "not_due"
        running = data.get("running") if isinstance(data.get("running"), dict) else None
        if running and isinstance(running.get("started_at"), datetime) and now - running["started_at"] < RUN_STALE_AFTER:
            return None, "running"
        scheduled = data.get("retry_of") if isinstance(data.get("retry_of"), datetime) else attempt
        schedule = {key: data.get(key) for key in SCHEDULE}
        if tier is not None and schedule["interval"] not in allowed_intervals(tier):
            schedule = validate_schedule(fit_interval(schedule["interval"], tier), schedule["run_time"],
                                         schedule["run_weekday"], schedule["timezone"], schedule["run_day"], now=now)
        following = next_run(schedule, now=now, previous=scheduled)
        if now - scheduled > LATE_AFTER:
            tx.update(ref, {**schedule, "next_run_at": following, "retry_of": None, "last_skipped_at": now,
                            "updated_at": now})
            return None, "late"
        uid = str(data.get("uid") or "")
        day_data = (day.to_dict() or {}) if day.exists else {}
        accounts = dict(day_data.get("accounts") or {})
        runs_today, account_runs = int(day_data.get("runs") or 0), int(accounts.get(uid) or 0)
        if runs_today >= cap:
            return None, "budget"
        if account_runs >= account_cap:
            return None, "account_budget"
        # Each attempt its own request: a refused one may have left its turn.
        request_id = f"watch.{watch_id[:16]}.{int(attempt.timestamp())}"
        tx.update(ref, {**schedule, "next_run_at": following, "retry_of": None,
                        "running": {"request_id": request_id, "started_at": now, "scheduled_at": scheduled},
                        "runs": int(data.get("runs") or 0) + 1, "updated_at": now})
        tx.set(day_ref, {"runs": runs_today + 1, "accounts": {**accounts, uid: account_runs + 1}, "updated_at": now})
        return {**data, **schedule, "id": watch_id, "request_id": request_id, "scheduled_at": scheduled}, ""

    return watch_service._run_transaction(db, operation)


def _retry_soon(watch_id: str, run: dict, *, db, now: datetime, request_id: str = "") -> None:
    scheduled = run.get("scheduled_at")
    retry = now + BUSY_RETRY
    ref = _ref(db, watch_id)
    day_ref = _day_ref(db, run.get("claimed_at") if isinstance(run.get("claimed_at"), datetime) else now)

    def operation(tx):
        snapshot, day = ref.get(transaction=tx), day_ref.get(transaction=tx)
        data = (snapshot.to_dict() or {}) if snapshot.exists else {}
        if request_id and (data.get("running") or {}).get("request_id") != request_id:
            return
        if data.get("uid") and day.exists:
            day_data = day.to_dict() or {}
            accounts = dict(day_data.get("accounts") or {})
            uid = data["uid"]
            accounts[uid] = max(0, int(accounts.get(uid) or 0) - 1)
            tx.set(day_ref, {"runs": max(0, int(day_data.get("runs") or 0) - 1), "accounts": accounts,
                             "updated_at": now})
        if not data:
            return
        patch = {"running": None, "runs": max(0, int(data.get("runs") or 0) - 1), "updated_at": now}
        following = data.get("next_run_at")
        if (data.get("status") == STATUS_ACTIVE and isinstance(scheduled, datetime)
                and retry - scheduled <= LATE_AFTER
                and not (isinstance(following, datetime) and following <= retry)):
            # Before the schedule's next time: the same run once more.
            patch["next_run_at"], patch["retry_of"] = retry, scheduled
        tx.update(ref, patch)

    watch_service._run_transaction(db, operation)
_ENDING = frozenset({"chat_gone", "google_data", "cannot_run"})


def _not_started(watch_id: str, outcome: str, *, db, now: datetime) -> None:
    ref = _ref(db, watch_id)

    def operation(tx):
        snapshot = ref.get(transaction=tx)
        if not snapshot.exists:
            return
        data = snapshot.to_dict() or {}
        patch = {"running": None, "updated_at": now,
                 "last_run": {"at": now, "turn_id": "", "outcome": outcome, "summary": ""}}
        if outcome != "already_ran":
            # A run that ran already is no look of its own.
            patch["looks"] = _with_look(data, _look(outcome, now))
        if outcome in _ENDING and data.get("status") in {STATUS_ACTIVE, STATUS_PAUSED}:
            _end(tx, db, watch_id, data, reason=outcome, now=now)
            patch["unread"] = outcome != "chat_gone"
        tx.update(ref, patch)

    watch_service._run_transaction(db, operation)


def _forget(watch_id: str) -> None:
    with _running_lock:
        _running.pop(watch_id, None)


def _lost(*, now: datetime, db) -> list[tuple[str, dict]]:
    query = (db.collection(COLLECTION)
             .where(filter=FieldFilter("running.started_at", "<=", now - LOST_RUN_AFTER))
             .order_by("running.started_at").limit(DUE_BATCH))
    found = [(snapshot.id, snapshot.to_dict() or {}) for snapshot in _stream(query)]
    with _running_lock:
        return [(watch_id, data) for watch_id, data in found if watch_id not in _running]


def _over_since(turn: dict) -> datetime | None:
    ended = turn.get("completed_at") if turn.get("status") == "completed" else turn.get("failed_at")
    if isinstance(ended, str):
        try:
            ended = datetime.fromisoformat(ended)
        except ValueError:
            return None
    return ended if isinstance(ended, datetime) else None


def settle_lost_runs(*, now: datetime | None = None, db=None) -> int:
    from app.services.agent_runs import AgentRunStore
    from app.services.chat_store import _idempotent_turn_id
    db = _db(db)
    now = now or utcnow()
    settled = 0
    for watch_id, data in _lost(now=now, db=db):
        uid, chat_id = str(data.get("uid") or ""), str(data.get("chat_id") or "")
        running = data["running"]
        request_id = str(running.get("request_id") or "")
        if not uid or not chat_id or not request_id:
            continue
        store = AgentRunStore(db)
        turn_id = _idempotent_turn_id(chat_id, request_id)
        try:
            # A dead process's turn is ended by the reaper once its lease ran out.
            store.recover_allowance(uid)
            store.sweep_abandoned_turns(uid, chat_id)
            chat, turn = store.chat_and_turn(uid, chat_id, turn_id)
            if chat.get("status") != "active":
                # The chat's deletion or the next claim ends the Watch.
                continue
            if turn is None:
                _retry_soon(watch_id, {"scheduled_at": running.get("scheduled_at"),
                                       "claimed_at": running.get("started_at")},
                            db=db, now=now, request_id=request_id)
                settled += 1
                continue
            over = _over_since(turn)
            if turn.get("status") not in {"completed", "failed"} or over is None or now - over < LOST_RUN_AFTER:
                continue
            turn_ended(uid, chat_id, turn_id, {"watch_id": watch_id, "request_id": request_id},
                       db=db, now=now, late=True)
            settled += 1
        except Exception as exc:
            logging.warning("Agent watch run end not settled category=%s", safe_exception(exc))
    if settled:
        logging.warning("Agent watch: %d run end(s) settled late", settled)
    return settled


def _review_line(turn: dict) -> dict:
    audit = ((turn.get("agent_review") or {}).get("audit") or {})
    reviewers = audit.get("reviewers") if isinstance(audit.get("reviewers"), list) else []
    issues = audit.get("issues") if isinstance(audit.get("issues"), list) else []
    return {"reviewers": len(reviewers), "issues": len(issues)}


def _outcome(turn: dict) -> tuple[str, dict]:
    run = turn.get("agent_watch_run") if isinstance(turn.get("agent_watch_run"), dict) else {}
    finding = run.get("finding") if isinstance(run.get("finding"), dict) else None
    done = run.get("done") if isinstance(run.get("done"), dict) else None
    pause = run.get("pause") if isinstance(run.get("pause"), dict) and not done else None
    failure = (turn.get("agent_failure") or {}).get("code") if isinstance(turn.get("agent_failure"), dict) else ""
    if finding:
        needs = finding.get("needs_user") or pause is not None
        return ("needs_you" if needs else "finding"), {**finding, "done": done, "pause": pause is not None}
    if done:
        return "done", {"done": done}
    if pause is not None:
        return "needs_you", {"summary": pause.get("reason") or "", "done": None, "pause": True}
    if failure == "hold_timeout":
        # A reviewer halted the run and nobody was there to decide.
        return "needs_you", {"summary": "", "halted": True, "done": None}
    if turn.get("status") == "failed":
        return "failed", {}
    return "quiet", {}


def turn_ended(uid: str, chat_id: str, turn_id: str, watch_run: dict, *, db=None,
               now: datetime | None = None, late: bool = False) -> str:
    from app.services.agent_runs import AgentRunStore
    db = _db(db)
    now = now or utcnow()
    watch_id = watch_run["watch_id"]
    try:
        turn = AgentRunStore(db).get_turn(uid, chat_id, turn_id)
    except Exception as exc:
        logging.warning("Agent watch run turn unreadable category=%s", safe_exception(exc))
        turn = {"status": "failed"}
    outcome, details = _outcome(turn)
    ref = _ref(db, watch_id)
    tells = outcome in {"finding", "needs_you", "done"}
    evidence_url = str(details.get("evidence_url") or "")[:URL_MAX_CHARS]

    def operation(tx):
        snapshot = ref.get(transaction=tx)
        data = (snapshot.to_dict() or {}) if snapshot.exists else {}
        if data.get("uid") != uid:
            return None
        running = data.get("running") if isinstance(data.get("running"), dict) else {}
        if late and running.get("request_id") != watch_run.get("request_id"):
            return None
        ends = details.get("done") is not None and data.get("status") in {STATUS_ACTIVE, STATUS_PAUSED}
        # Paused or ended by the user while this run went on: its finding
        # waits in the chat, no message follows; reaching the goal still tells.
        withdrawn = not ends and (data.get("status") == STATUS_PAUSED
                                  or (data.get("status") == STATUS_DONE and data.get("ended") == "user"))
        pauses = bool(details.get("pause")) and data.get("status") == STATUS_ACTIVE
        if ends:
            _end(tx, db, watch_id, data, reason="goal", now=now)
        patch = _pause(tx, db, watch_id, data, now=now) if pauses else {}
        patch.update({"last_run": {"at": now, "turn_id": turn_id, "outcome": outcome,
                                   "summary": _line(details.get("summary"), FINDING_MAX_CHARS),
                                   "evidence_url": evidence_url},
                      "looks": _with_look(data, _look(outcome, now, details.get("summary") if tells else "")),
                      "updated_at": now})
        if tells:
            patch["unread"] = True
        if running.get("request_id") == watch_run.get("request_id"):
            patch["running"] = None
        tx.update(ref, patch)
        if not tells or withdrawn:
            return data, []
        payload = {
            "outcome": outcome, "task": data.get("task") or "", "goal": data.get("goal") or "",
            "summary": _line(details.get("summary"), FINDING_MAX_CHARS), "evidence_url": evidence_url,
            "evidence_title": _line(details.get("evidence_title"), 240), "halted": bool(details.get("halted")),
            "goal_met": bool(details.get("done")), "paused": pauses,
            "goal_reason": _line((details.get("done") or {}).get("reason"), REASON_MAX_CHARS),
            "review": _review_line(turn), "bookmark_id": data.get("bookmark_id") or ""}
        channels = outbox.watch_channels(data, defaults=outbox.AGENT_WATCH_CHANNEL_DEFAULTS)
        items = [outbox.agent_watch_item(uid=uid, watch_id=watch_id, run_id=turn_id, now=now,
                                         payload=payload, channel=channel) for channel in channels]
        for item in items:
            outbox.stage(tx, db, item)
        return data, [item["id"] for item in items]

    try:
        result = watch_service._run_transaction(db, operation)
    except Exception as exc:
        logging.warning("Agent watch run end not recorded category=%s", safe_exception(exc))
        result = None
    finally:
        _forget(watch_id)
    logging.info("Agent watch run ended outcome=%s", outcome)
    if result is None:
        return outcome
    data, _staged = result
    from app.services import watch_scheduler
    # The messages go out on the scheduler's next pass, which this wakes; a
    # run that waited for this one's room starts there too.
    watch_scheduler.wake_watch_scheduler()
    if outcome != "failed":
        sources = [*([{"url": evidence_url, "title": details.get("evidence_title") or ""}] if evidence_url else []),
                   *(turn.get("sources") or [])]
        PICTURES.look(watch_id, data, sources, db=db)
    return outcome
