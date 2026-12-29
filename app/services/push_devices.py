"""Which browsers and phones an account wants to hear from it on.

One document per account (``push_devices/{uid}``), so a message costs one
read however many devices there are. ``push_owners/{device}`` says whose a
device is: a browser or phone belongs to the account that signed on last, or
the one before would go on hearing on it. A device's id is the SHA-256 of its
address, which the device can compute itself.
"""

from __future__ import annotations

import hashlib
import re
from datetime import datetime, timezone

from app.services import persistence_guard

DEVICES_COLLECTION = "push_devices"
OWNERS_COLLECTION = "push_owners"
DEVICE_ID_RE = re.compile(r"^[0-9a-f]{64}$")
# The one heard of longest ago makes room.
MAX_DEVICES = 10
WEB, APNS = "web", "apns"


def device_id(address: str) -> str:
    return hashlib.sha256(address.encode("utf-8")).hexdigest()


def _devices(snapshot) -> dict:
    found = (snapshot.to_dict() or {}).get("devices") if snapshot.exists else None
    return {key: value for key, value in found.items() if isinstance(value, dict)} if isinstance(found, dict) else {}


class FirestorePushDevices:
    def __init__(self, db):
        self._db = db

    def _ref(self, uid: str):
        return self._db.collection(DEVICES_COLLECTION).document(uid)

    def _owner(self, key: str):
        return self._db.collection(OWNERS_COLLECTION).document(key)

    def list(self, uid: str) -> dict:
        return _devices(self._ref(uid).get())

    def put(self, uid: str, address: str, device: dict, *, now: datetime | None = None) -> str:
        """Sign the device on for this account, and off for any other."""
        key, now = device_id(address), now or datetime.now(timezone.utc)

        def operation(transaction):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self._db, transaction=transaction)
            devices = _devices(self._ref(uid).get(transaction=transaction))
            owner = self._owner(key).get(transaction=transaction)
            before = (owner.to_dict() or {}).get("uid") if owner.exists else None
            theirs = _devices(self._ref(before).get(transaction=transaction)) if before and before != uid else {}
            others = sorted((one for one in devices if one != key), key=lambda one: str(devices[one].get("seen_at") or ""))
            for one in others[:max(0, len(others) - (MAX_DEVICES - 1))]:
                del devices[one]
                transaction.delete(self._owner(one))
            devices[key] = {**device, "seen_at": now.isoformat()}
            if theirs.pop(key, None) is not None:
                self._write(transaction, before, theirs)
            self._write(transaction, uid, devices)
            transaction.set(self._owner(key), {"uid": uid})

        self._transaction(operation)
        return key

    def remove(self, uid: str, key: str, *, expected: dict | None = None) -> bool:
        """Sign off one device of this account. Another account's stays."""
        def operation(transaction):
            devices = _devices(self._ref(uid).get(transaction=transaction))
            # A provider rejection may arrive after the same address signed on again.
            if expected is not None and devices.get(key) != expected:
                return False
            if devices.pop(key, None) is None:
                return False
            self._write(transaction, uid, devices)
            transaction.delete(self._owner(key))
            return True

        return self._transaction(operation)

    def drop_start(self, uid: str, key: str, token: str) -> None:
        """Apple knows this address for starting a display no more. The phone
        itself stays signed on and names the next one."""
        def operation(transaction):
            devices = _devices(self._ref(uid).get(transaction=transaction))
            if devices.get(key, {}).get("start_token") != token:
                return
            del devices[key]["start_token"]
            self._write(transaction, uid, devices)

        self._transaction(operation)

    def delete_account(self, uid: str) -> None:
        def operation(transaction):
            devices = _devices(self._ref(uid).get(transaction=transaction))
            for key in devices:
                transaction.delete(self._owner(key))
            transaction.delete(self._ref(uid))

        self._transaction(operation)

    def _write(self, transaction, uid: str, devices: dict) -> None:
        # The whole map: merged, a removed device would stay.
        if devices:
            transaction.set(self._ref(uid), {"schema_version": 1, "devices": devices})
        else:
            transaction.delete(self._ref(uid))

    def _transaction(self, operation):
        return persistence_guard._run_transaction(self._db, operation)
