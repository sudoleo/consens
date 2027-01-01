"""Anonymous setup milestones through the HTTP boundary and a fake metrics store."""
from datetime import date
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import admin, connect
from app.core.rate_limit import limiter
from app.services import connect_funnel
from test_admin_overview import FakeDb


@pytest.fixture
def client():
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(admin.router)
    app.include_router(connect.router)
    with patch.object(limiter, "enabled", False):
        yield TestClient(app)


def test_fixed_fields_and_anonymous_atomic_counters(client, monkeypatch):
    db = Mock()
    monkeypatch.setattr(connect, "db_firestore", db)
    post = lambda **kw: client.post("/api/connect-funnel", **kw)
    good = {"system": "mac", "step": "line"}
    for extra in ({"step": "private"}, {"system": "hostname"}, {"uid": "me"}, {"error": "/a/b"}, {"name": "me"}):
        assert post(json={**good, **extra}).status_code == 422
    for headers in ({"DNT": "1"}, {"Sec-Fetch-Site": "cross-site"}, {"Sec-GPC": "1"}):
        post(json=good, headers=headers)
    db.collection.assert_not_called()
    for data in (good, {**good, "error": "pairing"}):
        assert post(json=data).status_code == 204
    db.collection.assert_called_with("ops_metrics")
    writes = db.collection.return_value.document.return_value.set.call_args_list
    assert len(writes) == 2 and all(call.kwargs == {"merge": True} for call in writes)
    assert writes[0].args[0]["mac"]["steps"]["line"].value == 1
    assert writes[1].args[0]["mac"]["exits"]["line"]["pairing"].value == 1


def test_totals_do_not_invent_missing_measurements_or_echo_other_fields():
    db = FakeDb({
        "connect-2026-12-29": {"mac": {"steps": {"opened": 3, "line": False, "name": 1}}},
        "connect-2026-12-31": {"mac": {"steps": {"opened": 2, "line": 1}, "exits": {"line": {"pairing": 1}}}, "other": "name"},
    })
    assert connect_funnel.recent(db, today=date(2026, 12, 31)) == {
        "mac": {"steps": {"opened": 5, "line": 1}, "exits": {"line": {"pairing": 1}}}}
    assert len(db.reads) == 14


def test_only_admins_read_the_funnel(client):
    with patch.object(admin, "extract_id_token", return_value="token"), patch.object(admin, "verify_user_token", return_value="u"), \
         patch.object(admin, "is_user_admin", return_value=False), patch.object(connect_funnel, "recent") as read:
        assert client.get("/api/admin/connect-funnel").status_code == 403
        read.assert_not_called()


def test_no_exit_after_completion_or_answer(client, monkeypatch):
    db = Mock()
    monkeypatch.setattr(connect, "db_firestore", db)
    for step in ("setup_done", "first_answer"):
        assert client.post("/api/connect-funnel", json={"system": "linux", "step": step, "error": "pairing"}).status_code == 422
    db.collection.assert_not_called()


def test_shared_write_budget(monkeypatch):
    db = Mock()
    monkeypatch.setattr(connect, "db_firestore", db)
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(connect.router)
    with patch.object(limiter, "enabled", True), TestClient(app, raise_server_exceptions=False) as http:
        results = [http.post("/api/connect-funnel", json={"system": "mac", "step": "opened"},
                             headers={"CF-Connecting-IP": f"192.0.2.{i}"}).status_code for i in range(1, 122)]
    assert results[:-1] == [204] * 120 and results[-1] == 429
    assert db.collection.return_value.document.return_value.set.call_count == 120


def test_false_is_not_a_zero_measurement():
    db = FakeDb({"connect-2026-12-31": {"mac": {"steps": {"opened": False}, "exits": {"line": {"pairing": False}}}}})
    assert connect_funnel.recent(db, today=date(2026, 12, 31)) == {}
