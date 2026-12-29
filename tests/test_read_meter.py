"""Who reads how many documents: counted at the one place every read passes."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from google.cloud.firestore_v1 import _helpers
from google.cloud.firestore_v1.types import (
    BatchGetDocumentsResponse, Document, RunAggregationQueryResponse, RunQueryResponse,
)

from app.core import read_meter, storage_patience


@pytest.fixture(autouse=True)
def _empty():
    read_meter.reset()
    yield
    read_meter.reset()


@pytest.fixture
def db():
    """The real client; only the calls to Google are replaced."""
    made = firestore.Client(project="demo-meter", credentials=AnonymousCredentials())
    root = f"{made._database_string}/documents"

    def get(request, **_):
        for name in request["documents"]:
            if name.endswith("/gone"):
                yield BatchGetDocumentsResponse(missing=name)
            else:
                yield BatchGetDocumentsResponse(found=Document(name=name, fields=_helpers.encode_dict({"a": 1})))

    def query(request, **_):
        if request["structured_query"].from_[0].collection_id == "empty":
            return iter([RunQueryResponse(read_time=datetime.now(timezone.utc))])
        return iter([RunQueryResponse(document=Document(name=f"{root}/users/u/bookmarks/b{n}")) for n in range(3)])

    api = Mock(spec=[*storage_patience._READS, *storage_patience._WRITES])
    api.batch_get_documents.side_effect = get
    api.run_query.side_effect = query
    api.run_aggregation_query.side_effect = lambda request, **_: iter(
        [RunAggregationQueryResponse(result={"aggregate_fields": {"n": {"integer_value": 7}}})])
    made._firestore_api_internal = api
    return storage_patience.bound(made)


def counts():
    return {(row["source"], row["collection"]): row["reads"] for row in read_meter.snapshot()["rows"]}


def test_every_kind_of_read_counts_as_it_is_billed(db):
    with read_meter.source("job"):
        user = db.collection("users").document("u")
        assert user.get().exists and not db.collection("jobs").document("gone").get().exists
        assert len(list(db.get_all([user, user.collection("chats").document("c")]))) == 2
        assert len(list(user.collection("bookmarks").stream())) == 3
        assert list(db.collection("empty").stream()) == []
        assert db.collection("votes").count(alias="n").get()[0][0].value == 7
    assert counts() == {("job", "users"): 2, ("job", "jobs"): 1, ("job", "chats"): 1, ("job", "bookmarks"): 3,
                        ("job", "empty"): 1, ("job", "votes"): 1}
    assert read_meter.snapshot()["total"] == 9


def test_a_request_goes_by_its_route_and_a_pool_by_its_name(db):
    """Never by the address itself, which can hold ids."""
    read = lambda: db.collection("users").document("u").get()  # noqa: E731
    scope = {"type": "http", "method": "GET", "path": "/bookmarks/secret"}
    with read_meter.source(scope), ThreadPoolExecutor(1, thread_name_prefix="connect-checks") as pool:
        scope["route"] = SimpleNamespace(path="/bookmarks/{bookmark_id}")
        read()
        pool.submit(storage_patience.carried(read)).result()
        pool.submit(read).result()
    assert counts() == {("GET /bookmarks/{bookmark_id}", "users"): 2, ("connect-checks", "users"): 1}


def test_a_day_is_told_and_each_hour_is_logged_once_it_is_over(caplog):
    now = datetime(2026, 12, 30, 12, 30, tzinfo=timezone.utc)
    with caplog.at_level("INFO"):
        read_meter.add("old", "users", 5, now=now - timedelta(hours=30))
        read_meter.add("loop", "topics", 2, now=now - timedelta(hours=1))
        assert "total=5 top=old users=5" in caplog.text and "loop" not in caplog.text
        read_meter.add("loop", "topics", 1, now=now)
        assert "total=2 top=loop topics=2" in caplog.text
    told = read_meter.snapshot(now=now)
    assert told["total"] == 3 and [hour["reads"] for hour in told["hours"]] == [2, 1]
    assert told["rows"] == [{"source": "loop", "collection": "topics", "reads": 3}]


def test_what_is_kept_has_an_end(monkeypatch):
    monkeypatch.setattr(read_meter, "MOST_KEYS", 2)
    start = datetime(2026, 12, 1, tzinfo=timezone.utc)
    for hour in range(read_meter.KEPT_HOURS + 5):
        read_meter.add("loop", "topics", now=start + timedelta(hours=hour))
    assert len(read_meter._hours) == read_meter.KEPT_HOURS
    for name in ("a", "b", "c", "d"):
        read_meter.add(name, "x", now=start + timedelta(days=9))
    last = next(reversed(read_meter._hours.values()))
    assert last[read_meter.OTHER] == 2 and len(last) == 3
