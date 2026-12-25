"""What is going on at consens.io, in numbers, for the owner's iPhone widget.

``GET /api/admin/ops-snapshot`` (routers/admin.py, an ops token from
ops_tokens.py) answers with ``snapshot()``: Agent answers per hour over the
last 24 hours, their sum over the 24 hours before (``previous_24h``, the
same definition, so the two compare) and per day over the last seven
(``days``), accounts, running Watches, model
costs, search and what needs the owner (``attention``). The contract is ``schema`` 1, fixed by the fixture
the iPhone app's tests read
(ios/ConsensKit/Tests/ConsensKitTests/Fixtures/ops-snapshot/snapshot.json);
``assemble`` builds it from inputs read elsewhere and is pure, so a test
holds it to that fixture.

Compatibility: the app ignores attention kinds it does not know, so a kind
can be added without a new schema; removing or renaming a kind or a field
needs ``schema`` 2.

Aggregate numbers only, by design: a leaked token must not leak anything
about a person (no address, UID, text or title).

``spend`` is what the ledgers of all accounts booked in the last 24 hours
(agent_quota.write_ledger), ``null`` only when it cannot be read. ``seo``
is the last weekly SEO pulse, ``null`` without a usable one (seo_summary).

Reads, all without a composite or collection-group index (those need a
manual deploy): the day documents of agent_audit_metrics that hold the last
seven days (day_span: eight, seven once the owner's day is ahead of UTC's),
two day documents of
spending, a count of the running Watches and a bounded read of
them (failing and overdue cannot be counted with an index), the shares
waiting for review, a count of failing Topics and the SEO pulse's document.
The accounts come from Firebase Auth's listing, cached for PEOPLE_SECONDS;
the whole snapshot for SNAPSHOT_SECONDS, because several widgets refresh at
once. A refresh that fails is never cached.
"""
from __future__ import annotations

import copy
import logging
import threading
import time
from dataclasses import dataclass
from datetime import datetime, time as clock_time, timedelta, timezone
from zoneinfo import ZoneInfo

from firebase_admin import auth
from google.cloud.firestore_v1.base_query import FieldFilter

from app.core.background_tasks import UNHEALTHY_STATES, task_health_snapshot
from app.core.observability import safe_exception
from app.core.security import db_firestore
from app.services import account_tier, agent_audit_metrics, agent_quota, agent_watches, seo_pulse, topics
from app.services.agent_background import agent_background
from app.services.share_snapshots import SHARES_COLLECTION

SCHEMA = 1
HOURS = 24
WEEK_DAYS = 7
# Whose midnight parts the days: the owner's, the only reader of the widget.
OWNER_ZONE = ZoneInfo("Europe/Berlin")
HOUR_KINDS = ("chats", "watches", "failed", "limited")
PEOPLE_FIELDS = ("total", "active_24h", "signups_24h", "signups_7d", "paid")
# The order the widget lists them in: what is broken before what waits.
ATTENTION_KINDS = ("tasks_unhealthy", "answers_failed", "watches_failing", "watches_overdue", "reported_pages",
                   "topics_failing", "seo_pulse_failed")
SNAPSHOT_SECONDS = 60
PEOPLE_SECONDS = 15 * 60
# Shares flagged for review that one refresh reads: the moderation queue.
REVIEW_READ_LIMIT = 500
# The SEO pulse runs every Monday; a report older than this means a run was
# missed, and last month's search is no news for the widget.
SEO_STALE_AFTER = timedelta(days=10)
SEO_FIELDS = ("impressions", "clicks")

_lock = threading.Lock()
_snapshot_cache: tuple | None = None
_accounts_cache: tuple | None = None
_monotonic = time.monotonic


@dataclass(frozen=True)
class Account:
    created: datetime | None
    last_active: datetime | None
    paid: bool


def _count(value) -> int:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else 0


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# --- pure --------------------------------------------------------------------

def assemble(*, now: datetime, running: int, days: dict, people: dict, watches_active: int,
             spend_days: dict | None, seo_status: dict, attention: dict) -> dict:
    """The snapshot (schema 1) from what was read. ``days``: the day
    documents of agent_audit_metrics by "YYYY-MM-DD" (day_span of them);
    ``people``: people_stats; ``spend_days``: the spending documents of
    today and yesterday by day (agent_quota.spend_ref), None when
    unreadable; ``seo_status``: SeoPulseService.status(); ``attention``: a
    count per kind.

    ``answers.hours`` is the current UTC hour and the 23 before it;
    ``answers.previous_24h`` sums the 24 hours before those, bucket for
    bucket, so "more or fewer than the day before" compares like with like.
    ``answers.days`` is the owner's today, still under way, and the six
    calendar days before it (week).

    An hour without a bucket counts zero. So does every hour from before
    the buckets were counted: a comparison reaching back there compares
    against too little."""
    now = now.astimezone(timezone.utc)
    hour = now.replace(minute=0, second=0, microsecond=0)
    hours = [{"start": _iso(start), **_hour_bucket(days, start)} for start in _hour_starts(hour)]
    before = [_hour_bucket(days, start) for start in _hour_starts(hour, back=HOURS)]
    previous = {kind: sum(bucket[kind] for bucket in before) for kind in HOUR_KINDS}
    return {
        "schema": SCHEMA,
        "generated_at": _iso(now),
        "answers": {"running": _count(running), "hours": hours, "previous_24h": previous,
                    "days": week(days, now)},
        "people": {key: _count(people.get(key)) for key in PEOPLE_FIELDS},
        "watches": {"active": _count(watches_active)},
        "spend": None if spend_days is None else {"unit": "micro_eur", "last_24h": spend_last_24h(spend_days, now)},
        "seo": seo_summary(seo_status, now=now),
        "attention": attention_list(attention),
    }


def _hour_starts(hour: datetime, *, back: int = 0) -> list[datetime]:
    """The starts of HOURS hours, oldest first, the newest ``back`` hours
    before ``hour``."""
    return [hour - timedelta(hours=back + offset) for offset in range(HOURS - 1, -1, -1)]


def _stored_hour(days: dict, start: datetime) -> dict:
    bucket = ((days.get(start.date().isoformat()) or {}).get("hours") or {}).get(f"{start.hour:02d}")
    return bucket if isinstance(bucket, dict) else {}


def _hour_bucket(days: dict, start: datetime) -> dict:
    bucket = _stored_hour(days, start)
    return {kind: _count(bucket.get(kind)) for kind in HOUR_KINDS}


def _day_starts(now: datetime) -> list[datetime]:
    """The owner's last WEEK_DAYS midnights and the next one, oldest first."""
    today = now.astimezone(OWNER_ZONE).date()
    return [datetime.combine(today + timedelta(days=offset), clock_time(), OWNER_ZONE).astimezone(timezone.utc)
            for offset in range(1 - WEEK_DAYS, 2)]


def week(days: dict, now: datetime) -> list[dict]:
    """``[{day, chats, watches, failed, limited}]``, oldest first. A day has
    the hours between two midnights: 23 or 25 when the clocks change."""
    starts = _day_starts(now)
    rows = []
    for start, end in zip(starts, starts[1:]):
        hours = int((end - start).total_seconds() // 3600)
        buckets = [_hour_bucket(days, start + timedelta(hours=offset)) for offset in range(hours)]
        rows.append({"day": start.astimezone(OWNER_ZONE).date().isoformat(),
                     **{kind: sum(bucket[kind] for bucket in buckets) for kind in HOUR_KINDS}})
    return rows


def day_span(now: datetime, *, since: datetime | None = None) -> int:
    """How many UTC days, up to today, hold everything from ``since`` on, by
    default all of ``answers``, whose oldest hour is the first of ``days``."""
    since = since or _day_starts(now)[0]
    return (now.astimezone(timezone.utc).date() - since.date()).days + 1


def answers_failed(days: dict, now: datetime) -> int:
    """Turns of people that broke in ``answers.hours``. A Watch's failed run
    is left to ``watches_failing``, which forgets it with the next good look:
    counted here too, one fault would be two things to check."""
    hour = now.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    buckets = [_stored_hour(days, start) for start in _hour_starts(hour)]
    return sum(max(0, _count(bucket.get("failed")) - _count(bucket.get("watch_failed"))) for bucket in buckets)


def spend_last_24h(spend_days: dict, now: datetime) -> int:
    """Micro-euros booked in the 24 hours up to ``now``: the current hour and
    the 23 before it, as ``answers.hours``. A measurement that replaced a
    higher estimate in the window counts negative, as it did in the ledger."""
    hour = now.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    total = 0
    for start in _hour_starts(hour):
        value = ((spend_days.get(start.date().isoformat()) or {}).get("hours") or {}).get(f"{start.hour:02d}")
        if isinstance(value, int) and not isinstance(value, bool):
            total += value
    return total


def seo_summary(status: dict, *, now: datetime) -> dict | None:
    """The last weekly SEO pulse's week and the week before, or None without
    a usable report: none yet, a failed run, or built (``last_run_at``, the
    write that stored it) more than SEO_STALE_AFTER ago."""
    report = (status or {}).get("report")
    built = _parse_time((status or {}).get("last_run_at"))
    if not isinstance(report, dict) or report.get("error") or built is None or now - built > SEO_STALE_AFTER:
        return None
    weeks = report.get("week"), report.get("prev_week")
    if not all(isinstance(week, dict) for week in weeks):
        return None

    def week(data):
        position = data.get("position")
        usable = isinstance(position, (int, float)) and not isinstance(position, bool) and position > 0
        return {**{key: _count(data.get(key)) for key in SEO_FIELDS},
                "position": float(position) if usable else None}

    return {"week": week(weeks[0]), "previous_week": week(weeks[1])}


def _parse_time(value) -> datetime | None:
    if isinstance(value, datetime):
        moment = value
    elif isinstance(value, str):
        try:
            moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def attention_list(counts: dict) -> list[dict]:
    """``[{kind, count}]`` in ATTENTION_KINDS order, only what is above zero."""
    return [{"kind": kind, "count": _count(counts.get(kind))} for kind in ATTENTION_KINDS if _count(counts.get(kind))]


def people_stats(accounts, *, now: datetime) -> dict:
    """Counts over real accounts (account_facts): in all, active, signed up
    within the last 24 hours and 7 days, and on a paid plan."""
    accounts = list(accounts)
    day, week = now - timedelta(hours=24), now - timedelta(days=7)

    def since(moment, start):
        return moment is not None and moment > start

    return {
        "total": len(accounts),
        "active_24h": sum(1 for account in accounts if since(account.last_active, day)),
        "signups_24h": sum(1 for account in accounts if since(account.created, day)),
        "signups_7d": sum(1 for account in accounts if since(account.created, week)),
        "paid": sum(1 for account in accounts if account.paid),
    }


def _from_ms(value) -> datetime | None:
    if not isinstance(value, (int, float)) or isinstance(value, bool) or value <= 0:
        return None
    return datetime.fromtimestamp(value / 1000, tz=timezone.utc)


def account_facts(users, *, admin_uids, paid_uids) -> list[Account]:
    """Real accounts among Firebase Auth's users: not disabled, no admin, and
    with a way to sign in. The product signs no one in anonymously (a guest
    is simply signed out), so a user without any provider is not a person's
    account. Activity is the later of the last sign-in and the last token
    refresh, which an open app does every hour."""
    facts = []
    for user in users:
        if getattr(user, "disabled", False) or user.uid in admin_uids or not getattr(user, "provider_data", None):
            continue
        meta = getattr(user, "user_metadata", None)
        seen = [moment for moment in (_from_ms(getattr(meta, "last_refresh_timestamp", None)),
                                      _from_ms(getattr(meta, "last_sign_in_timestamp", None))) if moment]
        facts.append(Account(created=_from_ms(getattr(meta, "creation_timestamp", None)),
                             last_active=max(seen) if seen else None, paid=user.uid in paid_uids))
    return facts


def tasks_unhealthy(health: dict) -> int:
    return sum(1 for item in (health or {}).values()
               if isinstance(item, dict) and item.get("state") in UNHEALTHY_STATES)


def waits_for_review(share: dict) -> bool:
    """A reported page nobody has reviewed yet; a blocked one is dealt with."""
    reports = share.get("reports_count")
    return (share.get("needs_review") is True and isinstance(reports, int) and reports > 0
            and share.get("status") != "blocked")


# --- reads -------------------------------------------------------------------

def _aggregate_count(query) -> int:
    result = query.count(alias="n").get(retry=None, timeout=10)
    value = result[0][0].value
    # The installed SDK decodes an integer zero as double 0.0.
    if not isinstance(value, (int, float)) or isinstance(value, bool) or value < 0 or value != int(value):
        raise ValueError("Invalid aggregation count")
    return int(value)


def _active_watches(db):
    return db.collection(agent_watches.COLLECTION).where(
        filter=FieldFilter("status", "in", [agent_watches.STATUS_ACTIVE, agent_watches.STATUS_PLANNED]))


def read_attention(db, now: datetime, *, seo_status: dict | None = None, days: dict | None = None) -> dict:
    """A count per attention kind, read now (the admin's Overview asks this
    uncached, so a reviewed page leaves its list at once). ``seo_status``:
    the SEO pulse's, ``days``: agent_audit_metrics' day documents, when the
    caller read them already."""
    failing = overdue = 0
    for snapshot in _active_watches(db).limit(agent_watches.ADMIN_LIST_LIMIT).stream():
        data = agent_watches.watch_data(snapshot)
        failing += agent_watches.failing(data)
        overdue += agent_watches.overdue(data, now=now)
    flagged = db.collection(SHARES_COLLECTION).where(filter=FieldFilter("needs_review", "==", True))
    reported = sum(1 for snapshot in flagged.limit(REVIEW_READ_LIMIT).stream()
                   if waits_for_review(snapshot.to_dict() or {}))
    failing_topics = _aggregate_count(
        db.collection(topics.TOPICS_COLLECTION)
        .where(filter=FieldFilter("status", "==", "active"))
        .where(filter=FieldFilter("last_run_status", "==", "failed")))
    if seo_status is None:
        seo_status = seo_pulse.SeoPulseService(db).status()
    if days is None:
        days = _day_documents(db, now, since=now.astimezone(timezone.utc) - timedelta(hours=HOURS - 1))
    report = seo_status.get("report")
    return {
        "tasks_unhealthy": tasks_unhealthy(task_health_snapshot()),
        "answers_failed": answers_failed(days, now),
        "watches_failing": failing,
        "watches_overdue": overdue,
        "reported_pages": reported,
        "topics_failing": failing_topics,
        "seo_pulse_failed": 1 if isinstance(report, dict) and report.get("error") else 0,
    }


def _day_documents(db, now: datetime, *, since: datetime | None = None) -> dict:
    return agent_audit_metrics.day_documents(db, day_span(now, since=since), today=now.astimezone(timezone.utc).date())


def _read_accounts(db) -> list[Account]:
    admins = db.collection(account_tier.USERS_COLLECTION).where(filter=FieldFilter("role", "==", "admin"))
    admin_uids = {snapshot.id for snapshot in admins.stream()}
    paid_uids = account_tier.elevated_uids(db)
    return account_facts(auth.list_users().iterate_all(), admin_uids=admin_uids, paid_uids=paid_uids)


def _accounts(db) -> list[Account]:
    """Called under ``_lock``: Firebase Auth's listing at most every PEOPLE_SECONDS."""
    global _accounts_cache
    cached = _accounts_cache
    if cached and cached[0] is db and cached[1] > _monotonic():
        return cached[2]
    accounts = _read_accounts(db)
    _accounts_cache = (db, _monotonic() + PEOPLE_SECONDS, accounts)
    return accounts


def _read_spend(db, now: datetime) -> dict | None:
    today = now.astimezone(timezone.utc).date()
    days = [(today - timedelta(days=1)).isoformat(), today.isoformat()]
    try:
        snapshots = db.get_all([agent_quota.spend_ref(db, day) for day in days])
        return {snapshot.id.removeprefix("spend-"): snapshot.to_dict() or {}
                for snapshot in snapshots if snapshot.exists}
    except Exception as exc:
        # The rest of the snapshot stands without it (``spend`` is null).
        logging.warning("ops snapshot spend unavailable category=%s", safe_exception(exc))
        return None


def _read(db, now: datetime) -> dict:
    # One read of the SEO pulse's document for ``seo`` and its attention kind.
    seo_status = seo_pulse.SeoPulseService(db).status()
    days = _day_documents(db, now)
    return assemble(
        now=now,
        # Turns running in this process: production runs a single instance
        # (agent_background.py), so this is all of them.
        running=agent_background.active(),
        days=days,
        people=people_stats(_accounts(db), now=now),
        watches_active=_aggregate_count(_active_watches(db)),
        spend_days=_read_spend(db, now),
        seo_status=seo_status,
        attention=read_attention(db, now, seo_status=seo_status, days=days),
    )


def snapshot(db=None, *, now: datetime | None = None) -> dict:
    """The snapshot, at most SNAPSHOT_SECONDS old. One refresh at a time:
    widgets that ask together share it."""
    global _snapshot_cache
    db = db if db is not None else db_firestore
    with _lock:
        cached = _snapshot_cache
        if cached and cached[0] is db and cached[1] > _monotonic():
            return copy.deepcopy(cached[2])
        result = _read(db, now or datetime.now(timezone.utc))
        _snapshot_cache = (db, _monotonic() + SNAPSHOT_SECONDS, result)
        return copy.deepcopy(result)


def clear_cache() -> None:
    """For tests: forget both cached reads."""
    global _snapshot_cache, _accounts_cache
    with _lock:
        _snapshot_cache = _accounts_cache = None
