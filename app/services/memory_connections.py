"""Personal access tokens that let the user's other AI tools read memory.

A connection is one token the user created in Settings for one tool (Claude
Code, Codex, Cursor ...). The tool presents it to the MCP endpoint
(routers/mcp.py) and may only read the user's memory: there is no scope
that writes, by product decision.

Contracts that are design, not convenience:

1. **Only a hash is stored.** The token is shown once at creation; the
   document id of ``memory_connections`` is its SHA-256. A 256-bit random
   secret needs no slow hash, and a lookup by id needs no index.
2. **The cap holds under concurrency.** Creating and revoking go through one
   transaction with the account's slots document (``memory_connection_slots``)
   and the deletion tombstone, so neither a double click nor a late request
   after account deletion leaves a token behind.
3. **Revoking deletes.** Nothing of a revoked token is kept; the next request
   with it is unknown and gets 401.
"""

from __future__ import annotations

import hashlib
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from google.cloud.firestore_v1.base_query import FieldFilter

from app.services import persistence_guard


CONNECTIONS_COLLECTION = "memory_connections"
SLOTS_COLLECTION = "memory_connection_slots"
# Recognizable for secret scanners and agent_memory.looks_like_secret.
TOKEN_PREFIX = "cns_mem_"
TOKEN_SECRET_BYTES = 32
TOKEN_RE = re.compile(r"^cns_mem_[A-Za-z0-9_-]{43}$")
CONNECTION_ID_RE = re.compile(r"^[0-9a-f]{16}$")
MAX_CONNECTIONS = 10
MAX_NAME_CHARS = 60
SCOPE_MEMORY_READ = "memory:read"
LAST_USED_WRITE_INTERVAL = timedelta(minutes=5)

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f​-‏ -‮⁠-⁤﻿]")


class MemoryConnectionError(Exception):
    """A refusal by its code; routers/memory_connections.py words it."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class InvalidToken(Exception):
    pass


@dataclass(frozen=True)
class AuthenticatedConnection:
    connection_id: str
    uid: str


def clean_name(value: object) -> str:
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


def public_connection(data: dict) -> dict:
    return {
        "id": str(data.get("connection_id") or ""),
        "name": str(data.get("name") or ""),
        "created_at": _iso(data.get("created_at")),
        "last_used_at": _iso(data.get("last_used_at")),
    }


class FirestoreMemoryConnections:
    def __init__(self, db):
        self._db = db

    def create(self, uid: str, name: object, *, now: datetime | None = None) -> tuple[dict, str]:
        """A new connection and its token, which is returned here and never again."""
        uid = _validate_uid(uid)
        clean = clean_name(name)
        if not clean or len(clean) > MAX_NAME_CHARS:
            raise MemoryConnectionError("invalid_name")
        now = now or _utcnow()
        token = TOKEN_PREFIX + secrets.token_urlsafe(TOKEN_SECRET_BYTES)
        token_hash = hash_token(token)
        connection_id = secrets.token_hex(8)
        document = {
            "schema_version": 1,
            "uid": uid,
            "connection_id": connection_id,
            "name": clean,
            "scope": SCOPE_MEMORY_READ,
            "created_at": now,
            "last_used_at": None,
        }
        slots_ref = self._slots_ref(uid)

        def operation(transaction):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self._db, transaction=transaction)
            slots = slots_ref.get(transaction=transaction)
            taken = _slot_map(slots)
            if len(taken) >= MAX_CONNECTIONS:
                raise MemoryConnectionError("limit_reached")
            transaction.set(self._ref(token_hash), document)
            transaction.set(slots_ref, {"uid": uid, "connections": {**taken, connection_id: token_hash},
                                        "updated_at": now})

        self._transaction(operation)
        return public_connection(document), token

    def list(self, uid: str) -> list[dict]:
        uid = _validate_uid(uid)
        query = self._db.collection(CONNECTIONS_COLLECTION).where(filter=FieldFilter("uid", "==", uid))
        rows = [snap.to_dict() or {} for snap in query.stream()]
        rows.sort(key=lambda row: _iso(row.get("created_at")) or "", reverse=True)
        return [public_connection(row) for row in rows]

    def revoke(self, uid: str, connection_id: str, *, now: datetime | None = None) -> None:
        uid = _validate_uid(uid)
        if not CONNECTION_ID_RE.fullmatch(str(connection_id or "")):
            raise MemoryConnectionError("not_found")
        now = now or _utcnow()
        slots_ref = self._slots_ref(uid)

        def operation(transaction):
            slots = slots_ref.get(transaction=transaction)
            taken = _slot_map(slots)
            token_hash = taken.pop(connection_id, None)
            if token_hash is None:
                raise MemoryConnectionError("not_found")
            transaction.delete(self._ref(token_hash))
            transaction.set(slots_ref, {"uid": uid, "connections": taken, "updated_at": now})

        self._transaction(operation)

    def authenticate(self, token: object, *, now: datetime | None = None) -> AuthenticatedConnection:
        token_hash = hash_token(token)
        ref = self._ref(token_hash)
        snap = ref.get()
        if not snap.exists:
            raise InvalidToken("Invalid token")
        data = snap.to_dict() or {}
        uid = str(data.get("uid") or "").strip()
        connection_id = str(data.get("connection_id") or "")
        if not uid or not CONNECTION_ID_RE.fullmatch(connection_id) or data.get("scope") != SCOPE_MEMORY_READ:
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
        return AuthenticatedConnection(connection_id=connection_id, uid=uid)

    def _ref(self, token_hash: str):
        return self._db.collection(CONNECTIONS_COLLECTION).document(token_hash)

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
    query = db.collection(CONNECTIONS_COLLECTION).where(filter=FieldFilter("uid", "==", uid))
    for snap in query.stream():
        snap.reference.delete()
    db.collection(SLOTS_COLLECTION).document(uid).delete()


def _slot_map(snapshot) -> dict:
    data = (snapshot.to_dict() or {}) if snapshot.exists else {}
    raw = data.get("connections")
    if not isinstance(raw, dict):
        return {}
    return {str(key): str(value) for key, value in raw.items() if isinstance(value, str)}


def _validate_uid(uid) -> str:
    value = str(uid or "").strip()
    if not value:
        raise ValueError("uid must not be empty")
    return value
