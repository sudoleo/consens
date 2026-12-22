"""The small index goes to the composer and turn. Credentials and schemas stay per server."""
from __future__ import annotations

import json
import os
import re
import secrets
from typing import Annotated

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from pydantic import Field

from app.services import persistence_guard
from app.services.chat_store import ChatStore, _is_live_chat, read_together
from app.services.mcp_client import MCPError, Session, credentials, encode, origin

ServerId = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
Selection = Annotated[list[ServerId], Field(max_length=10)]
OFF = "Your tools are unavailable."
MISSING = "This server is no longer connected."
CHANGED = "The tools have changed. Check them again."
DISABLED = "This tool is off for this chat."
LIMIT = "You can connect up to 10 servers."
NAME = "Choose a different server name."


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
            "tools": [name for name, t in tools.items() if t["right"] != "off"]}


def public(server):
    return {**_summary(server), "tools": list(json.loads(server["catalog"]).values())}


class Connections:
    def __init__(self, db, uid):
        self.uid, self.store = uid, ChatStore(db)
        self.collection = db.collection("users").document(uid).collection("mcp_connections")
        self.control = self.collection.document("index")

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

    def session(self, server):
        try:
            private = json.loads(cipher().decrypt(server["sealed"].encode()))
            if private["uid"] != self.uid or private["id"] != server["id"]:
                raise InvalidToken()
            return Session(private["address"], private["auth"])
        except (InvalidToken, KeyError):
            raise MCPError("Reconnect this server to use its key.") from None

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

    def add(self, name, address, key="", header=""):
        self.guard()
        name = " ".join(name.split())
        if not name or not name.isprintable():
            raise MCPError(NAME)
        host = origin(address)
        auth = credentials(key, header)
        identifier = secrets.token_hex(16)
        sealed = cipher().encrypt(encode({"uid": self.uid, "id": identifier, "address": address, "auth": auth}).encode())
        index = self.index()
        if len(index) >= 10:
            raise MCPError(LIMIT)
        if any(s["name"].casefold() == name.casefold() for s in index.values()):
            raise MCPError(NAME)
        tools = _merge(Session(address, auth).catalog())
        self.store._ensure_chat_counter(self.uid, fence_writes=True)
        return self._write(identifier, lambda _: {"id": identifier, "name": name, "host": host,
                           "default": False, "sealed": sealed.decode(), "catalog": encode(tools)}, adding=True)

    def remove(self, identifier):
        self._write(identifier, lambda _: None)

    def refresh(self, server, session):
        catalog = session.catalog()
        old = json.loads(server["catalog"])
        if _merge(catalog, old, server.get("disabled", ())) == old:
            return server

        def update(current):
            if current["sealed"] != server["sealed"]:
                raise MCPError(CHANGED)
            previous = json.loads(current["catalog"])
            disabled = set(current.get("disabled", ()))
            disabled.update(name for name, tool in previous.items() if tool["right"] == "off")
            # Never evict a denial to make room for an untrusted catalog.
            missing = disabled.difference(catalog)
            if len(missing) > 256:
                raise MCPError("Too many disabled tools have disappeared. Reconnect this server.")
            return {**current, "disabled": sorted(missing), "catalog": encode(_merge(catalog, previous, disabled))}
        return self._write(server["id"], update)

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
