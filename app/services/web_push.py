"""Web Push without a library: RFC 8291 (encryption) and RFC 8292 (VAPID).

One request to the push service the browser itself chose. That address comes
from a browser, so only the known services count (``SERVICES``), when a
device signs on and again before every request: anything else would let an
account make this server call any address.

Off, and invisible in the app, without both keys (``WEB_PUSH_PUBLIC_KEY``,
``WEB_PUSH_PRIVATE_KEY``; ``scripts/push_keys.py`` makes a pair).
"""

from __future__ import annotations

import base64
import binascii
import logging
import os
import struct
import time
from functools import lru_cache
from urllib.parse import urlsplit

import httpx
import jwt
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.core.site import SITE_URL

# A leading dot stands for any host below it.
SERVICES = (
    "fcm.googleapis.com",
    ".push.services.mozilla.com",
    ".push.apple.com",
    ".notify.windows.com",
)
MAX_ENDPOINT_CHARS = 2048
RECORD_SIZE = 4096
# Every message is as long as every other: its length must not tell the push
# service which kind it is.
PADDED_BYTES = 256
TOKEN_SECONDS = 12 * 3600
TIMEOUT = httpx.Timeout(10.0, connect=5.0)

SENT, GONE, RETRY, REFUSED = "sent", "gone", "retry", "refused"


class InvalidSubscription(ValueError):
    pass


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def unb64(text: object) -> bytes:
    value = str(text or "").strip().rstrip("=")
    try:
        return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    except (binascii.Error, ValueError):
        raise InvalidSubscription("not base64url") from None


def _point(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


@lru_cache(maxsize=2)
def _signing_key(public: str, private: str):
    key = ec.derive_private_key(int.from_bytes(unb64(private), "big"), ec.SECP256R1())
    if b64(_point(key.public_key())) != public.rstrip("="):
        raise ValueError("the public key belongs to another private key")
    return key


def _keys():
    public = os.environ.get("WEB_PUSH_PUBLIC_KEY", "").strip()
    private = os.environ.get("WEB_PUSH_PRIVATE_KEY", "").strip()
    if not public or not private:
        return None
    try:
        return public.rstrip("="), _signing_key(public, private)
    except ValueError:
        # Half a configuration would take subscriptions nobody can ever use.
        logging.error("Web push keys are unusable")
        return None


def public_key() -> str:
    """What a browser subscribes with, "" while Web Push is off."""
    keys = _keys()
    return keys[0] if keys else ""


def shows_every_message(device: dict) -> bool:
    """Whether the browser behind this address is Safari, which lets no message
    pass without showing it."""
    return (urlsplit(str(device.get("endpoint") or "")).hostname or "").endswith(".push.apple.com")


def clean_endpoint(value: object) -> str:
    """The address of a known push service, or InvalidSubscription."""
    text = value if isinstance(value, str) else ""
    if not text or len(text) > MAX_ENDPOINT_CHARS or not text.isascii() or not text.isprintable() or " " in text or "\\" in text:
        raise InvalidSubscription("endpoint")
    try:
        parts = urlsplit(text)
        host, port = parts.hostname or "", parts.port
    except ValueError:
        raise InvalidSubscription("endpoint") from None
    known = any(host.endswith(name) if name.startswith(".") else host == name for name in SERVICES)
    if parts.scheme != "https" or not known or port not in (None, 443) or "@" in parts.netloc or parts.fragment:
        raise InvalidSubscription("endpoint")
    return text


def clean_keys(p256dh: object, auth: object) -> tuple[str, str]:
    """The browser's public key and secret in one spelling."""
    point, secret = unb64(p256dh), unb64(auth)
    if len(secret) != 16:
        raise InvalidSubscription("auth")
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
    except ValueError:
        raise InvalidSubscription("p256dh") from None
    return b64(point), b64(secret)


def _derive(salt: bytes, secret: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(secret)


def encrypt(message: bytes, p256dh: str, auth: str, *, padded: int = PADDED_BYTES, salt: bytes | None = None,
            sender: ec.EllipticCurvePrivateKey | None = None) -> bytes:
    """``message`` as one aes128gcm record only that browser can read.
    ``salt`` and ``sender`` are given by the RFC's example alone."""
    salt = salt or os.urandom(16)
    sender = sender or ec.generate_private_key(ec.SECP256R1())
    theirs, ours = unb64(p256dh), _point(sender.public_key())
    shared = sender.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), theirs))
    secret = _derive(unb64(auth), shared, b"WebPush: info\x00" + theirs + ours, 32)
    key = _derive(salt, secret, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _derive(salt, secret, b"Content-Encoding: nonce\x00", 12)
    # 0x02 ends the only record; zeros after it are padding.
    record = message + b"\x02" + b"\x00" * max(0, padded - len(message))
    return salt + struct.pack("!IB", RECORD_SIZE, len(ours)) + ours + AESGCM(key).encrypt(nonce, record, None)


def _authorization(endpoint: str, public: str, private) -> str:
    parts = urlsplit(endpoint)
    token = jwt.encode({"aud": f"https://{parts.hostname}", "exp": int(time.time()) + TOKEN_SECONDS, "sub": SITE_URL},
                       private, algorithm="ES256")
    return f"vapid t={token}, k={public}"


@lru_cache(maxsize=1)
def _client() -> httpx.Client:
    return httpx.Client(timeout=TIMEOUT, follow_redirects=False)


def send(device: dict, message: bytes, *, topic: str, ttl: int, client: httpx.Client | None = None) -> str:
    """One attempt: SENT, GONE (the browser gave the subscription up), RETRY
    or REFUSED. ``topic`` lets the service replace what it still holds back."""
    keys = _keys()
    if keys is None:
        return REFUSED
    endpoint = clean_endpoint(device.get("endpoint"))
    body = encrypt(message, device.get("p256dh", ""), device.get("auth", ""))
    try:
        response = (client or _client()).post(endpoint, content=body, headers={
            "Authorization": _authorization(endpoint, *keys), "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream", "TTL": str(ttl), "Urgency": "high", "Topic": topic})
    except httpx.HTTPError:
        return RETRY
    status = response.status_code
    if 200 <= status < 300:
        return SENT
    if status in (404, 410):
        return GONE
    logging.warning("Web push refused service=%s status=%s", service_of(endpoint), status)
    return RETRY if status >= 500 else REFUSED


def service_of(endpoint: str) -> str:
    """The service's name for a log line. The address itself is a secret:
    whoever has it can reach that browser."""
    host = urlsplit(endpoint).hostname or ""
    return next((name.strip(".") for name in SERVICES if host.endswith(name)), "unknown")
