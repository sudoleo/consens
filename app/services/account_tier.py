"""Kontostufen administrieren: nachschlagen, setzen, protokollieren.

Dieses Modul ist die einzige Schreibstelle fuer ``users/{uid}.tier`` und
``users/{uid}.connect_tester`` (Testgruppe der eigenen Abos, unabhaengig von der
Stufe, docs/connect.md) und haelt drei Dinge zusammen:

* das Feld ``tier`` selbst (plus ``tier_updated_at``/``tier_updated_by``),
* ein unveraenderliches Audit-Dokument je Aenderung,
* die Invalidierung des TTL-Caches aus app/core/security.py, damit die neue
  Stufe sofort statt erst nach 60 Sekunden greift.
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone

from firebase_admin import auth
from google.cloud.firestore_v1.base_query import FieldFilter

from app.core.entitlements import TIERS, entitlements_for, normalize_tier
from app.core.observability import safe_exception
from app.core.security import db_firestore, invalidate_tier_cache
from app.services import persistence_guard

USERS_COLLECTION = "users"
AUDIT_COLLECTION = "account_tier_audit"
MAX_NOTE_CHARS = 300
#: Obergrenze fuer die Uebersichtsliste. Bezahlte/erhoehte Konten sind eine
#: kleine, kuratierte Menge; wer mehr braucht, sucht gezielt per Identifier.
LIST_LIMIT = 200


class AccountTierError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _where_equal(collection, field: str, value):
    """Use the current Firestore filter API with mock-compatible fallback."""
    try:
        return collection.where(filter=FieldFilter(field, "==", value))
    except TypeError:
        return collection.where(field, "==", value)


def validate_tier(value) -> str:
    text = str(value or "").strip().lower()
    if text not in TIERS:
        raise AccountTierError(
            "invalid_tier", "Tier must be one of: " + ", ".join(TIERS)
        )
    return text


def resolve_uid(identifier: str) -> str:
    """UID aus einer UID ODER einer E-Mail. Der Admin tippt, was er hat."""
    text = str(identifier or "").strip()
    if not text:
        raise AccountTierError("invalid_request", "Enter a UID or an email address.")
    try:
        if "@" in text:
            return auth.get_user_by_email(text).uid
        return auth.get_user(text).uid
    except auth.UserNotFoundError:
        raise AccountTierError("not_found", "No account matches this UID or email.") from None
    except ValueError:
        raise AccountTierError("invalid_request", "That is not a valid UID or email address.") from None


def _profile(uid: str, db) -> dict:
    snapshot = db.collection(USERS_COLLECTION).document(uid).get()
    return (snapshot.to_dict() or {}) if snapshot.exists else {}


def _serialize(uid: str, data: dict, *, email: str = "") -> dict:
    entitlements = entitlements_for(data.get("tier"))
    updated_at = data.get("tier_updated_at")
    return {
        "uid": uid,
        "email": email,
        "tier": entitlements.tier,
        # Dieselben Flags, die auch der Nutzer bekommt -- so sieht der Admin im
        # Dashboard genau das, was der Account tatsaechlich darf.
        "is_pro": entitlements.is_pro,
        "premium_models": entitlements.premium_models,
        "attachments": entitlements.attachments,
        "resolve": entitlements.resolve,
        "role": str(data.get("role") or ""),
        "connect_tester": data.get("connect_tester") is True,
        "agent_usage": data.get("agent_usage") or {},
        "tier_updated_at": updated_at.isoformat() if isinstance(updated_at, datetime) else "",
        "tier_updated_by": str(data.get("tier_updated_by") or ""),
        "tier_note": str(data.get("tier_note") or ""),
    }


def get_account(identifier: str, db=None) -> dict:
    db = db if db is not None else db_firestore
    uid = resolve_uid(identifier)
    email = ""
    try:
        email = auth.get_user(uid).email or ""
    except Exception as exc:  # Auth-Ausfall darf die Anzeige nicht brechen.
        logging.warning("account tier email lookup failed category=%s", safe_exception(exc))
    profile = _profile(uid, db)
    return _with_agent_usage(_serialize(uid, profile, email=email), uid, profile, db)


def _with_agent_usage(account: dict, uid: str, profile: dict, db) -> dict:
    """The Agent's sums for one account's detail view: the day ledgers'
    plus the older counters of the user document
    (agent_quota.usage_totals). Not for lists: it reads every ledger."""
    try:
        from app.services import agent_quota
        account["agent_usage"] = agent_quota.usage_totals(db, uid, legacy=profile.get("agent_usage"))
    except Exception as exc:
        logging.warning("account agent usage lookup failed category=%s", safe_exception(exc))
    return account


def _write_profile(uid: str, patch: dict, db, now: datetime) -> dict:
    """Merge ``patch`` into the profile and return what stood there before."""
    user_ref = db.collection(USERS_COLLECTION).document(uid)

    def persist(transaction):
        # The tombstone read and profile write must commit as one unit. This
        # closes the race where account deletion starts between a pre-check and
        # the admin's profile update.
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction, now=now
        )
        try:
            snapshot = user_ref.get(transaction=transaction)
        except TypeError:
            snapshot = user_ref.get()
        previous = (snapshot.to_dict() or {}) if snapshot.exists else {}
        if transaction is None:
            user_ref.set(patch, merge=True)
        else:
            try:
                transaction.set(user_ref, patch, merge=True)
            except TypeError:
                transaction.set(user_ref, patch)
        return previous

    previous = persistence_guard._run_transaction(db, persist)
    # Erst nach dem Schreiben: sonst koennte ein paralleler Request den alten
    # Wert sofort wieder in den Cache legen.
    invalidate_tier_cache(uid)
    return previous


def _audit(uid: str, db, now: datetime, *, admin_uid: str, note: str, from_tier: str, to_tier: str, **fields) -> None:
    try:
        db.collection(AUDIT_COLLECTION).document(uuid.uuid4().hex).set(
            {
                "schema_version": 1,
                "uid": uid,
                "from_tier": from_tier,
                "to_tier": to_tier,
                "changed_by": str(admin_uid or ""),
                "note": note,
                "changed_at": now,
                **fields,
            }
        )
    except Exception as exc:
        # Die Aenderung steht bereits; ein fehlendes Audit-Dokument darf den
        # Adminvorgang nicht scheitern lassen, muss aber sichtbar sein.
        logging.error("account tier audit write failed category=%s", safe_exception(exc))


def _email(uid: str) -> str:
    try:
        return auth.get_user(uid).email or ""
    except Exception:
        return ""


def set_tier(identifier: str, tier, *, admin_uid: str, note: str = "", db=None) -> dict:
    db = db if db is not None else db_firestore
    target_tier = validate_tier(tier)
    uid = resolve_uid(identifier)
    note = str(note or "").strip()[:MAX_NOTE_CHARS]
    now = _utcnow()
    tier_patch = {
        "tier": target_tier,
        "tier_updated_at": now,
        "tier_updated_by": str(admin_uid or ""),
        "tier_note": note,
    }
    previous = _write_profile(uid, tier_patch, db, now)
    previous_tier = normalize_tier(previous.get("tier"))
    _audit(uid, db, now, admin_uid=admin_uid, note=note, from_tier=previous_tier, to_tier=target_tier)
    account = _serialize(uid, {**previous, **tier_patch}, email=_email(uid))
    account["previous_tier"] = previous_tier
    # The detail view shows the response as it shows a lookup (get_account).
    return _with_agent_usage(account, uid, previous, db)


def set_connect_tester(identifier: str, tester: bool, *, admin_uid: str, note: str = "", db=None) -> dict:
    """Let an account into the test group of the own AI plans, or out of it.
    Out of it, its open lines end with their next look at the switches."""
    db = db if db is not None else db_firestore
    uid = resolve_uid(identifier)
    now = _utcnow()
    patch = {"connect_tester": tester is True}
    previous = _write_profile(uid, patch, db, now)
    tier = normalize_tier(previous.get("tier"))
    _audit(uid, db, now, admin_uid=admin_uid, note=str(note or "").strip()[:MAX_NOTE_CHARS],
           from_tier=tier, to_tier=tier, **patch)
    return _with_agent_usage(_serialize(uid, {**previous, **patch}, email=_email(uid)), uid, previous, db)


def emails_of(uids) -> dict[str, str]:
    """E-mail per UID for the admin's lists, in batches of 100 (one Auth call
    each, no database read). A failed batch leaves its UIDs without an
    address: the list still shows them, by UID."""
    unique = list(dict.fromkeys(uid for uid in uids if uid))
    found: dict[str, str] = {}
    for start in range(0, len(unique), 100):
        batch = unique[start:start + 100]
        try:
            result = auth.get_users([auth.UidIdentifier(uid) for uid in batch])
        except Exception as exc:
            logging.warning("account tier email batch failed category=%s", safe_exception(exc))
            continue
        for user in getattr(result, "users", None) or []:
            if getattr(user, "email", None):
                found[user.uid] = user.email
    return found


#: Stored tags above Free: Plus and Pro, "premium" is the historical Pro tag.
ELEVATED_TAGS = ("plus", "pro", "premium")


def elevated_uids(db=None) -> set[str]:
    """UIDs of every account above Free (the owner's widget counts them):
    one read per such account, a small, curated set."""
    db = db if db is not None else db_firestore
    query = db.collection(USERS_COLLECTION).where(filter=FieldFilter("tier", "in", list(ELEVATED_TAGS)))
    return {doc.id for doc in query.stream()}


def list_elevated_accounts(db=None) -> list[dict]:
    """Alle Konten oberhalb von Free. "premium" ist der historische Pro-Tag."""
    db = db if db is not None else db_firestore
    seen: dict[str, dict] = {}
    for tag in ELEVATED_TAGS:
        query = _where_equal(db.collection(USERS_COLLECTION), "tier", tag).limit(LIST_LIMIT)
        for doc in query.stream():
            if doc.id in seen:
                continue
            seen[doc.id] = _serialize(doc.id, doc.to_dict() or {})
    accounts = list(seen.values())
    accounts.sort(key=lambda item: (item["tier"], item["uid"]))
    accounts = accounts[:LIST_LIMIT]
    emails = emails_of(account["uid"] for account in accounts)
    for account in accounts:
        account["email"] = emails.get(account["uid"], "")
    return accounts


def list_connect_testers(db=None) -> list[dict]:
    db = db if db is not None else db_firestore
    query = _where_equal(db.collection(USERS_COLLECTION), "connect_tester", True).limit(LIST_LIMIT)
    accounts = sorted((_serialize(doc.id, doc.to_dict() or {}) for doc in query.stream()), key=lambda item: item["uid"])
    emails = emails_of(account["uid"] for account in accounts)
    return [{**account, "email": emails.get(account["uid"], "")} for account in accounts]


def list_recent_changes(limit: int = 25, db=None) -> list[dict]:
    db = db if db is not None else db_firestore
    query = (
        db.collection(AUDIT_COLLECTION)
        .order_by("changed_at", direction="DESCENDING")
        .limit(max(1, min(int(limit or 25), 100)))
    )
    entries = []
    for doc in query.stream():
        data = doc.to_dict() or {}
        changed_at = data.get("changed_at")
        entries.append({
            "uid": str(data.get("uid") or ""),
            "from_tier": normalize_tier(data.get("from_tier")),
            "to_tier": normalize_tier(data.get("to_tier")),
            # None: a change of the plan, not of the test group.
            "connect_tester": data.get("connect_tester"),
            "changed_by": str(data.get("changed_by") or ""),
            "note": str(data.get("note") or ""),
            "changed_at": changed_at.isoformat() if isinstance(changed_at, datetime) else "",
        })
    emails = emails_of(entry["uid"] for entry in entries)
    for entry in entries:
        entry["email"] = emails.get(entry["uid"], "")
    return entries


def delete_account_audit(uid: str, db=None) -> None:
    """Kontoloeschung: Protokollzeilen des Kontos loeschen.

    Zeilen, in denen das Konto nur als Admin (``changed_by``) steht, gehoeren
    zu anderen Konten und bleiben; die uid wird dort geleert.
    """
    db = db if db is not None else db_firestore
    collection = db.collection(AUDIT_COLLECTION)
    for doc in _where_equal(collection, "uid", uid).stream():
        collection.document(doc.id).delete()
    for doc in _where_equal(collection, "changed_by", uid).stream():
        collection.document(doc.id).set({"changed_by": ""}, merge=True)
