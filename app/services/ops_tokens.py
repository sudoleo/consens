"""Tokens with which the owner's iPhone widget reads the ops snapshot.

An admin mints one on the admin page (inside the iPhone app, which keeps it
for its widget); the widget presents it to ``GET /api/admin/ops-snapshot``
(routers/admin.py) as ``Authorization: Bearer``. Its one scope is reading
that snapshot of aggregate numbers (ops_snapshot.py): nothing else at
consens.io accepts it, and no Firebase login is needed for it.

Contracts that are design, not convenience (as memory_connections.py):

1. **Only a hash is stored.** The token is shown once at creation; the
   document id of ``ops_tokens`` is its SHA-256. That hash is also the
   token's public id: the iPhone app computes it from the token it holds to
   tell the admin page which entry is "this iPhone". A 256-bit random secret
   needs no slow hash, and a lookup by id needs no index.
2. **The cap holds under concurrency.** Creating and revoking go through one
   transaction with the account's slots document (``ops_token_slots``) and
   the deletion tombstone, so neither a double tap nor a late request after
   account deletion leaves a token behind.
3. **Revoking deletes.** Nothing of a revoked token is kept; the next request
   with it is unknown and gets 401.
4. **The role is not the token's.** A token says whose it is; whether that
   account may still read is asked on every use (routers/admin.py,
   ``is_user_admin``).
"""

from __future__ import annotations

import hashlib
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from google.cloud.firestore_v1.base_query import FieldFilter

from app.services import persistence_guard


TOKENS_COLLECTION = "ops_tokens"
SLOTS_COLLECTION = "ops_token_slots"
# Recognizable for secret scanners and agent_memory.looks_like_secret.
TOKEN_PREFIX = "cns_ops_"
TOKEN_SECRET_BYTES = 32
TOKEN_RE = re.compile(r"^cns_ops_[A-Za-z0-9_-]{43}$")
TOKEN_ID_RE = re.compile(r"^[0-9a-f]{64}$")
# One per device that shows the widget, with room for a spare.
MAX_TOKENS = 5
MAX_LABEL_CHARS = 60
SCOPE_OPS_READ = "ops:read"
LAST_USED_WRITE_INTERVAL = timedelta(minutes=5)

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]")


class OpsTokenError(Exception):
    """A refusal by its code; routers/admin.py words it."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class InvalidToken(Exception):
    pass


@dataclass(frozen=True)
class AuthenticatedToken:
    token_id: str
    uid: str


def clean_label(value: object) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(_CONTROL_RE.sub(" ", value).split())


def hash_token(token: object) -> str:
    value = str(token or "").strip()
    if not TOKEN_RE.fullmatch(value):
        raise InvalidToken("Invalid token")
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(value) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _iso(value) -> str | None:
    value = _as_utc(value)
    return value.isoformat() if value else None


def public_token(token_id: str, data: dict) -> dict:
    return {
        "id": token_id,
        "label": str(data.get("label") or ""),
        "created_at": _iso(data.get("created_at")),
        "last_used_at": _iso(data.get("last_used_at")),
    }


class FirestoreOpsTokens:
    def __init__(self, db):
        self._db = db

    def create(self, uid: str, label: object, *, now: datetime | None = None) -> tuple[dict, str]:
        """A new token and its plaintext, which is returned here and never again."""
        uid = _validate_uid(uid)
        clean = clean_label(label)
        if not clean or len(clean) > MAX_LABEL_CHARS:
            raise OpsTokenError("invalid_label")
        now = now or _utcnow()
        token = TOKEN_PREFIX + secrets.token_urlsafe(TOKEN_SECRET_BYTES)
        token_id = hash_token(token)
        document = {
            "schema_version": 1,
            "uid": uid,
            "label": clean,
            "scope": SCOPE_OPS_READ,
            "created_at": now,
            "last_used_at": None,
        }
        slots_ref = self._slots_ref(uid)

        def operation(transaction):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self._db, transaction=transaction)
            taken = _slot_ids(slots_ref.get(transaction=transaction))
            if len(taken) >= MAX_TOKENS:
                raise OpsTokenError("limit_reached")
            transaction.set(self._ref(token_id), document)
            transaction.set(slots_ref, {"uid": uid, "tokens": [*taken, token_id], "updated_at": now})

        self._transaction(operation)
        return public_token(token_id, document), token

    def list(self, uid: str) -> list[dict]:
        uid = _validate_uid(uid)
        query = self._db.collection(TOKENS_COLLECTION).where(filter=FieldFilter("uid", "==", uid))
        rows = [(snap.id, snap.to_dict() or {}) for snap in query.stream()]
        rows.sort(key=lambda row: _iso(row[1].get("created_at")) or "", reverse=True)
        return [public_token(token_id, data) for token_id, data in rows]

    def revoke(self, uid: str, token_id: str, *, now: datetime | None = None) -> None:
        uid = _validate_uid(uid)
        if not TOKEN_ID_RE.fullmatch(str(token_id or "")):
            raise OpsTokenError("not_found")
        now = now or _utcnow()
        slots_ref = self._slots_ref(uid)

        def operation(transaction):
            taken = _slot_ids(slots_ref.get(transaction=transaction))
            if token_id not in taken:
                raise OpsTokenError("not_found")
            transaction.delete(self._ref(token_id))
            transaction.set(slots_ref, {"uid": uid, "tokens": [item for item in taken if item != token_id],
                                        "updated_at": now})

        self._transaction(operation)

    def authenticate(self, token: object, *, now: datetime | None = None) -> AuthenticatedToken:
        token_id = hash_token(token)
        ref = self._ref(token_id)
        snap = ref.get()
        if not snap.exists:
            raise InvalidToken("Invalid token")
        data = snap.to_dict() or {}
        uid = str(data.get("uid") or "").strip()
        if not uid or data.get("scope") != SCOPE_OPS_READ:
            raise InvalidToken("Invalid token")
        now = now or _utcnow()
        last_used = _as_utc(data.get("last_used_at"))
        if last_used is None or last_used < now - LAST_USED_WRITE_INTERVAL:
            try:
                # update, not set: a token revoked a moment ago must not come
                # back. Its NotFound, like any failed write here, only costs
                # the timestamp, never the read.
                ref.update({"last_used_at": now})
            except Exception:
                pass
        return AuthenticatedToken(token_id=token_id, uid=uid)

    def _ref(self, token_id: str):
        return self._db.collection(TOKENS_COLLECTION).document(token_id)

    def _slots_ref(self, uid: str):
        return self._db.collection(SLOTS_COLLECTION).document(uid)

    def _transaction(self, operation):
        runner = getattr(self._db, "run_transaction", None)
        if callable(runner):
            return runner(operation)
        from firebase_admin import firestore

        transaction = self._db.transaction()

        @firestore.transactional
        def run(tx):
            return operation(tx)

        return run(transaction)


def delete_for_account(db, uid: str) -> None:
    """Account deletion: every token of the account and its slots document."""
    uid = _validate_uid(uid)
    query = db.collection(TOKENS_COLLECTION).where(filter=FieldFilter("uid", "==", uid))
    for snap in query.stream():
        snap.reference.delete()
    db.collection(SLOTS_COLLECTION).document(uid).delete()


def _slot_ids(snapshot) -> list[str]:
    data = (snapshot.to_dict() or {}) if snapshot.exists else {}
    raw = data.get("tokens")
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, str) and TOKEN_ID_RE.fullmatch(item)]


def _validate_uid(uid) -> str:
    value = str(uid or "").strip()
    if not value:
        raise ValueError("uid must not be empty")
    return value
