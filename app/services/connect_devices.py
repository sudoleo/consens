"""The user's computers for their own plans: pairing codes and device tokens.

The pattern of memory_connections.py, with a pairing in front: the browser
makes a code, the program on the computer trades it for a token.

1. **Only hashes are stored.** A code's and a token's SHA-256 are document
   ids. The code is short (about 49 bits), so it lives ten minutes, works once
   and every guess counts against the address (routers/connect.py). A code the
   browser hands to the program itself also carries the SHA-256 of a secret
   only that program knows: whoever else gets to see the code cannot use it.
2. **Caps and account deletion hold under concurrency.** Everything that
   creates or removes goes through one transaction with the account's slots
   document (``connect_device_slots``) and the deletion tombstone.
3. **Removing deletes.** Nothing of a removed computer is kept; its token is
   unknown from then on.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from google.cloud.firestore_v1.base_query import FieldFilter

from app.services import persistence_guard
from app.services.connect_access import PROVIDERS
from app.services.memory_connections import InvalidToken, clean_name

DEVICES_COLLECTION = "connect_devices"
PAIRINGS_COLLECTION = "connect_pairings"
SLOTS_COLLECTION = "connect_device_slots"
# Recognizable for secret scanners and agent_memory.looks_like_secret.
TOKEN_PREFIX = "cns_dev_"
TOKEN_RE = re.compile(r"^cns_dev_[A-Za-z0-9_-]{43}$")
DEVICE_ID_RE = re.compile(r"^[0-9a-f]{16}$")
PAIRING_ID_RE = re.compile(r"^[0-9a-f]{32}$")
# Without 0/O, 1/I/L and U: what a person reads and types.
CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ"
CODE_CHARS = 10
PAIRING_TTL = timedelta(minutes=10)
MAX_DEVICES = 5
MAX_OPEN_PAIRINGS = 3
MAX_NAME_CHARS = 60
SEEN_WRITE_INTERVAL = timedelta(minutes=5)
PLATFORMS = ("mac", "linux", "windows")


class ConnectDeviceError(Exception):
    """A refusal by its code; routers/connect.py words it."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class AuthenticatedDevice:
    uid: str
    device_id: str
    token_hash: str


def hash_token(token: object) -> str:
    value = str(token or "").strip()
    if not TOKEN_RE.fullmatch(value):
        raise InvalidToken("Invalid token")
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def hash_code(code: object) -> str:
    """The stored form of a typed code: spaces, the dash and case do not count."""
    value = re.sub(r"[\s-]", "", str(code or "")).upper()
    if len(value) != CODE_CHARS or any(char not in CODE_ALPHABET for char in value):
        raise ConnectDeviceError("invalid_code")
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


def _name(value: object, fallback: str = "") -> str:
    name = clean_name(value)[:MAX_NAME_CHARS].strip() or fallback
    if not name:
        raise ConnectDeviceError("invalid_name")
    return name


def public_device(data: dict) -> dict:
    """The stored half of a ``Device``; connect_hub adds what is live."""
    providers = data.get("providers") if isinstance(data.get("providers"), dict) else {}
    return {
        "id": str(data.get("device_id") or ""),
        "name": str(data.get("name") or ""),
        "platform": str(data.get("platform") or ""),
        "version": str(data.get("version") or ""),
        "last_seen_at": _iso(data.get("last_seen_at")),
        "access": data["access"] if type(data.get("access")) is int else 0,
        "providers": {name: providers[name] for name in PROVIDERS if isinstance(providers.get(name), dict)},
    }


class FirestoreConnectDevices:
    def __init__(self, db):
        self._db = db

    # --- pairing ------------------------------------------------------------

    def create_pairing(self, uid: str, *, challenge: str | None = None, browser: dict | None = None,
                       now: datetime | None = None) -> tuple[dict, str]:
        """A pairing and its code, which is returned here and never again.
        ``browser`` is the name and public key of the one asking, for the computer alone."""
        uid = _validate_uid(uid)
        now = now or _utcnow()
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_CHARS))
        code_hash, pairing_id = hash_code(code), secrets.token_hex(16)
        expires_at = now + PAIRING_TTL

        def operation(transaction):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self._db, transaction=transaction)
            devices, pairings = _slots(self._slots_ref(uid).get(transaction=transaction))
            if len(devices) >= MAX_DEVICES:
                raise ConnectDeviceError("too_many_computers")
            live = [key for key, item in pairings.items() if _live(item, now)]
            waiting = sorted((key for key in live if pairings[key].get("code_hash")),
                             key=lambda key: _as_utc(pairings[key]["expires_at"]))
            # A code already used stays only as the answer to its page.
            keep = [key for key in live if key not in waiting] + waiting[-(MAX_OPEN_PAIRINGS - 1):]
            for key in set(pairings) - set(keep):
                if pairings[key].get("code_hash"):
                    transaction.delete(self._pairing_ref(pairings[key]["code_hash"]))
            transaction.set(self._pairing_ref(code_hash), {
                "schema_version": 1, "uid": uid, "pairing_id": pairing_id, "created_at": now,
                "expires_at": expires_at, **({"challenge": challenge} if challenge else {}),
                **({"key": {"spki": browser["spki"], "name": clean_name(browser.get("name"))[:MAX_NAME_CHARS]}} if browser else {})})
            self._write_slots(transaction, uid, devices, {
                **{key: pairings[key] for key in keep},
                pairing_id: {"code_hash": code_hash, "expires_at": expires_at}}, now)

        self._transaction(operation)
        return ({"pairing_id": pairing_id, "expires_at": _iso(expires_at)},
                f"{code[:CODE_CHARS // 2]}-{code[CODE_CHARS // 2:]}")

    def inspect(self, code: object, *, verifier: str | None = None, now: datetime | None = None) -> str:
        """The account a code belongs to. Uses nothing up."""
        return self.look(code, verifier=verifier, now=now)[0]

    def look(self, code: object, *, verifier: str | None = None, now: datetime | None = None) -> tuple[str, dict | None]:
        """As ``inspect``, with the key of the browser that asked for the code."""
        pairing = self._pairing(self._pairing_ref(hash_code(code)).get(), now or _utcnow(), verifier)
        return pairing["uid"], pairing.get("key") if isinstance(pairing.get("key"), dict) else None

    def pair(self, code: object, *, name: object, platform: str, arch: str, version: str,
             verifier: str | None = None, allowed=None, now: datetime | None = None) -> tuple[str, dict, str]:
        """Trade a code for a device: ``(uid, device, token)``. ``allowed``
        is asked with the account before anything is written."""
        code_ref = self._pairing_ref(hash_code(code))
        now = now or _utcnow()
        name = _name(name, "Computer")
        # Outside the transaction: it reads the account's role, which has no
        # place among the pairing's locks.
        uid = self._pairing(code_ref.get(), now, verifier)["uid"]
        if allowed is not None and not allowed(uid):
            raise ConnectDeviceError("invalid_code")
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        token_hash, device_id = hash_token(token), secrets.token_hex(8)
        document = {
            "schema_version": 1, "uid": uid, "device_id": device_id, "name": name, "platform": platform,
            "arch": arch, "version": version, "created_at": now, "last_seen_at": None, "providers": {},
        }

        def operation(transaction):
            pairing = self._pairing(code_ref.get(transaction=transaction), now, verifier)
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self._db, transaction=transaction)
            devices, pairings = _slots(self._slots_ref(uid).get(transaction=transaction))
            if pairing["uid"] != uid or pairing["pairing_id"] not in pairings:
                raise ConnectDeviceError("invalid_code")
            if len(devices) >= MAX_DEVICES:
                raise ConnectDeviceError("too_many_computers")
            transaction.delete(code_ref)
            transaction.set(self._ref(token_hash), document)
            # The page that shows the code still asks what became of it.
            self._write_slots(transaction, uid, {**devices, device_id: token_hash}, {
                **pairings, pairing["pairing_id"]: {
                    "expires_at": pairings[pairing["pairing_id"]]["expires_at"], "device_id": device_id}}, now)

        self._transaction(operation)
        return uid, public_device(document), token

    def pairing_status(self, uid: str, pairing_id: str, *, now: datetime | None = None) -> dict:
        uid = _validate_uid(uid)
        devices, pairings = _slots(self._slots_ref(uid).get())
        item = pairings.get(str(pairing_id or ""))
        if item is None:
            # Pruned by a newer pairing, or never this account's: the same answer.
            return {"status": "expired"}
        if item.get("device_id"):
            # Older slot documents may still name a computer that has left.
            if str(item["device_id"]) not in devices:
                return {"status": "expired"}
            return {"status": "connected", "device_id": item["device_id"]}
        if _live(item, now or _utcnow()):
            return {"status": "waiting"}
        self.cancel_pairing(uid, pairing_id, now=now)
        return {"status": "expired"}

    def cancel_pairing(self, uid: str, pairing_id: str, *, now: datetime | None = None) -> None:
        """Nobody waits for this code any more: it goes, and the browser's name
        and key with it. One already used stays as the answer to its page."""
        uid = _validate_uid(uid)
        now = now or _utcnow()

        def operation(transaction):
            devices, pairings = _slots(self._slots_ref(uid).get(transaction=transaction))
            code_hash = pairings.get(str(pairing_id or ""), {}).get("code_hash")
            if not code_hash:
                return
            del pairings[str(pairing_id)]
            transaction.delete(self._pairing_ref(code_hash))
            self._write_slots(transaction, uid, devices, pairings, now)

        self._transaction(operation)

    # --- devices ------------------------------------------------------------

    def list(self, uid: str) -> list[dict]:
        uid = _validate_uid(uid)
        devices, _ = _slots(self._slots_ref(uid).get())
        rows = []
        for snap in self._db.get_all([self._ref(token_hash) for token_hash in devices.values()]) if devices else ():
            data = (snap.to_dict() or {}) if snap.exists else {}
            if data.get("uid") == uid:
                rows.append(data)
        rows.sort(key=lambda row: _iso(row.get("created_at")) or "")
        return [public_device(row) for row in rows]

    def rename(self, uid: str, device_id: str, name: object) -> None:
        name = _name(name)

        def operation(transaction):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self._db, transaction=transaction)
            devices, _ = _slots(self._slots_ref(uid).get(transaction=transaction))
            if device_id not in devices:
                raise ConnectDeviceError("not_found")
            transaction.update(self._ref(devices[device_id]), {"name": name})

        self._transaction(operation)

    def remove(self, uid: str, device_id: str, *, now: datetime | None = None) -> None:
        uid = _validate_uid(uid)
        now = now or _utcnow()

        def operation(transaction):
            devices, pairings = _slots(self._slots_ref(uid).get(transaction=transaction))
            token_hash = devices.pop(str(device_id or ""), None)
            if token_hash is None:
                raise ConnectDeviceError("not_found")
            transaction.delete(self._ref(token_hash))
            self._write_slots(transaction, uid, devices, pairings, now)

        self._transaction(operation)

    def leave(self, token_hash: str, *, now: datetime | None = None) -> AuthenticatedDevice | None:
        """Remove the computer a token belongs to; None when there is none (any more)."""
        now = now or _utcnow()

        def operation(transaction):
            ref = self._ref(token_hash)
            device = _authenticated(ref.get(transaction=transaction), token_hash)
            if device is None:
                return None
            devices, pairings = _slots(self._slots_ref(device.uid).get(transaction=transaction))
            transaction.delete(ref)
            # Without its slot the account is being deleted: nothing may come back.
            if devices.pop(device.device_id, None) is not None:
                self._write_slots(transaction, device.uid, devices, pairings, now)
            return device

        return self._transaction(operation)

    def owns(self, uid: str, device_id: str) -> bool:
        devices, _ = _slots(self._slots_ref(_validate_uid(uid)).get())
        return device_id in devices

    def authenticate(self, token: object) -> AuthenticatedDevice:
        return self.current(hash_token(token))

    def current(self, token_hash: str) -> AuthenticatedDevice:
        """The device behind a token hash as stored now: an open line asks
        again whether its computer was removed (in another process, too)."""
        device = _authenticated(self._ref(token_hash).get(), token_hash)
        if device is None:
            raise InvalidToken("Invalid token")
        return device

    def seen(self, token_hash: str, *, now: datetime | None = None, **fields) -> None:
        """When the computer was last connected and what it said about itself.
        ``update``, not ``set``: a computer removed a moment ago must not come back."""
        self._ref(token_hash).update({**fields, "last_seen_at": now or _utcnow()})

    # --- storage ------------------------------------------------------------

    @staticmethod
    def _pairing(snap, now: datetime, verifier: str | None) -> dict:
        data = (snap.to_dict() or {}) if snap.exists else {}
        if not data.get("uid") or not PAIRING_ID_RE.fullmatch(str(data.get("pairing_id") or "")) or not _live(data, now):
            raise ConnectDeviceError("invalid_code")
        proof = hashlib.sha256(str(verifier or "").encode()).hexdigest()
        if data.get("challenge") and not hmac.compare_digest(str(data["challenge"]).encode(), proof.encode()):
            raise ConnectDeviceError("invalid_code")
        return data

    def _write_slots(self, transaction, uid, devices, pairings, now):
        pairings = {key: item for key, item in pairings.items()
                    if not item.get("device_id") or str(item["device_id"]) in devices}
        transaction.set(self._slots_ref(uid), {"uid": uid, "devices": devices, "pairings": pairings,
                                               "updated_at": now})

    def _ref(self, token_hash: str):
        return self._db.collection(DEVICES_COLLECTION).document(token_hash)

    def _pairing_ref(self, code_hash: str):
        return self._db.collection(PAIRINGS_COLLECTION).document(code_hash)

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


def cleanup_expired_pairings(db=None, *, now: datetime | None = None, max_docs: int = 500) -> int:
    """Codes of pages that were closed without a word (retention_maintenance.py, hourly)."""
    if db is None:
        from app.core.security import db_firestore

        db = db_firestore
    query = db.collection(PAIRINGS_COLLECTION).where(
        filter=FieldFilter("expires_at", "<=", now or _utcnow())).limit(max_docs)
    deleted = 0
    for snapshot in query.stream():
        snapshot.reference.delete()
        deleted += 1
    return deleted


def delete_for_account(db, uid: str) -> None:
    """Account deletion: every computer, open code and the slots document."""
    uid = _validate_uid(uid)
    for name in (DEVICES_COLLECTION, PAIRINGS_COLLECTION):
        for snap in db.collection(name).where(filter=FieldFilter("uid", "==", uid)).stream():
            snap.reference.delete()
    db.collection(SLOTS_COLLECTION).document(uid).delete()


def _authenticated(snapshot, token_hash: str) -> AuthenticatedDevice | None:
    data = (snapshot.to_dict() or {}) if snapshot.exists else {}
    uid, device_id = str(data.get("uid") or "").strip(), str(data.get("device_id") or "")
    if not uid or not DEVICE_ID_RE.fullmatch(device_id):
        return None
    return AuthenticatedDevice(uid=uid, device_id=device_id, token_hash=token_hash)


def _live(item: dict, now: datetime) -> bool:
    expires_at = _as_utc(item.get("expires_at"))
    return expires_at is not None and expires_at > now


def _slots(snapshot) -> tuple[dict, dict]:
    data = (snapshot.to_dict() or {}) if snapshot.exists else {}
    devices, pairings = data.get("devices"), data.get("pairings")
    return ({str(key): value for key, value in (devices if isinstance(devices, dict) else {}).items()
             if isinstance(value, str)},
            {str(key): dict(value) for key, value in (pairings if isinstance(pairings, dict) else {}).items()
             if isinstance(value, dict)})


def _validate_uid(uid) -> str:
    value = str(uid or "").strip()
    if not value:
        raise ValueError("uid must not be empty")
    return value
