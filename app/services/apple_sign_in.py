"""Sign in with Apple (docs/ios-app.md, "Mit Apple anmelden").

Firebase signs the person in; this module only says whether the button may
show, and ends Apple's tokens when an account is deleted, which Apple demands
and Firebase does not do on its own: it keeps none of them. The person confirms
at Apple once more for that, so nothing of Apple's is stored beforehand.

Off without ``APPLE_SIGN_IN_KEY_ID`` and ``APPLE_SIGN_IN_PRIVATE_KEY`` (the
text of the .p8 file). The team is ``APPLE_SIGN_IN_TEAM_ID``, else
``APNS_TEAM_ID``. Browsers sign in for ``APPLE_SIGN_IN_SERVICE_ID``, the
Services ID; without it only the iPhone app has the button.
"""

from __future__ import annotations

import logging
import os
import time
from functools import lru_cache

import httpx
import jwt
from cryptography.hazmat.primitives import serialization

from app.core.observability import safe_exception

AUDIENCE = "https://appleid.apple.com"
DEFAULT_APP_ID = "io.consens.app"
TIMEOUT = 6.0
# Apple's codes and tokens are far shorter; the body comes from the browser.
MAX_CHARS = 4096


class AppleUnavailable(Exception):
    """Apple could not be asked: worth another try."""


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


@lru_cache(maxsize=2)
def _key(pem: str):
    try:
        return serialization.load_pem_private_key(pem.encode("ascii"), password=None)
    except (ValueError, TypeError, UnicodeEncodeError):
        logging.error("Apple sign-in key is unusable")
        return None


def _settings() -> tuple[str, str, str] | None:
    # A dashboard may keep the key on one line, with \n for its line breaks.
    values = (_env("APPLE_SIGN_IN_KEY_ID"), _env("APPLE_SIGN_IN_TEAM_ID") or _env("APNS_TEAM_ID"),
              _env("APPLE_SIGN_IN_PRIVATE_KEY").replace("\\n", "\n"))
    return values if all(values) and _key(values[2]) is not None else None


def _client_id(kind: str) -> str:
    return _env("APPLE_SIGN_IN_SERVICE_ID") if kind == "web" else _env("APNS_TOPIC") or DEFAULT_APP_ID


def offered() -> dict[str, bool]:
    """Where the page may show the button. Never without the key: an account
    could be made then whose tokens nobody can end."""
    ready = _settings() is not None
    return {"app": ready, "web": ready and bool(_client_id("web"))}


def _post(path: str, client_id: str, fields: dict) -> httpx.Response:
    settings = _settings()
    if settings is None:
        raise AppleUnavailable("not configured")
    key_id, team_id, pem = settings
    now = int(time.time())
    secret = jwt.encode({"iss": team_id, "iat": now, "exp": now + 300, "aud": AUDIENCE, "sub": client_id},
                        _key(pem), algorithm="ES256", headers={"kid": key_id})
    try:
        response = httpx.post(f"{AUDIENCE}/auth/{path}", timeout=TIMEOUT, follow_redirects=False,
                              data={"client_id": client_id, "client_secret": secret, **fields})
    except httpx.HTTPError as exc:
        raise AppleUnavailable(safe_exception(exc)) from None
    if response.status_code == 429 or response.status_code >= 500:
        raise AppleUnavailable(f"status {response.status_code}")
    return response


def _text(value) -> str:
    return value.strip() if isinstance(value, str) and len(value) <= MAX_CHARS else ""


def grant(proof) -> dict | None:
    """What a deletion needs to end the person's tokens: from the app a code,
    traded here within its five minutes, from a browser the access token of the
    window that just closed. None never stops a deletion: the account goes
    either way, and the person can still end the access in Apple's settings."""
    if not isinstance(proof, dict):
        return None
    if token := _text(proof.get("access_token")):
        return {"token": token, "hint": "access_token", "client": "web"}
    code = _text(proof.get("code"))
    if not code:
        return None
    try:
        response = _post("token", _client_id("app"), {"grant_type": "authorization_code", "code": code})
        token = response.json().get("refresh_token") if response.status_code == 200 else None
    except (AppleUnavailable, ValueError, AttributeError) as exc:
        logging.error("Apple code could not be traded category=%s", safe_exception(exc))
        return None
    if not _text(token):
        logging.error("Apple code was refused status=%s", response.status_code)
        return None
    return {"token": token, "hint": "refresh_token", "client": "app"}


def revoke(kept) -> None:
    """Raises AppleUnavailable where another try can help. A refusal is final:
    the token is over already, or never was one."""
    if not isinstance(kept, dict) or not _text(kept.get("token")):
        return
    response = _post("revoke", _client_id(kept.get("client") or "app"),
                     {"token": kept["token"], "token_type_hint": kept.get("hint") or "refresh_token"})
    if response.status_code != 200:
        logging.error("Apple refused to end a token status=%s", response.status_code)
