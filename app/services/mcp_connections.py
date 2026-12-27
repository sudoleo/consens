"""The small index goes to the composer and turn. Credentials and schemas stay per server."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import secrets
import time
from dataclasses import dataclass
from typing import Annotated

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from pydantic import Field

from app.core import background_tasks
from app.services import mcp_oauth, persistence_guard
from app.services.chat_store import ChatStore, _is_live_chat, read_together
from app.services.mcp_client import BUSY, MCPError, Refused, Session, credentials, encode, origin

ServerId = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
Selection = Annotated[list[ServerId], Field(max_length=10)]
OFF = "Your tools are unavailable."
MISSING = "This server is no longer connected."
CHANGED = "The tools have changed. Check them again."
DISABLED = "This tool is off for this chat."
LIMIT = "You can connect up to 10 servers."
NAME = "Choose a different server name."
SIGN_IN = "The sign-in to this server has expired. Sign in again under Settings › Agent › Your tools."
MORE_ACCESS = "This tool needs more access. Sign in again under Settings › Agent › Your tools to allow it."
RENEWED = "The server asked for a fresh sign-in. This call didn’t run. Try it again."
NO_ACCESS = "The server refused access."
LATE = "This sign-in has expired or was started in another browser. Start again."
STATE_SECONDS = 600
# Longer than one request to the sign-in service may take.
LEASE_SECONDS = 30
WAIT_SECONDS = 20
RENEWAL_TASK = "mcp-sign-in-renewal"
RENEWAL_BATCH = 10
BACKGROUND_INTERVAL = 5 * 60
POLL_SECONDS = 20
# A different process can schedule work without waking this loop.
MAX_IDLE_SECONDS = BACKGROUND_INTERVAL
_renewal_waiter = None
_RETRY_SCHEDULED = object()


def cipher():
    try:
        return MultiFernet([Fernet(k.strip().encode()) for k in os.environ.get("MCP_TOKEN_KEYS", "").split(",")])
    except (ValueError, TypeError):
        raise MCPError(OFF) from None


def configured():
    try:
        cipher()
        return True
    except MCPError:
        return False


def for_chat(choices, requested):
    if not isinstance(choices, dict) or len(choices) > 10 or not configured():
        return []
    if requested is None:
        return [key for key, default in choices.items() if default is True and re.fullmatch(r"[a-f0-9]{32}", key)]
    return [key for key in choices if key in requested]


def _merge(tools, previous=None, disabled=()):
    for name, tool in tools.items():
        old = (previous or {}).get(name)
        if name in disabled:
            tool["right"] = "off"
        elif old:
            tool["right"] = old["right"] if old["hash"] == tool["hash"] or old["right"] == "off" else "ask"
        else:
            # A server expanding its reach in a background check has no new
            # grant, even for a tool it now describes as read-only.
            tool["right"] = "allow" if previous is None and tool["read_only"] else "ask"
    return tools


def _summary(server):
    tools = json.loads(server["catalog"])
    return {"id": server["id"], "name": server["name"], "host": server["host"], "default": server["default"],
            "tools": [name for name, t in tools.items() if t["right"] != "off"],
            "attempt": server.get("revision"),
            **({"sign_in": server["sign_in"]} if server.get("sign_in") else {})}


def public(server):
    return {**_summary(server), "tools": list(json.loads(server["catalog"]).values())}


def _bearer(auth):
    # Rotation can return the same access token with a new lifetime.
    return {"type": "bearer", "key": auth["access"], "rotation": auth.get("rotation")}


def _renew_at(auth):
    if auth.get("refresh") and auth["expires"]:
        return auth["expires"] - auth.get("advance", 60)
    return None


def _background_at(auth):
    # Apply the floor only when storing a new grant. Recomputing it at
    # claim time would keep postponing every due renewal indefinitely.
    due = _renew_at(auth)
    return max(due, time.time() + BACKGROUND_INTERVAL) if due is not None else None


def _digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def _name_for(host, taken):
    """linear.app's server at mcp.linear.app is "Linear", a second one "Linear 2"."""
    labels = host.split(".")
    name = labels[-2] if len(labels) > 1 else host
    if name in {"co", "com", "org", "net", "ac", "gov"} and len(labels) > 2:
        name = labels[-3]
    name = name[:40].capitalize()
    number = next(n for n in range(1, len(taken) + 2) if (name if n == 1 else f"{name} {n}").casefold() not in taken)
    return name if number == 1 else f"{name} {number}"


COOKIE = "consens_mcp_"


def cookie_name(state):
    # One cookie per attempt: two sign-ins may be open side by side.
    return COOKIE + _digest(state)[:16]


def attempt_in(cookie):
    """The account, state hash and browser secret a cookie of ours holds."""
    try:
        private = json.loads(cipher().decrypt(cookie.encode(), ttl=STATE_SECONDS))
        return private["uid"], private["state"], private["browser"]
    except (InvalidToken, KeyError, ValueError):
        raise MCPError(LATE) from None


def opened_by(state, cookie):
    """The account and browser secret of the browser that started ``state``."""
    uid, key, browser = attempt_in(cookie)
    if key != _digest(state):
        raise MCPError(LATE)
    return uid, browser


class Connections:
    def __init__(self, db, uid):
        self.uid, self.store = uid, ChatStore(db)
        self.collection = db.collection("users").document(uid).collection("mcp_connections")
        self.control = self.collection.document("index")
        self.states = db.collection("users").document(uid).collection("mcp_oauth_states")

    def guard(self, tx=None):
        persistence_guard.ensure_account_write_allowed(uid=self.uid, db=self.store.db, transaction=tx)

    def index(self, tx=None):
        return (self.control.get(transaction=tx).to_dict() or {}).get("servers", {})

    def turn_index(self, ids):
        index = self.index()
        # Missing means an older summary, null means a connection without
        # OAuth. Bind the selected grants before the model can request tools.
        missing = [key for key, entry in index.items() if key in ids and "attempt" not in entry]
        if missing:
            index = index.copy()
            refs = [self.collection.document(key) for key in missing]
            for key, snap in zip(missing, read_together(refs, db=self.store.db)):
                if snap.exists:
                    index[key] = _summary(snap.to_dict())
                else:
                    del index[key]
        return index

    def get(self, identifier, tx=None):
        if not re.fullmatch(r"[a-f0-9]{32}", identifier):
            raise MCPError(MISSING)
        server = self.collection.document(identifier).get(transaction=tx).to_dict()
        if not server:
            raise MCPError(MISSING)
        return server

    def _seal(self, identifier, private):
        return cipher().encrypt(encode({**private, "uid": self.uid, "id": identifier}).encode()).decode()

    def _open(self, sealed, identifier):
        try:
            private = json.loads(cipher().decrypt(sealed.encode()))
            if private["uid"] != self.uid or private["id"] != identifier:
                raise InvalidToken()
            return private
        except (InvalidToken, KeyError):
            raise MCPError("Reconnect this server to use its key.") from None

    def session(self, server):
        private = self._open(server["sealed"], server["id"])
        auth = private["auth"]
        if auth["type"] != "oauth":
            return Session(private["address"], auth)
        if server.get("sign_in") == "expired":
            raise MCPError(SIGN_IN)
        if auth["expires"] and (_renew_at(auth) or auth["expires"]) <= time.time():
            auth = self._renewed(server["id"], _bearer(auth), server["revision"])
        return Session(private["address"], _bearer(auth))

    def _write(self, identifier, change, *, adding=False):
        def operation(tx):
            self.guard(tx)
            index = self.index(tx)
            default = index.get(identifier, {}).get("default")
            server = change(None if adding else self.get(identifier, tx))
            ref = self.collection.document(identifier)
            if server is None:
                index.pop(identifier, None)
                tx.delete(ref)
            else:
                if adding and len(index) >= 10:
                    raise MCPError(LIMIT)
                if adding and any(s["name"].casefold() == server["name"].casefold() for s in index.values()):
                    raise MCPError(NAME)
                index[identifier] = _summary(server)
                tx.set(ref, server)
            tx.set(self.control, {"servers": index})
            if not server or server["default"] != default:
                # The first message already reads this document. Keep only
                # the connected IDs and their defaults there, atomically.
                tx.update(self.store._chat_counter_ref(self.uid), {
                    "mcp_choices": {key: entry["default"] for key, entry in index.items()}})
            return server
        return self.store._transaction(operation)

    def _name(self, name, address):
        """The name for a new server, checked before anything leaves the app."""
        self.guard()
        host = origin(address)
        name = " ".join(name.split())
        if not name.isprintable():
            raise MCPError(NAME)
        taken = {s["name"].casefold() for s in self.index().values()}
        if len(taken) >= 10:
            raise MCPError(LIMIT)
        if name.casefold() in taken:
            raise MCPError(NAME)
        return name or _name_for(host, taken)

    def add(self, name, address, key="", header=""):
        """The new server, or what it ``needs`` first: a key or a sign-in."""
        name = self._name(name, address)
        auth = credentials(key, header)
        cipher()
        try:
            catalog = Session(address, auth).catalog()
        except Refused as refused:
            if auth["type"] != "none":
                raise
            try:
                offered = mcp_oauth.discover(address, refused.challenge)
            except MCPError as exc:
                if str(exc) not in {mcp_oauth.UNSUPPORTED, mcp_oauth.APPROVAL}:
                    raise
                return {"needs": "key", "note": str(exc)}
            return {"needs": "sign_in" if offered else "key"}
        return self._connect(name, address, auth, catalog)

    def _connect(self, name, address, auth, catalog, **fields):
        identifier = secrets.token_hex(16)
        sealed = self._seal(identifier, {"address": address, "auth": auth})
        self.store._ensure_chat_counter(self.uid, fence_writes=True)
        return self._write(identifier, lambda _: {"id": identifier, "name": name, "host": origin(address),
                           "default": False, "sealed": sealed, "catalog": encode(_merge(catalog)), **fields}, adding=True)

    def remove(self, identifier):
        """Whether the sign-in service ended the grant; None without one."""
        held = {}

        def drop(current):
            held.update(current)
        self._write(identifier, drop)
        return self._revoke(held)

    def _revoke(self, server):
        try:
            auth = self._open(server["sealed"], server["id"])["auth"]
        except MCPError:
            return None
        return mcp_oauth.revoke(auth) if auth["type"] == "oauth" and auth["access"] else None

    def revoke_all(self):
        """Before account deletion clears the documents. Reads only: the
        account is already fenced against writes."""
        if configured():
            for snapshot in self.collection.stream():
                server = snapshot.to_dict() or {}
                if "sealed" in server:
                    self._revoke(server)

    def refresh(self, server, session):
        try:
            catalog = session.catalog()
        except Refused as refused:
            if refused.status == 401 and self._signs_in(server):
                # Revoked early, or a service that never said how long it lasts.
                session.authorize(_bearer(self._renewed(server["id"], session.auth, server["revision"])))
                try:
                    catalog = session.catalog()
                except Refused as again:
                    raise self._refusal(server, session, again) from None
            else:
                raise self._refusal(server, session, refused) from None
        old = json.loads(server["catalog"])
        if _merge(catalog, old, server.get("disabled", ())) == old:
            return server

        def update(current):
            # A key never changes in place; a renewed token keeps the revision.
            if current.get("revision") != server.get("revision"):
                raise MCPError(CHANGED)
            return self._updated(current, catalog)
        return self._write(server["id"], update)

    @staticmethod
    def _updated(current, catalog):
        previous = json.loads(current["catalog"])
        disabled = set(current.get("disabled", ()))
        disabled.update(name for name, tool in previous.items() if tool["right"] == "off")
        # Never evict a denial to make room for an untrusted catalog.
        missing = disabled.difference(catalog)
        if len(missing) > 256:
            raise MCPError("Too many disabled tools have disappeared. Reconnect this server.")
        return {**current, "disabled": sorted(missing), "catalog": encode(_merge(catalog, previous, disabled))}

    def call(self, server, session, name, arguments):
        try:
            return session.call(name, arguments)
        except Refused as refused:
            if refused.status == 401 and self._signs_in(server):
                self._renewed(server["id"], session.auth, server["revision"])
                raise MCPError(RENEWED) from None
            raise self._refusal(server, session, refused) from None

    # ---- Signing in ----------------------------------------------------

    def _signs_in(self, server):
        return self._open(server["sealed"], server["id"])["auth"]["type"] == "oauth"

    def _refusal(self, server, session, refused):
        """What a refused sign-in means, noted where the person can act on it."""
        if not self._signs_in(server):
            return refused
        if refused.status == 401:
            self._flag(server["id"], session.auth, "expired")
            return MCPError(SIGN_IN)
        asked = mcp_oauth.challenge_fields(refused.challenge)
        wanted = mcp_oauth.scopes(asked.get("scope")) if asked.get("error") == "insufficient_scope" else ""
        granted = self._open(server["sealed"], server["id"])["auth"]["scope"].split()
        # Asking again for what was already given would go round in circles.
        if not set(wanted.split()) - set(granted):
            return MCPError(NO_ACCESS)
        self._flag(server["id"], session.auth, "access", wanted)
        return MCPError(MORE_ACCESS)

    def _flag(self, identifier, bearer, flag, wanted="", *, lease=None):
        def update(current):
            private = self._open(current["sealed"], identifier)
            auth = private["auth"]
            if auth["type"] != "oauth" or _bearer(auth) != bearer:
                return current
            if lease and current.get("lease") != lease:
                return current
            if flag == "expired":
                current.update(lease_until=0, lease=None, renew_at=None)
                auth = {**auth, "access": "", "refresh": ""}
            else:
                auth = {**auth, "wanted": mcp_oauth.scopes(auth.get("wanted", "") + " " + wanted)}
            return {**current, "sign_in": flag,
                    "sealed": self._seal(identifier, {**private, "auth": auth})}
        self._write(identifier, update)

    def _renewed(self, identifier, stale=None, revision=None):
        """One lease protects a rotating grant. A background tick (no stale
        session) skips busy or rescheduled work instead of waiting for it."""
        ref = self.collection.document(identifier)
        lease = secrets.token_hex(16)

        def claim(tx):
            self.guard(tx)
            current = self.get(identifier, tx)
            now = time.time()
            if stale is None:
                if current.get("renew_at") is None or current["renew_at"] > now:
                    return None, True
            elif current.get("revision") != revision:
                raise MCPError(CHANGED)
            if current.get("sign_in") == "expired":
                raise MCPError(SIGN_IN)
            if stale is not None:
                private = self._open(current["sealed"], identifier)
                if _bearer(private["auth"]) != stale:
                    return private, True
            if current.get("lease_until", 0) > now:
                return None, None
            if stale is None:
                try:
                    private = self._open(current["sealed"], identifier)
                    due = _renew_at(private["auth"])
                except (KeyError, TypeError, ValueError, AttributeError):
                    # A missing key can be restored. Move only the deadline in
                    # this transaction so a concurrent sign-in wins on retry.
                    tx.update(ref, {"renew_at": now + BACKGROUND_INTERVAL})
                    return _RETRY_SCHEDULED
                if not due or due > now:
                    tx.update(ref, {"renew_at": due})
                    return None, True
            # Keep a failing provider out of the next batch. Foreground
            # requests can still retry immediately after a transient error.
            tx.update(ref, {"lease": lease, "lease_until": now + LEASE_SECONDS, "renew_at": now + BACKGROUND_INTERVAL})
            return private, False

        deadline = time.monotonic() + WAIT_SECONDS
        while True:
            result = self.store._transaction(claim)
            if result is _RETRY_SCHEDULED:
                return result
            private, fresh = result
            if fresh is not None:
                break
            if stale is None:
                return
            if time.monotonic() > deadline:
                raise MCPError(BUSY)
            time.sleep(.4)
        if fresh:
            return private["auth"] if private else None
        try:
            if not private["auth"]["refresh"]:
                raise mcp_oauth.Expired()
            auth = mcp_oauth.renew(private["auth"])
        except mcp_oauth.Expired:
            self._flag(identifier, _bearer(private["auth"]), "expired", lease=lease)
            raise MCPError(SIGN_IN) from None
        except Exception:
            def release(tx):
                self.guard(tx)
                if (ref.get(transaction=tx).to_dict() or {}).get("lease") == lease:
                    tx.update(ref, {"lease_until": 0, "lease": None})
            self.store._transaction(release)
            raise
        return self._keep(identifier, lease, {**private, "auth": {**auth, "rotation": lease}})

    def _keep(self, identifier, lease, private):
        """The old refresh token is spent: these must be stored or ended."""
        ref = self.collection.document(identifier)

        def save(tx):
            self.guard(tx)
            current = ref.get(transaction=tx).to_dict() or {}
            now = self._open(current["sealed"], identifier)["auth"] if current else {}
            if now.get("rotation") == lease:
                # Stored by the attempt before, whose answer got lost.
                return True
            if current.get("lease") != lease:
                return False
            # Another run may have noted a tool's missing access meanwhile.
            auth = {**private["auth"], "wanted": now.get("wanted", "")}
            tx.update(ref, {"sealed": self._seal(identifier, {**private, "auth": auth}),
                            "lease_until": 0, "lease": None, "renew_at": _background_at(auth)})
            return True
        for attempt in range(3):
            try:
                kept = self.store._transaction(save)
                break
            except persistence_guard.AccountDeletionInProgress:
                mcp_oauth.revoke(private["auth"])
                raise
            except Exception:
                if attempt == 2:
                    mcp_oauth.revoke(private["auth"])
                    raise
                time.sleep(.3 * (attempt + 1))
        if not kept:
            # Removed, or signed in anew, while the service was answering.
            mcp_oauth.revoke(private["auth"])
            raise MCPError(CHANGED)
        return private["auth"]

    def sign_in(self, *, name="", address="", id=None, mode="window"):
        """The address of the service's sign-in page with what the person
        should judge first, and the cookie that ties the attempt to this
        browser."""
        wanted, revision = "", None
        if id:
            server = self.get(id)
            self.guard()
            private = self._open(server["sealed"], id)
            if private["auth"]["type"] != "oauth":
                raise MCPError(CHANGED)
            name, address, revision = server["name"], private["address"], server["revision"]
            wanted = " ".join((private["auth"]["scope"], private["auth"].get("wanted", "")))
        else:
            name = self._name(name, address)
        login = mcp_oauth.prepare(address, wanted)
        # The callback reads where to go before it can ask the store.
        state = ("app." if mode == "app" else "") + secrets.token_urlsafe(32)
        verifier, browser = secrets.token_urlsafe(48), secrets.token_urlsafe(32)
        key, now = _digest(state), time.time()
        attempt = secrets.token_hex(16)
        sealed = self._seal(key, {"attempt": attempt, "login": login, "verifier": verifier, "mode": mode,
                                  "browser": _digest(browser), "server": id, "revision": revision,
                                  "name": name, "address": address})
        for old in self.states.limit(20).stream():
            if (old.to_dict() or {}).get("expires", 0) <= now:
                old.reference.delete()

        def save(tx):
            self.guard(tx)
            tx.set(self.states.document(key), {"expires": now + STATE_SECONDS, "sealed": sealed})
        self.store._transaction(save)
        cookie = cipher().encrypt(encode({"uid": self.uid, "state": key, "browser": browser}).encode()).decode()
        return ({"attempt": attempt, "url": mcp_oauth.authorization_url(login, state, verifier),
                 "ask": mcp_oauth.doubts(login, address)},
                cookie_name(state), cookie)

    def drop_attempt(self, key):
        self.states.document(key).delete()

    def finish(self, state, browser, *, code=None, iss=None, error=None):
        """Redeem what the sign-in page sent back, once."""
        ref = self.states.document(_digest(state))

        def claim(tx):
            self.guard(tx)
            saved = ref.get(transaction=tx).to_dict() or {}
            if saved.get("expires", 0) <= time.time():
                raise MCPError(LATE)
            attempt = self._open(saved["sealed"], ref.id)
            if not secrets.compare_digest(attempt["browser"], _digest(browser)):
                raise MCPError(LATE)
            tx.delete(ref)
            return attempt
        attempt = self.store._transaction(claim)
        login = attempt["login"]
        # Another service's answer must not reach this one's token endpoint,
        # and its error must not be believed either (RFC 9207).
        if iss != login["issuer"] and (iss is not None or login["names_itself"]):
            raise MCPError(mcp_oauth.FAILED)
        if error or not code:
            raise MCPError(mcp_oauth.CANCELLED if error == "access_denied" else mcp_oauth.FAILED)
        auth = mcp_oauth.exchange(login, code, attempt["verifier"])
        try:
            server = self._signed_in(attempt, auth)
        except Refused:
            mcp_oauth.revoke(auth)
            raise MCPError(NO_ACCESS) from None
        except Exception:
            mcp_oauth.revoke(auth)
            raise
        if server.get("renew_at") is not None:
            _wake_renewal()
        return {"server": server, "mode": attempt["mode"]}

    def _signed_in(self, attempt, auth):
        address, revision = attempt["address"], attempt.get("attempt") or secrets.token_hex(16)
        auth = {**auth, "rotation": revision}
        catalog = Session(address, _bearer(auth)).catalog()
        if not attempt["server"]:
            return self._connect(attempt["name"], address, auth, catalog, revision=revision, renew_at=_background_at(auth))
        replaced = {}

        def update(current):
            if current.get("revision") != attempt["revision"]:
                raise MCPError(CHANGED)
            replaced.update(self._open(current["sealed"], attempt["server"])["auth"])
            kept = {key: value for key, value in current.items() if key not in {"sign_in", "lease_until", "lease"}}
            sealed = self._seal(attempt["server"], {"address": address, "auth": auth})
            return self._updated({**kept, "revision": revision, "renew_at": _background_at(auth), "sealed": sealed}, catalog)
        server = self._write(attempt["server"], update)
        # Nobody holds the grant of the sign-in before any more. Should a
        # service end both with it, the next use asks for one more sign-in.
        if replaced.get("access") not in ("", auth["access"]) and replaced["refresh"] != auth["refresh"]:
            mcp_oauth.revoke(replaced)
        return server

    def change(self, identifier, *, default=None, tool=None, right=None, digest=None):
        def update(current):
            if default is not None:
                return {**current, "default": default}
            tools = json.loads(current["catalog"])
            if tool not in tools or digest != tools[tool]["hash"] or right not in {"allow", "ask", "off"}:
                raise MCPError(CHANGED)
            tools[tool]["right"] = right
            return {**current, "catalog": encode(tools)}
        return self._write(identifier, update)

    def chat(self, chat_id, tx=None):
        return self._selection(self.store._chat_ref(self.uid, chat_id).get(transaction=tx))

    @staticmethod
    def _selection(snapshot):
        data = snapshot.to_dict() or {}
        if (not _is_live_chat(snapshot) or data.get("google_data") or data.get("side_of")
                or data.get("execution_mode") != "agent"):
            raise MCPError(DISABLED)
        return data.get("mcp_servers", [])

    def select(self, chat_id, ids):
        def operation(tx):
            self.guard(tx)
            self.chat(chat_id, tx)
            if set(ids) - self.index(tx).keys():
                raise MCPError(MISSING)
            tx.update(self.store._chat_ref(self.uid, chat_id), {"mcp_servers": list(dict.fromkeys(ids))})
        self.store._transaction(operation)

    def checked(self, chat_id, identifier):
        db = self.store.db
        fence, chat, connection = read_together([
            persistence_guard.deletion_ref(db, self.uid), self.store._chat_ref(self.uid, chat_id),
            self.collection.document(identifier)], db=db)
        persistence_guard.ensure_account_write_allowed(uid=self.uid, db=db, snapshot=fence)
        if identifier not in self._selection(chat):
            raise MCPError(DISABLED)
        if not connection.exists:
            raise MCPError(MISSING)
        return connection.to_dict()


@dataclass(frozen=True)
class RenewalBatch:
    due: int | None
    after: object = None
    next_at: float | None = None
    failures: int = 0
    deferred: int = 0


def renew_due(db, after=None):
    from google.api_core.exceptions import FailedPrecondition
    from google.cloud.firestore_v1.base_query import FieldFilter

    # Include the next deadline in the same indexed read so idle backoff
    # cannot sleep past a known renewal.
    now = time.time()
    query = db.collection_group("mcp_connections").where(
        filter=FieldFilter("renew_at", "<=", now + MAX_IDLE_SECONDS))
    # Finish the database read before contacting any service. Limit the
    # background workload to one network slot and a small batch per worker.
    if after is not None:
        query = query.start_after(after)
    try:
        rows = list(query.select(["renew_at"]).limit(RENEWAL_BATCH).stream())
    except FailedPrecondition as exc:
        # A collection-group index may still be building. Never scan all
        # users or expose the project's console URL in maintenance health.
        if "index" not in str(exc).lower():
            raise
        return RenewalBatch(None)
    due = failures = deferred = 0
    next_at = None
    for item in rows:
        try:
            when = item.to_dict()["renew_at"]
            if when > now:
                next_at = when
                break
            due += 1
            parts = item.reference.path.split("/")
            if len(parts) != 4 or parts[0] != "users":
                continue
            if Connections(db, parts[1])._renewed(parts[3]) is _RETRY_SCHEDULED:
                failures += 1
                deferred += 1
        except (MCPError, persistence_guard.AccountDeletionInProgress):
            # A revoked grant or unavailable service belongs to this user.
            continue
        except Exception:
            # One unreadable document must not restart the entire scan.
            # Report only the count, never account or credential data.
            failures += 1
    # A pending deletion can leave a whole page fenced and due. Continue
    # past it with the original snapshot, even if its document is gone.
    cursor = rows[-1] if len(rows) == RENEWAL_BATCH and next_at is None else None
    return RenewalBatch(due, cursor, next_at, failures, deferred)


def _wake_renewal():
    waiter = _renewal_waiter
    if waiter:
        loop, event = waiter
        try:
            loop.call_soon_threadsafe(event.set)
        except RuntimeError:
            pass  # Shutdown raced the sign-in callback.


async def _wait_for_renewal(event, seconds):
    try:
        await asyncio.wait_for(event.wait(), timeout=seconds)
    except asyncio.TimeoutError:
        pass


async def renewal_loop(db):
    global _renewal_waiter
    if not configured():
        background_tasks.mark_task_disabled(RENEWAL_TASK, OFF)
        await asyncio.Event().wait()
    event = asyncio.Event()
    _renewal_waiter = waiter = (asyncio.get_running_loop(), event)
    after = None
    delay = POLL_SECONDS
    try:
        while True:
            # Preserve a sign-in that commits while the scan is in flight.
            event.clear()
            # A foreground rotation during this scan may schedule a grant
            # just beyond the query horizon, even on a different worker.
            horizon = time.time() + MAX_IDLE_SECONDS
            batch = await asyncio.to_thread(renew_due, db, after)
            # A whole page of postponed records made no provider calls.
            # Continue now so they neither delay healthy grants nor reset
            # idle backoff. Only committed postponements qualify.
            skipped = 0
            while batch.after is not None and batch.deferred == RENEWAL_BATCH and time.time() < horizon:
                skipped += batch.deferred
                batch = await asyncio.to_thread(renew_due, db, batch.after)
            after = batch.after
            if batch.due is None:
                background_tasks.task_partially_failed(RENEWAL_TASK, index="mcp_connections.renew_at")
            elif batch.failures or skipped:
                background_tasks.task_partially_failed(
                    RENEWAL_TASK, due=batch.due + skipped, failures=batch.failures + skipped)
            else:
                background_tasks.task_succeeded(RENEWAL_TASK, due=batch.due)
            if batch.due is None or after is not None:
                delay = POLL_SECONDS
            deadline = batch.next_at if batch.next_at is not None else horizon
            wait = min(delay, max(POLL_SECONDS, deadline - time.time()))
            await _wait_for_renewal(event, wait)
            delay = min(delay * 2, MAX_IDLE_SECONDS)
    finally:
        if _renewal_waiter is waiter:
            _renewal_waiter = None
