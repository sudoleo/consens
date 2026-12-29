"""The admin's start page: the Agent's answers per day, one read per day,
what needs the admin, and every account's Watches for the Watches page."""
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import admin as admin_router
from app.core.rate_limit import limiter
from app.services import account_tier, agent_watches, ops_snapshot
from app.services import agent_audit_metrics as metrics


class FakeDb:
    def __init__(self, documents):
        self.documents = documents
        self.reads = []

    def collection(self, name):
        assert name == "ops_metrics"
        return SimpleNamespace(document=lambda doc_id: SimpleNamespace(id=doc_id))

    def get_all(self, refs):
        refs = list(refs)
        self.reads.extend(ref.id for ref in refs)
        for ref in refs:
            data = self.documents.get(ref.id)
            yield SimpleNamespace(id=ref.id, exists=data is not None, to_dict=lambda data=data: data)


def test_the_last_two_weeks_come_oldest_first_with_empty_days():
    db = FakeDb({
        "agent-audit-2026-11-11": {"turns": {"completed": 3, "failed": 1}, "total_s": {"le45": 4}},
        "agent-audit-2026-10-29": {"turns": {"completed": 19, "cancelled": 1}},
        # A counter that is not a number is not a turn.
        "agent-audit-2026-11-01": {"turns": {"completed": 2, "odd": "x", "flag": True}},
        # What the daily allowance ended did not fail.
        "agent-audit-2026-11-05": {"turns": {"completed": 5, "failed": 4},
                                   "failures": {"turn": {"agent_tokens_exhausted": 2, "agent_token_reservation": 1,
                                                         "provider_error": 1}}},
        "agent-audit-2026-11-06": {"turns": {"failed": 3}, "failures": {"turn": {"agent_tokens_exhausted": 3}}},
    })
    days = metrics.recent_days(db, today=date(2026, 11, 11))

    assert [day["day"] for day in (days[0], days[-1])] == ["2026-10-29", "2026-11-11"]
    assert len(days) == 14 and len(db.reads) == 14
    assert days[0]["turns"] == {"completed": 19, "cancelled": 1}
    assert days[-1]["turns"] == {"completed": 3, "failed": 1}
    assert days[3]["turns"] == {"completed": 2}
    assert days[1]["turns"] == {}
    assert days[7]["turns"] == {"completed": 5, "failed": 1, "limited": 3}
    assert days[8]["turns"] == {"limited": 3}


@pytest.fixture
def client():
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(admin_router.router)
    limiter.enabled = False
    try:
        yield TestClient(app)
    finally:
        limiter.enabled = True


def test_only_an_admin_sees_the_overview(client):
    with patch.object(admin_router, "extract_id_token", return_value="token"), \
         patch.object(admin_router, "verify_user_token", return_value="uid-1"), \
         patch.object(admin_router, "is_user_admin", return_value=False), \
         patch.object(metrics, "recent_days") as recent:
        response = client.get("/api/admin/overview", headers={"Authorization": "Bearer token"})
    assert response.status_code == 403
    recent.assert_not_called()


def test_the_overview_answers_with_the_days_and_what_needs_the_admin_or_says_it_could_not(client):
    """"Needs you" is the server's list, the one the iPhone widget shows,
    read fresh (not the widget's cached snapshot)."""
    days = [{"day": "2026-11-11", "turns": {"completed": 1}}]
    counts = {"reported_pages": 2, "watches_overdue": 0, "seo_pulse_failed": 1}
    admin = (patch.object(admin_router, "extract_id_token", return_value="token"),
             patch.object(admin_router, "verify_user_token", return_value="admin-uid"),
             patch.object(admin_router, "is_user_admin", return_value=True))
    with admin[0], admin[1], admin[2], patch.object(metrics, "recent_days", return_value=days), \
         patch.object(ops_snapshot, "read_attention", return_value=counts) as read, \
         patch.object(ops_snapshot, "snapshot") as cached:
        told = client.get("/api/admin/overview").json()
        assert set(told.pop("db_reads")) == {"since", "total", "hours", "rows"}
        assert told == {"agent_days": days, "attention": [
            {"kind": "reported_pages", "count": 2}, {"kind": "seo_pulse_failed", "count": 1}]}
    read.assert_called_once()
    cached.assert_not_called()
    for days_read, attention_read in ((RuntimeError("db down"), counts), (days, RuntimeError("db down"))):
        with admin[0], admin[1], admin[2], \
             patch.object(metrics, "recent_days", side_effect=lambda *_a, **_k: answer(days_read)), \
             patch.object(ops_snapshot, "read_attention", side_effect=lambda *_a, **_k: answer(attention_read)):
            response = client.get("/api/admin/overview")
        assert response.status_code == 503
        assert "db down" not in response.text


def answer(value):
    if isinstance(value, Exception):
        raise value
    return value


class WatchesDb:
    """Firestore's agent_watches as list_all reads it: one stored status at a time,
    each query cut at its limit."""
    def __init__(self, documents):
        self.documents = documents
        self.limits = []
        self.status = None

    def collection(self, name):
        assert name == agent_watches.COLLECTION
        return self

    def where(self, *, filter):
        assert (filter.field_path, filter.op_string) == ("status", "==")
        self.status = filter.value
        return self

    def limit(self, value):
        self.limits.append(value)
        self.cut = value
        return self

    def stream(self):
        found = [(doc_id, data) for doc_id, data in self.documents.items() if data.get("status") == self.status]
        return [SimpleNamespace(id=doc_id, to_dict=lambda data=data: dict(data)) for doc_id, data in found[:self.cut]]


def at(day, hour=8):
    return datetime(2026, 11, day, hour, tzinfo=timezone.utc)


def test_every_watch_comes_running_first_by_next_run_then_paused_then_ended():
    db = WatchesDb({
        "ended": {"uid": "u1", "task": "Old", "status": "done", "ended": "goal_reached"},
        "hook": {"uid": "u2", "task": "Public release notes", "status": "listening", "interval": "event",
                 "event_type": "published", "event_profile": "web-read-v1", "event_version": "v", "event_key": "private"},
        "later": {"uid": "u2", "task": "Later", "status": "active", "interval": "daily",
                  "next_run_at": at(12)},
        "paused": {"uid": "u1", "task": "Paused", "status": "paused", "next_run_at": at(10)},
        "sooner": {"uid": "u3", "task": "Sooner", "status": "active", "interval": "hourly",
                   "next_run_at": at(11), "looks": [{"at": at(11, 7), "outcome": "failed"}]},
        "once": {"uid": "u1", "task": "Remind me", "status": agent_watches.STATUS_PLANNED, "interval": "once", "once_at": at(13)},
    })
    watches = agent_watches.list_all(db=db)

    assert [watch["id"] for watch in watches] == ["sooner", "later", "once", "hook", "paused", "ended"]
    limit = agent_watches.ADMIN_LIST_LIMIT
    assert db.limits == [limit, limit - 2, limit - 3, limit - 4, limit - 5, limit - 5]
    assert watches[0]["uid"] == "u3"
    assert watches[0]["looks"] == [{"at": at(11, 7).isoformat(), "outcome": "failed", "summary": ""}]
    assert (watches[2]["status"], watches[2]["next_run_at"]) == ("active", at(13).isoformat())
    assert watches[3]["status"] == "active" and "event_key" not in watches[3]
    assert watches[5]["ended"] == "goal_reached"
    # Each with the server's verdict (agent_watches.failing/overdue): the
    # admin page shows it, the Overview and the iPhone widget count by it.
    flagged = agent_watches.list_all(db=db, now=at(11, 11) + timedelta(seconds=1))
    assert [(watch["id"], watch["failing"], watch["overdue"]) for watch in flagged] == [
        ("sooner", True, True), ("later", False, False), ("once", False, False),
        ("hook", False, False), ("paused", False, False), ("ended", False, False)]


def test_ended_watches_past_the_limit_never_push_a_running_one_off_the_list():
    ended = {f"ended{index}": {"uid": "u1", "task": "Old", "status": "done"} for index in range(3)}
    db = WatchesDb({**ended, "running": {"uid": "u2", "task": "Now", "status": "active", "next_run_at": at(12)},
                    "paused": {"uid": "u2", "task": "Later", "status": "paused"}})
    watches = agent_watches.list_all(db=db, limit=3)
    assert [watch["id"] for watch in watches] == ["running", "paused", "ended0"]
    assert db.limits == [3, 2, 2, 2, 1, 1]
    # Full with running ones: the ended ones are not read at all.
    db = WatchesDb({**ended, **{f"run{index}": {"uid": "u2", "status": "active", "next_run_at": at(12 + index)}
                                for index in range(3)}})
    assert [watch["id"] for watch in agent_watches.list_all(db=db, limit=3)] == ["run0", "run1", "run2"]
    assert db.limits == [3]


def test_the_admin_list_names_each_owner_by_address(client):
    listed = [{"id": "w1", "uid": "u1", "status": "active"}, {"id": "w2", "uid": "u2", "status": "paused"}]
    admin = (patch.object(admin_router, "extract_id_token", return_value="token"),
             patch.object(admin_router, "verify_user_token", return_value="admin-uid"),
             patch.object(admin_router, "is_user_admin", return_value=True))
    with admin[0], admin[1], admin[2], \
         patch.object(agent_watches, "list_all", return_value=listed), \
         patch.object(account_tier, "emails_of", return_value={"u1": "one@example.test"}):
        body = client.get("/api/admin/agent-watches").json()
    assert [(watch["id"], watch["owner_email"]) for watch in body["watches"]] == [("w1", "one@example.test"), ("w2", "")]
    assert set(body) == {"watches"}
    with admin[0], admin[1], patch.object(admin_router, "is_user_admin", return_value=False):
        assert client.get("/api/admin/agent-watches").status_code == 403


def test_the_consensus_watch_list_says_whether_they_are_archived(client):
    page = {"items": [], "next_cursor": "", "has_more": False}
    admin = (patch.object(admin_router, "extract_id_token", return_value="token"),
             patch.object(admin_router, "verify_user_token", return_value="admin-uid"),
             patch.object(admin_router, "is_user_admin", return_value=True))
    with admin[0], admin[1], admin[2], \
         patch.object(admin_router.watch_service, "list_watches_for_admin_page", return_value=page), \
         patch.object(admin_router.cfg, "consensus_watches_archived", return_value=True):
        assert client.get("/api/admin/watches").json()["archived"] is True
