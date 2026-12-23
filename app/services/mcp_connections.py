"""The small index goes to the composer and turn. Credentials and schemas stay per server."""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import time
from typing import Annotated

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from pydantic import Field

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
            **({"sign_in": server["sign_in"]} if server.get("sign_in") else {})}


def public(server):
    return {**_summary(server), "tools": list(json.loads(server["catalog"]).values())}


def _bearer(auth):
    return {"type": "bearer", "key": auth["access"]}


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
        if auth["expires"] and auth["expires"] <= time.time() + 60:
            auth = self._renewed(server["id"], auth["access"])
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
                session.authorize(_bearer(self._renewed(server["id"], session.auth["key"])))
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
                self._renewed(server["id"], session.auth["key"])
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
            self._flag(server["id"], session.auth["key"], "expired")
            return MCPError(SIGN_IN)
        asked = mcp_oauth.challenge_fields(refused.challenge)
        wanted = mcp_oauth.scopes(asked.get("scope")) if asked.get("error") == "insufficient_scope" else ""
        granted = self._open(server["sealed"], server["id"])["auth"]["scope"].split()
        # Asking again for what was already given would go round in circles.
        if not set(wanted.split()) - set(granted):
            return MCPError(NO_ACCESS)
        self._flag(server["id"], session.auth["key"], "access", wanted)
        return MCPError(MORE_ACCESS)

    def _flag(self, identifier, token, flag, wanted=""):
        def update(current):
            private = self._open(current["sealed"], identifier)
            auth = private["auth"]
            if auth["type"] != "oauth" or auth["access"] != token:
                return current
            if flag == "expired":
                auth = {**auth, "access": "", "refresh": ""}
            else:
                auth = {**auth, "wanted": mcp_oauth.scopes(auth.get("wanted", "") + " " + wanted)}
            return {**current, "sign_in": flag,
                    "sealed": self._seal(identifier, {**private, "auth": auth})}
        self._write(identifier, update)

    def _renewed(self, identifier, stale):
        """Credentials newer than the access token ``stale``.

        A service that rotates refresh tokens takes the second use of one for
        theft and ends the grant. So one run at a time renews, under a lease
        in the document; the others wait for what it stored."""
        ref = self.collection.document(identifier)

        def claim(tx):
            self.guard(tx)
            current = self.get(identifier, tx)
            if current.get("sign_in") == "expired":
                raise MCPError(SIGN_IN)
            private = self._open(current["sealed"], identifier)
            if private["auth"]["access"] != stale:
                return private, True
            if current.get("lease_until", 0) > time.time():
                return private, None
            if private["auth"]["refresh"]:
                tx.update(ref, {"lease_until": time.time() + LEASE_SECONDS})
            return private, False

        deadline = time.monotonic() + WAIT_SECONDS
        while True:
            private, fresh = self.store._transaction(claim)
            if fresh is not None:
                break
            if time.monotonic() > deadline:
                raise MCPError(BUSY)
            time.sleep(.4)
        if fresh:
            return private["auth"]
        try:
            if not private["auth"]["refresh"]:
                raise mcp_oauth.Expired()
            auth = mcp_oauth.renew(private["auth"])
        except mcp_oauth.Expired:
            self._flag(identifier, stale, "expired")
            raise MCPError(SIGN_IN) from None
        except Exception:
            def release(tx):
                self.guard(tx)
                if ref.get(transaction=tx).exists:
                    tx.update(ref, {"lease_until": 0})
            self.store._transaction(release)
            raise
        return self._keep(identifier, stale, {**private, "auth": auth})

    def _keep(self, identifier, stale, private):
        """The old refresh token is spent: these must be stored or ended."""
        ref = self.collection.document(identifier)

        def save(tx):
            self.guard(tx)
            current = ref.get(transaction=tx).to_dict()
            now = self._open(current["sealed"], identifier)["auth"] if current else {}
            if now and (now["access"], now["refresh"]) == (private["auth"]["access"], private["auth"]["refresh"]):
                # Stored by the attempt before, whose answer got lost.
                return True
            if now.get("access") != stale:
                return False
            # Another run may have noted a tool's missing access meanwhile.
            auth = {**private["auth"], "wanted": now.get("wanted", "")}
            tx.update(ref, {"sealed": self._seal(identifier, {**private, "auth": auth}), "lease_until": 0})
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
        sealed = self._seal(key, {"login": login, "verifier": verifier, "browser": _digest(browser), "mode": mode,
                                  "server": id, "revision": revision, "name": name, "address": address})
        for old in self.states.limit(20).stream():
            if (old.to_dict() or {}).get("expires", 0) <= now:
                old.reference.delete()

        def save(tx):
            self.guard(tx)
            tx.set(self.states.document(key), {"expires": now + STATE_SECONDS, "sealed": sealed})
        self.store._transaction(save)
        cookie = cipher().encrypt(encode({"uid": self.uid, "state": key, "browser": browser}).encode()).decode()
        return ({"url": mcp_oauth.authorization_url(login, state, verifier), "ask": mcp_oauth.doubts(login, address)},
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
        return {"server": server, "mode": attempt["mode"]}

    def _signed_in(self, attempt, auth):
        address, revision = attempt["address"], secrets.token_hex(16)
        catalog = Session(address, _bearer(auth)).catalog()
        if not attempt["server"]:
            return self._connect(attempt["name"], address, auth, catalog, revision=revision)
        replaced = {}

        def update(current):
            if current.get("revision") != attempt["revision"]:
                raise MCPError(CHANGED)
            replaced.update(self._open(current["sealed"], attempt["server"])["auth"])
            kept = {key: value for key, value in current.items() if key not in {"sign_in", "lease_until"}}
            return self._updated({**kept, "revision": revision, "sealed": self._seal(
                attempt["server"], {"address": address, "auth": auth})}, catalog)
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
