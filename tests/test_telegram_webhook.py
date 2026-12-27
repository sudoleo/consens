"""The Telegram webhook checks its secret before it reads the update:
FastAPI parsed anyone's JSON body first, and a header with a
non-ASCII character made the secret check raise (500 and an alert)."""

import os
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import watch as watch_router
from app.core.rate_limit import limiter
from app.services import telegram_watch

SECRET = "test-webhook-secret"


@pytest.fixture
def client():
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(watch_router.router)
    with patch.dict(os.environ, {"TELEGRAM_WEBHOOK_SECRET": SECRET}):
        yield TestClient(app)


def test_a_wrong_secret_is_refused_before_the_body_is_parsed(client):
    with patch.object(watch_router.telegram_watch, "handle_update") as handle:
        # Not even JSON: before, FastAPI answered 422 from its body parsing.
        response = client.post("/api/telegram/webhook", content=b"{not json",
                               headers={"Content-Type": "application/json",
                                        "X-Telegram-Bot-Api-Secret-Token": "wrong"})
    assert response.status_code == 403
    handle.assert_not_called()


def test_a_valid_update_is_handled_and_a_broken_one_acknowledged(client):
    headers = {"X-Telegram-Bot-Api-Secret-Token": SECRET}
    with patch.object(watch_router.telegram_watch, "handle_update") as handle:
        assert client.post("/api/telegram/webhook", json={"update_id": 7}, headers=headers).status_code == 200
        handle.assert_called_once_with({"update_id": 7})
        for body in (b"{not json", b"[1, 2]"):
            response = client.post("/api/telegram/webhook", content=body,
                                   headers={**headers, "Content-Type": "application/json"})
            assert response.status_code == 200 and response.json() == {"ok": True}
        assert handle.call_count == 1


@pytest.mark.parametrize("candidate", ["tést-webhook-secret", "ÿ", "", None])
def test_a_non_ascii_secret_header_is_refused_not_raised(candidate):
    with patch.dict(os.environ, {"TELEGRAM_WEBHOOK_SECRET": SECRET}):
        assert telegram_watch.verify_webhook_secret(candidate) is False
        assert telegram_watch.verify_webhook_secret(SECRET) is True


def test_a_non_ascii_header_reaches_the_route_as_a_403(client):
    response = client.post("/api/telegram/webhook", json={"update_id": 1},
                           headers=[("X-Telegram-Bot-Api-Secret-Token", "tést".encode("latin-1"))])
    assert response.status_code == 403


@pytest.fixture
def callbacks(client, monkeypatch):
    from test_watch_feature import FakeDb, share

    db = FakeDb()
    db.stores["shares"]["A" * 16] = share()
    for uid in ("123", "456"):
        db.stores["watches"][uid] = {"owner_uid": uid, "share_id": "A" * 16, "status": "active"}
        db.stores[telegram_watch.CONNECTIONS_COLLECTION][uid] = {
            "uid": uid, "chat_id": uid, "telegram_user_id": uid, "enabled": True,
        }
        db.stores[telegram_watch.CHATS_COLLECTION][telegram_watch._digest(uid)] = {"uid": uid, "chat_id": uid}
    monkeypatch.setattr(telegram_watch, "db_firestore", db)
    monkeypatch.setattr(telegram_watch, "get_user_tier", lambda uid: "pro")
    monkeypatch.setattr(telegram_watch.telegram_notifier, "call_bot_api", lambda *args: {"status": "sent"})

    def send(update, action, uid="123", sender=None):
        response = client.post("/api/telegram/webhook", json={
            "update_id": update,
            "callback_query": {"id": str(update), "from": {"id": sender or uid},
                               "message": {"chat": {"id": uid, "type": "private"}},
                               "data": f"{action}:{uid}"},
        }, headers={"X-Telegram-Bot-Api-Secret-Token": SECRET})
        assert response.json() == {"ok": True}

    return db, send


def test_replayed_telegram_updates_cannot_undo_a_later_decision(callbacks):
    db, send = callbacks
    first, second = 2**53 + 3, 2**53 + 4
    watch = db.stores["watches"]["123"]
    send(first, "wpc", sender="456")
    assert watch["status"] == "active"
    send(first, "wpc")
    assert watch["status"] == "paused"
    send(second, "wr")
    assert watch["status"] == "active"
    send(first, "wpc")
    assert (watch["status"], watch["config_generation"]) == ("active", 2)
    send(first, "wpc", uid="456")
    assert db.stores["watches"]["456"]["status"] == "paused"
    send(second + 1, "wpc")
    send(second, "wr")
    assert (watch["status"], watch["config_generation"]) == ("paused", 3)
    telegram_watch.delete_user_data("123", db=db)
    assert [r["uid"] for r in db.stores[telegram_watch.DELIVERIES_COLLECTION].values()] == ["456"]


def test_duplicate_mute_does_not_extend_the_deadline(callbacks, monkeypatch):
    from datetime import timedelta

    db, send = callbacks
    now = telegram_watch.utcnow()
    monkeypatch.setattr(telegram_watch, "utcnow", lambda: now)
    send(42, "wm")
    watch = db.stores["watches"]["123"]
    deadline = watch["telegram_muted_until"]
    now += timedelta(hours=5)
    send(42, "wm")
    assert watch["telegram_muted_until"] == deadline
    send(43, "wm")
    assert watch["telegram_muted_until"] == deadline + timedelta(hours=5)


def test_resume_cannot_overwrite_a_parallel_configuration_change(callbacks, monkeypatch):
    db, send = callbacks
    watch = db.stores["watches"]["123"]
    send(1, "wpc")

    def change(uid):
        watch.update(config_generation=2, run_time="14:30")
        return "pro"

    monkeypatch.setattr(telegram_watch, "get_user_tier", change)
    send(2, "wr")
    assert (watch["status"], watch["config_generation"], watch["run_time"]) == ("paused", 2, "14:30")
    assert len(db.stores[telegram_watch.DELIVERIES_COLLECTION]) == 1


def test_a_redundant_resume_is_spent_even_if_the_watch_is_paused_later(callbacks):
    db, send = callbacks
    send(1, "wr")
    send(2, "wpc")
    send(1, "wr")
    assert db.stores["watches"]["123"]["status"] == "paused"
