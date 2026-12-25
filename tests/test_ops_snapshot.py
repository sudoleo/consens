"""The owner's iPhone widget reads one snapshot of aggregate numbers
(ops_snapshot.py, schema 1). Its shape is the iPhone app's fixture, exactly;
it names no person; it is read at most once a minute (the accounts every 15
minutes); and "what needs you" follows one rule for the widget and the
admin's Overview."""
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.api.routers import admin as admin_router
from app.core.rate_limit import api_uid_limiter, limiter
from app.services import agent_watches, ops_snapshot
from app.services.ops_tokens import AuthenticatedToken, InvalidToken

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/ops-snapshot/snapshot.json"
NOW = datetime(2026, 12, 21, 14, 32, 5, tzinfo=timezone.utc)


def fixture():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def bucket(days, day, hour, **counts):
    days.setdefault(day, {"day": day, "turns": {"completed": 40, "failed": 2, "cancelled": 4},
                          "reviewers": {"n2": 3}}).setdefault("hours", {})[hour] = counts


def stored_inputs(expected):
    """What Firestore holds for the fixture's numbers, as the writers store
    it (agent_audit_metrics, agent_quota.write_ledger, seo_pulse), with what
    the snapshot must leave out beside it."""
    days = {}
    for row in expected["answers"]["hours"]:
        # A kind without a turn has no field: Firestore increments write none.
        bucket(days, row["start"][:10], row["start"][11:13],
               **{kind: row[kind] for kind in ("chats", "watches", "failed", "limited") if row[kind]})
    # The 24 hours before the window (19 Dec 15:00 to 20 Dec 14:00), spread
    # over both of its ends and across midnight.
    previous = expected["answers"]["previous_24h"]
    bucket(days, "2026-12-19", "15", chats=previous["chats"] - 13)
    bucket(days, "2026-12-20", "14", chats=13)
    bucket(days, "2026-12-19", "23", watches=previous["watches"] - 1)
    bucket(days, "2026-12-20", "00", watches=1, failed=previous["failed"], limited=previous["limited"])
    # Before those only answers.days counts, by the midnights in Berlin
    # (23:00 UTC); the hour before the first of them stays out.
    bucket(days, "2026-12-19", "14", chats=6)
    bucket(days, "2026-12-14", "22", chats=900)
    bucket(days, "2026-12-14", "23", chats=1)
    bucket(days, "2026-12-15", "10", chats=21, watches=30)
    bucket(days, "2026-12-16", "10", chats=27, watches=29, failed=1)
    bucket(days, "2026-12-17", "10", chats=35, watches=33)
    bucket(days, "2026-12-18", "10", chats=30, watches=31, limited=3)
    spend = {
        "2026-12-20": {"day": "2026-12-20", "hours": {"14": 999_999, "15": 1_000_000, "23": 210_000}},
        # A measurement below its estimate counts negative, in the hour it came.
        "2026-12-21": {"day": "2026-12-21", "hours": {"03": 3_100_000, "09": -100_000, "15": 777}},
    }
    seo = {
        "last_run_at": "2026-12-14T08:00:03.120000+00:00",
        "report": {"generated_at": "2026-12-14T08:00:03.120000+00:00",
                   "window": {"start": "2026-12-06", "end": "2026-12-12"},
                   "week": {"impressions": 1840, "clicks": 96, "position": 14.2},
                   "prev_week": {"impressions": 1510, "clicks": 81, "position": 15.0},
                   "movers": {"up": [{"page": "/s/what-a-person-asked-abc", "query": "a private question"}]},
                   "noindexed": []},
    }
    return days, spend, seo


def test_the_assembly_gives_the_iphone_apps_fixture_exactly():
    expected = fixture()
    days, spend, seo = stored_inputs(expected)
    people = dict(expected["people"])
    attention = {"answers_failed": 2, "watches_failing": 2, "reported_pages": 1, "watches_overdue": 0, "a_kind_from_later": 3}
    snapshot = ops_snapshot.assemble(now=NOW, running=2, days=days, people=people, watches_active=23,
                                     spend_days=spend, seo_status=seo, attention=attention)
    # Field for field and in the fixture's order.
    assert json.dumps(snapshot) == json.dumps(expected)


@pytest.mark.parametrize(("now", "span"), [
    (NOW, 8),
    (datetime(2026, 12, 21, 0, 5, tzinfo=timezone.utc), 8),
    # In Berlin it is the 22nd already.
    (datetime(2026, 12, 21, 23, 59, 59, tzinfo=timezone.utc), 7),
])
def test_the_comparison_is_the_24_hours_right_before_the_window(now, span):
    days = {}
    for day in ("2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"):
        for hour in range(24):
            bucket(days, day, f"{hour:02d}", chats=1)
    hour = now.replace(minute=0, second=0, microsecond=0)

    def mark(moment, **counts):
        days[moment.date().isoformat()]["hours"][f"{moment.hour:02d}"].update(counts)
    first, last = hour - timedelta(hours=47), hour - timedelta(hours=24)
    mark(first - timedelta(hours=1), failed=100)  # one hour too early
    mark(first, failed=1)
    mark(last, watches=1)
    mark(last + timedelta(hours=1), watches=100)  # the window's first hour
    answers = ops_snapshot.assemble(now=now, running=0, days=days, people={}, watches_active=0,
                                    spend_days={}, seo_status={}, attention={})["answers"]
    assert list(answers) == ["running", "hours", "previous_24h", "days"]
    assert answers["previous_24h"] == {"chats": 24, "watches": 1, "failed": 1, "limited": 0}
    assert answers["hours"][0]["start"] == (last + timedelta(hours=1)).strftime("%Y-%m-%dT%H:00:00Z")
    assert answers["hours"][0]["watches"] == 100 and answers["hours"][-1]["start"][:13] == now.isoformat()[:13]
    # Only the days the last seven touch are read.
    assert ops_snapshot.day_span(now) == span


@pytest.mark.parametrize(("now", "changed", "hours"), [
    (datetime(2027, 3, 30, 12, tzinfo=timezone.utc), "2027-03-28", 23),
    (datetime(2026, 10, 27, 12, tzinfo=timezone.utc), "2026-10-25", 25),
])
def test_the_week_counts_every_hour_once_when_the_clocks_change(now, changed, hours):
    days = {}
    for offset in range(24 * 10):
        moment = now - timedelta(hours=offset)
        bucket(days, moment.date().isoformat(), f"{moment.hour:02d}", chats=1)
    week = ops_snapshot.week(days, now)
    today = now.astimezone(ops_snapshot.OWNER_ZONE)
    assert [row["day"] for row in week] == [(today.date() - timedelta(days=back)).isoformat() for back in range(6, -1, -1)]
    counted = {row["day"]: row["chats"] for row in week}
    assert counted.pop(changed) == hours and counted.pop(week[-1]["day"]) == today.hour + 1
    assert set(counted.values()) == {24}


def test_hours_from_before_the_buckets_count_zero():
    # A day document from before the hour buckets: its turns are no hours.
    days = {day: {"day": day, "turns": {"completed": 40}} for day in ("2026-12-19", "2026-12-20")}
    bucket(days, "2026-12-21", "14", chats=3)
    days["2026-12-21"]["hours"]["13"] = "not a bucket"
    answers = ops_snapshot.assemble(now=NOW, running=0, days=days, people={}, watches_active=0,
                                    spend_days={}, seo_status={}, attention={})["answers"]
    assert answers["previous_24h"] == {"chats": 0, "watches": 0, "failed": 0, "limited": 0}
    assert [row["chats"] for row in answers["hours"]] == [0] * 23 + [3]


def test_without_a_readable_spend_or_a_usable_seo_report_both_are_null():
    days, _spend, seo = stored_inputs(fixture())
    snapshot = ops_snapshot.assemble(now=NOW, running=0, days={}, people={}, watches_active=0,
                                     spend_days=None, seo_status={**seo, "report": {"error": "Search Console said no"}},
                                     attention={})
    assert snapshot["spend"] is None and snapshot["seo"] is None
    assert snapshot["attention"] == []
    # No counter yet is no spending, not an unknown one.
    assert ops_snapshot.assemble(now=NOW, running=0, days={}, people={}, watches_active=0, spend_days={},
                                 seo_status={}, attention={})["spend"] == {"unit": "micro_eur", "last_24h": 0}


def test_the_spend_window_is_the_current_hour_and_the_23_before():
    hours = {f"{hour:02d}": 1 for hour in range(24)}
    days = {"2026-12-20": {"hours": dict(hours)}, "2026-12-21": {"hours": dict(hours)}}
    # 14:00 today back to 15:00 yesterday: 15 + 9 buckets.
    assert ops_snapshot.spend_last_24h(days, NOW) == 24
    # A value that is no whole number is no booking.
    days["2026-12-21"]["hours"].update({"13": "x", "12": True, "11": 2.5})
    assert ops_snapshot.spend_last_24h(days, NOW) == 21


@pytest.mark.parametrize(("built", "usable"), [
    (NOW - ops_snapshot.SEO_STALE_AFTER, True),
    (NOW - ops_snapshot.SEO_STALE_AFTER - timedelta(seconds=1), False),
    (None, False),
])
def test_a_seo_report_counts_until_it_is_ten_days_old(built, usable):
    report = {"week": {"impressions": 10, "clicks": 1, "position": None},
              "prev_week": {"impressions": 0, "clicks": 0, "position": 0}}
    status = {"report": report, "last_run_at": built.isoformat() if built else None}
    summary = ops_snapshot.seo_summary(status, now=NOW)
    if not usable:
        assert summary is None
        return
    # A week without impressions has no position.
    assert summary == {"week": {"impressions": 10, "clicks": 1, "position": None},
                       "previous_week": {"impressions": 0, "clicks": 0, "position": None}}
    assert ops_snapshot.seo_summary({"last_run_at": built.isoformat()}, now=NOW) is None


def test_attention_lists_kinds_above_zero_in_the_widgets_order():
    counts = {"seo_pulse_failed": 1, "reported_pages": 4, "tasks_unhealthy": 2, "watches_overdue": 0,
              "topics_failing": True, "unknown": 9}
    assert ops_snapshot.attention_list(counts) == [
        {"kind": "tasks_unhealthy", "count": 2}, {"kind": "reported_pages", "count": 4},
        {"kind": "seo_pulse_failed", "count": 1}]


def test_the_admin_page_words_every_kind_the_server_counts_in_its_order():
    """The Overview's "Needs you" draws the server's list (static/js/admin.js):
    a kind added here needs its sentence there."""
    source = (ROOT / "static/js/admin.js").read_text(encoding="utf-8")
    block = source[source.index("const ATTENTION_KINDS = {"):]
    block = block[:block.index("};")]
    assert re.findall(r"^\s+(\w+): \[", block, re.M) == list(ops_snapshot.ATTENTION_KINDS)


def test_an_answer_that_broke_needs_a_look_the_daily_limit_and_a_watchs_run_do_not():
    days = {}
    bucket(days, "2026-12-20", "14", failed=9)  # before the window
    bucket(days, "2026-12-20", "15", failed=1, limited=4)
    # A Watch's failed run is watches_failing's to report.
    bucket(days, "2026-12-21", "09", failed=3, watch_failed=2)
    bucket(days, "2026-12-21", "14", limited=3)
    assert ops_snapshot.answers_failed(days, NOW) == 2
    assert ops_snapshot.answers_failed({}, NOW) == 0
    # Only what the contract names leaves the server.
    answers = ops_snapshot.assemble(now=NOW, running=0, days=days, people={}, watches_active=0,
                                    spend_days={}, seo_status={}, attention={})["answers"]
    assert answers["hours"][0] == {"start": "2026-12-20T15:00:00Z", "chats": 0, "watches": 0, "failed": 1, "limited": 4}


def test_the_overview_reads_the_failed_answers_itself(world):
    assert ops_snapshot.read_attention(world.db, NOW)["answers_failed"] == 1
    assert sorted(item for item in world.db.read_ids if item.startswith("agent-audit-")) == [
        "agent-audit-2026-12-20", "agent-audit-2026-12-21"]


def test_unhealthy_tasks_are_the_failed_restarting_and_degraded_ones():
    health = {name: {"state": name} for name in
              ("running", "failed", "restarting", "degraded", "disabled", "stopped", "completed")}
    assert ops_snapshot.tasks_unhealthy({**health, "odd": "failed"}) == 3


def test_a_reported_page_waits_until_it_is_reviewed_or_blocked():
    waiting = {"needs_review": True, "reports_count": 2, "status": "live"}
    assert ops_snapshot.waits_for_review(waiting)
    assert not ops_snapshot.waits_for_review({**waiting, "status": "blocked"})
    assert not ops_snapshot.waits_for_review({**waiting, "needs_review": False})
    # Flagged by a request to index it, not by a report.
    assert not ops_snapshot.waits_for_review({**waiting, "reports_count": 0})


def at(minutes):
    return NOW + timedelta(minutes=minutes)


def test_a_watch_fails_with_its_last_look_and_is_overdue_an_hour_past_late():
    running = {"status": "active", "next_run_at": NOW - agent_watches.OVERDUE_AFTER}
    assert not agent_watches.overdue(running, now=NOW)
    assert agent_watches.overdue(running, now=NOW + timedelta(seconds=1))
    # Looking right now, paused or ended, or without a time: not overdue.
    looking = {**running, "running": {"started_at": NOW - timedelta(minutes=5)}}
    assert not agent_watches.overdue(looking, now=NOW + timedelta(seconds=1))
    assert not agent_watches.overdue({**running, "status": "paused"}, now=NOW + timedelta(hours=9))
    assert not agent_watches.overdue({"status": "active"}, now=NOW)
    # A look that stalled past RUN_STALE_AFTER no longer counts as looking.
    stalled = {**running, "running": {"started_at": NOW - agent_watches.RUN_STALE_AFTER}}
    assert agent_watches.overdue(stalled, now=NOW + timedelta(seconds=1))

    def looks(*outcomes):
        return {"status": "active", "looks": [{"at": at(index), "outcome": outcome}
                                              for index, outcome in enumerate(outcomes)]}
    for outcome in agent_watches.FAILED_LOOKS:
        assert agent_watches.failing(looks("ok", outcome))
    assert not agent_watches.failing(looks("failed", "ok"))
    assert not agent_watches.failing({**looks("failed"), "status": "paused"})
    assert not agent_watches.failing({"status": "active"})


class Account(SimpleNamespace):
    pass


def user(uid, *, created=None, refreshed=None, signed_in=None, disabled=False, providers=("password",)):
    ms = lambda moment: int(moment.timestamp() * 1000) if moment else None  # noqa: E731
    return Account(uid=uid, email=f"{uid}@example.test", display_name=f"Person {uid}", disabled=disabled,
                   provider_data=[SimpleNamespace(provider_id=item) for item in providers],
                   user_metadata=SimpleNamespace(creation_timestamp=ms(created), last_refresh_timestamp=ms(refreshed),
                                                 last_sign_in_timestamp=ms(signed_in)))


def test_people_are_real_accounts_counted_with_strict_windows():
    day, week = NOW - timedelta(hours=24), NOW - timedelta(days=7)
    users = [
        user("new", created=day + timedelta(seconds=1), refreshed=NOW),
        user("edge", created=day, signed_in=day),
        user("week", created=week + timedelta(seconds=1), signed_in=day + timedelta(seconds=1)),
        user("old", created=week, refreshed=week),
        user("paid", created=NOW - timedelta(days=90)),
        user("legacy-pro", created=NOW - timedelta(days=90), refreshed=day - timedelta(hours=1),
             signed_in=day + timedelta(minutes=1)),
        user("off", created=NOW, refreshed=NOW, disabled=True),
        user("admin", created=NOW, refreshed=NOW),
        user("nobody", created=NOW, refreshed=NOW, providers=()),
    ]
    facts = ops_snapshot.account_facts(users, admin_uids={"admin"}, paid_uids={"paid", "legacy-pro", "admin"})
    assert ops_snapshot.people_stats(facts, now=NOW) == {
        "total": 6, "active_24h": 3, "signups_24h": 1, "signups_7d": 3, "paid": 2}


class FakeQuery:
    def __init__(self, db, name, filters=(), cut=None):
        self.db, self.name, self.filters, self.cut = db, name, tuple(filters), cut

    def where(self, *, filter):
        assert filter.op_string in {"==", "in"}, "only equality: no composite index"
        return FakeQuery(self.db, self.name, (*self.filters, filter), self.cut)

    def limit(self, value):
        return FakeQuery(self.db, self.name, self.filters, value)

    def _matches(self, data):
        for item in self.filters:
            value = data.get(item.field_path)
            if item.op_string == "==" and value != item.value:
                return False
            if item.op_string == "in" and value not in item.value:
                return False
        return True

    def stream(self):
        found = [(doc_id, data) for (name, doc_id), data in sorted(self.db.documents.items())
                 if name == self.name and self._matches(data)][:self.cut]
        self.db.reads += len(found) or 1
        return [SimpleNamespace(id=doc_id, exists=True, to_dict=lambda data=data: dict(data)) for doc_id, data in found]

    def count(self, alias=None):
        query = self

        class Aggregation:
            def get(self, retry=None, timeout=None):
                query.db.reads += 1
                total = sum(1 for (name, _id), data in query.db.documents.items()
                            if name == query.name and query._matches(data))
                # The installed SDK decodes an integer zero as 0.0.
                return [[SimpleNamespace(value=float(total))]]
        return Aggregation()


class FakeRef:
    def __init__(self, db, name, doc_id):
        self.db, self.name, self.id = db, name, doc_id

    def get(self):
        self.db.reads += 1
        self.db.read_ids.append(self.id)
        data = self.db.documents.get((self.name, self.id))
        return SimpleNamespace(id=self.id, exists=data is not None, to_dict=lambda: dict(data or {}))


class FakeDb:
    """The top-level collections the snapshot reads, with a read count."""

    def __init__(self, documents):
        self.documents, self.reads, self.fail, self.read_ids = documents, 0, False, []

    def collection(self, name):
        if self.fail:
            raise RuntimeError("firestore down: users/secret-uid")
        db = self

        class Collection(FakeQuery):
            def document(self, doc_id):
                return FakeRef(db, name, doc_id)
        return Collection(self, name)

    def get_all(self, refs):
        return [ref.get() for ref in refs]


PERSONAL = ("secret-uid", "someone@example.test", "A private question", "My private watch", "Person ")


@pytest.fixture
def world(monkeypatch):
    ops_snapshot.clear_cache()
    clock = SimpleNamespace(now=1_000.0)
    monkeypatch.setattr(ops_snapshot, "_monotonic", lambda: clock.now)
    listings = []

    def list_users():
        listings.append(1)
        return SimpleNamespace(iterate_all=lambda: iter([
            user("secret-uid", created=NOW - timedelta(hours=1), refreshed=NOW),
            user("admin-uid", created=NOW - timedelta(days=400), refreshed=NOW)]))
    monkeypatch.setattr(ops_snapshot.auth, "list_users", list_users)
    monkeypatch.setattr(ops_snapshot, "task_health_snapshot", lambda: {
        "watch_scheduler": {"state": "failed", "last_error": "someone@example.test broke"}})
    monkeypatch.setattr(ops_snapshot.agent_background, "active", lambda: 1)
    watch = {"uid": "secret-uid", "task": "My private watch", "status": "active",
             "next_run_at": NOW - timedelta(hours=5), "looks": [{"at": NOW, "outcome": "failed"}]}
    db = FakeDb({
        ("ops_metrics", "agent-audit-2026-12-21"): {"turns": {"completed": 3}, "hours": {"14": {"chats": 3}}},
        ("ops_metrics", "agent-audit-2026-12-20"): {"hours": {"00": {"watches": 2}, "15": {"failed": 1}}},
        ("ops_metrics", "agent-audit-2026-12-19"): {"hours": {"14": {"chats": 7}, "15": {"chats": 4}}},
        ("ops_metrics", "agent-audit-2026-12-18"): {"hours": {"23": {"chats": 900}}},
        ("ops_metrics", "spend-2026-12-21"): {"hours": {"10": 1200}},
        ("agent_watches", "w1"): watch,
        ("agent_watches", "w2"): {**watch, "status": "paused"},
        ("agent_watches", "w3"): {"uid": "secret-uid", "interval": "once", "status": agent_watches.STATUS_PLANNED,
                                  "once_at": NOW + timedelta(days=1)},
        ("shares", "s1"): {"needs_review": True, "reports_count": 1, "status": "live",
                           "question": "A private question", "owner_uid": "secret-uid"},
        ("topics", "t1"): {"status": "active", "last_run_status": "failed", "title": "A private question"},
        ("users", "secret-uid"): {"tier": "plus", "email": "someone@example.test"},
        ("users", "admin-uid"): {"role": "admin", "tier": "pro"},
        ("app_config", "seo_pulse"): {"report": {"error": "Search Console said no"}, "last_run_at": NOW},
    })
    return SimpleNamespace(db=db, clock=clock, listings=listings)


def test_the_snapshot_reads_numbers_and_names_no_one(world):
    snapshot = ops_snapshot.snapshot(world.db, now=NOW)
    assert snapshot["answers"]["running"] == 1 and snapshot["answers"]["hours"][-1]["chats"] == 3
    assert snapshot["answers"]["hours"][0]["failed"] == 1
    assert snapshot["answers"]["previous_24h"] == {"chats": 4, "watches": 2, "failed": 0, "limited": 0}
    # Of the Agent's day documents only the eight that hold the week.
    assert sorted(item for item in world.db.read_ids if item.startswith("agent-audit-")) == [
        f"agent-audit-2026-12-{day}" for day in range(14, 22)]
    assert snapshot["people"] == {"total": 1, "active_24h": 1, "signups_24h": 1, "signups_7d": 1, "paid": 1}
    assert snapshot["watches"] == {"active": 2}
    assert snapshot["spend"] == {"unit": "micro_eur", "last_24h": 1200} and snapshot["seo"] is None
    assert snapshot["attention"] == [{"kind": kind, "count": 1} for kind in (
        "tasks_unhealthy", "answers_failed", "watches_failing", "watches_overdue", "reported_pages",
        "topics_failing", "seo_pulse_failed")]
    text = json.dumps(snapshot)
    for personal in PERSONAL:
        assert personal not in text

    # Every value is a count, a day or UTC time, a fixed word or empty.
    def leaves(value):
        if isinstance(value, dict):
            return [leaf for item in value.values() for leaf in leaves(item)]
        if isinstance(value, list):
            return [leaf for item in value for leaf in leaves(item)]
        return [value]
    words = set(ops_snapshot.ATTENTION_KINDS) | {"micro_eur"}
    for leaf in leaves(snapshot):
        assert (leaf is None or isinstance(leaf, (int, float)) or leaf in words
                or (isinstance(leaf, str) and re.fullmatch(r"20\d\d-\d\d-\d\d(T\d\d:\d\d:\d\dZ)?", leaf))), leaf


def test_a_minute_of_refreshes_reads_once_and_the_accounts_every_15_minutes(world):
    first = ops_snapshot.snapshot(world.db, now=NOW)
    reads = world.db.reads
    # Eight Agent day documents, two of spending, the SEO pulse, a count and
    # the two active Watches, the one flagged page, a count of Topics, and the
    # admin and the two paid accounts beside the Auth listing: no collection
    # is scanned.
    assert reads == 19
    first["people"]["total"] = 99
    assert ops_snapshot.snapshot(world.db, now=NOW)["people"]["total"] == 1
    assert world.db.reads == reads and world.listings == [1]

    world.clock.now += ops_snapshot.SNAPSHOT_SECONDS
    ops_snapshot.snapshot(world.db, now=NOW)
    assert world.db.reads > reads and world.listings == [1]

    world.clock.now += ops_snapshot.PEOPLE_SECONDS
    ops_snapshot.snapshot(world.db, now=NOW)
    assert world.listings == [1, 1]


def test_a_failed_refresh_is_not_cached(world):
    world.db.fail = True
    with pytest.raises(RuntimeError):
        ops_snapshot.snapshot(world.db, now=NOW)
    world.db.fail = False
    assert ops_snapshot.snapshot(world.db, now=NOW)["watches"] == {"active": 2}


def test_an_unreadable_spend_leaves_the_rest_of_the_snapshot(world, monkeypatch):
    monkeypatch.setattr(world.db, "get_all", lambda refs: (_ for _ in ()).throw(RuntimeError("down"))
                        if any(ref.id.startswith("spend-") for ref in refs) else [ref.get() for ref in refs])
    snapshot = ops_snapshot.snapshot(world.db, now=NOW)
    assert snapshot["spend"] is None and snapshot["answers"]["hours"][-1]["chats"] == 3


# --- the route ----------------------------------------------------------------

TOKEN = "cns_ops_" + "A" * 43


@pytest.fixture
def client():
    import main  # the app's own error shape (main.error_body) and headers
    limiter.enabled = False
    api_uid_limiter.reset()
    try:
        yield TestClient(main.app)
    finally:
        limiter.enabled = True
        api_uid_limiter.reset()


def authenticates(uid="admin-uid"):
    return patch.object(admin_router.ops_tokens, "authenticate",
                        return_value=AuthenticatedToken(token_id="f" * 64, uid=uid))


def test_the_snapshot_needs_a_widget_token_not_a_login(client):
    with patch.object(ops_snapshot, "snapshot") as read:
        for headers in ({}, {"Authorization": "Basic abc"}, {"Authorization": "Bearer "}):
            response = client.get("/api/admin/ops-snapshot", headers=headers)
            assert response.status_code == 401
            assert response.headers["WWW-Authenticate"] == 'Bearer realm="consens.io"'
            assert response.json()["code"] == "token_required"
        with patch.object(admin_router.ops_tokens, "authenticate", side_effect=InvalidToken("Invalid token")):
            response = client.get("/api/admin/ops-snapshot", headers={"Authorization": "Bearer " + TOKEN})
        assert response.status_code == 401 and response.json()["code"] == "invalid_token"
        assert response.headers["WWW-Authenticate"] == 'Bearer realm="consens.io", error="invalid_token"'
    read.assert_not_called()


def test_a_token_whose_owner_is_no_longer_admin_is_refused(client):
    with authenticates(), patch.object(admin_router, "is_user_admin", return_value=False) as asked, \
         patch.object(ops_snapshot, "snapshot") as read:
        response = client.get("/api/admin/ops-snapshot", headers={"Authorization": "Bearer " + TOKEN})
    assert response.status_code == 403 and response.json()["code"] == "not_admin"
    asked.assert_called_once_with("admin-uid")
    read.assert_not_called()


def test_the_admin_gets_the_snapshot_and_failures_say_nothing_inside(client):
    expected = fixture()
    headers = {"Authorization": "Bearer " + TOKEN}
    with authenticates(), patch.object(admin_router, "is_user_admin", return_value=True), \
         patch.object(ops_snapshot, "snapshot", return_value=expected):
        response = client.get("/api/admin/ops-snapshot", headers=headers)
    assert response.status_code == 200 and response.json() == expected
    with authenticates(), patch.object(admin_router, "is_user_admin", return_value=True), \
         patch.object(ops_snapshot, "snapshot", side_effect=RuntimeError("users/secret-uid unreadable")):
        response = client.get("/api/admin/ops-snapshot", headers=headers)
    assert response.status_code == 503 and response.json()["code"] == "unavailable"
    assert "secret-uid" not in response.text and "unreadable" not in response.text
    with patch.object(admin_router.ops_tokens, "authenticate", side_effect=RuntimeError("store down at secret-uid")):
        response = client.get("/api/admin/ops-snapshot", headers=headers)
    assert response.status_code == 503 and "secret-uid" not in response.text
    with authenticates(), patch.object(admin_router, "is_user_admin",
                                       side_effect=admin_router.TierStatusUnavailable("down")):
        assert client.get("/api/admin/ops-snapshot", headers=headers).status_code == 503


def test_a_token_asking_too_often_is_slowed_down(client, monkeypatch):
    monkeypatch.setattr(admin_router, "OPS_SNAPSHOT_PER_TOKEN_PER_MINUTE", 2)
    headers = {"Authorization": "Bearer " + TOKEN}
    with authenticates(), patch.object(admin_router, "is_user_admin", return_value=True), \
         patch.object(ops_snapshot, "snapshot", return_value=fixture()):
        assert [client.get("/api/admin/ops-snapshot", headers=headers).status_code for _ in range(2)] == [200, 200]
        response = client.get("/api/admin/ops-snapshot", headers=headers)
    assert response.status_code == 429
    body = response.json()
    assert body["code"] == "rate_limited" and body["retry_after"] > 0 and "Retry-After" in response.headers
