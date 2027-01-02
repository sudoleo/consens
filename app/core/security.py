from __future__ import annotations

import logging
import os
import threading
from datetime import datetime, timezone
from typing import Optional
from cachetools import TTLCache
from fastapi import HTTPException, Request
import firebase_admin
from firebase_admin import credentials, auth, firestore
from google.auth.credentials import AnonymousCredentials

from app.core import html_page, storage_patience
from app.core.e2e_profile import (
    assert_safe_e2e_environment,
    e2e_test_mode_enabled,
    firebase_project_id,
)
from app.core.entitlements import (
    TIER_FREE,
    TIER_PLUS,
    TIER_PRO,
    Entitlements,
    entitlements_for,
    normalize_tier,
    tier_at_least,
)
from app.core.observability import safe_exception
from app.core.site import OAUTH_CALLBACK_PATHS
from app.services import agent_apps

# --- E2E-Test-Hook (MOCK_AUTH=1) ------------------------------------------
# Die Playwright-Suite laeuft ohne echten Firebase-Login: verify_user_token
# akzeptiert dann genau das Sentinel-Token und die Tier-Checks antworten fuer
# den Mock-UID ohne Firestore-Roundtrip. In Produktion ist MOCK_AUTH nie
# gesetzt; alle Hooks sind dann No-ops.
E2E_MOCK_TOKEN = "e2e-mock-token"
E2E_MOCK_UID = "e2e-mock-user"
ACCOUNT_DELETION_JOBS_COLLECTION = "account_deletion_jobs"

# Test-Flags, die Sicherheitskontrollen abschalten. Ein Kommentar "nie in
# Produktion setzen" ist keine Kontrolle - ein einziges versehentlich in Render
# gesetztes MOCK_AUTH=1 wuerde jedem Besucher Admin-Zugriff geben. Deshalb
# verweigert der Prozess in Produktion den Start, statt unsicher weiterzulaufen.
_UNSAFE_TEST_FLAGS = (
    "MOCK_AUTH",
    "MOCK_ADMIN",
    "MOCK_LLM",
    "DISABLE_RATE_LIMIT",
    "E2E_TEST_MODE",
    "UNIT_TEST_MODE",
)


def _is_production() -> bool:
    """Render setzt RENDER_SERVICE_NAME in jedem Deploy automatisch."""
    if os.environ.get("RENDER_SERVICE_NAME"):
        return True
    return os.environ.get("ENVIRONMENT", "").strip().lower() in {"production", "prod"}


def _assert_no_unsafe_test_flags_in_production() -> None:
    enabled = [flag for flag in _UNSAFE_TEST_FLAGS if os.environ.get(flag) == "1"]
    if enabled and _is_production():
        raise RuntimeError(
            "Refusing to start: the test-only flag(s) "
            + ", ".join(enabled)
            + " are set in a production environment. They disable authentication, "
            "admin checks or rate limiting. Unset them in the Render dashboard."
        )


_assert_no_unsafe_test_flags_in_production()
assert_safe_e2e_environment()


def _mock_auth_enabled() -> bool:
    return os.environ.get("MOCK_AUTH") == "1"


def _mock_auth_tier() -> str:
    """Stufe des E2E-Mock-Users. Ohne MOCK_TIER bleibt er Free, damit die
    Suite den Free-Pfad testet; MOCK_TIER=plus|pro schaltet gezielt um."""
    return normalize_tier(os.environ.get("MOCK_TIER"))


if _mock_auth_enabled():
    logging.warning("MOCK_AUTH=1 aktiv - Firebase-Auth ist fuer das E2E-Sentinel-Token gemockt. NIE in Produktion setzen.")

class _ResponseHeaders:
    """ASGI response headers as the ordered list they are.

    A dict would keep only the last of repeated headers (two ``Set-Cookie``
    in one response) and, with mixed-case keys, emit a second copy next to
    the route's own lowercase header instead of replacing it.
    """

    def __init__(self, raw):
        self.items = [(bytes(name).lower(), bytes(value)) for name, value in raw]

    def get(self, name: bytes) -> Optional[bytes]:
        return next((value for key, value in self.items if key == name), None)

    def remove(self, name: bytes) -> None:
        self.items = [(key, value) for key, value in self.items if key != name]

    def set(self, name: bytes, value: bytes) -> None:
        self.remove(name)
        self.items.append((name, value))


class CustomSecurityMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = str(scope.get("path") or "")
        strict_script_page = (
            path in {"/app", "/app/watches", "/app/tasks", "/app/usage", "/app/chats", "/app/project", "/app/projects"}
            or path == "/admin"
            or path.startswith("/admin/")
            # Public Topic detail pages render model-derived text and carry no
            # inline script (templates/topic.html). The /topics hub still does.
            or path.startswith("/topics/")
        )
        sensitive_api_response = (
            path == "/chats"
            or path.startswith("/chats/")
            or path == "/bookmarks"
            or path.startswith("/bookmarks/")
            or path == "/bookmark"
            or path.startswith("/bookmark/")
            or path == "/projects"
            or path.startswith("/projects/")
            or path == "/prompts"
            or path.startswith("/prompts/")
            or path.startswith("/api/v1/")
            or path.startswith("/api/admin/")
            # The account's own data (settings with the system prompt, memory).
            or path.startswith("/api/my/")
            # Memory read by the user's other AI tools (routers/mcp.py).
            or path == "/mcp"
            # The user's own computers and what passes to them (routers/connect.py).
            or path.startswith("/connect/")
            or path == "/agent/connect"
            or path.startswith("/agent/connect/")
        )

        app_page = path == "/app" or path.startswith("/app/")

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                headers = _ResponseHeaders(message.get("headers", []))
                script_src = (
                    "script-src 'self' "
                    + ("" if strict_script_page else "'unsafe-inline' ")
                    + "https://www.gstatic.com "
                    "https://apis.google.com https://accounts.google.com https://cloud.umami.is; "
                )
                csp = (
                    # No jsDelivr: marked, DOMPurify and KaTeX
                    # come from static/vendor on every page.
                    "default-src 'self' https://www.gstatic.com; "
                    + script_src
                    +
                    "style-src 'self' 'unsafe-inline'; "
                    # No other site's images (no "https:"):
                    # Watch and Topic pictures and every favicon come through
                    # this server (/api/watch|topics/.../image, /api/topics/
                    # favicon); an answer's own images are notes
                    # (public_markdown, markdown-stream.js).
                    "img-src 'self' data: https://lh3.googleusercontent.com; "
                    "connect-src 'self' "
                    + ("http://127.0.0.1:*/consens/setup " if path == "/app" else "")
                    + "https://cloud.umami.is "
                    "https://gateway.umami.is "
                    "https://api-gateway.umami.dev "
                    "https://*.firebaseio.com "
                    "https://identitytoolkit.googleapis.com "
                    "https://securetoken.googleapis.com "
                    "https://firebaseinstallations.googleapis.com "
                    "https://content-firebaseappcheck.googleapis.com "
                    "https://www.gstatic.com "
                    "https://*.gstatic.com "
                    "https://apis.google.com "
                    "https://accounts.google.com "
                    "https://www.googleapis.com "
                    "https://*.googleapis.com "
                    "https://firebasestorage.googleapis.com; "
                    "object-src 'none'; "
                    "base-uri 'self'; "
                    "form-action 'self'; "
                    # The app shows PDFs in frames of its own blobs, and Safari
                    # measures those by this policy, too: there X-Frame-Options
                    # alone keeps every page from framing it. 'self' would
                    # switch that header off.
                    + ("" if app_page else "frame-ancestors 'none'; ")
                    + "frame-src 'self' blob: https://accounts.google.com https://*.google.com https://*.gstatic.com https://*.firebaseapp.com https://*.web.app"
                    # Projects on the user's own computer, in the chat's view (connect_views.py).
                    # On every page of the app: a chat opened from one keeps the policy it was loaded with.
                    + (f" {agent_apps.origin()}" if app_page and agent_apps.origin() else "") + ";"
                )
                # The OAuth callback renders its own nonce-based policy.
                route_csp = headers.get(b"content-security-policy")
                headers.set(b"content-security-policy", csp.encode("utf-8"))
                headers.set(b"x-content-type-options", b"nosniff")
                headers.set(b"x-frame-options", b"DENY")
                headers.set(b"strict-transport-security", b"max-age=31536000; includeSubDomains")
                # strict-origin-when-cross-origin: an fremde Seiten geht nur
                # die Origin, nicht der volle Pfad. Private Watch-Seiten
                # (/s/{id}) sind Secret-URLs - ihr Pfad darf nie im
                # Referer-Header eines ausgehenden Klicks landen.
                headers.set(b"referrer-policy", b"strict-origin-when-cross-origin")
                if path.startswith("/__/auth/") or path == "/__/firebase/init.json":
                    # Firebase's own sign-in helpers (proxied in
                    # firebase_auth_proxy.py) load Google's scripts under
                    # their own rules, and /__/auth/iframe must be framable by
                    # the app page that hands the result back.
                    headers.remove(b"content-security-policy")
                    headers.set(b"x-frame-options", b"SAMEORIGIN")
                if path == "/push-worker.js":
                    # The service worker loads nothing and calls nobody.
                    headers.set(b"content-security-policy", b"default-src 'none'")
                if path in OAUTH_CALLBACK_PATHS:
                    headers.set(b"content-security-policy", route_csp or b"default-src 'none'; frame-ancestors 'none'")
                    headers.set(b"referrer-policy", b"no-referrer")
                if path.startswith(html_page.PATH_PREFIX):
                    # A page the agent shared runs in a frame of the chat
                    # (html_page.py). Its sandbox is set here for the whole
                    # path, so an error, a limit or a method the route does
                    # not answer leaves under it as well.
                    for name, value in html_page.HEADERS.items():
                        headers.set(name.lower().encode("ascii"), value.encode("ascii"))
                if sensitive_api_response:
                    # An event stream keeps no-transform (no proxy buffering
                    # or re-encoding), see SSE_HEADERS.
                    stream = (headers.get(b"content-type") or b"").lower().startswith(b"text/event-stream")
                    headers.set(b"cache-control", b"private, no-store, no-transform" if stream else b"private, no-store")
                    headers.set(b"pragma", b"no-cache")
                    headers.set(b"expires", b"0")
                    headers.set(b"vary", b"X-API-Key, Authorization")
                message["headers"] = headers.items
            await send(message)

        await self.app(scope, receive, send_wrapper)


# The Firebase Admin key ships as a file next to the app (a Render secret file),
# not as application-default credentials. Other Google clients that run with
# the same identity (private file storage) load it from here.
FIREBASE_ADMIN_KEY_FILE = "consensai-firebase-adminsdk-fbsvc-9064a77134.json"


class _AnonymousTestCredential(credentials.Base):
    """Credential accepted by firebase-admin without any live ADC lookup."""

    def get_credential(self):
        return AnonymousCredentials()


# Prevent initializing app multiple times if reloaded
if not firebase_admin._apps:
    if e2e_test_mode_enabled():
        # Admin SDKs bypass Firestore rules, so the local emulator endpoint and
        # the demo-only project ID are both validated above before this point.
        firebase_admin.initialize_app(
            _AnonymousTestCredential(),
            options={"projectId": firebase_project_id()},
        )
    elif os.environ.get("UNIT_TEST_MODE") == "1":
        # Unit tests patch repositories with in-memory fakes. Initializing the
        # SDK with an unresolvable demo project and a closed loopback endpoint
        # keeps collection/import reproducible without credentials and makes an
        # accidentally unmocked read fail locally instead of reaching Google.
        os.environ.setdefault("FIRESTORE_EMULATOR_HOST", "127.0.0.1:1")
        firebase_admin.initialize_app(
            _AnonymousTestCredential(),
            options={"projectId": "demo-consensio-unit"},
        )
    else:
        cred = credentials.Certificate(FIREBASE_ADMIN_KEY_FILE)
        firebase_admin.initialize_app(cred)

db_firestore = storage_patience.bound(firestore.client())


class AuthenticationUnavailable(Exception):
    """The account check behind a valid token could not be read (a short
    Firestore outage). No rejected login: see auth_unavailable_error."""


AUTH_UNAVAILABLE_RETRY_AFTER = 5


def auth_unavailable_error() -> HTTPException:
    """What every route answers for AuthenticationUnavailable: 503 with
    Retry-After, never 401. A 401 tells the browser the login is gone (it
    turned Agent off for the session); a 503 makes it ask again."""
    return HTTPException(
        status_code=503,
        detail=storage_patience.SENTENCE,
        headers={"Retry-After": str(AUTH_UNAVAILABLE_RETRY_AFTER)},
    )


class TierStatusUnavailable(Exception):
    pass


# Every request and every open line of a computer asks this, so an account in
# use costs one read per TTL. One process serves the app and says itself when a
# deletion begins or ends (account_deletion.py); only what another one does, as
# during a deploy, waits for the TTL. Writes never go by it: they read the job
# in their transaction (persistence_guard.ensure_account_write_allowed).
AUTH_TOMBSTONE_CACHE_TTL_SECONDS = 600
_auth_tombstone_cache = TTLCache(maxsize=4096, ttl=AUTH_TOMBSTONE_CACHE_TTL_SECONDS)
_auth_tombstone_cache_lock = threading.Lock()


def invalidate_auth_tombstone_cache(uid: str, *, blocked: bool | None = None) -> None:
    with _auth_tombstone_cache_lock:
        _auth_tombstone_cache.pop(uid, None)
        if blocked is not None:
            _auth_tombstone_cache[uid] = bool(blocked)


def _is_account_tombstoned(uid: str) -> bool:
    with _auth_tombstone_cache_lock:
        cached = _auth_tombstone_cache.get(uid)
    if cached is not None:
        return bool(cached)
    return refresh_account_status(uid)


def refresh_account_status(uid: str) -> bool:
    """Also called ahead of cache expiry so requests need not wait for the read."""
    blocked = _read_account_tombstone(uid)
    with _auth_tombstone_cache_lock:
        # A deletion that began during the read stays known.
        if not blocked and _auth_tombstone_cache.get(uid) is True:
            return True
        _auth_tombstone_cache[uid] = blocked
        return blocked


def _read_account_tombstone(uid: str) -> bool:
    try:
        snap = db_firestore.collection(ACCOUNT_DELETION_JOBS_COLLECTION).document(uid).get()
        data = snap.to_dict() if snap.exists else {}
    except Exception as exc:
        raise AuthenticationUnavailable(
            "Account status is temporarily unavailable"
        ) from exc
    blocked = bool(data and data.get("status") == "pending")
    if data and data.get("status") == "completed":
        expires_at = data.get("tombstone_expires_at")
        blocked = (
            not isinstance(expires_at, datetime)
            or expires_at.tzinfo is None
            or expires_at.astimezone(timezone.utc) > datetime.now(timezone.utc)
        )
    return blocked


def verify_user_token(
    token: str,
    allow_unverified: bool = False,
    *,
    check_revoked: bool = False,
) -> str:
    """
    Verifiziert das Firebase-ID-Token. Standardmäßig NUR verifizierte E-Mails zulassen.
    Mit allow_unverified=True kann man Endpoints wie /confirm-registration erlauben.
    """
    if _mock_auth_enabled() and token == E2E_MOCK_TOKEN:
        return E2E_MOCK_UID
    try:
        kwargs = {"clock_skew_seconds": 5}
        if check_revoked:
            kwargs["check_revoked"] = True
        decoded_token = auth.verify_id_token(token, **kwargs)
        if not allow_unverified and not decoded_token.get("email_verified", False):
            raise Exception("Email not verified")
        uid = decoded_token["uid"]
        if _is_account_tombstoned(uid):
            raise Exception("Account deletion is in progress")
        return uid
    except AuthenticationUnavailable:
        raise
    except Exception as e:
        logging.warning("verify_user_token failed: %s", type(e).__name__)
        raise Exception("Invalid token")
    

def extract_id_token(request: Request, data: dict) -> Optional[str]:
    raw = data.get("id_token")
    if raw is not None and str(raw).strip().lower() in {"", "null", "undefined"}:
        raw = None
    if raw:
        return raw
    auth_header = request.headers.get("Authorization", "")
    if auth_header.startswith("Bearer "):
        token = auth_header[len("Bearer "):].strip()
        if token:
            return token
    cookie_token = request.cookies.get("session")
    if cookie_token:
        return cookie_token
    return None

# --- Tier-Flag-Cache -------------------------------------------------------
# Ohne Cache waeren is_user_pro/is_user_admin pro Aufruf je ein Firestore-Get;
# ein Frage-Fan-out summierte sich auf 15+ Reads. Ein gemeinsamer Fetch des
# users/{uid}-Dokuments liefert beide Flags, der TTL-Cache haelt sie kurz
# (fuenf Minuten). Was die App selbst aendert (account_tier.py, ai_consent.py,
# Kontoloeschung), verwirft den Eintrag und gilt sofort; auf die TTL wartet nur,
# was direkt in der Firestore-Konsole geaendert wird, etwa ``role``. Fehler
# werden NICHT gecacht (naechster Aufruf versucht Firestore erneut).
TIER_CACHE_TTL_SECONDS = 300
_tier_cache = TTLCache(maxsize=4096, ttl=TIER_CACHE_TTL_SECONDS)
_tier_cache_lock = threading.Lock()
# Zaehlt Verwerfungen: was davor gelesen wurde, darf danach nicht hinein.
_tier_changes = 0

_TIER_FLAGS_DEFAULT = {"tier": TIER_FREE, "pro": False, "admin": False}

# --- Zustimmung zur Weitergabe an KI-Anbieter ---------------------------------
# Bevor eine Frage eines Kontos an einen KI-Anbieter geht, hat das Konto einmal
# zugestimmt (users/{uid}.ai_consent = {version, at}, geschrieben von
# app/services/ai_consent.py). Gilt nur in der aktuellen Fassung: eine neue
# Version fragt jedes Konto beim naechsten Senden noch einmal.
AI_CONSENT_FIELD = "ai_consent"
AI_CONSENT_VERSION = "2026-11-06"
AI_CONSENT_REQUIRED = "ai_consent_required"
AUDIO_CONSENT_VERSION = "openai-v1"


def audio_allowed(data: dict) -> bool:
    record = data.get("audio_consent")
    return isinstance(record, dict) and record.get("version") == AUDIO_CONSENT_VERSION


def _ai_consent_given(data: dict) -> bool:
    record = data.get(AI_CONSENT_FIELD)
    return isinstance(record, dict) and record.get("version") == AI_CONSENT_VERSION


def _compute_tier_flags(data: dict) -> dict:
    tier = normalize_tier(data.get("tier"))
    role = str(data.get("role", "")).lower()
    return {
        "tier": tier,
        # "pro" heisst weiterhin "darf teure Modelle" und ist
        # fuer Plus bewusst False (siehe app/core/entitlements.py).
        "pro": tier == TIER_PRO,
        "admin": role == "admin",
        "connect_tester": data.get("connect_tester") is True,
        # Im selben Dokument wie die Stufe: die Pruefung kostet keinen Read.
        "ai_consent": _ai_consent_given(data),
        "audio_consent": audio_allowed(data),
    }


def _get_tier_flags(uid: str) -> dict:
    with _tier_cache_lock:
        flags = _tier_cache.get(uid)
        seen = _tier_changes
    if flags is not None:
        return flags
    try:
        doc = db_firestore.collection("users").document(uid).get()
        data = doc.to_dict() if doc.exists else {}
    except Exception as exc:
        logging.error("Tier lookup failed category=%s", safe_exception(exc))
        raise TierStatusUnavailable("Account tier is temporarily unavailable") from exc
    flags = _compute_tier_flags(data or {})
    with _tier_cache_lock:
        if seen == _tier_changes:
            _tier_cache[uid] = flags
    return flags


def invalidate_tier_cache(uid: str) -> None:
    """Cache-Eintrag verwerfen, z.B. nach /delete_account."""
    global _tier_changes
    with _tier_cache_lock:
        _tier_changes += 1
        _tier_cache.pop(uid, None)


def get_user_tier(uid: str) -> str:
    """Kontostufe aus Firestore (gecacht): "free", "plus" oder "pro".

    Einzige Quelle fuer alles, was Plus zusaetzlich darf. Wer nur wissen will,
    ob teure Modelle erlaubt sind, nimmt weiter is_user_pro().
    """
    if _mock_auth_enabled() and uid == E2E_MOCK_UID:
        return _mock_auth_tier()
    return _get_tier_flags(uid)["tier"]


def get_user_entitlements(uid: str) -> Entitlements:
    return entitlements_for(get_user_tier(uid))


def is_user_pro(uid: str) -> bool:
    """
    Liest (gecacht) aus Firestore, ob das Feld 'tier' auf 'premium' (oder 'pro') steht.
    Plus ist hier absichtlich NICHT enthalten: das Flag steuert den Zugriff auf
    teure Modelle.
    """
    if _mock_auth_enabled() and uid == E2E_MOCK_UID:
        return _mock_auth_tier() == TIER_PRO
    return _get_tier_flags(uid)["pro"]


def is_user_plus(uid: str) -> bool:
    """Plus ODER Pro - die Stufe, ab der Resolve freigeschaltet ist."""
    return tier_at_least(get_user_tier(uid), TIER_PLUS)

def is_user_admin(uid: str) -> bool:
    """
    Liest (gecacht) aus Firestore, ob das Feld 'role' auf 'admin' steht.
    """
    if _mock_auth_enabled() and uid == E2E_MOCK_UID:
        # MOCK_ADMIN=1 (nur zusammen mit MOCK_AUTH wirksam) erlaubt E2E-Tests
        # des Admin-Dashboards; ohne das Flag bleibt der Mock-User Non-Admin.
        return os.environ.get("MOCK_ADMIN") == "1"
    return _get_tier_flags(uid)["admin"]

def is_connect_tester(uid: str) -> bool:
    """Unlocked by the operator for the own AI plans, whatever the account's tier."""
    if _mock_auth_enabled() and uid == E2E_MOCK_UID:
        return False
    return _get_tier_flags(uid)["connect_tester"]


def has_audio_consent(uid: str) -> bool:
    """Display hint only. The reservation reads the current consent in its transaction."""
    return _get_tier_flags(uid).get("audio_consent", False)


def has_ai_consent(uid: str) -> bool:
    """Ob das Konto der Weitergabe seiner Fragen an KI-Anbieter zugestimmt hat.

    Liest die gecachten Konto-Flags. Ein Nein wird einmal frisch gelesen:
    eine eben in einem anderen Prozess gegebene Zustimmung gilt so sofort,
    und nur ein Konto ohne Zustimmung zahlt den Read. Der E2E-Mock-Nutzer
    hat zugestimmt. Wirft TierStatusUnavailable.
    """
    if _mock_auth_enabled() and uid == E2E_MOCK_UID:
        return True
    if _get_tier_flags(uid)["ai_consent"]:
        return True
    invalidate_tier_cache(uid)
    return _get_tier_flags(uid)["ai_consent"]


def require_ai_consent(uid: str) -> None:
    """Schranke vor jeder Arbeit, die eine Eingabe des Kontos an einen
    KI-Anbieter schickt: 403 ``ai_consent_required`` ohne Zustimmung (der
    Browser fragt dann), 503 wenn das Konto gerade nicht lesbar ist."""
    try:
        consented = has_ai_consent(uid)
    except TierStatusUnavailable:
        raise HTTPException(
            status_code=503, detail="Our database isn’t responding right now. Try again in a moment.",
        ) from None
    if not consented:
        raise HTTPException(status_code=403, detail={
            "error": "Agree to sending your questions to the AI providers first.",
            "code": AI_CONSENT_REQUIRED,
        })


def is_valid_session(token: str) -> bool:
    """
    Prüft, ob das übergebene Firebase-ID-Token gültig ist.
    Gibt True zurück, wenn verify_user_token() keinen Fehler wirft.
    """
    try:
        verify_user_token(token)
        return True
    except Exception:
        return False
