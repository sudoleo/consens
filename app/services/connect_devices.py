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
ACCESS_TTL = timedelta(seconds=75)
MAX_DEVICES = 5
MAX_OPEN_PAIRINGS = 3
MAX_NAME_CHARS = 60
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
            self._expire_pending(transaction, devices, pairings, now)
            if len(devices) >= MAX_DEVICES:
                raise ConnectDeviceError("too_many_computers")
            # Server time can tie, including across simultaneous transactions.
            order = max(int(now.timestamp() * 1_000_000), 1 + max((p.get("order", 0) for p in pairings.values()), default=0))
            live = [key for key, item in pairings.items() if _live(item, now)]
            waiting = sorted((key for key in live if pairings[key].get("code_hash")),
                             key=lambda key: (pairings[key].get("order", 0), _as_utc(pairings[key]["expires_at"])))
            # A code already used stays only as the answer to its page.
            keep = [key for key in live if key not in waiting and not pairings[key].get("reason")] + waiting[-(MAX_OPEN_PAIRINGS - 1):]
            for key in set(pairings) - set(keep):
                if pairings[key].get("code_hash"):
                    self._retire(transaction, uid, pairings[key], "replaced_code" if key in live else "expired_code", now)
            transaction.set(self._pairing_ref(code_hash), {
                "schema_version": 1, "uid": uid, "pairing_id": pairing_id, "created_at": now, "order": order,
                "expires_at": expires_at, **({"challenge": challenge} if challenge else {}),
                **({"key": {"spki": browser["spki"], "name": clean_name(browser.get("name"))[:MAX_NAME_CHARS]}} if browser else {})})
            self._write_slots(transaction, uid, devices, {
                **{key: pairings[key] for key in keep},
                pairing_id: {"code_hash": code_hash, "expires_at": expires_at, "order": order,
                             **({"challenge": challenge} if challenge else {})}}, now)

        self._transaction(operation)
        return ({"pairing_id": pairing_id, "expires_at": _iso(expires_at)},
                f"{code[:CODE_CHARS // 2]}-{code[CODE_CHARS // 2:]}")

    def inspect(self, code: object, *, verifier: str | None = None, now: datetime | None = None) -> str:
        """The account a code belongs to. Uses nothing up."""
        return self.look(code, verifier=verifier, now=now)[0]

    def look(self, code: object, *, verifier: str | None = None, now: datetime | None = None) -> tuple[str, dict | None]:
        """As ``inspect``, with the key of the browser that asked for the code."""
        pairing = self.details(code, verifier=verifier, now=now)
        return pairing["uid"], pairing.get("key") if isinstance(pairing.get("key"), dict) else None

    def details(self, code, *, verifier=None, now=None, guided=False):
        return self._pairing(self._pairing_ref(hash_code(code)).get(), now or _utcnow(), verifier, guided)

    def question(self, uid, pairing_id, code, step, *, now=None):
        """A hint for the page only. No token, renewal or approval."""
        now = now or _utcnow()
        code_hash = hash_code(code)

        def operation(transaction):
            devices, entries = _slots(self._slots_ref(uid).get(transaction=transaction))
            entry = entries.get(pairing_id, {})
            if entry.get("code_hash") != code_hash or not _live(entry, now):
                raise ConnectDeviceError("invalid_code")
            # The app asks this way again and again whether its question is still wanted.
            if entry.get("step") == step:
                return
            entry["step"] = step
            self._write_slots(transaction, uid, devices, entries, now)

        self._transaction(operation)

    def _retire(self, transaction, uid, item, reason, now):
        # Keep a short-lived explanation, never the browser name or key.
        transaction.set(self._pairing_ref(item["code_hash"]), {
            "uid": uid, "reason": reason, "expires_at": max(item["expires_at"], now + PAIRING_TTL),
            **({"challenge": item["challenge"]} if item.get("challenge") else {})})

    def pair(self, code: object, *, name: object, platform: str, arch: str, version: str,
             verifier: str | None = None, allowed=None, guided=False, awaiting=None, now: datetime | None = None) -> tuple[str, dict, str]:
        """Trade a code for a device: ``(uid, device, token)``. ``allowed``
        is asked with the account before anything is written."""
        code_ref = self._pairing_ref(hash_code(code))
        now = now or _utcnow()
        name = _name(name, "Computer")
        # Outside the transaction: it reads the account's role, which has no
        # place among the pairing's locks.
        inspected = self._pairing(code_ref.get(), now, verifier, guided)
        uid = inspected["uid"]
        if allowed is not None and not allowed(uid):
            raise ConnectDeviceError("invalid_code")
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        token_hash, device_id = hash_token(token), secrets.token_hex(8)
        document = {
            "schema_version": 1, "uid": uid, "device_id": device_id, "name": name, "platform": platform,
            "arch": arch, "version": version, "created_at": now, "last_seen_at": None, "providers": {},
            **({"pending": True} if guided else {}),
        }

        def operation(transaction):
            pairing = self._pairing(code_ref.get(transaction=transaction), now, verifier, guided)
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self._db, transaction=transaction)
            devices, pairings = _slots(self._slots_ref(uid).get(transaction=transaction))
            key = pairing["pairing_id"]
            if pairing["uid"] != uid or key != inspected["pairing_id"] or key not in pairings:
                raise ConnectDeviceError("invalid_code")
            self._expire_pending(transaction, devices, pairings, now)
            if len(devices) >= MAX_DEVICES:
                raise ConnectDeviceError("too_many_computers")
            item = pairings[key]
            self._retire(transaction, uid, item, "used_code", now)
            # A newer exchange wins against an old tab even if both inspected
            # their codes while they were still valid. Never touch a live device.
            for other, entry in list(pairings.items()):
                if entry.get("code_hash") and entry.get("order", 0) < item.get("order", 0):
                    self._retire(transaction, uid, entry, "replaced_code", now)
                    del pairings[other]
            transaction.set(self._ref(token_hash), document)
            pairings[key] = {"expires_at": item["expires_at"], "device_id": device_id, "order": item.get("order", 0)}
            if guided:
                pairings[key].update(pending=True, expires_at=now + ACCESS_TTL, awaiting=awaiting)
            self._write_slots(transaction, uid, {**devices, device_id: token_hash}, pairings, now)

        self._transaction(operation)
        return uid, public_device(document), token

    def _expire_pending(self, transaction, devices, pairings, now):
        for key, item in list(pairings.items()):
            if item.get("pending") and not _live(item, now):
                token_hash = devices.pop(item["device_id"], None)
                if token_hash:
                    transaction.delete(self._ref(token_hash))
                del pairings[key]

    def _fresh_slots(self, uid, now):
        devices, pairings = _slots(self._slots_ref(uid).get())
        if not any(item.get("pending") and not _live(item, now) for item in pairings.values()):
            return devices, pairings

        def operation(transaction):
            current, entries = _slots(self._slots_ref(uid).get(transaction=transaction))
            count = len(entries)
            self._expire_pending(transaction, current, entries, now)
            if len(entries) != count:
                self._write_slots(transaction, uid, current, entries, now)
            return current, entries

        return self._transaction(operation)

    def progress(self, token_hash: str, awaiting: str | None, *, now=None):
        """Only the token awaiting its first decision can renew or finish it."""
        now = now or _utcnow()

        def operation(transaction):
            ref = self._ref(token_hash)
            data = ref.get(transaction=transaction).to_dict() or {}
            if not data.get("pending"):
                return None
            uid, device_id = data["uid"], data["device_id"]
            devices, pairings = _slots(self._slots_ref(uid).get(transaction=transaction))
            item = next((p for p in pairings.values() if p.get("device_id") == device_id), None)
            if devices.get(device_id) != token_hash or not item or not item.get("pending") or not _live(item, now):
                return None
            if awaiting:
                if item.get("awaiting") != awaiting:
                    return None
                item["expires_at"] = now + ACCESS_TTL
            else:
                persistence_guard.ensure_account_write_allowed(uid=uid, db=self._db, transaction=transaction)
                item.pop("pending")
                item.pop("awaiting")
                item["expires_at"] = now + PAIRING_TTL
                transaction.update(ref, {"pending": False})
            self._write_slots(transaction, uid, devices, pairings, now)
            return uid, data["name"]

        return self._transaction(operation)

    def pairing_status(self, uid: str, pairing_id: str, *, now: datetime | None = None) -> dict:
        uid = _validate_uid(uid)
        devices, pairings = self._fresh_slots(uid, now or _utcnow())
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
            if item.get("reason"):
                return {"status": "expired", "reason": item["reason"]}
            return {"status": "waiting", **({"step": item["step"]} if item.get("step") else {})}
        self.cancel_pairing(uid, pairing_id, now=now)
        return {"status": "expired"}

    def cancel_pairing(self, uid: str, pairing_id: str, *, reason=None, now: datetime | None = None) -> None:
        """Nobody waits for this code any more: it goes, and the browser's name
        and key with it. One already used stays as the answer to its page."""
        uid = _validate_uid(uid)
        now = now or _utcnow()

        def operation(transaction):
            devices, pairings = _slots(self._slots_ref(uid).get(transaction=transaction))
            code_hash = pairings.get(str(pairing_id or ""), {}).get("code_hash")
            if not code_hash:
                return
            item = pairings.pop(str(pairing_id))
            if _live(item, now):
                transaction.delete(self._pairing_ref(code_hash))
                if reason:
                    pairings[pairing_id] = {"reason": reason, "expires_at": item["expires_at"]}
            else:
                self._retire(transaction, uid, item, "expired_code", now)
            self._write_slots(transaction, uid, devices, pairings, now)

        self._transaction(operation)

    # --- devices ------------------------------------------------------------

    def list(self, uid: str, *, now=None) -> list[dict]:
        uid = _validate_uid(uid)
        devices, pairings = self._fresh_slots(uid, now or _utcnow())
        waiting = {p["device_id"] for p in pairings.values() if p.get("pending") and p.get("awaiting") == "access"}
        rows = []
        for snap in self._db.get_all([self._ref(token_hash) for token_hash in devices.values()]) if devices else ():
            data = (snap.to_dict() or {}) if snap.exists else {}
            if data.get("uid") == uid:
                rows.append(data)
        rows.sort(key=lambda row: _iso(row.get("created_at")) or "")
        return [{**public_device(row), **({"awaiting": "access"} if row.get("pending") and row["device_id"] in waiting else {})}
                for row in rows]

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
        snap = self._ref(token_hash).get()
        device = _authenticated(snap, token_hash)
        if device is None or (snap.to_dict() or {}).get("pending"):
            raise InvalidToken("Invalid token")
        return device

    def seen(self, token_hash: str, *, now: datetime | None = None, **fields) -> None:
        """When the computer was last connected and what it said about itself.
        ``update``, not ``set``: a computer removed a moment ago must not come back."""
        self._ref(token_hash).update({**fields, "last_seen_at": now or _utcnow()})

    # --- storage ------------------------------------------------------------

    @staticmethod
    def _pairing(snap, now: datetime, verifier: str | None, guided=False) -> dict:
        data = (snap.to_dict() or {}) if snap.exists else {}
        proof = hashlib.sha256(str(verifier or "").encode()).hexdigest()
        if data.get("challenge") and not hmac.compare_digest(str(data["challenge"]).encode(), proof.encode()):
            raise ConnectDeviceError("invalid_code")
        if guided and data.get("reason") in ("used_code", "replaced_code", "expired_code"):
            raise ConnectDeviceError(data["reason"])
        if not data.get("uid") or not PAIRING_ID_RE.fullmatch(str(data.get("pairing_id") or "")):
            raise ConnectDeviceError("invalid_code")
        if not _live(data, now):
            raise ConnectDeviceError("expired_code" if guided else "invalid_code")
        return data

    def _write_slots(self, transaction, uid, devices, pairings, now):
        pairings = {key: item for key, item in pairings.items()
                    if not item.get("device_id") or str(item["device_id"]) in devices}
        # A single indexed deadline allows maintenance to find a crashed
        # installer even when nobody opens the list again.
        pending = [entry["expires_at"] for entry in pairings.values() if entry.get("pending")]
        transaction.set(self._slots_ref(uid), {"uid": uid, "devices": devices, "pairings": pairings,
                                               "updated_at": now, **({"pending_until": min(pending)} if pending else {})})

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
    now = now or _utcnow()
    repo = FirestoreConnectDevices(db)
    pending = db.collection(SLOTS_COLLECTION).where(filter=FieldFilter("pending_until", "<=", now)).limit(max_docs)
    for snapshot in pending.stream():
        repo._fresh_slots(snapshot.id, now)
    query = db.collection(PAIRINGS_COLLECTION).where(
        filter=FieldFilter("expires_at", "<=", now)).limit(max_docs)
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
