"""Apple's push service for the iPhone app (docs/ios-app.md, "Mitteilungen").

HTTP/2 with a token signed by the team's key (ES256). The phone gets the kind
and the chat's id like a browser does; the words are the app's own
(``loc-key``), and ``mutable-content`` lets it put in the title it keeps.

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
TOKEN_RE = re.compile(r"^[0-9a-f]{64,200}$")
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


def payload(kind: str, chat: str) -> dict:
    return {"aps": {"alert": {"title": "consens.io", "loc-key": f"push.{kind}"}, "sound": "default", "thread-id": chat,
                    "mutable-content": 1}, "kind": kind, "chat": chat}


def send(device: dict, *, kind: str, chat: str, topic: str, ttl: int, client: httpx.Client | None = None) -> str:
    """One attempt, answered as in ``web_push.send``."""
    settings, token = _settings(), str(device.get("token") or "")
    host = HOSTS.get(device.get("environment"))
    if settings is None or host is None or not TOKEN_RE.fullmatch(token):
        return REFUSED
    try:
        response = (client or _client()).post(
            f"https://{host}/3/device/{token}", content=json.dumps(payload(kind, chat), separators=(",", ":")).encode(),
            headers={"authorization": f"bearer {_provider_token(settings)}",
                     "apns-topic": os.environ.get("APNS_TOPIC", "").strip() or DEFAULT_TOPIC, "apns-push-type": "alert",
                     "apns-priority": "10", "apns-expiration": str(int(time.time()) + ttl), "apns-collapse-id": topic,
                     "content-type": "application/json"})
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
    return RETRY if response.status_code >= 500 else REFUSED
