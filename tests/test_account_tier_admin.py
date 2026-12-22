"""Kontostufen aus dem Admin-Dashboard setzen.

Diese Tests halten die drei Dinge fest, die dabei wichtig sind: nur Admins
duerfen es, die Aenderung wird protokolliert, und der TTL-Cache wird verworfen
(sonst greift die neue Stufe erst nach einer Minute).
"""

from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import admin as admin_router
from app.core.rate_limit import limiter
from app.services import account_tier
from adapter_test_support import http_adapter, login

AUTH_HEADER = {"Authorization": "Bearer admin-token"}


# --- Firestore-Attrappe ----------------------------------------------------

class FakeSnapshot:
    def __init__(self, doc_id, data):
        self.id = doc_id
        self._data = data

    @property
    def exists(self):
        return self._data is not None

    def to_dict(self):
        return None if self._data is None else dict(self._data)


class FakeDocument:
    def __init__(self, store, doc_id):
        self.store = store
        self.doc_id = doc_id

    def get(self, transaction=None):
        return FakeSnapshot(self.doc_id, self.store.get(self.doc_id))

    def set(self, data, merge=False):
        existing = self.store.get(self.doc_id) or {}
        self.store[self.doc_id] = {**existing, **dict(data)} if merge else dict(data)

    def delete(self):
        self.store.pop(self.doc_id, None)


class FakeQuery:
    def __init__(self, rows):
        self.rows = rows

    def limit(self, _value):
        return self

    def order_by(self, _field, direction=None):
        return self

    def stream(self):
        return [FakeSnapshot(doc_id, data) for doc_id, data in self.rows]


class FakeCollection:
    def __init__(self, store):
        self.store = store

    def document(self, doc_id):
        return FakeDocument(self.store, doc_id)

    def where(self, *args, filter=None):
        # Nur die eine Form, die account_tier benutzt: Gleichheit auf "tier".
        if filter is not None:
            field, _op, value = filter.field_path, filter.op_string, filter.value
        else:
            field, _op, value = args
        return FakeQuery([
            (doc_id, data) for doc_id, data in self.store.items()
            if data.get(field) == value
        ])

    def order_by(self, _field, direction=None):
        return FakeQuery(list(self.store.items()))

    def limit(self, _value):
        return FakeQuery(list(self.store.items()))


class FakeDb:
    def __init__(self):
        self.stores = {
            "users": {},
            "account_tier_audit": {},
            "account_deletion_jobs": {},
        }
        # Firebase Auth's addresses by UID, and every batch it was asked for.
        self.emails = {}
        self.email_batches = []

    def collection(self, name):
        return FakeCollection(self.stores.setdefault(name, {}))

    def get_users(self, identifiers):
        uids = [identifier.uid for identifier in identifiers]
        self.email_batches.append(uids)
        return SimpleNamespace(users=[SimpleNamespace(uid=uid, email=self.emails[uid])
                                      for uid in uids if uid in self.emails])


@pytest.fixture
def db():
    fake = FakeDb()
    with patch.object(account_tier, "db_firestore", fake), \
         patch.object(account_tier.auth, "get_users", fake.get_users), \
         patch.object(account_tier.persistence_guard, "ensure_account_write_allowed",
                      lambda **kwargs: None):
        yield fake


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


def as_admin():
    return (
        patch.object(admin_router, "extract_id_token", return_value="admin-token"),
        patch.object(admin_router, "verify_user_token", return_value="admin-uid"),
        patch.object(admin_router, "is_user_admin", return_value=True),
    )


def auth_user(uid="uid-1", email="tester@example.test"):
    return patch.object(
        account_tier.auth, "get_user", return_value=SimpleNamespace(uid=uid, email=email)
    )


# --- Service ---------------------------------------------------------------

def test_set_tier_writes_the_field_audits_it_and_drops_the_cache(db):
    with auth_user(), patch.object(account_tier, "invalidate_tier_cache") as invalidate:
        account = account_tier.set_tier(
            "uid-1", "plus", admin_uid="admin-uid", note="Asked by email")

    assert db.stores["users"]["uid-1"]["tier"] == "plus"
    assert db.stores["users"]["uid-1"]["tier_updated_by"] == "admin-uid"
    assert isinstance(db.stores["users"]["uid-1"]["tier_updated_at"], datetime)
    invalidate.assert_called_once_with("uid-1")

    entries = list(db.stores["account_tier_audit"].values())
    assert len(entries) == 1
    assert entries[0]["from_tier"] == "free"
    assert entries[0]["to_tier"] == "plus"
    assert entries[0]["changed_by"] == "admin-uid"

    # Die Antwort zeigt genau die Faehigkeiten, die der Lauf spaeter anwendet.
    assert account["tier"] == "plus"
    assert account["previous_tier"] == "free"
    assert account["attachments"] is True
    assert account["resolve"] is True
    assert account["is_pro"] is False
    assert "deep_think" not in account


def test_set_tier_keeps_unrelated_profile_fields(db):
    db.stores["users"]["uid-1"] = {"role": "admin", "email_opt_in": True}
    with auth_user(), patch.object(account_tier, "invalidate_tier_cache"):
        account_tier.set_tier("uid-1", "pro", admin_uid="admin-uid")
    assert db.stores["users"]["uid-1"]["role"] == "admin"
    assert db.stores["users"]["uid-1"]["email_opt_in"] is True


def test_set_tier_rejects_an_unknown_tier(db):
    with auth_user(), pytest.raises(account_tier.AccountTierError) as excinfo:
        account_tier.set_tier("uid-1", "premium-plus", admin_uid="admin-uid")
    assert excinfo.value.code == "invalid_tier"
    assert db.stores["users"] == {}


def test_an_account_being_deleted_gets_no_tier():
    fake = FakeDb()

    def blocked(**kwargs):
        raise account_tier.persistence_guard.AccountDeletionInProgress("gone")

    with patch.object(account_tier, "db_firestore", fake), \
         patch.object(account_tier.persistence_guard, "ensure_account_write_allowed", blocked), \
         auth_user(), \
         pytest.raises(account_tier.persistence_guard.AccountDeletionInProgress):
        account_tier.set_tier("uid-1", "plus", admin_uid="admin-uid")
    assert fake.stores["users"] == {}


def test_set_tier_checks_deletion_fence_inside_profile_transaction(db):
    seen = {}

    class Transaction:
        def set(self, ref, data, merge=False):
            ref.set(data, merge=merge)

    def run_transaction(_db, operation):
        return operation(Transaction())

    def guard(**kwargs):
        seen.update(kwargs)

    with patch.object(account_tier.persistence_guard, "_run_transaction", run_transaction), \
         patch.object(account_tier.persistence_guard, "ensure_account_write_allowed", guard), \
         patch.object(account_tier, "invalidate_tier_cache"), \
         auth_user():
        account_tier.set_tier("uid-1", "plus", admin_uid="admin-uid")

    assert seen["uid"] == "uid-1"
    assert isinstance(seen["transaction"], Transaction)


def test_lookup_accepts_an_email(db):
    with patch.object(account_tier.auth, "get_user_by_email",
                      return_value=SimpleNamespace(uid="uid-1")), \
         auth_user():
        account = account_tier.get_account("tester@example.test")
    assert account["uid"] == "uid-1"
    assert account["tier"] == "free"


def test_listing_covers_the_legacy_premium_tag(db):
    db.stores["users"] = {
        "uid-plus": {"tier": "plus"},
        "uid-pro": {"tier": "pro"},
        "uid-legacy": {"tier": "premium"},
        "uid-free": {"tier": "free"},
        "uid-none": {},
    }
    accounts = account_tier.list_elevated_accounts()
    by_uid = {item["uid"]: item["tier"] for item in accounts}
    assert by_uid == {"uid-plus": "plus", "uid-pro": "pro", "uid-legacy": "pro"}


def test_recent_changes_are_readable(db):
    db.stores["account_tier_audit"]["a"] = {
        "uid": "uid-1", "from_tier": "free", "to_tier": "plus",
        "changed_by": "admin-uid", "note": "test",
        "changed_at": datetime(2026, 8, 31, tzinfo=timezone.utc),
    }
    changes = account_tier.list_recent_changes()
    assert changes[0]["to_tier"] == "plus"
    assert changes[0]["changed_at"].startswith("2026-08-31")


def test_the_lists_name_each_account_by_its_address(db):
    db.stores["users"].update({f"uid-{n}": {"tier": "plus"} for n in range(150)})
    db.emails.update({f"uid-{n}": f"user{n}@example.test" for n in range(149)})
    db.stores["account_tier_audit"]["a"] = {"uid": "uid-3", "from_tier": "free", "to_tier": "plus"}

    accounts = {item["uid"]: item["email"] for item in account_tier.list_elevated_accounts()}
    changes = account_tier.list_recent_changes()

    assert accounts["uid-7"] == "user7@example.test"
    # An account without an address keeps its place in the list, by UID.
    assert accounts["uid-149"] == ""
    assert changes[0]["email"] == "user3@example.test"
    # Firebase Auth answers at most 100 identifiers per call.
    assert [len(batch) for batch in db.email_batches] == [100, 50, 1]


def test_a_failed_address_lookup_leaves_the_list_intact(db):
    db.stores["users"]["uid-1"] = {"tier": "pro"}
    with patch.object(account_tier.auth, "get_users", side_effect=RuntimeError("auth down")):
        accounts = account_tier.list_elevated_accounts()
    assert accounts == [{**accounts[0], "uid": "uid-1", "tier": "pro", "email": ""}]


def test_the_test_group_leaves_the_plan_alone_and_is_logged(db):
    db.stores["users"]["uid-1"] = {"tier": "plus", "role": "admin", "tier_note": "kept"}
    with auth_user(), patch.object(account_tier, "invalidate_tier_cache") as invalidate:
        account = account_tier.set_connect_tester("uid-1", True, admin_uid="admin-uid", note="Asked by email")
        assert account["connect_tester"] is True and account["tier"] == "plus"
        assert account_tier.get_account("uid-1")["connect_tester"] is True
        assert [item["uid"] for item in account_tier.list_connect_testers()] == ["uid-1"]
        out = account_tier.set_connect_tester("uid-1", False, admin_uid="admin-uid")
    assert out["connect_tester"] is False and account_tier.list_connect_testers() == []
    assert db.stores["users"]["uid-1"] == {"tier": "plus", "role": "admin", "tier_note": "kept", "connect_tester": False}
    assert [call.args for call in invalidate.call_args_list] == [("uid-1",)] * 2
    rows = account_tier.list_recent_changes()
    assert sorted(row["connect_tester"] for row in rows) == [False, True]
    assert {(row["from_tier"], row["to_tier"], row["changed_by"]) for row in rows} == {("plus", "plus", "admin-uid")}
    assert "Asked by email" in {row["note"] for row in rows}


def test_a_plan_change_says_nothing_of_the_test_group(db):
    db.stores["users"]["uid-1"] = {"connect_tester": True}
    with auth_user(), patch.object(account_tier, "invalidate_tier_cache"):
        assert account_tier.set_tier("uid-1", "pro", admin_uid="admin-uid")["connect_tester"] is True
    assert db.stores["users"]["uid-1"]["connect_tester"] is True
    assert account_tier.list_recent_changes()[0]["connect_tester"] is None


def test_an_account_being_deleted_joins_no_test_group():
    fake = FakeDb()

    def blocked(**kwargs):
        raise account_tier.persistence_guard.AccountDeletionInProgress("gone")

    with patch.object(account_tier, "db_firestore", fake), auth_user(), \
         patch.object(account_tier.persistence_guard, "ensure_account_write_allowed", blocked), \
         pytest.raises(account_tier.persistence_guard.AccountDeletionInProgress):
        account_tier.set_connect_tester("uid-1", True, admin_uid="admin-uid")
    assert fake.stores["users"] == {} and fake.stores["account_tier_audit"] == {}


def test_only_the_operators_route_names_the_test_group():
    """The field decides about access, so no route of the user may carry it."""
    root = Path(__file__).resolve().parents[1]
    naming = {path.relative_to(root).as_posix() for path in (root / "app").rglob("*.py")
              if "connect_tester" in path.read_text(encoding="utf-8")}
    assert naming == {"app/core/security.py", "app/services/connect_access.py", "app/services/account_tier.py",
                      "app/api/routers/admin.py"}


def test_account_deletion_removes_the_accounts_audit_rows(db):
    audit = db.stores["account_tier_audit"]
    audit["own"] = {"uid": "gone", "to_tier": "pro", "changed_by": "admin-uid",
                    "note": "friend of Max"}
    audit["as_admin"] = {"uid": "other", "to_tier": "plus", "changed_by": "gone",
                         "note": "kept"}
    audit["unrelated"] = {"uid": "other", "to_tier": "free", "changed_by": "admin-uid"}

    account_tier.delete_account_audit("gone", db=db)

    assert "own" not in audit
    assert audit["as_admin"] == {"uid": "other", "to_tier": "plus", "changed_by": "",
                                 "note": "kept"}
    assert audit["unrelated"]["changed_by"] == "admin-uid"


# --- Endpoints -------------------------------------------------------------

def test_endpoints_require_admin(client, db):
    with patch.object(admin_router, "extract_id_token", return_value="token"), \
         patch.object(admin_router, "verify_user_token", return_value="uid-1"), \
         patch.object(admin_router, "is_user_admin", return_value=False):
        assert client.get("/api/admin/account-tier?identifier=uid-1",
                          headers=AUTH_HEADER).status_code == 403
        assert client.put("/api/admin/account-tier", headers=AUTH_HEADER,
                          json={"identifier": "uid-1", "tier": "pro"}).status_code == 403
        assert client.get("/api/admin/account-tiers",
                          headers=AUTH_HEADER).status_code == 403
        assert client.put("/api/admin/connect-tester", headers=AUTH_HEADER,
                          json={"identifier": "uid-1", "tester": True}).status_code == 403
    assert db.stores["users"] == {}


def test_the_test_group_is_set_and_listed_over_the_admin_routes(client, db):
    p1, p2, p3 = as_admin()
    with p1, p2, p3, auth_user(), patch.object(account_tier, "invalidate_tier_cache"):
        put = lambda **body: client.put("/api/admin/connect-tester", headers=AUTH_HEADER, json=body)  # noqa: E731
        joined = put(identifier="uid-1", tester=True, note="Tester")
        assert joined.status_code == 200 and joined.json()["account"]["connect_tester"] is True
        listed = client.get("/api/admin/account-tiers", headers=AUTH_HEADER).json()
        assert [item["uid"] for item in listed["testers"]] == ["uid-1"] and listed["accounts"] == []
        for wrong in ({"identifier": "uid-1"}, {"identifier": "uid-1", "tester": "false"},
                      {"identifier": "uid-1", "tester": False, "tier": "pro"}):
            assert put(**wrong).status_code == 422
        assert db.stores["users"]["uid-1"] == {"connect_tester": True}
        with patch.object(account_tier.persistence_guard, "ensure_account_write_allowed",
                          side_effect=account_tier.persistence_guard.AccountDeletionInProgress("gone")):
            assert put(identifier="uid-1", tester=False).status_code == 409


def test_put_sets_the_tier(client, db):
    p1, p2, p3 = as_admin()
    with p1, p2, p3, auth_user(), patch.object(account_tier, "invalidate_tier_cache"):
        response = client.put(
            "/api/admin/account-tier", headers=AUTH_HEADER,
            json={"identifier": "uid-1", "tier": "plus", "note": "Tester"})
    assert response.status_code == 200
    assert response.json()["account"]["tier"] == "plus"
    assert db.stores["users"]["uid-1"]["tier"] == "plus"


def test_put_rejects_a_tier_outside_the_three(client, db):
    p1, p2, p3 = as_admin()
    with p1, p2, p3, auth_user():
        response = client.put(
            "/api/admin/account-tier", headers=AUTH_HEADER,
            json={"identifier": "uid-1", "tier": "enterprise"})
    assert response.status_code == 422
    assert db.stores["users"] == {}


def test_lookup_of_an_unknown_account_is_a_404(client, db):
    p1, p2, p3 = as_admin()
    with p1, p2, p3, \
         patch.object(account_tier.auth, "get_user",
                      side_effect=account_tier.auth.UserNotFoundError("nope")):
        response = client.get("/api/admin/account-tier?identifier=missing",
                              headers=AUTH_HEADER)
    assert response.status_code == 404
    assert response.json()["detail"]["error_code"] == "not_found"


def test_unknown_account_has_structured_error_in_real_main_app(http_adapter, monkeypatch):
    h = http_adapter
    h.db.collection("users").document("admin").set({"role": "admin"})
    monkeypatch.setattr(account_tier, "db_firestore", h.db)

    def missing_user(uid):
        raise account_tier.auth.UserNotFoundError("private upstream response")

    monkeypatch.setattr(account_tier.auth, "get_user", missing_user)
    response = h.client.get(
        "/api/admin/account-tier?identifier=missing", headers=login("admin")
    )
    assert response.status_code == 404
    # One flat shape: the sentence in "error", the code beside it.
    body = response.json()
    assert body["code"] == body["error_code"] == "not_found"
    assert isinstance(body["error"], str) and body["error"]
    assert "private" not in response.text
