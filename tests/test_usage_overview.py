"""What the page Usage gets from the server: the list prices, all in one place,
and the account's use of the models of consens, never in money."""

from __future__ import annotations

import json
import re
from datetime import date, datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import users as users_router
from app.core.rate_limit import limiter
from app.services import usage_overview

UID = "usage-user"
NOW = datetime(2026, 12, 26, 10, tzinfo=timezone.utc)


class Snapshot:
    def __init__(self, id, data):
        self.id, self._data = id, data

    def to_dict(self):
        return self._data


class Ledgers:
    """`users/{uid}/chat_state`, as far as the query goes: by document id, between two ends, some fields only."""

    def __init__(self, documents):
        self.documents, self.path, self.fields, self.ends, self.reads = documents, [], None, {}, 0

    def collection(self, name):
        self.path.append(name)
        return self

    document = collection

    def select(self, fields):
        self.fields = fields
        return self

    def order_by(self, field):
        assert field == "__name__"
        return self

    def start_at(self, value):
        self.ends["from"] = value["__name__"]
        return self

    def end_at(self, value):
        self.ends["to"] = value["__name__"]
        return self

    def stream(self):
        self.reads += 1
        return [Snapshot(id, {name: data[name] for name in self.fields if name in data})
                for id, data in sorted(self.documents.items()) if self.ends["from"] <= id <= self.ends["to"]]


def used(**more):
    return {"used": 123456, "agent_usage": {"calls": 3, "input_tokens": 1000, "cached_input_tokens": 700, "cache_write_tokens": 100, "output_tokens": 50, "cost_eur": 9.5, **more}}


@pytest.fixture(autouse=True)
def fresh():
    usage_overview._days.clear()
    yield
    usage_overview._days.clear()


def test_days_are_added_up_from_the_ledgers_and_cost_one_query():
    db = Ledgers({
        "agent_tokens_2026-12-26_eur": used(), "agent_tokens_2026-12-26_2_eur": used(calls=1),
        "agent_tokens_2026-12-24_eur": used(cached_input_tokens=5000), "agent_tokens_2026-12-23_eur": {"used": 5},
        "agent_tokens_2026-09-01_eur": used(), "agent_state": used(), "watch_state": used(),
    })
    days = usage_overview.consens_days(db, UID, now=NOW)
    assert days == [{"day": "2026-12-24", "requests": 3, "tokens": [0, 1000, 0, 50]}, {"day": "2026-12-26", "requests": 4, "tokens": [400, 1400, 200, 100]}]
    assert db.path == ["users", UID, "chat_state"] and db.fields == ["agent_usage"]
    assert usage_overview.consens_days(db, UID, now=NOW) is days and db.reads == 1


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(users_router, "_account_uid", lambda request: UID)
    monkeypatch.setattr(limiter, "enabled", False)
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(users_router.router)
    return TestClient(app)


def test_the_answer_never_holds_what_consens_pays(client, monkeypatch):
    today = datetime.now(timezone.utc).date().isoformat()
    monkeypatch.setattr(users_router, "db_firestore", Ledgers({f"agent_tokens_{today}_eur": used()}))
    data = client.get("/api/my/usage").json()
    assert data["consens"] == [{"day": today, "requests": 3, "tokens": [200, 700, 100, 50]}]
    assert not re.search(r"eur|cost|used|€|\$", json.dumps(data["consens"]))


def test_without_the_database_the_prices_still_come(client, monkeypatch):
    class Broken:
        def collection(self, _name):
            raise RuntimeError("down")
    monkeypatch.setattr(users_router, "db_firestore", Broken())
    response = client.get("/api/my/usage")
    assert response.status_code == 200
    assert response.json()["consens"] is None and response.json()["prices"]["models"]


def test_every_price_is_whole_and_says_where_it_is_from():
    prices = usage_overview.prices()
    assert date.fromisoformat(prices["as_of"]) <= datetime.now(timezone.utc).date()
    assert set(prices["sources"]) == {"claude", "chatgpt"} and all(url.startswith("https://") for url in prices["sources"].values())
    for model, entry in prices["models"].items():
        assert re.fullmatch(r"(claude|gpt)-[a-z0-9.-]+", model)
        for price in [entry["price"], *([entry["long"]["price"]] if "long" in entry else [])]:
            fresh_input, read, short, hour, output = price
            assert 0 < read < fresh_input <= short and fresh_input < output, model
            # Only Anthropic sells an hour.
            assert (hour is None) != model.startswith("claude"), model
            assert hour is None or hour == pytest.approx(2 * fresh_input), model
        if "long" in entry:
            # The computer tells just these two apart (connect/spent.mjs LONG).
            assert entry["long"]["over"] in (100_000, 272_000), model


def test_the_plans_own_models_have_a_price():
    """What the page would call unknown is noticed here first."""
    for model in ("claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-fable-5-2", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"):
        assert model in usage_overview.prices()["models"]


def test_day_cache_expires_at_utc_midnight():
    db = Ledgers({"agent_tokens_2026-12-26_eur": used()})
    assert len(usage_overview.consens_days(db, UID, now=NOW.replace(hour=23, minute=59))) == 1
    db.documents["agent_tokens_2026-12-27_eur"] = used()
    assert len(usage_overview.consens_days(db, UID, now=NOW.replace(day=27, hour=0))) == 2


def test_unmeasured_calls_are_not_zero_tokens_even_across_a_reset():
    db = Ledgers({
        "agent_tokens_2026-12-25_eur": {"agent_usage": {"calls": 1, "unsettled_calls": 1}},
        "agent_tokens_2026-12-26_eur": {"agent_usage": {"calls": 2, "unmetered_calls": 2}},
        "agent_tokens_2026-12-26_reset_eur": used(),
    })
    unknown, partial = usage_overview.consens_days(db, UID, now=NOW)
    assert unknown["requests"] == 1 and unknown["tokens"] is None
    assert partial == {"day": "2026-12-26", "requests": 5, "tokens": [200, 700, 100, 50], "incomplete": True}
