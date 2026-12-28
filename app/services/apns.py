"""Apple's push service for the iPhone app (docs/ios-app.md, "Mitteilungen").

HTTP/2 with a token signed by the team's key (ES256). The phone gets the kind
and the chat's id like a browser does; the words are the app's own
(``loc-key``). ``mutable-content`` would let an extension of the app change
them; it has none, so nothing of the chat is ever shown. The display on the
Lock Screen (``send_live``) does name the chats (live_board.py).

Off without ``APNS_KEY_ID``, ``APNS_TEAM_ID`` and ``APNS_PRIVATE_KEY`` (the
text of the .p8 file). ``APNS_TOPIC`` is the app's bundle id.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from functools import lru_cache

import httpx
import jwt
from cryptography.hazmat.primitives import serialization

from app.services.web_push import GONE, REFUSED, RETRY, SENT, TIMEOUT

HOSTS = {"production": "api.push.apple.com", "development": "api.sandbox.push.apple.com"}
DEFAULT_TOPIC = "io.consens.app"
TOKEN_RE = re.compile(r"^[0-9a-f]{64,400}$")
# Apple refuses a token older than an hour and one renewed more often than
# every 20 minutes.
PROVIDER_TOKEN_SECONDS = 40 * 60
# The token is no device's any more, or never was one of this environment.
DEAD_REASONS = frozenset({"BadDeviceToken", "Unregistered", "ExpiredToken"})

_lock = threading.Lock()
_token: dict = {}


def _settings() -> tuple[str, str, str] | None:
    # A dashboard may keep the key on one line, with \n for its line breaks.
    values = tuple(os.environ.get(name, "").strip().replace("\\n", "\n")
                   for name in ("APNS_KEY_ID", "APNS_TEAM_ID", "APNS_PRIVATE_KEY"))
    return values if all(values) and _key(values[2]) is not None else None


@lru_cache(maxsize=2)
def _key(pem: str):
    try:
        return serialization.load_pem_private_key(pem.encode("ascii"), password=None)
    except (ValueError, TypeError, UnicodeEncodeError):
        logging.error("APNs key is unusable")
        return None


def configured() -> bool:
    return _settings() is not None


def _provider_token(settings) -> str:
    key_id, team_id, pem = settings
    now = time.time()
    with _lock:
        if _token.get("key") != (key_id, team_id) or now - _token["at"] >= PROVIDER_TOKEN_SECONDS:
            _token.update(key=(key_id, team_id), at=now, value=jwt.encode(
                {"iss": team_id, "iat": int(now)}, _key(pem), algorithm="ES256", headers={"kid": key_id}))
        return _token["value"]


@lru_cache(maxsize=1)
def _client() -> httpx.Client:
    return httpx.Client(http2=True, timeout=TIMEOUT, follow_redirects=False)


def payload(kind: str, chat: str, words: str = "") -> dict:
    said = {"body": words} if words else {"loc-key": f"push.{kind}"}
    return {"aps": {"alert": {"title": "consens.io", **said}, "sound": "default", "thread-id": chat,
                    "mutable-content": 1}, "kind": kind, "chat": chat}


def send(device: dict, *, kind: str, chat: str, topic: str, ttl: int, words: str = "",
         client: httpx.Client | None = None) -> str:
    """One attempt, answered as in ``web_push.send``."""
    return _post(device, payload(kind, chat, words), {"apns-push-type": "alert", "apns-collapse-id": topic}, ttl=ttl, client=client)


# Longer than iOS keeps a display.
END_TTL = 12 * 3600


def send_live(device: dict, *, event: str, content: dict, stale: int, urgent: bool, keep: int = 0) -> str:
    """The same for a display on the Lock Screen (live_board.py, live_activity.py).
    One that ended stays for ``keep`` more seconds."""
    now = int(time.time())
    aps = {"timestamp": now, "event": event, "content-state": content}
    aps |= {"dismissal-date": now + keep} if event == "end" else {"stale-date": now + stale}
    # Out of reach for long, the phone still has to hear of the end.
    return _live(device, aps, ttl=END_TTL if event == "end" else stale, priority="10" if urgent else "5")


def start_live(device: dict, *, key: str, content: dict, stale: int, ttl: int) -> str:
    """Begins a display on a phone whose app may be closed; ``device`` holds the
    phone's address for that. The app hands in the new display's own with ``key``."""
    now = int(time.time())
    kind = "waiting" if content.get("waiting") else "running"
    # iOS begins none without an alert. Without a sound it only lights up.
    alert = {"title": "consens.io", "body": {"loc-key": f"push.{kind}"}}
    return _live(device, {"timestamp": now, "event": "start", "content-state": content, "stale-date": now + stale, "alert": alert,
                          "attributes-type": "RunsActivity", "attributes": {"key": key}, "input-push-token": 1}, ttl=ttl)


def _live(device: dict, aps: dict, *, ttl: int, priority: str = "10") -> str:
    return _post(device, {"aps": aps}, {"apns-push-type": "liveactivity"}, ttl=ttl, suffix=".push-type.liveactivity", priority=priority)


def _post(device: dict, message: dict, headers: dict, *, ttl: int, suffix: str = "", priority: str = "10",
          client: httpx.Client | None = None) -> str:
    settings, token = _settings(), str(device.get("token") or "")
    host = HOSTS.get(device.get("environment"))
    if settings is None or host is None or not TOKEN_RE.fullmatch(token):
        return REFUSED
    try:
        response = (client or _client()).post(
            # As UTF-8: escaped, an emoji in a chat's name takes three times the room.
            f"https://{host}/3/device/{token}", content=json.dumps(message, separators=(",", ":"), ensure_ascii=False).encode(),
            headers={"authorization": f"bearer {_provider_token(settings)}",
                     "apns-topic": (os.environ.get("APNS_TOPIC", "").strip() or DEFAULT_TOPIC) + suffix,
                     "apns-priority": priority, "apns-expiration": str(int(time.time()) + ttl),
                     "content-type": "application/json", **headers})
    except httpx.HTTPError:
        return RETRY
    if response.status_code == 200:
        return SENT
    try:
        said = response.json().get("reason")
    except (ValueError, AttributeError):
        said = None
    reason = said if isinstance(said, str) and re.fullmatch(r"[A-Za-z]{1,40}", said) else ""
    if response.status_code == 410 or reason in DEAD_REASONS:
        return GONE
    logging.warning("APNs refused status=%s reason=%s", response.status_code, reason)
    if reason == "ExpiredProviderToken":
        with _lock:
            _token.clear()
        return RETRY
    return RETRY if response.status_code >= 500 or response.status_code == 429 else REFUSED
