"""Watches that run the Agent on a schedule.

A Watch is a task with a schedule in one Agent chat. At its time the server
starts an ordinary Agent turn in that chat (routers/agent.py
start_agent_turn, on agent_background's thread), with no browser open: the
agent does the task with every tool it has in the chat and decides itself
how to look. It reaches the user in three ways only (agent_watch.py
WatchRunTools): ``report_finding`` with a page it opened in this run as
evidence, which mails the user once the turn has ended and its reviewers
have looked; ``finish_watch``, which ends the Watch once its goal is met
(a Watch without a goal runs on, its runs have no finish_watch);
and ``pause_watch``, which pauses it with the reason the user is mailed
when the task cannot be done as it stands. A run without any is quiet: no
mail, and the chat keeps its place in the sidebar (routers/agent.py _final).

What the task says, the agent may do in the user's name: starting the Watch
from its card is that permission (Max). The user is away during
a run, so a card that would wait for them (ask_user, a reviewer's halt)
ends at once (DelegationLoop.hold_timeout); a halt is mailed.

The agent prepares a Watch (agent_watch.py prepare_watch, the card under its
answer); only the user starts it (POST /agent/watches), in the chat where
it was prepared. The records live in the top-level collection
``agent_watches``: the due query spans all accounts, a single-field range on
``next_run_at``, which only an active Watch carries (a one-time task keeps its
time under another name, ONCE_FIELDS). The account's slots
(``users/{uid}/agent_watch_state/slots``) keep the limit and one Watch per
chat in one transaction. Schedules reuse watch_service's local-time rules
for daily and weekly runs.

Nothing is made up later (Max: liegengebliebene Jobs verfallen):
a run more than LATE_AFTER behind its time is skipped to the next one; a run
whose allowance is spent fails like any message, and the next one tries
again.

A one-time task (``interval`` ONCE, on ``run_date``) has no next one, so it
always tells the user how it went: what the run reported or the beginning of
its answer, and else that it did not run, with the task in the user's own
words. Then it is over; ONCE_KEPT later its record goes (purge_once), its
chat stays. It takes a slot of its own kind, and its chat may have a
recurring Watch or more one-time tasks beside it.

A chat holds chat_store.MAX_TURNS_PER_CHAT messages, which an hourly Watch
reaches after three weeks. The run that finds it full takes its Watch to a new
chat (go_on) and runs there, at its time: the same Watch, so its task, its
schedule, its slot and its channels stay as they are. ``earlier_chats`` names
where it was before, for the links between the chats (agent-watch.js).
"""
from __future__ import annotations

import asyncio
import calendar
import logging
import re
import secrets
import threading
from datetime import date as Date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from google.cloud.firestore_v1.base_query import FieldFilter

from app.core import config as cfg
from app.core.observability import record_metric, safe_exception
from app.core.security import db_firestore
from app.services import notification_outbox as outbox
from app.services import persistence_guard, watch_events, watch_service
from app.services.agent_quota import ALLOWANCE_CODES
from app.services.review_places import places_of

COLLECTION = "agent_watches"
STATE_COLLECTION = "agent_watch_state"
DAYS_COLLECTION = "agent_watch_days"
# A day's counts (DAYS_COLLECTION/{date}, with each account's UID) serve that
# day's caps and a run claimed before midnight that gives its run back after
# it. Older days go (purge_days, once a day from run_tick), and an account's
# deletion takes its UID out of those left, or they would keep the UIDs of
# deleted accounts for good.
DAYS_KEPT = 2

STATUS_ACTIVE = "active"
STATUS_PAUSED = "paused"
STATUS_DONE = "done"
# A one-time task still ahead is STATUS_ACTIVE here and for the page. Stored,
# this word and the two fields below take the place of the recurring Watch's:
# while a deploy replaces a server, or after a rollback, one that knows only
# rhythms works on the same records. It would find the task due, take ``once``
# for a rhythm the plan does not allow and run it at the shortest one from
# then on. This way neither its queries nor its actions reach the task.
STATUS_PLANNED = "planned"
ACTIVE_STATES = (STATUS_ACTIVE, STATUS_PLANNED, watch_events.STATES[STATUS_ACTIVE])
ONCE_FIELDS = {"next_run_at": "once_at", "running": "once_running"}

TASK_MIN_CHARS = 8
# Room for a daily brief of several parts in the user's own words (one ran to
# 760 characters), so the agent never shortens a request to fit the card.
TASK_MAX_CHARS = 1000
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
# Shortest first: what a tier allows is a tail of this order (allowed_intervals).
ORDER = ("hourly", "every_6_hours", "daily", "weekdays", "weekly", "monthly")
# These run at a local time of day; the shorter ones every N hours from the start.
TIMED = frozenset({"daily", "weekdays", "weekly", "monthly"})
# What a schedule is made of, on the Watch and in every answer.
SCHEDULE = ("interval", "run_time", "run_weekday", "run_day", "run_date", "timezone")
DEFAULT_RUN_TIME = "08:00"
# Not in INTERVALS: every plan has it, and nothing repeats.
ONCE = "once"
ONCE_LONGEST = timedelta(days=5 * 366)
# How long a one-time task that is over stays on the page: read, or never opened.
ONCE_KEPT = timedelta(days=7)
ONCE_KEPT_UNREAD = timedelta(days=30)
# What its message shows of an answer nobody summed up (FINDING_MAX_CHARS holds it).
ONCE_EXCERPT_CHARS = 500

# A run this far behind its time waits for the next one instead.
LATE_AFTER = timedelta(hours=2)
# The scheduler skips a late morning run on purpose (claim), so a running
# Watch only counts as overdue for the admin (``overdue``) an hour past that.
OVERDUE_AFTER = LATE_AFTER + timedelta(hours=1)
# Outcomes of a look that went wrong: its last one makes the Watch ``failing``.
FAILED_LOOKS = frozenset({"failed", "not_started", "cannot_run"})
# The chat had a turn running: the run tries again this much later.
BUSY_RETRY = timedelta(minutes=10)
# Due runs that wait for room (their account's run, MAX_PARALLEL_RUNS) are
# looked at again after this at the latest; a run's end wakes the loop sooner.
BLOCKED_RECHECK = timedelta(minutes=5)
# Due Watches one tick reads: enough that one account's many Watches at the
# same time do not hide everyone else's (one run per account at a time).
DUE_BATCH = 100
# A run whose end was never recorded (the process died) blocks no later run after this.
RUN_STALE_AFTER = timedelta(hours=2)
# Before that, each tick looks for such runs and notes the end of those whose
# turn is over (settle_lost_runs): what a run found is saved with its turn and
# must reach the user. Younger than this, a run is only starting or ending,
# here or in the process a deploy replaces.
LOST_RUN_AFTER = timedelta(minutes=5)
# Runs one process starts side by side, and never two of one account (its
# workspace serves one chat at a time).
MAX_PARALLEL_RUNS = 3
# What a scheduled run reads of its chat: the newest messages up to this
# many characters (AgentRunStore.messages ``history_chars``), so the
# hundredth run costs what the first did (messages SHORT_HISTORY_TURNS).
HISTORY_CHARS = 40_000
# What the first run in a new chat finds of the full one (go_on): of its newest
# messages this many, the last result, the last finding and at most this many
# of the user's own, which may have changed what the runs do.
CARRY_FROM = 50
CARRY_OWN = 5
# The chats before that a Watch still names.
EARLIER_CHATS = 20
# The runs a Watch keeps for its page (``looks``): the pulse of its row
# shows the newest 14, its detail 30 with what they found, each finding
# cut to a line (the whole one is in the chat).
LOOKS_KEPT = 30
LOOK_SUMMARY_CHARS = 280

_running: dict[str, str] = {}
_running_lock = threading.Lock()
# Chats opened for a Watch, while the database does not say whether it lives
# there or does not take their deletion: chat id -> (uid, watch id). Each tick asks again (settle_chats).
_unsettled: dict[str, tuple[str, str]] = {}


class AgentWatchError(ValueError):
    """A refusal the route returns as ``{error, code}`` with ``status``."""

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


def watch_data(snapshot) -> dict:
    """The stored Watch as everything here works with it; {} for none."""
    data = snapshot.to_dict() or {}
    if data.get("interval") in {ONCE, watch_events.INTERVAL}:
        event = data["interval"] == watch_events.INTERVAL
        fields = watch_events.FIELDS if event else ONCE_FIELDS
        for name, stored in fields.items():
            if stored in data:
                data[name] = data.pop(stored)
        if event:
            for status, stored in watch_events.STATES.items():
                if data.get("status") == stored:
                    data["status"] = status
        elif data.get("status") == STATUS_PLANNED:
            data["status"] = STATUS_ACTIVE
    return data


def _stored(data: dict, interval) -> dict:
    """``data``, a whole Watch or a change to one of this ``interval``, as it is stored."""
    if interval == watch_events.INTERVAL:
        # A server that only knows schedules must never turn a webhook into a daily run.
        data = {watch_events.FIELDS.get(name, name): value for name, value in data.items()}
        if data.get("status") in watch_events.STATES:
            data["status"] = watch_events.STATES[data["status"]]
        return data
    if interval != ONCE:
        return data
    data = {ONCE_FIELDS.get(name, name): value for name, value in data.items()}
    if data.get("status") == STATUS_ACTIVE:
        data["status"] = STATUS_PLANNED
    return data


def _change(tx, db, watch_id: str, watch: dict, patch: dict) -> None:
    """Writes ``patch`` to the Watch read as ``watch``."""
    tx.update(_ref(db, watch_id), _stored(patch, watch.get("interval")))


def _slots_ref(db, uid: str):
    return db.collection("users").document(uid).collection(STATE_COLLECTION).document("slots")


def _line(value, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


# --- limits and schedule ---------------------------------------------------

def active_limit(tier) -> int:
    return cfg.get_agent_watch_active_limit(tier)


def once_limit(tier) -> int:
    return cfg.get_agent_watch_once_limit(tier)


def _slots(snapshot) -> dict:
    """``{active, once}`` of the account's slots document, each {watch id: chat
    id}: running recurring Watches and one-time tasks still ahead."""
    data = (snapshot.to_dict() or {}) if snapshot.exists else {}
    return {"active": dict(data.get("active") or {}), "once": dict(data.get("once") or {})}


def _slot_kind(data: dict) -> str:
    return "once" if data.get("interval") == ONCE else "active"


def _once_ahead(db, uid: str) -> set[str]:
    """The account's one-time tasks still ahead, from the tasks themselves: a
    server from before there were any rewrites the slots without theirs."""
    query = db.collection(COLLECTION).where(filter=FieldFilter("uid", "==", uid))
    return {snapshot.id for snapshot in query.stream()
            if (snapshot.to_dict() or {}).get("status") == STATUS_PLANNED}


def _take_slot(slots: dict, data: dict, watch_id: str, tier, ahead=frozenset()) -> None:
    """Puts the Watch in its kind's slots, or says why it cannot start.
    ``ahead``: _once_ahead, for a one-time task."""
    kind = _slot_kind(data)
    if kind == "active" and data["chat_id"] in slots["active"].values():
        raise AgentWatchError("already_watched", "This chat already has a Watch.", status=409)
    if len({*slots[kind], *(ahead if kind == "once" else ())}) >= (once_limit if kind == "once" else active_limit)(tier):
        raise _full(kind)
    slots[kind][watch_id] = data["chat_id"]


def _full(kind: str) -> AgentWatchError:
    if kind == "once":
        return AgentWatchError("limit_reached", "You have planned as many one-time tasks as your plan allows. "
                                                "End one first.", status=429)
    return AgentWatchError("limit_reached", "All your Watches are in use. End one first.", status=429)


def _free_slot(slots: dict, watch_id: str) -> bool:
    return any([slots["active"].pop(watch_id, None), slots["once"].pop(watch_id, None)])


def allowed_intervals(tier) -> list[str]:
    shortest = timedelta(hours=cfg.get_agent_watch_min_hours(tier))
    return [name for name in ORDER if INTERVALS[name] >= shortest]


def fit_interval(interval: str, tier) -> str:
    """``interval``, or the shortest one the tier allows when it is shorter."""
    allowed = allowed_intervals(tier)
    if interval in allowed or interval == ONCE:
        return interval
    return allowed[0] if allowed else "weekly"


def _once_at(run_date, run_time: str, zone: str) -> datetime:
    """The moment of a one-time task. A local time the clocks skip that night
    counts from the hour before, one they repeat is its first."""
    try:
        day = Date.fromisoformat(str(run_date or ""))
    except ValueError:
        raise AgentWatchError("invalid_run_date", "Choose the day it runs.") from None
    clock = time(*(int(part) for part in run_time.split(":")))
    return datetime.combine(day, clock, tzinfo=ZoneInfo(zone)).astimezone(timezone.utc)


def validate_schedule(interval, run_time="", weekday="", timezone_name="", day=0, date="", *,
                      now: datetime | None = None) -> dict:
    """The schedule as stored: from daily on at a local time (DEFAULT_RUN_TIME
    when none is given), the shorter ones without one. A monthly one has its
    day of the month (``run_day``), today's when none is given; a one-time one
    its ``run_date``, which has to be ahead."""
    interval = str(interval or "")
    if interval not in INTERVALS and interval != ONCE:
        raise AgentWatchError("invalid_interval", "Choose how often the Watch runs.")
    zone = str(timezone_name or "").strip() or "UTC"
    try:
        if interval in TIMED or interval == ONCE:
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
    date = str(date or "") if interval == ONCE else ""
    if interval == ONCE:
        ahead = _once_at(date, run_time, zone) - (now or utcnow())
        if ahead <= timedelta(0):
            raise AgentWatchError("time_passed", "This time has already passed. Choose a later one.")
        if ahead > ONCE_LONGEST:
            raise AgentWatchError("invalid_run_date", "Choose a day within the next five years.")
    return {"interval": interval, "run_time": run_time, "run_weekday": weekday, "run_day": day, "run_date": date,
            "timezone": zone}


def _on_its_days(schedule: dict, *, after: datetime) -> datetime:
    """The first time after ``after`` on Monday to Friday, on the day of the
    month (a month without that day runs on its last one), or on any day.
    By the calendar: a day the clocks change has no 24 hours."""
    zone = ZoneInfo(schedule["timezone"])
    clock = time(*(int(part) for part in schedule["run_time"].split(":")))
    date = after.astimezone(zone).date()
    while True:
        if schedule["interval"] == "weekdays":
            fits = date.weekday() < 5
        elif schedule["interval"] != "monthly":
            fits = True
        else:
            fits = date.day == min(int(schedule.get("run_day") or 1), calendar.monthrange(date.year, date.month)[1])
        moment = datetime.combine(date, clock, tzinfo=zone).astimezone(timezone.utc)
        if fits and moment > after:
            return moment
        date += timedelta(days=1)


def next_run(schedule: dict, *, now: datetime, previous: datetime | None = None) -> datetime | None:
    """The next run after ``now``, from the one scheduled before (``previous``);
    None for a one-time task whose time has come.
    Without one (a new or resumed Watch), a daily or weekly Watch comes at
    the next such local time, today when it is still ahead:
    watch_service.next_scheduled_run counts from a run that just happened."""
    interval = schedule["interval"]
    if interval == ONCE:
        at = _once_at(schedule["run_date"], schedule["run_time"], schedule["timezone"])
        return at if at > now else None
    if interval in {"weekdays", "monthly"}:
        return _on_its_days(schedule, after=max(now, previous or now))
    if interval in TIMED:
        weekday = schedule.get("run_weekday") or ""
        if previous is None and not weekday:
            return _on_its_days(schedule, after=now)
        return watch_service.next_scheduled_run(
            interval, schedule["run_time"], schedule["timezone"], weekday,
            now=now, previous_scheduled=previous)
    step = INTERVALS[interval]
    candidate = (previous or now) + step
    while candidate <= now:
        candidate += step
    return candidate


# --- the user's Watches ----------------------------------------------------

def serialize(watch_id: str, data: dict) -> dict:
    """What the browser shows of one Watch (agent-watch.js, the Watches page)."""
    from app.services import watch_images
    if data.get("interval") == watch_events.INTERVAL:
        # A paused Watch has no scheduler tick to remove expired deliveries.
        data = {**data, **_expired_events(data, utcnow())}
    last = data.get("last_run") if isinstance(data.get("last_run"), dict) else {}
    nxt = data.get("next_run_at")
    created = data.get("created_at")
    return {
        "id": watch_id, "chat_id": data.get("chat_id") or "", "turn_id": data.get("turn_id") or "",
        "bookmark_id": data.get("bookmark_id") or "",
        # The full chats it came from, oldest first (go_on).
        "earlier_chats": [{key: chat.get(key) or "" for key in ("chat_id", "bookmark_id")} for chat in _earlier(data)],
        # None for a Watch from before the field (watch-dashboard.js, chatPending).
        "own_chat": data["own_chat"] if isinstance(data.get("own_chat"), bool) else None,
        **({"pending_events": len(data.get("event_queue") or []),
            "event_type": data["event_type"], "event_profile": data["event_profile"],
            "event_version": data["event_version"], "event_id": (data.get("running") or {}).get("event", {}).get("id")}
           if data.get("interval") == watch_events.INTERVAL else {}),
        "task": data.get("task") or "",
        "goal": data.get("goal") or "", "status": data.get("status") or STATUS_DONE,
        "interval": data.get("interval") or "", "run_time": data.get("run_time") or "",
        "run_weekday": data.get("run_weekday") or "", "run_day": int(data.get("run_day") or 0),
        "run_date": data.get("run_date") or "",
        "timezone": data.get("timezone") or "",
        "next_run_at": nxt.isoformat() if isinstance(nxt, datetime) else None,
        "created_at": created.isoformat() if isinstance(created, datetime) else None,
        "runs": int(data.get("runs") or 0),
        "last_run": {"at": last["at"].isoformat() if isinstance(last.get("at"), datetime) else None,
                     "outcome": last.get("outcome") or "", "summary": last.get("summary") or "",
                     "evidence_url": last.get("evidence_url") or "",
                     **({"event_id": last["event_id"]} if last.get("event_id") else {}),
                     **({"reason": last["reason"]} if last.get("reason") else {})} if last else None,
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


def _with_next(data: dict, name: str):
    """``regular_run_at`` or ``retry_turn``, while the next run is the one it
    was noted with (``noted_for``). Another server may have moved the run on
    without knowing them; what they say then belongs to a time that is over."""
    return data.get(name) if data.get("noted_for") == data.get("next_run_at") else None


def _following(data: dict, schedule: dict, *, now: datetime, scheduled: datetime) -> datetime | None:
    """The time after the run ``scheduled``: a run in between (run_now, a
    retry) moves the regular times no more than its retries do. None for a
    one-time task."""
    if data.get("interval") == ONCE:
        return None
    regular = _with_next(data, "regular_run_at")
    if isinstance(regular, datetime) and schedule["interval"] == data.get("interval"):
        return regular if regular > now else next_run(schedule, now=now, previous=regular)
    return next_run(schedule, now=now, previous=scheduled)


def _earlier(data: dict) -> list[dict]:
    return [chat for chat in data.get("earlier_chats") or [] if isinstance(chat, dict) and chat.get("chat_id")]


def belongs_to(watch: dict, chat_id: str) -> bool:
    """Whether the chat's page shows the (serialized) Watch: it runs there, or
    did until that chat was full."""
    return chat_id in {watch["chat_id"], *(chat["chat_id"] for chat in watch["earlier_chats"])}


def _look(outcome: str, at: datetime, summary="") -> dict:
    """One run as its Watch keeps it (``looks``): when, how it went and,
    when it told the user something, what in a line."""
    look = {"at": at, "outcome": str(outcome or "")}
    line = _line(summary, LOOK_SUMMARY_CHARS + 1)
    if line:
        look["summary"] = line if len(line) <= LOOK_SUMMARY_CHARS else line[:LOOK_SUMMARY_CHARS - 1].rstrip() + "…"
    return look


def _legacy_look(data: dict) -> list[dict]:
    """A Watch from before ``looks``: its last run as its one
    look. A run that had run already is no look of its own (_not_started),
    so it is none here either."""
    last = data.get("last_run") if isinstance(data.get("last_run"), dict) else {}
    if not isinstance(last.get("at"), datetime) or not last.get("outcome") or last.get("outcome") == "already_ran":
        return []
    return [_look(last["outcome"], last["at"], last.get("summary") or "")]


def _look_limit(data):
    # An entire queue can expire together, plus one outstanding reservation.
    return max(LOOKS_KEPT, watch_events.MAX_PENDING + 1) if data.get("interval") == watch_events.INTERVAL else LOOKS_KEPT


def _with_look(data: dict, *looks: dict) -> list[dict]:
    kept = [item for item in (data.get("looks") or []) if isinstance(item, dict) and isinstance(item.get("at"), datetime)]
    if "looks" not in data:
        # A Watch from before ``looks``: its last run stays its first look.
        kept = _legacy_look(data)
    return [*kept, *looks][-_look_limit(data):]


def _looks_view(data: dict) -> list[dict]:
    """Its runs, oldest first. A Watch from before ``looks``
    shows its last run alone (``runs`` says it had more: the page then
    calls it its last look, not its first)."""
    looks = [item for item in (data.get("looks") or []) if isinstance(item, dict) and isinstance(item.get("at"), datetime)]
    if not looks:
        looks = _legacy_look(data)
    return [{"at": item["at"].isoformat(), "outcome": str(item.get("outcome") or ""),
             "summary": str(item.get("summary") or ""),
             **({"reason": item["reason"]} if item.get("reason") else {}),
             **({"event_id": item["event_id"]} if item.get("event_id") else {})} for item in looks[-_look_limit(data):]]


def _expired_events(data, now):
    queue = data.get("event_queue") or []
    pending, expired = [], []
    for event in queue:
        deadline = watch_events.accepted_at(event) + LATE_AFTER
        if now >= deadline:
            expired.append({**_look("expired", deadline), "event_id": event["id"]})
        else:
            pending.append(event)
    if not expired:
        return {}
    patch = {"event_queue": pending, "looks": _with_look(data, *expired), "last_run": expired[-1]}
    if not pending or pending[0] != queue[0]:
        patch.update(retry_of=None, retry_turn=None, next_run_at=now if pending and data["status"] == STATUS_ACTIVE else None)
    return patch


def _looking(data: dict, now: datetime | None = None) -> bool:
    running = data.get("running") if isinstance(data.get("running"), dict) else {}
    started = running.get("started_at")
    return (data.get("status") == STATUS_ACTIVE and isinstance(started, datetime)
            and (now or utcnow()) - started < RUN_STALE_AFTER)


# The admin's two signs of trouble, the one rule for the Watches page, its
# Overview and the owner's widget (ops_snapshot.py): read from the stored
# Watch, never from what a browser computed.
def failing(data: dict) -> bool:
    """A running Watch whose last look went wrong (FAILED_LOOKS)."""
    looks = _looks_view(data)
    return data.get("status") == STATUS_ACTIVE and bool(looks) and looks[-1]["outcome"] in FAILED_LOOKS


def overdue(data: dict, *, now: datetime) -> bool:
    """A running Watch, not looking right now, whose next run is more than
    OVERDUE_AFTER behind."""
    scheduled = data.get("next_run_at")
    return (data.get("status") == STATUS_ACTIVE and not _looking(data, now)
            and isinstance(scheduled, datetime) and now - scheduled > OVERDUE_AFTER)


def outlook(uid: str, chat_id: str, tier, *, db=None) -> dict:
    """What prepare_watch tells the agent: whether this chat already has a
    Watch, whether a slot is free and which intervals the account has."""
    db = _db(db)
    slots = _slots(_slots_ref(db, uid).get())
    active, limit = slots["active"], active_limit(tier)
    return {"already_watched": chat_id in active.values(), "active_count": len(active),
            "active_limit": limit, "limit_reached": len(active) >= limit,
            "once_limit_reached": len(slots["once"]) >= once_limit(tier),
            "intervals": allowed_intervals(tier)}


def _bookmark_id(db, uid: str, chat_id: str) -> str:
    """The chat's sidebar entry, which a run's answer updates like any message's."""
    query = (db.collection("users").document(uid).collection("bookmarks")
             .where(filter=FieldFilter("chat_id", "==", chat_id)).limit(1))
    for snapshot in query.stream():
        return snapshot.id
    return ""


def chat_title(task: str) -> str:
    """The title of a chat the Watches page opens for a task: its first words."""
    title = ""
    for word in _line(task, TASK_MAX_CHARS).split():
        if len(title) + len(word) + 1 > 60:
            break
        title = f"{title} {word}".strip()
    return title.rstrip(" .,:;") or _line(task, 60)


def _own_task(value) -> str:
    """The user's own words for what a run does, or the refusal."""
    task = _line(value, TASK_MAX_CHARS + 1)
    if not TASK_MIN_CHARS <= len(task) <= TASK_MAX_CHARS:
        raise AgentWatchError("invalid_task", "Say in a sentence what the Agent should do.")
    return task


def create(uid: str, *, tier, chat_id: str = "", turn_id: str = "", task: str | None = None,
           goal: str | None = None, timezone_name: str = "", interval: str | None = None,
           run_time: str | None = None, weekday: str | None = None, day: int | None = None,
           date: str | None = None, event_type: str | None = None, db=None, now: datetime | None = None) -> dict:
    """Start a Watch in its chat. Three ways in:

    * ``turn_id``: the Watch the agent prepared on that turn (``agent_watch``);
      its task and goal come from the saved proposal, never from the request.
      One prepared to run once becomes a rhythm only for a page that says so
      with an empty ``date``: an older one shows it as a daily Watch.
    * ``chat_id`` with ``task``: the user's own words (the Watch pill under an
      answer, the sheet) in that chat.
    * ``task`` alone: "New Watch" on the Watches page opens a chat of its own;
      its first run comes at once, at its one-time date or on a matching webhook, and its
      task is that chat's first message.
    """
    from app.services.agent_runs import AgentRunStore
    db = _db(db)
    now = now or utcnow()
    store = AgentRunStore(db)
    own = task is not None
    if own:
        task = _own_task(task)
        goal = _line(goal, GOAL_MAX_CHARS + 1)
        if len(goal) > GOAL_MAX_CHARS:
            raise AgentWatchError("invalid_goal", "Keep the goal to one short sentence.")
    elif not (chat_id and turn_id):
        raise AgentWatchError("no_proposal", "This answer has no Watch to start.", status=404)
    event = interval == watch_events.INTERVAL
    if event or event_type is not None:
        if (not event or not re.fullmatch(watch_events.TYPE, event_type or "")
                or not own or chat_id or turn_id or goal or run_time or weekday or day or date or timezone_name):
            raise AgentWatchError("invalid_event", "Choose an event type and a task for a new chat.")
    allowed = {*allowed_intervals(tier), ONCE}
    ahead = frozenset() if event or interval in INTERVALS else _once_ahead(db, uid)
    # The page opens a chat of its own, listed once a run answers; any other
    # Watch starts in a chat the sidebar has already, whatever its entry's id.
    own_chat = own and not chat_id
    if own_chat:
        # Checked before the chat exists: a refused Watch leaves no empty chat behind.
        schedule = ({"interval": watch_events.INTERVAL, "timezone": "UTC"} if event else
                    validate_schedule(interval or "daily", run_time or "", weekday or "", timezone_name, day or 0,
                                      date or "", now=now))
        if not event and schedule["interval"] not in allowed:
            raise AgentWatchError("interval_not_allowed", "Runs this often need a higher plan.", status=403)
        _take_slot(_slots(_slots_ref(db, uid).get()), {**schedule, "chat_id": ""}, "", tier, ahead)
        chat_id = store.create_chat(uid, title=chat_title(task), execution_mode="agent")["id"]
        bookmark_id = "agent_watch_" + secrets.token_hex(8)
        first_run = next_run(schedule, now=now) if schedule["interval"] == ONCE else now
    else:
        bookmark_id = _bookmark_id(db, uid, chat_id)
        if not bookmark_id:
            raise AgentWatchError("chat_not_found", "This chat no longer exists.", status=404)
        first_run = None
    chat_ref, slots_ref = store._chat_ref(uid, chat_id), _slots_ref(db, uid)
    turn_ref = store._turn_ref(uid, chat_id, turn_id) if turn_id else None
    watch_id = secrets.token_hex(16)
    event_key = secrets.token_hex(32) if event else None
    event_schedule = schedule if event else None

    def operation(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        chat, slots = chat_ref.get(transaction=tx), slots_ref.get(transaction=tx)
        turn = turn_ref.get(transaction=tx) if turn_ref is not None else None
        chat_data = (chat.to_dict() or {}) if chat.exists else {}
        if chat_data.get("status") != "active":
            raise AgentWatchError("chat_not_found", "This chat no longer exists.", status=404)
        if chat_data.get("temporary") is True:
            raise AgentWatchError("temporary_chat", "A temporary chat keeps nothing, so it cannot have a Watch.")
        if chat_data.get("google_data"):
            raise AgentWatchError("google_data", "A chat with Google information cannot have a Watch.")
        if own:
            proposal = {"task": task, "goal": goal}
        else:
            proposal = (turn.to_dict() or {}).get("agent_watch") if turn is not None and turn.exists else None
            proposal = proposal if isinstance(proposal, dict) else {}
            if proposal.get("interval") == ONCE and interval not in {None, ONCE} and date is None:
                raise AgentWatchError("page_outdated", "consens.io was updated. Reload the page to go on.", status=409)
        watch_task = _line(proposal.get("task"), TASK_MAX_CHARS)
        if len(watch_task) < TASK_MIN_CHARS:
            raise AgentWatchError("no_proposal", "This answer has no Watch to start.", status=404)
        schedule = event_schedule if event else validate_schedule(interval or proposal.get("interval") or "daily",
                                     proposal.get("run_time") if run_time is None else run_time,
                                     proposal.get("run_weekday") if weekday is None else weekday, timezone_name,
                                     proposal.get("run_day") if day is None else day,
                                     proposal.get("run_date") if date is None else date, now=now)
        if not event and schedule["interval"] not in allowed:
            raise AgentWatchError("interval_not_allowed", "Runs this often need a higher plan.", status=403)
        taken = _slots(slots)
        _take_slot(taken, {**schedule, "chat_id": chat_id}, watch_id, tier, ahead)
        data = {"uid": uid, "chat_id": chat_id, "turn_id": turn_id, "bookmark_id": bookmark_id, "own_chat": own_chat,
                "task": watch_task, **schedule,
                # Something that runs once has nothing to wait for.
                "goal": "" if schedule["interval"] == ONCE else _line(proposal.get("goal"), GOAL_MAX_CHARS),
                "status": STATUS_ACTIVE, "next_run_at": first_run or next_run(schedule, now=now),
                "runs": 0, "last_run": None, "running": None, "unread": False,
                "email_enabled": True, "telegram_enabled": True, "created_at": now, "updated_at": now}
        if event:
            watch_events.setup(watch_id, data, event_type, event_key)
        tx.set(_ref(db, watch_id), _stored(data, data["interval"]))
        tx.set(slots_ref, {**taken, "updated_at": now})
        return data

    try:
        data = watch_service._run_transaction(db, operation)
    except Exception as exc:
        if isinstance(exc, AgentWatchError):
            # The chat was opened for this Watch alone: a refusal leaves none behind.
            if own_chat:
                _remove_chat(store, uid, watch_id, chat_id)
            raise
        data = _landed(store, uid, watch_id, chat_id, opened=own_chat)
        if data is None:
            raise
    if event:
        return {**serialize(watch_id, data), "webhook_token": f"{watch_id}.{event_key}"}
    _wake_scheduler()
    # Its picture comes with it, not only after a run (Max).
    PICTURES.first(watch_id, data, db=db)
    return serialize(watch_id, data)


def _landed(store, uid: str, watch_id: str, chat_id: str, *, opened: bool) -> dict | None:
    """After a transaction that was to put the Watch into this chat and ended
    in an error, which says nothing about whether it was saved: the Watch when
    it lives there, else None. A chat ``opened`` for it goes only once that is
    certain; until it can be read it stays (settle_chats)."""
    db = store.db
    chat_ref = store._chat_ref(uid, chat_id)

    def operation(tx):
        data, chat = watch_data(_ref(db, watch_id).get(transaction=tx)), chat_ref.get(transaction=tx)
        if data.get("uid") == uid and chat_id in {data.get("chat_id"), *(one["chat_id"] for one in _earlier(data))}:
            return data
        if opened and chat.exists:
            # That transaction read this chat: after this write it can no longer be saved late.
            tx.update(chat_ref, {"updated_at": utcnow()})
        return None

    try:
        data = watch_service._run_transaction(db, operation)
    except Exception as exc:
        logging.warning("Agent watch chat not settled category=%s", safe_exception(exc))
        if opened:
            with _running_lock:
                _unsettled[chat_id] = (uid, watch_id)
        return None
    with _running_lock:
        _unsettled.pop(chat_id, None)
    if data is None and opened:
        _remove_chat(store, uid, watch_id, chat_id)
    return data


def _remove_chat(store, uid: str, watch_id: str, chat_id: str) -> None:
    """A chat opened for the Watch that it does not live in."""
    try:
        store.delete_chat(uid, chat_id)
    except Exception as exc:
        logging.warning("Agent watch chat not removed category=%s", safe_exception(exc))
        if _storage_passing(exc):
            with _running_lock:
                _unsettled[chat_id] = (uid, watch_id)


def settle_chats(*, db=None) -> None:
    """Looks again at the chats left over in a short outage (_unsettled)."""
    from app.services.agent_runs import AgentRunStore
    with _running_lock:
        waiting = dict(_unsettled)
    for chat_id, (uid, watch_id) in waiting.items():
        _landed(AgentRunStore(_db(db)), uid, watch_id, chat_id, opened=True)


def _wake_scheduler() -> None:
    """A Watch has a new time, which may come before the scheduler's next look
    (watch_scheduler.next_tick_seconds): it looks now and sleeps until then."""
    from app.services import watch_scheduler
    watch_scheduler.wake_watch_scheduler()


def _moved(db, operation) -> dict:
    """Runs a change that gives the Watch a new time and wakes the scheduler
    for it, also after an error of the database: it may be saved."""
    try:
        data = watch_service._run_transaction(db, operation)
    except AgentWatchError:
        raise
    except Exception:
        _wake_scheduler()
        raise
    _wake_scheduler()
    return data


def _owned(tx, db, uid: str, watch_id: str) -> dict:
    data = watch_data(_ref(db, watch_id).get(transaction=tx))
    if data.get("uid") != uid:
        raise AgentWatchError("not_found", "This Watch no longer exists.", status=404)
    return data


def _pause(tx, db, watch_id: str, data: dict, *, now: datetime) -> dict:
    """Frees an active Watch's slot inside ``tx`` (reads first) and returns
    the patch that pauses it, for the caller's one update of the Watch."""
    slots_ref = _slots_ref(db, data["uid"])
    slots = _slots(slots_ref.get(transaction=tx))
    _free_slot(slots, watch_id)
    tx.set(slots_ref, {**slots, "updated_at": now})
    # Only timed Watches get a fresh lateness window on resume.
    return {**(_rescheduled(data) if data.get("interval") == watch_events.INTERVAL else {}),
            "status": STATUS_PAUSED, "next_run_at": None, "retry_of": None, "regular_run_at": None,
            "updated_at": now}


def pause(uid: str, watch_id: str, *, db=None, now: datetime | None = None) -> dict:
    """No runs until it is resumed; its slot is free meanwhile."""
    db = _db(db)
    now = now or utcnow()

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        if data.get("status") != STATUS_ACTIVE:
            return data
        if data.get("interval") == ONCE:
            raise AgentWatchError("once", "This runs only once. Choose another time or end it.", status=409)
        patch = _pause(tx, db, watch_id, data, now=now)
        _change(tx, db, watch_id, data, patch)
        return {**data, **patch}

    return serialize(watch_id, watch_service._run_transaction(db, operation))


def _rescheduled(data: dict) -> dict:
    # The old run still owes its result, but cannot move the user's new time.
    running = data.get("running")
    return {"running": {**running, "rescheduled": True}} if isinstance(running, dict) else {}


def resume(uid: str, watch_id: str, *, tier, db=None, now: datetime | None = None) -> dict:
    """Runs again from its next time, with a free slot, at an interval the tier still has."""
    db = _db(db)
    now = now or utcnow()

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        if data.get("status") != STATUS_PAUSED:
            return data
        slots_ref = _slots_ref(db, uid)
        slots = _slots(slots_ref.get(transaction=tx))
        _take_slot(slots, data, watch_id, tier)
        if data.get("interval") == watch_events.INTERVAL:
            if not watch_events.current(watch_id, data):
                raise AgentWatchError("event_changed", "Set up a new webhook for this task.", status=409)
            patch = _expired_events(data, now)
            queue = patch.get("event_queue", data.get("event_queue"))
            patch.update(status=STATUS_ACTIVE, next_run_at=now if queue else None, updated_at=now)
            _change(tx, db, watch_id, data, patch)
            tx.set(slots_ref, {**slots, "updated_at": now})
            return {**data, **patch}
        interval = fit_interval(data.get("interval") or "daily", tier)
        schedule = {"interval": interval,
                    "run_time": (data.get("run_time") or DEFAULT_RUN_TIME) if interval in TIMED else "",
                    "run_weekday": (data.get("run_weekday") or "") if interval == "weekly" else "",
                    "run_day": int(data.get("run_day") or 1) if interval == "monthly" else 0,
                    "timezone": data.get("timezone") or "UTC"}
        patch = {"status": STATUS_ACTIVE, **schedule, "next_run_at": next_run(schedule, now=now), "retry_of": None,
                 "regular_run_at": None, "updated_at": now, **_rescheduled(data)}
        tx.update(_ref(db, watch_id), patch)
        tx.set(slots_ref, {**slots, "updated_at": now})
        return {**data, **patch}

    return serialize(watch_id, _moved(db, operation))


def run_now(uid: str, watch_id: str, *, db=None, now: datetime | None = None) -> dict:
    """The user wants a run now: the Watch is due at once and takes the way of
    any other run, with its caps and retries. Its schedule stays
    (``regular_run_at``, claim)."""
    db = _db(db)
    now = now or utcnow()

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        if data.get("status") != STATUS_ACTIVE:
            raise AgentWatchError("not_active", "Resume this Watch first.", status=409)
        if data.get("interval") == watch_events.INTERVAL:
            raise AgentWatchError("event_only", "Only the configured webhook can start this task.", status=409)
        attempt = data.get("next_run_at")
        # Clicked twice, or due anyway: that run is the one that was asked for.
        if _looking(data, now) or (isinstance(attempt, datetime) and attempt <= now):
            return data
        regular = _with_next(data, "regular_run_at") or attempt
        # Something that runs once has run then.
        patch = {"next_run_at": now, "retry_of": None, "regular_run_at": None if data.get("interval") == ONCE else regular,
                 "noted_for": now, "updated_at": now}
        _change(tx, db, watch_id, data, patch)
        return {**data, **patch}

    return serialize(watch_id, _moved(db, operation))


def seen(uid: str, watch_id: str, *, db=None, now: datetime | None = None) -> dict:
    """The user looked at what its last run found (its chat or its row)."""
    db = _db(db)
    now = now or utcnow()

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        if data.get("unread") is True:
            tx.update(_ref(db, watch_id), {"unread": False, "seen_at": now})
            data = {**data, "unread": False}
        return data

    return serialize(watch_id, watch_service._run_transaction(db, operation))


def set_channels(uid: str, watch_id: str, *, email: bool | None = None, telegram: bool | None = None,
                 db=None, now: datetime | None = None) -> dict:
    """Where a run that found something tells the user: mail, Telegram, both or neither."""
    return update(uid, watch_id, email=email, telegram=telegram, db=db, now=now)


def update(uid: str, watch_id: str, *, tier=None, email: bool | None = None, telegram: bool | None = None,
           goal: str | None = None, interval: str | None = None, run_time: str | None = None,
           weekday: str | None = None, day: int | None = None, date: str | None = None,
           timezone_name: str | None = None, task: str | None = None, db=None, now: datetime | None = None) -> dict:
    """What the user changes on a Watch's page (PATCH): its channels, its
    task (what the next run asks), its goal ("" runs it until they end it) and how often it runs. A new
    schedule counts from now; one saved as it stands keeps its next run and
    a pending retry. A run in progress can report its result but cannot
    change a newer schedule, task or goal. A paused Watch keeps a new one for
    its resume; an ended Watch keeps what it had. A one-time task gets
    another time, never a rhythm, and a recurring one never a single time. ``tier`` decides the
    interval; without one the lowest plan's (allowed_intervals(None), Free)
    does, never more."""
    db = _db(db)
    now = now or utcnow()
    channels = {key: value for key, value in (("email_enabled", email), ("telegram_enabled", telegram))
                if isinstance(value, bool)}
    if goal is not None:
        goal = _line(goal, GOAL_MAX_CHARS + 1)
        if len(goal) > GOAL_MAX_CHARS:
            raise AgentWatchError("invalid_goal", "Keep the goal to one short sentence.")
    if task is not None:
        task = _own_task(task)
    reschedules = any(value is not None for value in (interval, run_time, weekday, day, date, timezone_name))
    moved = {}

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
        if data.get("interval") == watch_events.INTERVAL:
            raise AgentWatchError("event_fixed", "Set up a new webhook for this task.", status=409)
        patch = dict(channels)
        if (task is not None or goal is not None or reschedules) and data.get("status") not in {STATUS_ACTIVE, STATUS_PAUSED}:
            raise AgentWatchError("ended", "This Watch has ended.", status=409)
        once = data.get("interval") == ONCE
        if once and _looking(data, now):
            raise AgentWatchError("running", "It is running right now.", status=409)
        if task is not None:
            patch["task"] = task
        if goal is not None and not once:
            patch["goal"] = goal
        if reschedules:
            wanted = str(interval or data.get("interval") or "daily")
            if once != (wanted == ONCE):
                raise AgentWatchError("invalid_interval", "Choose how often the Watch runs." if not once
                                      else "This runs only once. Choose another time or end it.")
            schedule = validate_schedule(
                wanted, data.get("run_time") if run_time is None else run_time,
                ((data.get("run_weekday") if weekday is None else weekday) or "") if wanted == "weekly" else "",
                data.get("timezone") if timezone_name is None else timezone_name,
                data.get("run_day") if day is None else day,
                data.get("run_date") if date is None else date, now=now)
            stored = {key: data.get(key) or ("" if key != "run_day" else 0) for key in schedule}
            # Saved as it stands (the panel's Save without a change): nothing
            # moves, an hourly Watch's next run is not pushed out by an hour.
            if schedule != stored:
                if not once and schedule["interval"] not in allowed_intervals(tier):
                    raise AgentWatchError("interval_not_allowed", "Runs this often need a higher plan.", status=403)
                patch.update(schedule)
                patch.update(_rescheduled(data))
                if data.get("status") == STATUS_ACTIVE:
                    patch.update({"next_run_at": next_run(schedule, now=now), "retry_of": None, "regular_run_at": None})
        edited = any(key in patch and patch[key] != (data.get(key) or "") for key in ("task", "goal"))
        if edited and isinstance(data.get("running"), dict):
            patch.update(_rescheduled(data))
            # Recovery may run after several edits. Its notification still describes the first version.
            patch["running"].setdefault("original", {key: data.get(key) or "" for key in ("task", "goal")})
        if patch:
            _change(tx, db, watch_id, data, {**patch, "updated_at": now})
        moved["time"] = "next_run_at" in patch
        return {**data, **patch}

    try:
        data = watch_service._run_transaction(db, operation)
    finally:
        # Also after an error of the database: the new time may be saved.
        if moved.get("time"):
            _wake_scheduler()
    return serialize(watch_id, data)


def unsubscribe_token(watch_id: str) -> str:
    """The mail's "Stop emails" link (List-Unsubscribe): a token of its own kind."""
    return watch_service.sign_token_payload({"aw": watch_id})


def parse_unsubscribe_token(token: str) -> str:
    try:
        payload = watch_service.parse_token_payload(token)
    except watch_service.WatchError as exc:
        raise AgentWatchError(exc.code, exc.message, status=400) from None
    watch_id = payload.get("aw")
    if not isinstance(watch_id, str) or not watch_id.isalnum() or len(watch_id) > 64 or set(payload) - {"aw", "exp"}:
        raise AgentWatchError("invalid_token", "This link is invalid.", status=400)
    return watch_id


def watch_of(watch_id: str, *, db=None) -> dict | None:
    snapshot = _ref(_db(db), watch_id).get()
    return serialize(watch_id, watch_data(snapshot)) if snapshot.exists else None


def stop_emails(watch_id: str, *, db=None, now: datetime | None = None) -> dict | None:
    """The mail link's one action: no more mails from this Watch, which keeps running."""
    db = _db(db)
    now = now or utcnow()
    ref = _ref(db, watch_id)

    def operation(tx):
        snapshot = ref.get(transaction=tx)
        if not snapshot.exists:
            return None
        data = watch_data(snapshot)
        tx.update(ref, {"email_enabled": False, "updated_at": now})
        return {**data, "email_enabled": False}

    data = watch_service._run_transaction(db, operation)
    return serialize(watch_id, data) if data is not None else None


def list_for(uid: str, *, chat_id: str = "", db=None) -> list[dict]:
    db = _db(db)
    query = db.collection(COLLECTION).where(filter=FieldFilter("uid", "==", uid))
    items = [serialize(snapshot.id, watch_data(snapshot)) for snapshot in query.stream()]
    if chat_id:
        items = [item for item in items if belongs_to(item, chat_id)]
    return sorted(items, key=lambda item: (item["status"] != STATUS_ACTIVE, item["next_run_at"] or ""))


def _image_ref(db, watch_id: str):
    """A Watch's picture, which goes with it."""
    from app.services import watch_images
    return db.collection(watch_images.WATCH_IMAGES_COLLECTION).document(watch_id)


def _forget_images(watch_ids) -> None:
    from app.services import watch_images
    for watch_id in watch_ids:
        watch_images.forget(watch_id)


def _delete_record(db, snapshot) -> None:
    """The picture first: should the second step fail, the Watch still leads to both."""
    _image_ref(db, snapshot.id).delete()
    snapshot.reference.delete()
    _forget_images([snapshot.id])


def _end(tx, db, watch_id: str, data: dict, *, reason: str, now: datetime) -> None:
    """Ends a Watch inside ``tx``: no next run, its slot free. Reads first."""
    slots_ref = _slots_ref(db, data["uid"])
    slots = _slots(slots_ref.get(transaction=tx))
    revoke = {"event_key": "", "event_queue": []} if data.get("interval") == watch_events.INTERVAL else {}
    _change(tx, db, watch_id, data, {**revoke, "status": STATUS_DONE, "next_run_at": None, "ended": reason,
                                     "ended_at": now, "updated_at": now})
    if _free_slot(slots, watch_id):
        tx.set(slots_ref, {**slots, "updated_at": now})


def _end_unrun(tx, db, watch_id: str, data: dict, *, reason: str, now: datetime) -> None:
    """A one-time task that will not run: over, and the user hears of it with
    the task in their own words, which for a reminder is what they wanted.
    ``reason`` is its ``ended`` and the outcome of its one look. Reads first;
    once ``tx`` is saved, _tell_unrun follows."""
    _end(tx, db, watch_id, data, reason=reason, now=now)
    _change(tx, db, watch_id, data, {
        "running": None, "retry_of": None, "unread": True,
        "last_run": {"at": now, "turn_id": "", "outcome": reason, "summary": ""},
        "looks": _with_look(data, _look(reason, now))})
    _stage(tx, db, watch_id, data, run_id="unrun", now=now,
           payload={"outcome": "failed", "reason": reason, "once": True, "task": data.get("task") or "",
                    "bookmark_id": _unrun_chat(data, reason)})


def _unrun_chat(data: dict, reason: str) -> str:
    """The sidebar entry of the chat a task that did not run leads to: none
    when that is gone, or its own, which gets one with its first answer."""
    return "" if data.get("own_chat") or reason == "chat_gone" else data.get("bookmark_id") or ""


def _tell_unrun(data: dict, reason: str) -> None:
    """The devices hear of it like of a run (turn_ended), and the messages
    _end_unrun staged go out now."""
    from app.services import push
    chat = _unrun_chat(data, reason)
    push.tell(data["uid"], chat, push.FAILED if chat else "missed")
    _wake_scheduler()


def _stage(tx, db, watch_id: str, data: dict, *, run_id: str, payload: dict, now: datetime) -> list[str]:
    """The messages of one run on the channels its Watch has on; their ids."""
    items = [outbox.agent_watch_item(uid=data["uid"], watch_id=watch_id, run_id=run_id, now=now, payload=payload,
                                     channel=channel)
             for channel in outbox.watch_channels(data, defaults=outbox.AGENT_WATCH_CHANNEL_DEFAULTS)]
    for item in items:
        outbox.stage(tx, db, item)
    return [item["id"] for item in items]


def stop(uid: str, watch_id: str, *, db=None, now: datetime | None = None) -> dict:
    """The user ends their Watch; a run already going finishes."""
    db = _db(db)
    now = now or utcnow()
    unrun = {}

    def operation(tx):
        data = _owned(tx, db, uid, watch_id)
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


def _drop_unused_chat(db, uid: str, chat_id: str) -> bool:
    """The chat the Watches page opened for a Watch that ended before its
    first run: no message and no sidebar entry (the first run's answer writes
    it), so nobody could see or delete it, and it held one of the account's
    chats. It goes, and the Watch with it (chat_store._purge_chat), like a
    refused create leaves no chat behind. False when it could not be told
    whether the chat is unused, or it would not go."""
    from app.services.agent_runs import AgentRunStore
    from app.services.chat_store import ChatNotFound
    store = AgentRunStore(db)
    try:
        if (chat_id and not _bookmark_id(db, uid, chat_id)
                and not int(store.get_chat(uid, chat_id).get("turn_count") or 0)):
            store.delete_chat(uid, chat_id)
    except ChatNotFound:
        pass
    except Exception as exc:
        logging.warning("Unused agent watch chat not removed category=%s", safe_exception(exc))
        return False
    return True


def delete_for_chat(db, uid: str, chat_id: str) -> int:
    """With its chat: the chat's Watches, their pictures and their slots. One
    that went on in another chat stays and no longer names this one."""
    db = _db(db)
    query = db.collection(COLLECTION).where(filter=FieldFilter("uid", "==", uid))
    ids = [snapshot.id for snapshot in query.stream()
           if chat_id in {(snapshot.to_dict() or {}).get("chat_id"), *(chat["chat_id"] for chat in _earlier(snapshot.to_dict() or {}))}]
    if not ids:
        return 0

    def operation(tx):
        # Read here once more: a Watch may have gone on since (go_on).
        watches = {watch_id: watch_data(_ref(db, watch_id).get(transaction=tx)) for watch_id in ids}
        slots_ref = _slots_ref(db, uid)
        snapshot = slots_ref.get(transaction=tx)
        slots, gone = _slots(snapshot), []
        for watch_id, data in watches.items():
            if data.get("chat_id") == chat_id:
                gone.append(watch_id)
                tx.delete(_ref(db, watch_id))
                tx.delete(_image_ref(db, watch_id))
                _free_slot(slots, watch_id)
            elif data:
                tx.update(_ref(db, watch_id), {"earlier_chats": [chat for chat in _earlier(data) if chat["chat_id"] != chat_id]})
        if gone and snapshot.exists:
            tx.set(slots_ref, {**slots, "updated_at": utcnow()})
        return gone

    gone = watch_service._run_transaction(db, operation)
    _forget_images(gone)
    return len(gone)


def delete_for_account(db, uid: str) -> int:
    db = _db(db)
    ids = []
    for snapshot in db.collection(COLLECTION).where(filter=FieldFilter("uid", "==", uid)).stream():
        _delete_record(db, snapshot)
        ids.append(snapshot.id)
    for receipt in watch_events.receipts(db, uid).stream():
        receipt.reference.delete()
    _slots_ref(db, uid).delete()
    _forget_in_days(db, uid)
    return len(ids)


def _forget_in_days(db, uid: str) -> None:
    """Takes ``uid`` out of the day counts still kept (DAYS_KEPT)."""
    for snapshot in db.collection(DAYS_COLLECTION).stream():
        if uid not in dict((snapshot.to_dict() or {}).get("accounts") or {}):
            continue

        def operation(tx, ref=snapshot.reference):
            day = ref.get(transaction=tx)
            accounts = dict(((day.to_dict() or {}) if day.exists else {}).get("accounts") or {})
            if accounts.pop(uid, None) is not None:
                tx.update(ref, {"accounts": accounts})
        watch_service._run_transaction(db, operation)


def purge_days(*, db=None, now: datetime | None = None) -> int:
    """Deletes the day counts older than DAYS_KEPT days; returns how many."""
    db = _db(db)
    now = now or utcnow()
    oldest = (now.date() - timedelta(days=DAYS_KEPT - 1)).isoformat()
    gone = 0
    for snapshot in _stream(db.collection(DAYS_COLLECTION)):
        if snapshot.id < oldest:
            snapshot.reference.delete()
            gone += 1
    return gone


def purge_once(*, db=None, now: datetime | None = None) -> int:
    """Clears one-time tasks that are over off the page (ONCE_KEPT, one nobody
    opened ONCE_KEPT_UNREAD); returns how many. The chat stays, except one
    opened for a task that never ran: nobody ever saw it."""
    db = _db(db)
    now = now or utcnow()
    gone = 0
    # One equality, the rest in code: no composite index.
    for snapshot in _stream(db.collection(COLLECTION).where(filter=FieldFilter("interval", "==", ONCE))):
        data = snapshot.to_dict() or {}
        ended = data.get("ended_at")
        kept = ONCE_KEPT_UNREAD if data.get("unread") is True else ONCE_KEPT
        if data.get("status") != STATUS_DONE or not isinstance(ended, datetime) or now - ended < kept:
            continue
        if data.get("own_chat") and not _drop_unused_chat(db, str(data.get("uid") or ""), str(data.get("chat_id") or "")):
            # Without the record nothing would lead to the chat any more.
            continue
        _delete_record(db, snapshot)
        gone += 1
    return gone


_days_purged = None  # the date of this process's last purge


# --- the schedule's runs ---------------------------------------------------

ADMIN_LIST_LIMIT = 300


def list_all(*, db=None, limit: int = ADMIN_LIST_LIMIT, now: datetime | None = None) -> list[dict]:
    """Every account's Watches for the admin, running ones first by their
    next run, then paused, then ended: one read per Watch, each with its
    ``failing`` and ``overdue``. Read status by status, so ended Watches
    piling up past ``limit`` never push a running or failing one off the list."""
    db = _db(db)
    now = now or utcnow()
    watches = []
    for status in (*ACTIVE_STATES, STATUS_PAUSED, watch_events.STATES[STATUS_PAUSED], STATUS_DONE):
        if len(watches) >= limit:
            break
        query = db.collection(COLLECTION).where(filter=FieldFilter("status", "==", status))
        for snapshot in query.limit(limit - len(watches)).stream():
            data = watch_data(snapshot)
            watches.append({**serialize(snapshot.id, data), "uid": str(data.get("uid") or ""),
                            "failing": failing(data), "overdue": overdue(data, now=now)})
    order = {STATUS_ACTIVE: 0, STATUS_PAUSED: 1}
    watches.sort(key=lambda watch: (order.get(watch["status"], 2), watch["next_run_at"] or "~"))
    return watches


def _stream(query):
    """The scheduler's reads: no retries and a short deadline, so a slow
    Firestore costs one tick, not a retry series (watch_service.earliest_next_run_at)."""
    try:
        return query.stream(retry=None, timeout=3.0)
    except TypeError:  # lightweight test doubles
        return query.stream()


def _waited_since(data: dict) -> datetime:
    """When a Watch last ran (one that never did: the earliest)."""
    last = data.get("last_run") if isinstance(data.get("last_run"), dict) else {}
    at = last.get("at")
    return at if isinstance(at, datetime) else datetime.min.replace(tzinfo=timezone.utc)


def due(*, now: datetime | None = None, db=None, max_items: int = DUE_BATCH) -> list[tuple[str, str]]:
    """(watch id, uid) of the Watches whose time has come, the oldest first.
    Watches due at the same time (the default 08:00) go by how long they have
    waited: when the morning's capacity ends before LATE_AFTER, another one is
    skipped each day, not always the same."""
    db = _db(db)
    now = now or utcnow()
    found = _up_to(db, "next_run_at", now, max_items)
    found.sort(key=lambda item: (item[1].get("next_run_at") if isinstance(item[1].get("next_run_at"), datetime)
                                 else now, _waited_since(item[1])))
    return [(watch_id, str(data.get("uid") or "")) for watch_id, data in found]


def _up_to(db, field: str, moment: datetime, limit: int) -> list[tuple[str, dict]]:
    """(watch id, Watch) of those whose ``field`` holds a time up to
    ``moment``, the earliest first, at most ``limit`` of the recurring ones
    and as many one-time and webhook tasks each. One range on one field each: no
    composite index."""
    name, _, rest = field.partition(".")
    found = []
    for root in (name, ONCE_FIELDS[name], watch_events.FIELDS[name]):
        path = ".".join(filter(None, (root, rest)))
        query = db.collection(COLLECTION).where(filter=FieldFilter(path, "<=", moment)).order_by(path).limit(limit)
        found += [(snapshot.id, watch_data(snapshot)) for snapshot in _stream(query)]
    return found


def earliest_next_run_at(*, db=None) -> datetime | None:
    """When the next run is due, for the scheduler's sleep (an ended Watch has none)."""
    db = _db(db)
    found = _up_to(db, "next_run_at", datetime.max.replace(tzinfo=timezone.utc), 1)
    return min((data["next_run_at"] for _, data in found if isinstance(data.get("next_run_at"), datetime)), default=None)


def _day_ref(db, now: datetime):
    return db.collection(DAYS_COLLECTION).document(now.date().isoformat())


def claim(watch_id: str, *, now: datetime | None = None, db=None, tier=None) -> tuple[dict | None, str]:
    """Takes one due run: the Watch moves on to its next time and notes the
    run as running, under the daily caps (the server's, the account's).
    Returns (run, "") or (None, reason): "not_due", "running", "late"
    (skipped; "missed" for a one-time task, which is over then), "budget"
    (the server's cap), "account_budget".

    A retry (``retry_of``, _retry_soon) is the run of its first time: late
    and the following time count from that, so retries end and never shift
    the schedule. ``tier``: a Watch whose interval the account's plan no
    longer allows runs at the shortest one it does from here on."""
    db = _db(db)
    now = now or utcnow()
    ref = _ref(db, watch_id)
    day_ref = _day_ref(db, now)
    cap, account_cap = cfg.get_agent_watch_max_runs_per_day(), cfg.get_agent_watch_max_runs_per_account_day()

    def operation(tx):
        data, day = watch_data(ref.get(transaction=tx)), day_ref.get(transaction=tx)
        attempt = data.get("next_run_at")
        if data.get("status") != STATUS_ACTIVE or not isinstance(attempt, datetime) or attempt > now:
            return None, "not_due"
        running = data.get("running") if isinstance(data.get("running"), dict) else None
        # Recovery must check the receipt before the next delivery replaces a stale reservation.
        started = running.get("started_at") if running else None
        if running and (running.get("event") or (isinstance(started, datetime) and now - started < RUN_STALE_AFTER)):
            return None, "running"
        scheduled = data.get("retry_of") if isinstance(data.get("retry_of"), datetime) else attempt
        schedule = {key: data.get(key) or (0 if key == "run_day" else "") for key in SCHEDULE}
        if data.get("interval") == ONCE and now - scheduled > LATE_AFTER:
            _end_unrun(tx, db, watch_id, data, reason="missed", now=now)
            return data, "missed"
        event = data.get("interval") == watch_events.INTERVAL
        queue = data.get("event_queue") or []
        if event and (not watch_events.current(watch_id, data) or not queue
                      or queue[0]["version"] != data["event_version"]):
            return None, "not_due"
        if not event and tier is not None and schedule["interval"] not in {*allowed_intervals(tier), ONCE}:
            schedule = validate_schedule(fit_interval(schedule["interval"], tier), schedule["run_time"],
                                         schedule["run_weekday"], schedule["timezone"], schedule["run_day"], now=now)
        expired = _expired_events(data, now) if event else {}
        if expired:
            # The next delivery can expire before the scheduler's fallback tick.
            data = {**data, **expired}
            queue = data["event_queue"]
            if not queue or queue[0]["version"] != data["event_version"]:
                _change(tx, db, watch_id, data, {**expired, "updated_at": now})
                return None, "late" if not queue else "not_due"
        if event:
            scheduled = watch_events.accepted_at(queue[0])
            following = now if len(queue) > 1 else None
        else:
            following = _following(data, schedule, now=now, scheduled=scheduled)
        if not event and now - scheduled > LATE_AFTER:
            tx.update(ref, {**schedule, "next_run_at": following, "retry_of": None, "regular_run_at": None,
                            "last_skipped_at": now, "updated_at": now})
            return None, "late"
        uid = str(data.get("uid") or "")
        day_data = (day.to_dict() or {}) if day.exists else {}
        accounts = dict(day_data.get("accounts") or {})
        runs_today, account_runs = int(day_data.get("runs") or 0), int(accounts.get(uid) or 0)
        if runs_today >= cap or account_runs >= account_cap:
            if expired:
                _change(tx, db, watch_id, data, {**expired, "updated_at": now})
            return None, "budget" if runs_today >= cap else "account_budget"
        # A manual start can follow a completed turn within the same second.
        request_id = f"watch.{watch_id[:16]}.{int(attempt.timestamp())}"
        if attempt.microsecond:
            request_id += f".{attempt.microsecond:06d}"
        trigger = {"event": queue[0]} if event else {}
        if event:
            # Distinct claims in one tick, including a retry after a failed turn.
            request_id = f"watch.{watch_id[:16]}.{secrets.token_hex(16)}"
        failed_turn = (_with_next(data, "retry_turn") or "") if isinstance(data.get("retry_of"), datetime) else ""
        _change(tx, db, watch_id, data, {
            **schedule, **expired, **({"event_queue": queue[1:]} if event else {}),
            "next_run_at": following, "retry_of": None, "regular_run_at": None, "retry_turn": None,
            "running": {**trigger, "request_id": request_id, "started_at": now, "scheduled_at": scheduled, "retry_turn": failed_turn},
            "runs": int(data.get("runs") or 0) + 1, "updated_at": now})
        tx.set(day_ref, {"runs": runs_today + 1, "accounts": {**accounts, uid: account_runs + 1}, "updated_at": now})
        return {**data, **schedule, **trigger, "id": watch_id, "request_id": request_id, "scheduled_at": scheduled,
                "retry_turn": failed_turn}, ""

    run, reason = watch_service._run_transaction(db, operation)
    if reason == "missed":
        _tell_unrun(run, reason)
        return None, reason
    return run, reason


def run_question(watch: dict) -> str:
    """The run's message in the chat: the task as the user's words."""
    return watch["task"]


def run_context(watch: dict) -> str:
    """The run's app context (after the date): what this message is."""
    from app.services.agent_watch import RUN_NOTE, RUN_ONCE_NOTE, run_goal
    # Its new chat has a folder of its own (go_on).
    folder = f" The files of its earlier runs are in {watch['folder']} in the workspace." if watch.get("folder") else ""
    if watch.get("event"):
        return ("This Watch was triggered by a webhook. Use only this chat and public web research. "
                "Report in this chat only. No external actions or notifications.")
    if watch.get("once"):
        return RUN_ONCE_NOTE + folder
    goal = run_goal(watch)
    return RUN_NOTE.format(goal=f" It ends once this goal is met: {goal}." if goal
                           else " It has no goal and keeps running at its interval.") + folder


def _review_settings(uid: str, db) -> tuple[str, bool, str | None]:
    """Who checks a run's work, whether their findings reach the agent and
    the user's own words to the reviewers: the account's settings, as the
    composer sends them (one read). A passing outage puts the run off
    (start_run) instead of running it as nobody chose."""
    try:
        from app.services.user_settings import FirestoreUserSettingsRepository
        values, _, _ = FirestoreUserSettingsRepository(db).get(uid)
    except Exception as exc:
        if _hidden(exc):
            raise
        logging.info("Agent watch reviewers setting unreadable category=%s", safe_exception(exc))
        values = {}
    value = values.get("reviewers")
    return (value if value in {"always", "workspace", "off"} else "always",
            values.get("findings_to_agent") is not False, values.get("reviewer_instructions") or None)


def _chosen_models(uid: str, run: dict, db) -> dict:
    """The models the user last ran in the Watch's chat (chat_store.create_turn
    ``agent_selection``), else those of the message that proposed the Watch;
    {} when neither is known."""
    from app.services.agent_runs import AgentRunStore
    store = AgentRunStore(db)
    chat = store._chat_ref(uid, run["chat_id"]).get()
    chosen = (chat.to_dict() or {}).get("agent_selection") if chat.exists else None
    if isinstance(chosen, dict):
        return chosen
    if run.get("turn_id"):
        turn = store._turn_ref(uid, run["chat_id"], run["turn_id"]).get()
        settings = (turn.to_dict() or {}).get("agent_settings") if turn.exists else None
        if isinstance(settings, dict) and isinstance(settings.get("selection"), dict):
            return {**settings["selection"], "comparison_models": settings.get("comparison_selection")}
    return {}


def run_models(uid: str, run: dict, db) -> dict:
    """The run's chat model, reasoning and reviewers as the user chose them
    in its chat (_chosen_models), as AgentRequest fields. A choice the account
    may no longer make (a Pro model after Pro ended, a model gone from the
    catalog) falls back to the app's default for that part: a refused run
    would end the Watch's runs instead (_refused). What a short outage hides
    puts the run off (start_run)."""
    from app.api.routers import agent as agent_router
    from app.services.agent_comparison import comparison_selection
    from app.services.agent_tools import configured_model
    from app.services.llm.agent_client import REASONING_EFFORT_PATTERN, default_agent_model_id, resolve_agent_model
    try:
        chosen = _chosen_models(uid, run, db)
    except Exception as exc:
        if _hidden(exc):
            raise
        logging.info("Agent watch run models unreadable category=%s", safe_exception(exc))
        return {}
    fields = {}
    model_id, effort = chosen.get("model_id"), chosen.get("reasoning_effort") or "default"
    if (isinstance(model_id, str) and 0 < len(model_id) <= 160 and isinstance(effort, str)
            and re.fullmatch(REASONING_EFFORT_PATTERN, effort)):
        try:
            model = configured_model(resolve_agent_model(model_id, effort))
            if model.selection_id != default_agent_model_id():
                agent_router.require_model_access(uid, [model.selection_id])
            agent_router.require_reasoning_access(uid, effort)
            fields.update(model_id=model_id, reasoning_effort=effort)
        except Exception as exc:
            if _hidden(exc):
                raise
            logging.info("Agent watch run chat model not allowed category=%s", safe_exception(exc))
    models = chosen.get("comparison_models")
    # An empty choice is "No cross-check": a run nobody checks, as in the chat.
    if (isinstance(models, dict) and len(models) <= 9
            and all(isinstance(key, str) and isinstance(value, str) for key, value in models.items())):
        try:
            comparison_selection(models)
            agent_router.require_model_access(uid, list(models.values()))
            fields["comparison_models"] = dict(models)
        except Exception as exc:
            if _hidden(exc):
                raise
            logging.info("Agent watch run reviewers not allowed category=%s", safe_exception(exc))
    return fields


def _reviewers(uid: str, db) -> str:
    """Who checks a run's work: the account's setting, as the composer sends it."""
    return _review_settings(uid, db)[0]


def _retry_soon(watch_id: str, run: dict, *, db, now: datetime, request_id: str = "", failed_turn: str = "") -> bool | None:
    """The chat was busy: the run comes again shortly, within the lateness
    of its first time (``retry_of``). A run that did not start counts for
    no cap and no run. ``request_id``: only while the Watch still notes that
    run as running. None when a concurrent start or recovery won the race.
    ``failed_turn``: the turn of a run
    that began and came to nothing (_came_to_nothing), whose place the next
    one takes (AgentRequest.replaces). An expired delivery still leaves a
    record when there is no next attempt.
    Changing the schedule or resuming the Watch rules out a retry.
    Returns whether the run comes again, also when that is noted already: an
    error may have followed the write (_again)."""
    from app.services.agent_runs import AgentRunStore
    from app.services.chat_store import _idempotent_turn_id, replaceable
    request_id = request_id or run["request_id"]
    scheduled = run.get("scheduled_at")
    ref = _ref(db, watch_id)

    def operation(tx) -> bool | dict | None:
        """Whether it comes again, or the one-time task this ends."""
        data = watch_data(ref.get(transaction=tx))
        running = data.get("running") if isinstance(data.get("running"), dict) else {}
        if running.get("request_id") != request_id:
            if not failed_turn:
                return None
            return isinstance(data.get("retry_of"), datetime) and _with_next(data, "retry_turn") == failed_turn
        event = running.get("event")
        attempt = failed_turn or running.get("retry_turn") or None
        failed_ref = None
        if not failed_turn:
            # Turn creation and first admission are separate transactions.
            # A failed turn cannot claim later, but an existing receipt means
            # the call may already have reached the provider.
            store, uid, chat_id = AgentRunStore(db), data["uid"], data["chat_id"]
            turn_id = _idempotent_turn_id(chat_id, request_id)
            turn_ref = store._turn_ref(uid, chat_id, turn_id)
            turn = turn_ref.get(transaction=tx)
            if turn.exists:
                left = turn.to_dict() or {}
                if (running.get("asked") or not replaceable(left) or "agent_usage" in left
                        or left.get("error_code") == "cancelled" or (left.get("agent_failure") or {}).get("code") == "cancelled"
                        or store.receipt_ref(uid, chat_id, turn_id).get(transaction=tx).exists):
                    return None
                attempt, failed_ref = turn_id, turn_ref
            elif event and store.receipt_ref(uid, chat_id, turn_id).get(transaction=tx).exists:
                # A missing chat message cannot undo a recorded admission.
                look = {**_look("failed", now), "event_id": event["id"]}
                _change(tx, db, watch_id, data, {"running": None, "updated_at": now,
                                                  "last_run": look, "looks": _with_look(data, look)})
                return False
        # The day that counted it: a run may end after midnight.
        day_ref = _day_ref(db, running["started_at"] if isinstance(running.get("started_at"), datetime) else now)
        day = day_ref.get(transaction=tx)
        following = data.get("next_run_at")
        # Before the schedule's next time: the same run once more.
        same_schedule = not running.get("rescheduled")
        deadline = watch_events.accepted_at(event) + LATE_AFTER if event else None
        retry = min(now + BUSY_RETRY, deadline) if event else now + BUSY_RETRY
        expired = deadline is not None and now >= deadline
        again = (not expired and same_schedule and data.get("status") == STATUS_ACTIVE and isinstance(scheduled, datetime)
                 and retry - scheduled <= LATE_AFTER
                 and (bool(event) or not (isinstance(following, datetime) and following <= retry)))
        if failed_turn and not again and not expired:
            return False
        # The failed message says when the run comes again (agent-chat.js failureNotice).
        if (again or expired) and attempt and failed_ref is None:
            store = AgentRunStore(db)
            failed_ref = store._turn_ref(data["uid"], data["chat_id"], attempt)
            failed = failed_ref.get(transaction=tx)
            if not failed.exists:
                if event and failed_turn:
                    return False
                failed_ref = None
            elif (failed_turn and (event or "agent_usage" not in (failed.to_dict() or {}))
                  and store.receipt_ref(data["uid"], data["chat_id"], attempt).get(transaction=tx).exists):
                # The producer's end can arrive after recovery saw the receipt.
                # Missing usage alone does not prove that no call went out.
                return False
        # A one-time task has no next time to wait for.
        gives_up = same_schedule and data.get("interval") == ONCE and data.get("status") == STATUS_ACTIVE and not again
        if gives_up:
            _end_unrun(tx, db, watch_id, data, reason="missed", now=now)
        if data.get("uid") and day.exists and not running.get("asked"):
            day_data = day.to_dict() or {}
            accounts = dict(day_data.get("accounts") or {})
            uid = data["uid"]
            accounts[uid] = max(0, int(accounts.get(uid) or 0) - 1)
            tx.set(day_ref, {"runs": max(0, int(day_data.get("runs") or 0) - 1), "accounts": accounts,
                             "updated_at": now})
        if not data:
            return False
        if gives_up:
            tx.update(ref, {"runs": max(0, int(data.get("runs") or 0) - 1)})
            return data
        patch = {"running": None, "runs": max(0, int(data.get("runs") or 0) - 1), "updated_at": now}
        if again:
            patch["next_run_at"], patch["retry_of"] = retry, scheduled
            patch["regular_run_at"], patch["retry_turn"], patch["noted_for"] = following, attempt, retry
            if event:
                patch["event_queue"] = [event, *(data.get("event_queue") or [])]
            if failed_ref is not None and retry != deadline:
                tx.update(failed_ref, {"agent_watch_again": retry.isoformat()})
        elif event:
            look = {**_look("expired" if expired else "not_started", deadline if expired else now),
                    "event_id": event["id"]}
            patch.update(last_run=look, looks=_with_look(data, look))
        _change(tx, db, watch_id, data, patch)
        return again

    result = watch_service._run_transaction(db, operation)
    if isinstance(result, dict):
        _tell_unrun(result, "missed")
        return False
    return result


# Refusals that end the Watch: its chat is gone, or it can no longer run
# there (a chat that took in Google information, a refusal that would only
# repeat). The page says which (watch-dashboard.js lineOf).
_ENDING = frozenset({"chat_gone", "google_data", "cannot_run"})


def _not_started(watch_id: str, outcome: str, *, db, now: datetime, request_id: str = "") -> None:
    """The run did not start; a Watch that cannot run any more ends, unread,
    so its page shows why. A one-time task ends either way and tells the user,
    except when its run was there already: that one's end is still to come
    (settle_lost_runs)."""
    ref = _ref(db, watch_id)

    def operation(tx):
        snapshot = ref.get(transaction=tx)
        if not snapshot.exists:
            return None
        data = watch_data(snapshot)
        running = data.get("running") or {}
        if request_id and running.get("request_id") != request_id:
            return None
        same_schedule = not running.get("rescheduled")
        if same_schedule and data.get("interval") == ONCE and data.get("status") == STATUS_ACTIVE:
            if outcome == "already_ran":
                return None
            _end_unrun(tx, db, watch_id, data, reason=outcome, now=now)
            return data
        patch = {"running": None, "updated_at": now,
                 "last_run": {"at": now, "turn_id": "", "outcome": outcome, "summary": ""}}
        if outcome != "already_ran":
            # A run that ran already is no look of its own.
            patch["looks"] = _with_look(data, _look(outcome, now))
            if running.get("event"):
                patch["looks"][-1]["event_id"] = running["event"]["id"]
                patch["last_run"]["event_id"] = running["event"]["id"]
        if same_schedule and outcome in _ENDING and data.get("status") in {STATUS_ACTIVE, STATUS_PAUSED}:
            _end(tx, db, watch_id, data, reason=outcome, now=now)
            patch["unread"] = outcome != "chat_gone"
        _change(tx, db, watch_id, data, patch)
        return None

    unrun = watch_service._run_transaction(db, operation)
    if unrun:
        _tell_unrun(unrun, outcome)


# Refusals a little later may not repeat: the chat busy with another
# message (409), the server's capacity or a provider's cooldown (503, 429).
_TRANSIENT = frozenset({409, 429, 503})


def _storage_passing(exc: BaseException) -> bool:
    """A start that failed in a short outage of our own storage, which the
    route answers with a plain 500 (chat_history._raise_store_error)."""
    from google.api_core.exceptions import ResourceExhausted
    from app.services.agent_delegation import _transient_store_error
    # Firestore's own client asks again after ResourceExhausted too.
    return any(isinstance(error, ResourceExhausted) or _transient_store_error(error)
               for error in (exc, exc.__cause__) if error is not None)


def _hidden(exc: BaseException) -> bool:
    """A choice or a plan that cannot be read right now, which says nothing about it."""
    return _storage_passing(exc) or getattr(exc, "status_code", None) == 503


def _refused(watch_id: str, run: dict, status: int, *, db, now: datetime, passing: bool = False) -> None:
    logging.info("Agent watch run not started status=%s", status)
    if passing or status in _TRANSIENT:
        _retry_soon(watch_id, run, db=db, now=now)
        return
    outcome = "not_started"
    if status == 404:
        outcome = "chat_gone"
    elif status in {403, 422}:
        outcome = "google_data" if _chat_has_google_data(run, db) else "cannot_run"
    _not_started(watch_id, outcome, db=db, now=now, request_id=run["request_id"])


def _chat_has_google_data(run: dict, db) -> bool:
    from app.services.agent_runs import AgentRunStore
    try:
        chat = AgentRunStore(db)._chat_ref(run["uid"], run["chat_id"]).get()
        return bool(chat.exists and (chat.to_dict() or {}).get("google_data"))
    except Exception:
        return False


def _chat_full(exc) -> bool:
    detail = getattr(exc, "detail", None)
    return isinstance(detail, dict) and detail.get("error_code") == "turn_limit_reached"


def _to_carry(store, uid: str, run: dict) -> list[str]:
    """The messages of the full chat its next run builds on, oldest first: the
    last result, what was last reported and the user's own messages
    (CARRY_FROM, CARRY_OWN)."""
    page = store._list_turn_snapshots(uid, run["chat_id"], limit=CARRY_FROM, cursor="", newest=True)
    turns = sorted(((snapshot.id, snapshot.to_dict() or {}) for snapshot in page["snapshots"]),
                   key=lambda item: -int(item[1].get("position") or 0))
    answered = [(turn_id, turn) for turn_id, turn in turns if turn.get("status") == "completed"]

    def run_of(turn):
        return ((turn.get("agent_settings") or {}).get("watch_run") or {}).get("watch_id")
    own = [turn_id for turn_id, turn in answered if not run_of(turn)]
    runs = [(turn_id, turn) for turn_id, turn in answered if run_of(turn) == run["id"]]
    told = [turn_id for turn_id, turn in runs if (turn.get("agent_watch_run") or {}).get("finding")]
    # A Watch that never answered here goes on from the chat's newest message.
    last = [turn_id for turn_id, _ in runs or answered or turns]
    carried = {*last[:1], *told[:1], *own[:CARRY_OWN]}
    return [turn_id for turn_id, _ in reversed(turns) if turn_id in carried]


def go_on(run: dict, *, db, now: datetime) -> dict | None:
    """Takes the Watch of the claimed ``run`` out of its full chat into a new
    one that starts with what the run builds on (_to_carry), in the same
    project and with the same models. One transaction moves it, and only while
    this run is the one it waits for: a run started twice, or a Watch the user
    paused or ended meanwhile, moves nothing. Returns the run in its new chat,
    or None when there is none to start. An error of that transaction is no
    answer: where the Watch lives is read again (_landed)."""
    from types import SimpleNamespace
    from app.api.routers import agent as agent_router
    from app.services import agent_vm, chat_branches, chat_projects, chat_text_search
    from app.services.agent_runs import AgentRunStore
    store = AgentRunStore(db)
    watch_id, uid, full = run["id"], run["uid"], run["chat_id"]
    chat = store._chat_ref(uid, full).get().to_dict() or {}
    entry = (db.collection("users").document(uid).collection("bookmarks").document(run["bookmark_id"]).get().to_dict()
             or {}) if run.get("bookmark_id") else {}
    created, newest = chat_branches.go_on(
        store, uid, full, _to_carry(store, uid, run), title=entry.get("title") or chat.get("title") or "",
        selection=_chosen_models(uid, run, db) or None)
    new_id, bookmark_id = created["id"], "agent_watch_" + secrets.token_hex(8)
    record = chat.get("agent_vm") if isinstance(chat.get("agent_vm"), dict) else {}
    folder = agent_vm.chat_dir(full, record["folder"]) if record.get("folder") else ""
    before = {"chat_id": full, "bookmark_id": run.get("bookmark_id") or "", **({"folder": folder} if folder else {})}
    ref, slots_ref, chat_ref = _ref(db, watch_id), _slots_ref(db, uid), store._chat_ref(uid, new_id)

    def operation(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        data, slots = watch_data(ref.get(transaction=tx)), _slots(slots_ref.get(transaction=tx))
        # Read for _landed, whose write to it settles that this one is not saved after all.
        if (chat_ref.get(transaction=tx).to_dict() or {}).get("status") != "active":
            return None
        if (data.get("running") or {}).get("request_id") != run["request_id"]:
            return None
        if data.get("status") != STATUS_ACTIVE or data.get("chat_id") != full:
            _change(tx, db, watch_id, data, {"running": None, "updated_at": now})
            return None
        moved = {"chat_id": new_id, "bookmark_id": bookmark_id,
                 "earlier_chats": [*_earlier(data), before][-EARLIER_CHATS:]}
        tx.update(ref, {**moved, "updated_at": now})
        kind = slots[_slot_kind(data)]
        if watch_id in kind:
            kind[watch_id] = new_id
            tx.set(slots_ref, {**slots, "updated_at": now})
        return moved

    try:
        moved = watch_service._run_transaction(db, operation)
    except Exception:
        data = _landed(store, uid, watch_id, new_id, opened=True)
        if data is None or data.get("chat_id") != new_id:
            raise
        moved = {key: data[key] for key in ("chat_id", "bookmark_id", "earlier_chats")}
    if moved is None:
        _remove_chat(store, uid, watch_id, new_id)
        return None
    logging.info("Agent watch goes on in a new chat")
    try:
        # Listed at once, so the full chat's link leads somewhere.
        project = entry.get(chat_projects.FIELD)
        agent_router._save_bookmark(
            uid, SimpleNamespace(chat_id=new_id, bookmark_id=bookmark_id,
                                 project_id=project if chat_projects.valid_id(project) else None),
            store, store.get_turn(uid, new_id, newest),
            extra={chat_text_search.INDEXED_FIELD: 0, **({"title_source": "generated"} if created["title"] else {})})
    except Exception as exc:
        # The run's answer makes the entry then.
        logging.warning("Agent watch chat not listed category=%s", safe_exception(exc))
    return {**run, **moved}


def start_run(run: dict, *, db=None, now: datetime | None = None) -> bool:
    """Starts the claimed ``run`` as an Agent turn in its chat, or in a new one
    when that is full (go_on). True when it runs; otherwise the Watch notes
    why, or comes again soon (a busy chat)."""
    from fastapi import HTTPException
    from starlette.responses import StreamingResponse
    from app.api.routers import agent as agent_router
    db = _db(db)
    now = now or utcnow()
    watch_id, uid = run["id"], run["uid"]
    if run.get("event") and now - watch_events.accepted_at(run["event"]) >= LATE_AFTER:
        _retry_soon(watch_id, run, db=db, now=now)
        return False
    failed_turn = ""
    if run.get("retry_turn"):
        failed_turn, turn = _last_attempt(uid, run["chat_id"], run["retry_turn"], db=db)
        never_began = turn.get("replaceable") and "agent_usage" not in turn
        if turn.get("asked_watch_run") and not (never_began or _came_to_nothing(turn)):
            _leave_to(run, failed_turn, turn, db=db, now=now)
            return False
    earlier = _earlier(run)
    watch_run = {"watch_id": watch_id, "scheduled_at": run["scheduled_at"].isoformat(),
                 **({"event": run["event"]} if run.get("event") else {}),
                 "request_id": run["request_id"], "goal": run.get("goal") or "",
                 **({"once": True} if run.get("interval") == ONCE else {}),
                 **({"folder": earlier[-1]["folder"]} if earlier and earlier[-1].get("folder") else {})}
    # Before the start: a run can end (turn_ended forgets it) before the call returns.
    with _running_lock:
        _running[watch_id] = uid
    try:
        reviewers, findings, instructions = ("off", False, None) if run.get("event") else _review_settings(uid, db)
        payload = agent_router.AgentRequest(
            chat_id=run["chat_id"], client_request_id=run["request_id"], bookmark_id=run["bookmark_id"],
            question=run_question(run), timezone=run.get("timezone") or None, reviewers=reviewers,
            # The retry of a run that came to nothing takes its place in the chat.
            replaces=failed_turn or None,
            findings_to_agent=findings, reviewer_instructions=instructions, **run_models(uid, run, db))
        response = agent_router.start_agent_turn(uid, payload, watch_run=watch_run)
    except HTTPException as exc:
        if _chat_full(exc):
            return _start_in_new_chat(run, db=db, now=now)
        _forget(watch_id)
        _refused(watch_id, run, int(exc.status_code or 0), db=db, now=now, passing=_storage_passing(exc))
        return False
    except Exception as exc:
        _forget(watch_id)
        logging.warning("Agent watch run not started category=%s", safe_exception(exc))
        _refused(watch_id, run, 0, db=db, now=now, passing=_storage_passing(exc))
        return False
    if not isinstance(response, StreamingResponse):
        # A JSON refusal (a duplicate still running, a stopped request), or
        # the saved answer of a turn this request already ran: no run follows.
        _forget(watch_id)
        if isinstance(response, dict):
            _not_started(watch_id, "already_ran", db=db, now=now, request_id=run["request_id"])
        else:
            _refused(watch_id, run, int(getattr(response, "status_code", 0) or 0), db=db, now=now)
        return False
    record_metric("scheduler", "agent-watch-run", processed=1)
    return True


# --- a failed run the user asked again -------------------------------------

def take_over(asked_run: dict, failed_turn: str, *, db=None, now: datetime | None = None) -> bool:
    """The user asked the failed run again (chat_store.create_turn
    ``asked_watch_run``) before the Watch did: their message is that run now,
    nothing else starts for it, and its end is the run's (turn_ended). Refused
    while the Watch's own attempt is on its way, which then finds the user's
    message (start_run) or keeps it out (the chat is busy)."""
    db = _db(db)
    now = now or utcnow()
    ref = _ref(db, asked_run["watch_id"])

    def operation(tx):
        data = watch_data(ref.get(transaction=tx))
        if (data.get("status") != STATUS_ACTIVE or _with_next(data, "retry_turn") != failed_turn
                or not isinstance(data.get("retry_of"), datetime) or data.get("running")):
            return False
        following = data.get("regular_run_at")
        trigger, queue_patch = {}, {}
        if data.get("interval") == watch_events.INTERVAL:
            queue = data.get("event_queue") or []
            if not queue or now - watch_events.accepted_at(queue[0]) >= LATE_AFTER:
                return False
            trigger = {"event": queue[0]}
            queue_patch = {"event_queue": queue[1:]}
            following = now if len(queue) > 1 else None
        _change(tx, db, asked_run["watch_id"], data, {
            **queue_patch, "next_run_at": following, "retry_of": None, "regular_run_at": None, "retry_turn": None,
            "running": {**trigger, "request_id": asked_run["request_id"], "started_at": now,
                        "scheduled_at": data["retry_of"], "asked": True},
            "runs": int(data.get("runs") or 0) + 1, "updated_at": now})
        return True

    try:
        return watch_service._run_transaction(db, operation)
    except Exception as exc:
        # The Watch's next attempt finds the message (start_run).
        logging.warning("Agent watch run not taken over category=%s", safe_exception(exc))
        return False


def _last_attempt(uid: str, chat_id: str, turn_id: str, *, db) -> tuple[str, dict]:
    """The newest message that stands in the place of a failed run, with its turn."""
    from app.services.agent_runs import AgentRunStore
    from app.services.chat_store import turn_detail
    store = AgentRunStore(db)
    while True:
        snapshot = store._turn_ref(uid, chat_id, turn_id).get()
        turn = (snapshot.to_dict() or {}) if snapshot.exists else {}
        if not turn.get("replaced_by"):
            return (turn_id if turn else ""), {**turn, **turn_detail(turn_id, turn, {})} if turn else {}
        turn_id = turn["replaced_by"]


def _leave_to(run: dict, turn_id: str, turn: dict, *, db, now: datetime) -> None:
    """The claimed ``run`` is the user's message ``turn_id``: it is going on, or over."""
    ref, asked = _ref(db, run["id"]), {"watch_id": run["id"], "request_id": turn.get("client_request_id") or "",
                                       "scheduled_at": run["scheduled_at"].isoformat(), "asked": True}

    def operation(tx):
        data = watch_data(ref.get(transaction=tx))
        if (data.get("running") or {}).get("request_id") == run["request_id"]:
            _change(tx, db, run["id"], data, {
                "running": {**data["running"], "request_id": asked["request_id"], "started_at": now,
                            "scheduled_at": run["scheduled_at"], "asked": True}, "updated_at": now})

    watch_service._run_transaction(db, operation)
    if turn.get("status") in {"completed", "failed"}:
        turn_ended(run["uid"], run["chat_id"], turn_id, asked, db=db, now=now, late=True)


def _start_in_new_chat(run: dict, *, db, now: datetime) -> bool:
    from app.services.chat_store import ChatNotFound
    outcome, passing = "not_started", False
    try:
        moved = go_on(run, db=db, now=now)
        if moved is not None:
            return start_run(moved, db=db, now=now)
        outcome = ""
    except ChatNotFound:
        outcome = "chat_gone"
    except Exception as exc:
        # The next run tries again.
        logging.warning("Agent watch not moved to a new chat category=%s", safe_exception(exc))
        passing = _storage_passing(exc)
    _forget(run["id"])
    if passing:
        _retry_soon(run["id"], run, db=db, now=now)
    elif outcome:
        _not_started(run["id"], outcome, db=db, now=now, request_id=run["request_id"])
    return False


def _forget(watch_id: str) -> None:
    with _running_lock:
        _running.pop(watch_id, None)


def _busy_accounts() -> set[str]:
    with _running_lock:
        return set(_running.values())


def _room() -> bool:
    with _running_lock:
        return len(_running) < MAX_PARALLEL_RUNS


def _lost(*, now: datetime, db) -> list[tuple[str, dict]]:
    """(watch id, record) of the runs noted as running for LOST_RUN_AFTER or
    longer that this process does not run. Only a running Watch carries
    ``running.started_at``, so a tick without one reads nothing."""
    found = _up_to(db, "running.started_at", now - LOST_RUN_AFTER, DUE_BATCH)
    with _running_lock:
        return [(watch_id, data) for watch_id, data in found if watch_id not in _running]


def _over_since(turn: dict) -> datetime | None:
    ended = turn.get("completed_at") if turn.get("status") == "completed" else turn.get("failed_at")
    # release_unclaimed records the failure with updated_at alone.
    if not ended and turn.get("status") == "failed":
        ended = turn.get("updated_at")
    if isinstance(ended, str):
        try:
            ended = datetime.fromisoformat(ended)
        except ValueError:
            return None
    return ended if isinstance(ended, datetime) else None


def settle_lost_runs(*, now: datetime | None = None, db=None) -> int:
    """Notes the end of runs whose own process did not: it died, or that one
    write failed. The turn says what the run found, or that it comes again
    (turn_ended). A process that died before first admission leaves a
    run that can be retried once its turn can no longer claim. Returns how
    many it settled."""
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
            chat, turn = store.chat_and_turn(uid, chat_id, turn_id)
            if chat.get("status") != "active":
                # The chat's deletion or the next claim ends the Watch.
                continue
            if turn is None:
                settled += _retry_soon(watch_id, running, db=db, now=now) is not None
                continue
            if turn.get("status") == "pending":
                # Without a receipt the reaper releases only an expired chat
                # reservation. With one it settles the lost producer's work.
                store.reap_delegation(uid, chat_id, turn_id)
                turn = store.get_turn(uid, chat_id, turn_id)
            if _interrupted_start(turn):
                if _retry_soon(watch_id, running, db=db, now=now) is not None:
                    settled += 1
                    continue
            over = _over_since(turn)
            if turn.get("status") not in {"completed", "failed"} or over is None or now - over < LOST_RUN_AFTER:
                continue
            scheduled = running.get("scheduled_at")
            settled += bool(turn_ended(uid, chat_id, turn_id, {
                "watch_id": watch_id, "request_id": request_id,
                "scheduled_at": scheduled.isoformat() if isinstance(scheduled, datetime) else ""}, db=db, now=now, late=True))
        except Exception as exc:
            logging.warning("Agent watch run end not settled category=%s", safe_exception(exc))
    if settled:
        logging.warning("Agent watch: %d run end(s) settled late", settled)
    return settled


async def run_tick(*, now: datetime | None = None, db=None) -> int:
    """Starts the Watches whose time has come (the watch scheduler's loop
    calls it each tick), after the ends of lost runs (settle_lost_runs) and
    the chats an outage left over (settle_chats).
    Returns how many started."""
    from app.services.agent_background import agent_background
    from app.services.llm.mock_llm import mock_llm_enabled
    # MOCK_LLM instances share the production Firestore (watch_scheduler.run_watch_tick).
    if mock_llm_enabled():
        return 0
    if agent_background.shutting_down:
        # It would refuse the run it claims and put it off; the process that
        # takes over starts it on time.
        return 0
    # Each claim reads the clock again (a start takes a moment); a given ``now`` holds for all.
    clock = (lambda: now) if now is not None else utcnow
    now = clock()
    global _days_purged
    if _days_purged != now.date():
        _days_purged = now.date()
        try:
            await asyncio.to_thread(purge_days, db=db, now=now)
            await asyncio.to_thread(purge_once, db=db, now=now)
        except Exception as exc:
            logging.warning("Agent watch day purge failed category=%s", safe_exception(exc))
    await asyncio.to_thread(settle_chats, db=db)
    try:
        await asyncio.to_thread(settle_lost_runs, now=now, db=db)
    except Exception as exc:
        logging.warning("Agent watch lost-run look failed category=%s", safe_exception(exc))
    try:
        candidates = await asyncio.to_thread(due, now=now, db=db)
    except Exception as exc:
        logging.warning("Agent watch due-look failed category=%s", safe_exception(exc))
        return 0
    started = 0
    for watch_id, uid in candidates:
        if not _room():
            break
        if uid in _busy_accounts():
            continue
        try:
            tier = await asyncio.to_thread(_tier_of, uid)
            if agent_background.shutting_down:
                break
            run, reason = await asyncio.to_thread(claim, watch_id, now=clock(), db=db, tier=tier)
        except Exception as exc:
            logging.warning("Agent watch claim failed category=%s", safe_exception(exc))
            continue
        if reason == "budget":
            logging.warning("Agent watch runs per day reached")
            break
        if reason == "account_budget":
            logging.warning("Agent watch runs per account and day reached")
            continue
        if run is None:
            continue
        try:
            started += int(await asyncio.to_thread(start_run, run, db=db, now=clock()))
        except Exception as exc:
            # A failure noting a refusal never takes the scheduler loop down.
            _forget(watch_id)
            logging.warning("Agent watch start failed category=%s", safe_exception(exc))
    return started


def _tier_of(uid: str):
    from app.core.security import get_user_tier
    try:
        return get_user_tier(uid)
    except Exception as exc:
        logging.info("Agent watch tier unreadable category=%s", safe_exception(exc))
        return None


# --- a run's end -----------------------------------------------------------

def _review_line(turn: dict) -> dict:
    """How the reviewers saw the run's answer, as counts (the mail says it):
    those who gave their review, and the notes still open, as the chat counts
    them. A reviewer that dropped out has neither agreed nor objected."""
    review = turn.get("agent_review") if isinstance(turn.get("agent_review"), dict) else {}
    audit = review.get("audit") if isinstance(review.get("audit"), dict) else {}
    reviewers = audit.get("reviewers") if isinstance(audit.get("reviewers"), list) else []
    return {"reviewers": sum(isinstance(row, dict) and row.get("status") == "completed" for row in reviewers),
            "issues": len(places_of(audit))}


def _outcome(turn: dict) -> tuple[str, dict]:
    """("finding" | "needs_you" | "done" | "quiet" | "failed", details) of a
    run's turn. ``details["pause"]``: the run paused its Watch (pause_watch);
    reaching the goal in the same run outranks it."""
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
        # The day's allowance was empty: the page says so, and not only that it failed.
        return "failed", {"reason": "allowance"} if failure in ALLOWANCE_CODES else {}
    return "quiet", {}


# A provider that was busy or not reachable, or our own database: a little later it may answer.
_PASSING = frozenset({"provider_rate_limited", "provider_unavailable", "storage_unavailable"})


def _interrupted_start(turn: dict) -> bool:
    return (turn.get("status") == "failed" and "agent_usage" not in turn
            and (turn.get("error_code") == "abandoned"
                 or (turn.get("agent_failure") or {}).get("code") in {"run_interrupted", "run_state_conflict"}))


def _came_to_nothing(turn: dict) -> bool:
    """The run failed before it had done or found anything,
    and nothing it asked for was billed or may have been: a run comes again
    up to a dozen times, which must not empty the account's day."""
    from app.services.agent_quota import measured_charge
    if not turn.get("replaceable"):
        return False
    # A live worker can also discover an expired reservation on its first claim.
    # _retry_soon checks for a receipt before retrying without usage.
    return _interrupted_start(turn) or (
        (turn.get("agent_failure") or {}).get("code") in _PASSING
        and ("agent_usage" not in turn or measured_charge(turn["agent_usage"]) == 0))


def _again(watch_id: str, turn_id: str, watch_run: dict, *, db, now: datetime) -> bool | None:
    """Whether a run that _came_to_nothing comes again soon (_retry_soon);
    None while an outage hides it. Nobody is there to ask once more, and a
    daily Watch would lose its day, a one-time task its only run, to a minute
    of a busy provider."""
    from app.services.agent_delegation import _through_outage
    if not watch_run.get("scheduled_at"):
        return False
    try:
        return _through_outage(lambda: _retry_soon(
            watch_id, {"scheduled_at": datetime.fromisoformat(watch_run["scheduled_at"])},
            db=db, now=now, request_id=watch_run["request_id"], failed_turn=turn_id), "watch retry")
    except Exception as exc:
        logging.warning("Agent watch run not repeated category=%s", safe_exception(exc))
        return None if _storage_passing(exc) else False


def _excerpt(answer) -> str:
    """The beginning of an answer as plain words, cut at a word."""
    from app.services.public_markdown import markdown_to_plaintext
    line = _line(markdown_to_plaintext(str(answer or "")[:6 * ONCE_EXCERPT_CHARS]), 6 * ONCE_EXCERPT_CHARS)
    if len(line) <= ONCE_EXCERPT_CHARS:
        return line
    return line[:ONCE_EXCERPT_CHARS].rsplit(" ", 1)[0].rstrip(" ,;:") + " …"


def turn_ended(uid: str, chat_id: str, turn_id: str, watch_run: dict, *, db=None,
               now: datetime | None = None, late: bool = False) -> str:
    """After a run's turn ended (its producer's last step): the Watch notes
    the run, ends when the goal is met, pauses when the run paused it, marks
    a finding, a question for the user or the goal unread and stages its
    messages (mail and Telegram, as the Watch has them on). A Watch without
    a picture looks for one in the pages of the run (PICTURES). A one-time
    task is over with it and always tells: what the run reported, else the
    beginning of its answer, else that it did not finish. A run the user asked
    again themselves (take_over) sends nothing: they have the answer in the
    chat, like any other. ``late``: noted
    for a process that did not (settle_lost_runs), so only while the Watch
    still waits for this run. Returns the outcome; "" when the database is
    away for longer than a moment: nothing is concluded from that, the Watch
    keeps waiting for the run and settle_lost_runs reads its turn."""
    from app.services.agent_delegation import _through_outage
    from app.services.agent_runs import AgentRunStore
    db = _db(db)
    now = now or utcnow()
    watch_id = watch_run["watch_id"]
    try:
        turn = _through_outage(lambda: AgentRunStore(db).get_turn(uid, chat_id, turn_id), "watch turn")
    except Exception as exc:
        logging.warning("Agent watch run turn unreadable category=%s", safe_exception(exc))
        turn = None if _storage_passing(exc) else {"status": "failed"}
    if turn and turn.get("status") == "pending":
        # A producer may exit before it acquires its lease. Recovery must
        # settle the reservation before this can count as a finished run.
        turn = None
    again = None if turn is None else _came_to_nothing(turn) and _again(watch_id, turn_id, watch_run, db=db, now=now)
    if again is None:
        if not watch_run.get("asked"):
            _forget(watch_id)
        return ""
    if again:
        _forget(watch_id)
        _wake_scheduler()
        logging.info("Agent watch run comes again")
        return "again"
    outcome, details = _outcome(turn)
    ref = _ref(db, watch_id)
    evidence_url = str(details.get("evidence_url") or "")[:URL_MAX_CHARS]
    noted = {}

    def operation(tx):
        data = watch_data(ref.get(transaction=tx))
        if data.get("uid") != uid:
            return None
        running = data.get("running") if isinstance(data.get("running"), dict) else {}
        if running.get("request_id") != watch_run.get("request_id") and (data.get("last_run") or {}).get("turn_id") == turn_id:
            # This end is noted: by the attempt before, whose answer was lost, or by another process.
            return noted.get("result")
        asked = bool(watch_run.get("asked") or running.get("asked"))
        if (late or asked or data.get("interval") == watch_events.INTERVAL) and running.get("request_id") != watch_run.get("request_id"):
            return None
        current = running.get("request_id") == watch_run.get("request_id") and not running.get("rescheduled")
        once = data.get("interval") == ONCE
        said, summary = outcome, _line(details.get("summary"), FINDING_MAX_CHARS)
        if (once or asked or running.get("event")) and outcome == "quiet":
            said, summary = "finding", _excerpt(turn.get("consensus")) or _line(data.get("task"), FINDING_MAX_CHARS)
        unrun = (details.get("reason") or "failed") if said == "failed" else ""
        tells = not asked and (once or said in {"finding", "needs_you", "done"})
        ends = current and details.get("done") is not None and data.get("status") in {STATUS_ACTIVE, STATUS_PAUSED}
        # Paused or ended by the user while this run went on: its finding
        # waits in the chat, no message follows; reaching the goal still tells.
        withdrawn = not ends and ((once and not current) or data.get("status") == STATUS_PAUSED
                                  or (data.get("status") == STATUS_DONE and data.get("ended") == "user"))
        allowance = bool(running.get("event")) and unrun == "allowance"
        pauses = current and (bool(details.get("pause")) or allowance) and data.get("status") == STATUS_ACTIVE and not once
        if ends:
            _end(tx, db, watch_id, data, reason="goal", now=now)
        elif current and once and data.get("status") == STATUS_ACTIVE:
            _end(tx, db, watch_id, data, reason=unrun or "ran", now=now)
        patch = _pause(tx, db, watch_id, data, now=now) if pauses else {}
        patch.update({"last_run": {"at": now, "turn_id": turn_id, "outcome": said, "summary": summary,
                                   "evidence_url": evidence_url,
                                   **({"reason": details["reason"]} if said == "failed" and details.get("reason") else {})},
                      "looks": _with_look(data, _look(said, now, summary if tells or asked else "")),
                      "updated_at": now})
        if running.get("event"):
            patch["looks"][-1]["event_id"] = running["event"]["id"]
            patch["last_run"]["event_id"] = running["event"]["id"]
            if allowance:
                patch["looks"][-1]["reason"] = "allowance"
        if tells and not (once and withdrawn):
            patch["unread"] = True
        if running.get("request_id") == watch_run.get("request_id"):
            patch["running"] = None
        _change(tx, db, watch_id, data, patch)
        noted["result"] = data, said if once and tells and not withdrawn else ""
        if not tells or withdrawn or running.get("event"):
            return noted["result"]
        # A late goal is still news, but its message must not say the Watch ended.
        if said == "done" and not ends:
            said, summary = "finding", _line((details.get("done") or {}).get("reason"), FINDING_MAX_CHARS)
        order = running.get("original", data) if running.get("request_id") == watch_run.get("request_id") else data
        payload = {
            "outcome": said, "reason": unrun, "once": once,
            "task": order.get("task") or "", "goal": order.get("goal") or "",
            "summary": summary, "evidence_url": evidence_url,
            "evidence_title": _line(details.get("evidence_title"), 240), "halted": bool(details.get("halted")),
            "goal_met": ends, "paused": pauses,
            "goal_reason": _line((details.get("done") or {}).get("reason"), REASON_MAX_CHARS),
            "review": _review_line(turn), "bookmark_id": data.get("bookmark_id") or ""}
        _stage(tx, db, watch_id, data, run_id=turn_id, payload=payload, now=now)
        return noted["result"]

    try:
        result = _through_outage(lambda: watch_service._run_transaction(db, operation), "watch run end")
    except Exception as exc:
        logging.warning("Agent watch run end not recorded category=%s", safe_exception(exc))
        result = None
    finally:
        if not watch_run.get("asked"):
            _forget(watch_id)
    logging.info("Agent watch run ended outcome=%s", outcome)
    if result is None:
        return outcome
    data, news = result
    if news:
        # Somebody asked to hear of it at a time: their devices do too, like for an answer.
        from app.services import push
        push.tell(uid, data.get("bookmark_id") or "",
                  {"failed": push.FAILED, "needs_you": push.WAITING}.get(news, push.DONE))
    from app.services import watch_scheduler
    # The messages go out on the scheduler's next pass, which this wakes; a
    # run that waited for this one's room starts there too.
    watch_scheduler.wake_watch_scheduler()
    if outcome != "failed" and data.get("interval") != watch_events.INTERVAL:
        sources = [*([{"url": evidence_url, "title": details.get("evidence_title") or ""}] if evidence_url else []),
                   *(turn.get("sources") or [])]
        PICTURES.look(watch_id, data, sources, db=db)
    return outcome


class Pictures:
    """A Watch's picture (watch_images.py): a real
    photo of what it is about, never generated; without one, the page draws
    the eye. Looked for on a thread of its own:

    * at its start (Max: "beim ersten Anlegen direkt ein
      passendes Bild"): a cheap model names what it is about in a few words
      (watch_scheduler.picture_words), Brave's image search finds the photo
      (picture_search); without one, the pages of the chat it starts in;
    * after a run, while it has none: the pages that run opened, the
      evidence first.

    MAX_LOOKS looks in all, then the eye stays. Off in tests and under
    MOCK_LLM (watch_images.background_enabled)."""

    MAX_LOOKS = 3
    # Brave's first pictures for the words; the rest are rarely better.
    SUBJECT_RESULTS = 4
    WORDS_CHARS = 80

    def __init__(self):
        from concurrent.futures import ThreadPoolExecutor
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="agent-watch-picture")

    def wanted(self, data: dict) -> bool:
        image = data.get("image") if isinstance(data.get("image"), dict) else {}
        return image.get("status") != "ready" and int(image.get("tries") or 0) < self.MAX_LOOKS

    def look(self, watch_id: str, data: dict, sources, *, db=None) -> bool:
        from app.services import watch_images
        if not self.wanted(data) or not watch_images.background_enabled():
            return False
        if not [source for source in sources if isinstance(source, dict) and source.get("url")]:
            return False
        self.pool.submit(self.find, watch_id, data.get("task") or "", data.get("goal") or "", list(sources), db)
        return True

    def first(self, watch_id: str, data: dict, *, db=None) -> bool:
        from app.services import watch_images
        if not self.wanted(data) or not watch_images.background_enabled():
            return False
        self.pool.submit(self.find_first, watch_id, dict(data), db)
        return True

    def find_first(self, watch_id: str, data: dict, db=None, *, words=None, search=None,
                   fetch=None) -> str:
        """The picture at the start: of the subject first, else of the chat's
        pages. ``words``, ``search`` and ``fetch`` stand in for the model, Brave
        and the network in tests."""
        from app.services import watch_images
        db = _db(db)
        task, goal = data.get("task") or "", data.get("goal") or ""
        try:
            found = self.subject(task, goal, words=words, search=search, fetch=fetch)
        except Exception as exc:
            logging.info("Agent watch subject picture failed category=%s", safe_exception(exc))
            found = None
        if not found:
            sources = self.chat_sources(db, data)
            if sources:
                try:
                    found = watch_images.find_image(sources, task, goal, fetch=fetch)
                except Exception as exc:
                    logging.info("Agent watch picture search failed category=%s", safe_exception(exc))
        return self.store(watch_id, found, db=db)

    def subject(self, task: str, goal: str, *, words=None, search=None, fetch=None) -> dict | None:
        """A photo of what the Watch is about: the words a model names for it,
        Brave's pictures for those, the first that makes a thumbnail (Brave's
        copy first: it loads where the original page refuses strangers)."""
        from urllib.parse import urlsplit
        from app.services import picture_search, watch_images
        if search is None:
            if not picture_search.enabled():
                return None
            search = picture_search.search
        if words is None:
            from app.services import watch_scheduler
            words = watch_scheduler.picture_words
        query = _line(words(task, goal), self.WORDS_CHARS)
        if not query:
            return None
        results = search(query, self.SUBJECT_RESULTS) or []
        fetch = fetch or watch_images._http_fetch

        async def first():
            for result in results[:self.SUBJECT_RESULTS]:
                url = result.get("thumbnail") or result.get("picture")
                if not url:
                    continue
                try:
                    _url, content, _kind, truncated = await asyncio.wait_for(
                        fetch(url, "image"), watch_images.FETCH_SECONDS + 1)
                except Exception as exc:
                    logging.info("Agent watch picture fetch skipped category=%s", safe_exception(exc))
                    continue
                if truncated:
                    continue
                thumbnail = await asyncio.to_thread(watch_images.make_thumbnail, content)
                if thumbnail:
                    stored, (width, height) = thumbnail
                    page = str(result.get("page") or "")
                    return {"content": stored, "content_type": "image/webp", "kind": "item",
                            "width": int(width), "height": int(height), "source_url": page,
                            "source_host": (urlsplit(page).hostname or "").lower().removeprefix("www.")}
            return None

        return asyncio.run(first())

    @staticmethod
    def chat_sources(db, data: dict) -> list:
        """The pages of the turn the Watch was prepared on, else of the chat's
        newest turn (the Watch pill sits under it); a page-made chat has none."""
        from app.services.agent_runs import AgentRunStore
        from firebase_admin import firestore
        store = AgentRunStore(db)
        uid, chat_id, turn_id = data.get("uid") or "", data.get("chat_id") or "", data.get("turn_id") or ""
        if not (uid and chat_id):
            return []
        try:
            if turn_id:
                snapshot = store._turn_ref(uid, chat_id, turn_id).get()
                turn = (snapshot.to_dict() or {}) if snapshot.exists else {}
            else:
                newest = list(store._chat_ref(uid, chat_id).collection("turns")
                              .order_by("position", direction=firestore.Query.DESCENDING).limit(1).stream())
                turn = (newest[0].to_dict() or {}) if newest else {}
        except Exception as exc:
            logging.info("Agent watch picture sources unread category=%s", safe_exception(exc))
            return []
        return [source for source in turn.get("sources") or [] if isinstance(source, dict) and source.get("url")]

    def find(self, watch_id: str, task: str, goal: str, sources, db=None) -> str:
        from app.services import watch_images
        db = _db(db)
        try:
            found = watch_images.find_image(sources, task, goal)
        except Exception as exc:
            logging.info("Agent watch picture search failed category=%s", safe_exception(exc))
            found = None
        return self.store(watch_id, found, db=db)

    def store(self, watch_id: str, found: dict | None, *, db, now: datetime | None = None) -> str:
        """The picture and the Watch's ``image`` in one transaction: a Watch
        deleted meanwhile gets none, a found picture is never replaced."""
        import hashlib
        from app.services import watch_images
        now = now or utcnow()
        ref = _ref(db, watch_id)
        image_ref = db.collection(watch_images.WATCH_IMAGES_COLLECTION).document(watch_id)

        def operation(tx):
            snapshot = ref.get(transaction=tx)
            data = (snapshot.to_dict() or {}) if snapshot.exists else {}
            if not data.get("uid") or not self.wanted(data):
                return "kept"
            previous = data.get("image") if isinstance(data.get("image"), dict) else {}
            tries = int(previous.get("tries") or 0) + 1
            if not found:
                tx.update(ref, {"image": {"status": "none", "tries": tries, "last_attempt_at": now}})
                return "none"
            token = hashlib.sha256(found["content"]).hexdigest()[:20]
            tx.set(image_ref, {"owner_uid": data["uid"], "token": token, "content": found["content"],
                               "content_type": found["content_type"], "width": found["width"],
                               "height": found["height"], "created_at": now})
            tx.update(ref, {"image": {
                "status": "ready", "kind": found.get("kind") if found.get("kind") in {"item", "article", "logo"} else "item",
                "token": token, "width": found["width"], "height": found["height"],
                "source_url": str(found.get("source_url") or "")[:2000],
                "source_host": str(found.get("source_host") or "")[:120], "tries": tries, "picked_at": now}})
            return "ready"

        try:
            outcome = watch_service._run_transaction(db, operation)
        except Exception as exc:
            logging.info("Agent watch picture not saved category=%s", safe_exception(exc))
            return "failed"
        if outcome == "ready":
            watch_images.forget(watch_id)
        return outcome


PICTURES = Pictures()
