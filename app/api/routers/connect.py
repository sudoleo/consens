"""The user's own Claude and ChatGPT plans: computers, pairing and the line
that carries the browser's requests to them (docs/connect.md).

The chats live on the user's computer. What passes here is neither stored nor
logged: logs name the computer, the kind of request, its status and duration.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from anyio.to_thread import run_sync
from cachetools import TTLCache
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, WebSocket
from firebase_admin import auth
from pydantic import BaseModel, ConfigDict, Field
from starlette.requests import ClientDisconnect
from starlette.responses import Response

from app.api.routers import agent, chat
from app.core import config as cfg, i18n
from app.core.i18n_middleware import request_language
from app.core.observability import safe_exception
from app.core.rate_limit import (
    RATE_LIMITED_CODE, ApiUidRateLimitExceeded, api_uid_limiter, client_ip_key, limiter, rate_limit_message,
)
from app.core.security import (
    AUTH_TOMBSTONE_CACHE_TTL_SECONDS, AuthenticationUnavailable, TierStatusUnavailable, auth_unavailable_error, db_firestore, get_user_tier,
    refresh_account_status, require_ai_consent, verify_user_token,
)
from app.core.site import SITE_URL
from app.services import account_changes, account_language, agent_apps, agent_memory, agent_quota, apns, chat_projects, connect_access, connect_paths, connect_screens, connect_state, connect_views, image_generation, live_board, mailer, persistence_guard, planned_news, push, user_memory
from app.services.agent_budget_config import micro_eur
from app.services.agent_memory import FirestoreAgentMemoryRepository
from app.services.agent_tools import argument_schema
from app.services.api_account_cleanup import ApiAccountInactive, FirestoreApiAccountCleanup
from app.services import connect_funnel
from app.services.connect_devices import (
    DEVICE_ID_RE, ConnectDeviceError, FirestoreConnectDevices, InvalidToken, hash_token,
)
from app.services.connect_chats import connect_chats
from app.services.connect_cloud import CLOUD_MODEL, available as cloud_available, connect_cloud
from app.services.connect_helpers import KINDS as HELPER_KINDS, connect_helpers, known_models
from app.services.connect_images import connect_images
from app.services.connect_memory import connect_memory
from app.services.connect_hub import (
    DEAD_SECONDS, HEARTBEAT_SECONDS, PROTOCOL, SEND_SECONDS, Line, LineError, Pace, hub, most_lines, parse,
)
from app.services.connect_relay import REFUSALS, RelayResponse, collected, failure, outdated, refusal, refusal_headers, until_gone
from app.services.connect_review import review_options
from app.services.llm.agent_client import default_agent_model_id
from app.services.llm.credentials import openrouter_api_key, resolve_developer_api_keys
from app.services.llm.mock_llm import mock_llm_enabled
from app.services.memory_mcp import memory_view

router = APIRouter()


def _gone(uid: str, device_id: str) -> None:
    """A computer that is no longer connected, or ("") all of an account's:
    what else it does for its user ends with it."""
    connect_helpers.drop(uid, device_id)
    connect_cloud.drop(uid, device_id)
    connect_images.drop(uid, device_id)
    connect_memory.drop(uid, device_id)
    connect_chats.drop(uid, device_id)
    connect_views.drop(uid, device_id)
    live_board.computer_away(uid, device_id, now=True)


def _memory_changed(uid: str) -> None:
    """Its computers read the memory anew before their next message. What
    changed is not said."""
    for line in hub.of_account(uid):
        if line.memory:
            hub.tell(uid, line.device.device_id, {"t": "memory"})


hub.on_drop = _gone
user_memory.on_change(_memory_changed)
devices = FirestoreConnectDevices(db_firestore)
account_status = FirestoreApiAccountCleanup(db_firestore)
memory_repository = FirestoreAgentMemoryRepository(db_firestore)

HELLO_SECONDS = 10
# How often an open line asks whether its account may still use its plans, and
# whether the computer is still connected in Firestore (removed by another
# process during a deploy).
ACCESS_SECONDS = 5
# Three reads each time. Whoever is removed or deleted in this process loses
# the line at once (hub.drop): this finds what another one did, and an account
# disabled in Firebase.
RECHECK_SECONDS = 600
REFRESH_SECONDS = 10
# Computers are let in one after the other: after a restart all of them come
# back at once, and their checks must not slow down anybody's page. The longest
# wait ends before the program gives up on a silent server (link.mjs HANDSHAKE).
ADMIT_SECONDS, ADMIT_WAIT_SECONDS = 0.04, 12
# How long an open line's last check also speaks for the computer's own
# requests: until the next one, with a minute for it. One that failed does not.
CHECKED_SECONDS = RECHECK_SECONDS + 60
# While somebody uses a line, its account's status is read again a minute
# before it leaves the cache, so that no request waits for it.
IN_USE_SECONDS, AHEAD_SECONDS = 600, AUTH_TOMBSTONE_CACHE_TTL_SECONDS - 60
# Computers written to Firestore within the last minute, and the accounts that
# stand there. Whatever a program says and however often it reconnects, only
# another account causes one more write.
_saved = TTLCache(maxsize=4096, ttl=60)
# What nobody waits for. Its own few threads, so that a slow database fills
# neither those of the requests nor asyncio's pool, which on one CPU has five.
_background = ThreadPoolExecutor(max_workers=4, thread_name_prefix="connect-background")
# The checks of a line that opens or stays open. Not the threads of the
# ordinary requests: many lines and a slow database would take all of those.
_checks = ThreadPoolExecutor(max_workers=8, thread_name_prefix="connect-checks")
# The operator hears of a full server, once an hour.
_full_told = TTLCache(maxsize=1, ttl=3600)
# Up to 50 tasks can end in one minute, each after a question or two.
NEWS_PER_MINUTE = 120
# Of a program that says again what consens did not confirm.
BESIDE_PER_MINUTE = 120
BESIDE_AGAIN_SECONDS = 20
_placing: set[asyncio.Future] = set()
_CHAT = re.compile(r"[0-9a-f]{32}")
# Where the user answers what an answer on their computer asks them.
HOLD = "agent/chats/{chat}/requests/{request}/hold"
_STARTS = {"agent", "chats/warm", "planned", "planned/{task}", "planned/{task}/run",
           "agent/chats/{chat}/resume", "agent/chats/{chat}/shorten", "agent/chats/{chat}/later",
           "agent/chats/{chat}/turns/{turn}/pick", "agent/chats/{chat}/turns/{turn}/review",
           "agent/chats/{chat}/requests/{request}/notes", "agent/chats/{chat}/git/review", "agent/chats/{chat}/git/checks"}


def _legacy_registration(line, said, previous):
    # These programs report whose plan it is and nothing of the sign-in. The
    # former is the label, so that what waited for the computer still fits
    # after a reconnect. After a sign-in seen on this line it is a fresh one:
    # two workspaces can share the subscription, and nothing older may pass.
    current = said.get("chatgpt", {})
    if line.sign_in_check:
        return
    if line.installs >= 4:
        line.changing = bool(current.get("pending"))
        return
    if line.installs not in (2, 3):
        return
    old = previous.get("chatgpt", {})
    line.changing = current.get("state") in ("installing", "signing_in")
    if line.changing:
        line.signed_anew = True
        if old.get("subscription") and old.get("sign_in"):
            line.previous_login = old
        return
    # Only an explicit cancellation followed by the same subscription can
    # restore a legacy label. A successful new login gets a fresh one.
    if current.get("state") == "signed_out" and current.get("detail") == "cancelled":
        return
    if old.get("detail") == "cancelled" and line.previous_login:
        old = line.previous_login
    line.previous_login = None
    if current.get("sign_in") or current.get("state") not in ("ready", "limited"):
        return
    if old.get("subscription") == current.get("subscription") and old.get("account") == current.get("account"):
        current["sign_in"] = old.get("sign_in")
    current["sign_in"] = current.get("sign_in") or (not line.signed_anew and current.get("subscription")) or secrets.token_hex(12)


def _other_account(line, providers, shown, model=""):
    """"" or why a message waits: the accounts of the page at the click, "<sign-in to ChatGPT>.<account of
    Claude>", against those of this line. The same rule as in connect/providers/index.mjs (unlike), for
    programs that do not compare by themselves. `model`: whose plan is asked, named first."""
    then = (shown if isinstance(shown, str) else "").split(".")
    codes = []
    for place, (plan, field) in enumerate((("chatgpt", "sign_in"), ("claude", "subscription"))):
        said = line.providers.get(plan, {}) if plan in providers else {}
        now, before = said.get(field), then[place] if place < len(then) else ""
        # Away, a program that reports its sign-in is known by whose plan it is as well.
        if (now and before not in (now, line.installs > 2 and said.get("subscription"))) or (plan == "chatgpt" and line.changing and plan in providers):
            codes.append(f"{plan}_account_{'changed' if before else 'new'}")
    own = str(model).partition(":")[2].partition(":")[0]
    return min(codes, key=lambda code: (code.endswith("new"), not code.startswith(f"{own}_")), default="")


# The computer balances the user's own plans (connect/balancer.mjs).
_PLAN_AUTO = "plan:auto"
_PLAN_MODEL = re.compile(rf"plan:{connect_access.ONE_OF_THEM}:[^\s]{{1,140}}")


def _program_version() -> str:
    """The version this deployment ships, which a computer updates itself to."""
    try:
        source = (Path(__file__).resolve().parents[3] / "connect" / "version.mjs").read_text(encoding="utf-8")
        found = re.search(r'VERSION\s*=\s*"([^"]+)"', source)
        return connect_state.version_of(found[1] if found else "") or connect_state.MINIMUM_VERSION
    except OSError:
        return connect_state.MINIMUM_VERSION


PROGRAM_VERSION = _program_version()


class BrowserKey(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # A P-256 key as WebCrypto exports it. The computer reads it, this server only hands it on.
    spki: str = Field(pattern=r"^[A-Za-z0-9+/]{122}==$")
    name: str = Field(default="", max_length=200)


class PairingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # Only the program that knows what this is the SHA-256 of can use the code.
    challenge: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    # The browser this comes from is approved with the computer it connects.
    key: BrowserKey | None = None


class CodeRequest(BaseModel):
    model_config = ConfigDict(extra="ignore", strict=True)

    guided: bool = False
    code: str = Field(max_length=40)
    verifier: str | None = Field(default=None, max_length=100)


class InspectRequest(CodeRequest):
    steps: bool = False


class DeclineRequest(CodeRequest):
    # The page that sent the code waits for how it ended, and with a window of the app it has nobody else to ask.
    reason: str = Field(default="cancelled", pattern=r"^(cancelled|mismatch|timeout|kept|unavailable|window|network|too_many_computers|rate_limited|replaced_code|disk_full|not_writable|update|deferred|stopped|offline|repair_failed)$")
    pairing_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class PairingQuestion(CodeRequest):
    pairing_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    step: str = Field(pattern=r"^(checking|busy|answers|updating|window|terminal|number|(access|all)_(terminal|window))$")


class PairingProgress(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    awaiting: str | None = Field(default=None, pattern=r"^access$")


class PairRequest(CodeRequest):
    awaiting: str | None = Field(default=None, pattern=r"^access$")
    name: str = Field(default="", max_length=200)
    platform: str = Field(max_length=20)
    arch: str = Field(default="", max_length=20)
    version: str = Field(max_length=40)


class NameRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    name: str = Field(max_length=200)


def _refused(code: str) -> HTTPException:
    return HTTPException(status_code=REFUSALS[code]["status"], detail=failure(code), headers=refusal_headers(code) or None)


def _unavailable(operation: str, exc: Exception) -> HTTPException:
    logging.error("Connect %s failed category=%s", operation, safe_exception(exc))
    return HTTPException(status_code=503, detail="Your computers are temporarily unavailable. Please retry.",
                         headers={"Retry-After": "5"})


def _bearer(value: str | None) -> str:
    scheme, _, token = str(value or "").strip().partition(" ")
    return token.strip() if scheme.lower() == "bearer" else ""


def open_computer(request: Request, operation: str, limit: int) -> tuple[str, str]:
    """``(uid, device_id)`` of the computer behind a request beside its line."""
    try:
        line = hub.of_token(hash_token(_bearer(request.headers.get("authorization"))))
    except InvalidToken:
        raise _refused("revoked") from None
    if line is None:
        # Also for a moment while a line that broke is opened anew.
        raise _refused("device_offline")
    _throttle(line.device.uid, operation, limit)
    return line.device.uid, line.device.device_id


def _account(request: Request) -> str:
    # Only the header, never the session cookie: these routes reach the
    # user's computer, and a cookie would come along from any other site.
    token = _bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required")
    try:
        return verify_user_token(token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed") from None


def _open_providers(uid: str) -> tuple[str, ...]:
    try:
        return connect_access.open_providers(uid)
    except TierStatusUnavailable:
        raise HTTPException(status_code=503, detail="Our database isn’t responding right now. Try again in a moment.",
                            headers={"Retry-After": "5"}) from None


def _allowed(request: Request) -> tuple[str, tuple[str, ...]]:
    """The account behind the request, refused while its plans are closed."""
    uid = _account(request)
    providers = _open_providers(uid)
    if not providers:
        hub.drop_account(uid, "disabled")
        raise _refused("disabled")
    return uid, providers


def _throttle(key: str, operation: str, limit: int, *, window_seconds: int = 60) -> None:
    try:
        api_uid_limiter.check(key, operation, limit, window_seconds=window_seconds)
    except ApiUidRateLimitExceeded as exc:
        raise HTTPException(status_code=429, detail={"error": rate_limit_message(exc.retry_after),
                                                     "code": RATE_LIMITED_CODE}, headers=exc.headers) from None


def _known_device(device_id: str) -> str:
    if not DEVICE_ID_RE.fullmatch(device_id):
        raise _refused("not_found")
    return device_id


# --- The user's computers, from the browser ---------------------------------


@router.get("/agent/connect")
@limiter.limit("60/minute")
def list_computers(request: Request):
    """Also with the plans closed: a connected computer can still be removed."""
    uid = _account(request)
    providers = _open_providers(uid)
    try:
        rows = devices.list(uid)
    except Exception as exc:
        raise _unavailable("list", exc) from None
    cloud = None
    for row in rows:
        line = hub.get(uid, row["id"]) if providers else None
        if line is not None and line.cloud and cloud is None:
            cloud = cloud_available(uid)
        said = line.providers if line is not None else row["providers"]
        # An open line passed the check with the version it has now.
        if line is not None and line.version and connect_state.outdated(line.version, before=PROGRAM_VERSION):
            row["available_version"] = PROGRAM_VERSION
        if line is not None and line.rollback and line.rollback["rolledBackAt"] + 86_400_000 > time.time() * 1000:
            row["update"] = line.rollback
        row.update(online=line is not None, access=line.access if line is not None else row["access"],
                   version=line.version if line is not None else row["version"],
                   update_required=line is None and connect_state.outdated(row["version"]),
                   providers={name: said[name] for name in providers if name in said},
                   **({"check": line.checks} if line is not None and line.checks else {}),
                   **({"chats": line.chats} if line is not None and line.chats else {}),
                   **({"consens_helpers": True} if line is not None and line.helpers else {}),
                   **({"consens_images": True} if line is not None and line.images and image_generation.enabled() else {}),
                   **({"consens_cloud": True} if line is not None and line.cloud and cloud else {}),
                   **({"consens_memory": True} if line is not None and line.memory else {}),
                   **({"consens_chats": True} if line is not None and line.consens_chats else {}),
                   **({"files": True} if line is not None and line.files else {}),
                   **({"undo": line.undo} if line is not None and line.undo else {}),
                   **({"copies": line.copies} if line is not None and line.copies else {}),
                   **({"schedules": line.schedules} if line is not None and line.schedules else {}),
                   **({"later": line.later} if line is not None and line.later else {}),
                   **({"shorten": line.shorten} if line is not None and line.shorten else {}),
                   **({"guides": line.guides} if line is not None and line.guides else {}),
                   **({"coordinates": line.coordinates} if line is not None and line.coordinates else {}),
                   **({"note_images": True} if line is not None and line.note_images else {}),
                   **({"sign_in_check": 1, "instance": line.instance} if line is not None and line.sign_in_check else {}),
                   **({"installs": line.installs} if line is not None and line.installs else {}),
                   **({"git": line.git} if line is not None and line.git else {}),
                   **({"carried": line.carried} if line is not None and line.carried else {}),
                   **({"browser": line.browser} if line is not None and line.browser else {}),
                   **({"auto": line.auto} if line is not None and line.auto else {}),
                   **({"simulator": line.simulator} if line is not None and line.simulator else {}),
                   **({"load": line.load} if line is not None and line.load else {}),
                   **({"usage": line.usage} if line is not None and line.usage else {}),
                   **({"warm": line.warm} if line is not None and line.warm else {}),
                   **({"balance": line.balance} if line is not None and line.balance else {}),
                   # Its projects can be looked at from here: the program knows how, and there is a host for them.
                   **({"projects": True} if line is not None and line.projects and agent_apps.host() else {}))
        # Diagnostics must not launch provider programs or rotate a sign-in.
        if line is not None and request.query_params.get("diagnosis") != "1" and time.monotonic() - line.refreshed >= REFRESH_SECONDS:
            # Whoever looks sees a sign-in made in a terminal a moment ago.
            line.refreshed = time.monotonic()
            hub.tell(uid, row["id"], {"t": "refresh"})
    return {"enabled": bool(providers), "providers": list(providers), "devices": rows,
            "checks": connect_access.automatic_checks(providers), "check_depths": connect_access.check_depths(),
            # Who of consens' models reads an answer where the user has no lineup of their own.
            **review_options(providers, openrouter_api_key(resolve_developer_api_keys()), mock=mock_llm_enabled()),
            "apps": connect_access.app_downloads(), "mail": mailer.is_configured(),
            # Whoever may use a plan may read its guide /help/connect, also before it is public (pages.py).
            # It has one for the plans with sentences of their own.
            **({"help": True} if connect_access.named(providers) else {})}


@router.post("/api/connect-funnel", status_code=204)
@limiter.limit("30/minute")
@limiter.limit("120/minute", key_func=lambda: "connect-funnel")
def count_setup(request: Request, data: connect_funnel.Event):
    # The analytics request deliberately carries no credentials or referrer.
    if (request.headers.get("dnt") == "1" or request.headers.get("sec-gpc") == "1"
            or request.headers.get("sec-fetch-site", "same-origin") != "same-origin"):
        return Response(status_code=204)
    try:
        connect_funnel.record(db_firestore, data)
    except Exception as exc:
        logging.warning("Setup count unavailable category=%s", safe_exception(exc))
        return Response(status_code=503)
    return Response(status_code=204)


@router.post("/agent/connect/setup-mail")
@limiter.limit("6/minute")
def mail_setup_link(request: Request):
    """The way from a phone to the computer: a mail to the account's own
    address. The request names no address and the link holds no secret, so a
    stolen session gains nothing here but a mail to its owner."""
    uid, providers = _allowed(request)
    if not mailer.is_configured():
        raise HTTPException(status_code=503, detail="The email couldn’t be sent right now. Try again in a moment.")
    _throttle(uid, "connect_setup_mail", 3, window_seconds=600)
    _throttle(uid, "connect_setup_mail_day", 10, window_seconds=86400)
    try:
        recipient = str(auth.get_user(uid).email or "").strip()
    except Exception as exc:
        raise _unavailable("setup mail", exc) from None
    if not recipient:
        raise HTTPException(status_code=409, detail="Your account has no email address.")
    language = account_language.of(uid, db=db_firestore)
    lang = f"?lang={language}" if language in {"de", "en"} else ""
    message = mailer.build_plan_setup_message(
        recipient=recipient, plans=connect_access.named(providers),
        setup_url=f"{SITE_URL}/app{lang}#connect", language=language)
    if not mailer.deliver_now(message):
        raise HTTPException(status_code=502, detail="The email couldn’t be sent right now. Try again in a moment.")
    return {"status": "sent"}


@router.post("/agent/connect/pairings", status_code=201)
@limiter.limit("10/minute")
def create_pairing(request: Request, payload: PairingRequest | None = None):
    """A new code. Its plaintext is in this answer and nowhere else, ever."""
    uid, _ = _allowed(request)
    _throttle(uid, "connect_pairing", 30, window_seconds=3600)
    try:
        browser = payload.key.model_dump() if payload and payload.key else None
        pairing, code = devices.create_pairing(uid, challenge=payload.challenge if payload else None, browser=browser)
    except ConnectDeviceError as exc:
        raise _refused(exc.code) from None
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        raise _unavailable("pairing", exc) from None
    # The configured address, never the request's Host header: it ends up in
    # a command the user runs.
    script = f"{SITE_URL}/static/connect/install.sh"
    unix = (
        f"if command -v curl >/dev/null; then curl -fsSL {script} | sh -s -- {code}; "
        f"elif command -v wget >/dev/null; then wget -qO- {script} | sh -s -- {code}; "
        "else echo 'Bitte curl oder wget installieren. / Please install curl or wget.' >&2; fi"
    )
    windows = (
        "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { "
        "Write-Error 'PowerShell ist eingeschraenkt. Frage deine IT. / PowerShell is restricted. Ask IT.' "
        f"}} else {{ & ([scriptblock]::Create((irm {SITE_URL}/static/connect/install.ps1))) {code} }}"
    )
    return {**pairing, "code": code, "commands": {"mac": unix, "linux": unix, "windows": windows}}


@router.get("/agent/connect/pairings/{pairing_id}")
@limiter.limit("60/minute")
def pairing_status(request: Request, pairing_id: str):
    uid, _ = _allowed(request)
    try:
        return devices.pairing_status(uid, pairing_id)
    except Exception as exc:
        raise _unavailable("pairing status", exc) from None


@router.delete("/agent/connect/pairings/{pairing_id}")
@limiter.limit("30/minute")
def cancel_pairing(request: Request, pairing_id: str):
    """Whoever closes the page takes the code back. Also while the plans are closed."""
    uid = _account(request)
    try:
        devices.cancel_pairing(uid, pairing_id)
    except Exception as exc:
        raise _unavailable("pairing", exc) from None
    return {"status": "cancelled"}


@router.patch("/agent/connect/devices/{device_id}")
@limiter.limit("20/minute")
def rename_computer(request: Request, device_id: str, payload: NameRequest):
    uid, _ = _allowed(request)
    try:
        devices.rename(uid, _known_device(device_id), payload.name)
    except ConnectDeviceError as exc:
        raise _refused(exc.code) from None
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except HTTPException:
        raise
    except Exception as exc:
        raise _unavailable("rename", exc) from None
    return {"status": "success"}


@router.delete("/agent/connect/devices/{device_id}")
@limiter.limit("20/minute")
def remove_computer(request: Request, device_id: str):
    """Its token is gone at once and an open line ends with it. Also while
    the plans are closed: taking access away is always possible."""
    uid = _account(request)
    try:
        devices.remove(uid, _known_device(device_id))
    except ConnectDeviceError as exc:
        raise _refused(exc.code) from None
    except HTTPException:
        raise
    except Exception as exc:
        raise _unavailable("remove", exc) from None
    hub.drop(uid, device_id, "revoked")
    return {"status": "success"}


def _sign_in_order(request: Request, device_id: str, provider: str, order: str):
    uid, providers = _allowed(request)
    if provider != "chatgpt":
        # Starting Claude Code requires a signed request through the relay.
        raise _refused("not_found")
    if provider not in providers:
        raise _refused("disabled")
    _known_device(device_id)
    line = hub.get(uid, device_id)
    if line and order == "login" and line.providers.get("chatgpt", {}).get("state") in ("ready", "limited"):
        if line.installs >= 4:
            raise _refused("sign_in_changed")
        if line.placing:
            raise _refused("busy")
        line.changing = True
    if not hub.tell(uid, device_id, {"t": order, "provider": provider}):
        raise _refused("device_offline" if _owns(uid, device_id) else "not_found")
    return {"status": "sent"}


@router.post("/agent/connect/devices/{device_id}/providers/{provider}/login")
@limiter.limit("10/minute")
def sign_in(request: Request, device_id: str, provider: str):
    return _sign_in_order(request, device_id, provider, "login")


@router.post("/agent/connect/devices/{device_id}/providers/{provider}/logout")
@limiter.limit("10/minute")
def sign_out(request: Request, device_id: str, provider: str):
    return _sign_in_order(request, device_id, provider, "logout")


def _owns(uid: str, device_id: str) -> bool:
    try:
        return devices.owns(uid, device_id)
    except Exception as exc:
        raise _unavailable("owner check", exc) from None


# --- The program on the computer --------------------------------------------


def _may_pair(uid: str) -> bool:
    try:
        account_status.ensure_active(uid)
    except ApiAccountInactive:
        return False
    return connect_access.enabled(uid)


@router.post("/connect/pair/inspect")
@limiter.shared_limit("10/minute", scope="connect_pair")
def inspect_code(request: Request, payload: InspectRequest):
    """Whose account a code belongs to, in full: the person at the computer
    decides by it, and a shortened address can be imitated."""
    try:
        info = devices.details(payload.code, verifier=payload.verifier, guided=payload.guided)
        uid, key = info["uid"], info.get("key")
        if not _may_pair(uid):
            raise ConnectDeviceError("invalid_code")
        account = str(auth.get_user(uid).email or "").strip()
        if account and not payload.steps and not payload.verifier:
            devices.question(uid, info["pairing_id"], payload.code, "terminal")
    except ConnectDeviceError as exc:
        raise _refused(exc.code) from None
    except Exception as exc:
        raise _unavailable("inspect", exc) from None
    if not account:
        raise _refused("invalid_code")
    detail = {"pairing_id": info["pairing_id"], "order": info.get("order", 0)} if payload.guided else {}
    if payload.guided and payload.steps:
        detail.update(steps=True, service_steps=True, deferred=True, account_key=connect_state.account_key(uid),
                      seconds=max(0, info["expires_at"].timestamp() - time.time()))
    return {"account": account, **({"key": key} if key else {}), **detail}


@router.post("/connect/pair/step", status_code=204)
@limiter.limit("30/minute")
def pairing_question(request: Request, payload: PairingQuestion):
    try:
        info = devices.details(payload.code, verifier=payload.verifier, guided=True)
        if info["pairing_id"] != payload.pairing_id:
            raise ConnectDeviceError("invalid_code")
        devices.question(info["uid"], payload.pairing_id, payload.code, payload.step)
    except ConnectDeviceError as exc:
        raise _refused(exc.code) from None
    except Exception as exc:
        raise _unavailable("pairing question", exc) from None
    return Response(status_code=204)


@router.post("/connect/pair/decline", status_code=204)
@limiter.shared_limit("10/minute", scope="connect_pair")
def decline_code(request: Request, payload: DeclineRequest):
    try:
        info = devices.details(payload.code, verifier=payload.verifier)
        if info["pairing_id"] != payload.pairing_id:
            raise ConnectDeviceError("invalid_code")
        devices.cancel_pairing(info["uid"], payload.pairing_id, reason=payload.reason)
    except ConnectDeviceError as exc:
        raise _refused(exc.code) from None
    except Exception as exc:
        raise _unavailable("decline", exc) from None
    return Response(status_code=204)


@router.post("/connect/pair", status_code=201)
@limiter.shared_limit("10/minute", scope="connect_pair")
def pair_computer(request: Request, payload: PairRequest, background_tasks: BackgroundTasks):
    """The computer's token. Its plaintext is in this answer and nowhere else, ever."""
    guided = payload.guided or payload.awaiting is not None
    try:
        uid, device, token = devices.pair(
            payload.code, verifier=payload.verifier, name=payload.name, platform=connect_state.platform_of(payload.platform),
            arch=payload.arch if re.fullmatch(r"[A-Za-z0-9_-]{1,20}", payload.arch) else "",
            version=connect_state.version_of(payload.version), allowed=_may_pair,
            guided=guided, awaiting=payload.awaiting)
    except ConnectDeviceError as exc:
        raise _refused(exc.code) from None
    except persistence_guard.AccountDeletionInProgress:
        raise _refused("invalid_code") from None
    except Exception as exc:
        raise _unavailable("pair", exc) from None
    logging.info("Connect computer paired device=%s platform=%s", device["id"], device["platform"] or "-")
    if not guided:
        background_tasks.add_task(_mail_new_computer, uid, device["name"])
    return {"device_id": device["id"], "token": token, "account_key": connect_state.account_key(uid),
            **({"pending": True} if guided else {})}


@router.post("/connect/device/pairing", status_code=204)
@limiter.limit("30/minute")
def pairing_progress(request: Request, payload: PairingProgress, background_tasks: BackgroundTasks):
    try:
        token_hash = hash_token(_bearer(request.headers.get("authorization")))
        done = devices.progress(token_hash, payload.awaiting)
    except (InvalidToken, persistence_guard.AccountDeletionInProgress):
        raise _refused("revoked") from None
    except Exception as exc:
        raise _unavailable("pairing progress", exc) from None
    if not done:
        raise _refused("revoked")
    if not payload.awaiting:
        background_tasks.add_task(_mail_new_computer, *done)
    return Response(status_code=204)


def _mail_new_computer(uid: str, name: str) -> None:
    """A computer the user did not connect is somebody else's way in: they hear of each one."""
    if not mailer.is_configured():
        return
    try:
        plans = connect_access.named(connect_access.open_providers(uid))
    except TierStatusUnavailable:
        # The warning matters more than whose name stands in it.
        plans = "both"
    try:
        recipient = str(auth.get_user(uid).email or "").strip()
        if recipient:
            mailer.deliver_now(mailer.build_new_computer_message(
                recipient=recipient, computer=name, app_url=f"{SITE_URL}/app",
                plans=plans,
                language=account_language.of(uid, db=db_firestore)))
    except Exception as exc:
        logging.warning("Connect mail not sent category=%s", safe_exception(exc))


@router.delete("/connect/device", status_code=204)
@limiter.limit("20/minute")
def leave(request: Request):
    """The computer removes itself. A repetition gets 401 like every other
    token that is none, which the program reads as done. Also while the plans
    are closed: taking access away is always possible."""
    try:
        token_hash = hash_token(_bearer(request.headers.get("authorization")))
    except InvalidToken:
        raise _refused("revoked") from None
    # First: a removal that ended before its line did is made good by the next.
    line = hub.of_token(token_hash)
    try:
        device = devices.leave(token_hash) or (line.device if line else None)
    except Exception as exc:
        raise _unavailable("leave", exc) from None
    if device is None:
        raise _refused("revoked")
    hub.drop(device.uid, device.device_id, "revoked")
    logging.info("Connect computer left device=%s", device.device_id)
    return Response(status_code=204)


@router.get("/connect/profile")
@limiter.limit("60/minute")
async def computer_profile(request: Request):
    """The facts a message starts with: as much as the read-only memory server
    gives. Read side by side, and shown only once every check has passed."""
    try:
        token_hash = hash_token(_bearer(request.headers.get("authorization")))
        line = hub.of_token(token_hash)
        if line is None:
            device = await run_sync(devices.current, token_hash)
            check = run_sync(account_status.ensure_active, device.uid)
        else:
            # Removing the computer ends its line, so an open one speaks for it.
            device = line.device
            fresh = time.monotonic() - line.checked < CHECKED_SECONDS
            check = asyncio.sleep(0) if fresh else run_sync(_check, device)
        _, memory, language = await asyncio.gather(
            check, run_sync(_memory, device.uid, line is not None and line.memory), run_sync(lambda: account_language.of(device.uid, db=db_firestore)))
    except (InvalidToken, ApiAccountInactive):
        raise _refused("revoked") from None
    except HTTPException:
        raise
    except Exception as exc:
        raise _unavailable("profile", exc) from None
    return {"language": language, **memory}


def _memory(uid: str, changes: bool) -> dict:
    """``changes``: the program can have the memory changed (connect_memory.py)
    and tells its sessions of a newer ``memory_version``."""
    if not _open_providers(uid):
        raise _refused("disabled")
    _throttle(uid, "connect_profile", 60)
    try:
        tier = get_user_tier(uid)
    except TierStatusUnavailable:
        tier = None
    snapshot = memory_repository.snapshot(uid, max_notes_chars=cfg.get_memory_char_limit(tier))
    if not changes:
        return {"memory": memory_view(snapshot).memory}
    if not snapshot.available:
        # An empty memory would be news to it. So it goes on with what it knows.
        raise HTTPException(status_code=503, detail="Memory is temporarily unavailable.", headers={"Retry-After": "5"})
    said = {"memory_version": [snapshot.revision, snapshot.profile_revision]}
    if not snapshot.writable:
        return {**said, "memory": memory_view(snapshot).memory}
    return {**said, "memory": agent_memory.render_memory_block(snapshot), "memory_update": {
        "prompt": agent_memory.CONNECT_MEMORY_PROMPT, "description": agent_memory.tool_description(),
        "schema": argument_schema(agent_memory.AuditUpdateMemoryArgs)}}


# --- The line ----------------------------------------------------------------


async def _admit(token: str):
    """``(device, open providers, None)`` or ``(None, (), reason)`` for ``bye``."""
    try:
        device = await _checked(devices.authenticate, token)
        _, providers = await asyncio.gather(_checked(account_status.ensure_active, device.uid),
                                            _checked(connect_access.open_providers, device.uid))
    except (InvalidToken, ApiAccountInactive):
        return None, (), "revoked"
    except Exception as exc:
        # Not known is not refused: "shutdown" lets the computer try again.
        logging.warning("Connect line check failed category=%s", safe_exception(exc))
        return None, (), "shutdown"
    return (device, providers, None) if providers else (None, (), "disabled")


async def _let_in(token: str) -> bool:
    """Whether there is room for this computer, once it is its turn."""
    try:
        token_hash = hash_token(token)
    except InvalidToken:
        # ``_admit`` says so without reading anything.
        return True
    if not hub.has_room(token_hash):
        if not _full_told:
            _full_told["told"] = True
            logging.error("Connect lines full limit=%d", most_lines())
        return False
    wait = hub.turn(ADMIT_SECONDS, ADMIT_WAIT_SECONDS)
    if wait is None:
        return False
    await asyncio.sleep(wait)
    return True


async def _refuse_line(websocket: WebSocket, reason: str) -> None:
    logging.info("Connect line refused reason=%s", reason)
    try:
        await websocket.send_text(json.dumps({"t": "bye", "reason": reason}))
        await websocket.close(code=1000)
    except Exception as exc:
        logging.debug("Connect refusal not delivered category=%s", safe_exception(exc))


@router.websocket("/connect/ws")
async def computer_line(websocket: WebSocket):
    if websocket.headers.get("origin") is not None:
        # A page in a browser, never our program.
        await websocket.close(code=1008)
        return
    await websocket.accept()
    try:
        api_uid_limiter.check("address:" + client_ip_key(websocket), "connect_line", 60)
    except ApiUidRateLimitExceeded:
        await _refuse_line(websocket, "shutdown")
        return
    if hub.closing:
        await _refuse_line(websocket, "shutdown")
        return
    token = _bearer(websocket.headers.get("authorization"))
    if not await _let_in(token):
        await _refuse_line(websocket, "busy")
        return
    since = time.monotonic()
    device, providers, refused = await _admit(token)
    if refused:
        await _refuse_line(websocket, refused)
        return
    try:
        hello = parse(await asyncio.wait_for(websocket.receive_text(), HELLO_SECONDS)) or {}
    except Exception:
        hello = {}
    protocol = hello.get("protocol")
    if hello.get("t") != "hello" or type(protocol) is not int:
        await _refuse_line(websocket, "protocol")
        return
    version = connect_state.version_of(hello.get("version"))
    said = {"version": version, "providers": connect_state.providers_of(hello.get("providers")),
            "access": connect_state.access_of(hello.get("access"))}
    platform = connect_state.platform_of(hello.get("platform"))
    if platform:
        said["platform"] = platform
    if protocol != PROTOCOL or connect_state.outdated(version):
        await _save(device, said)
        await _refuse_line(websocket, "update_required" if protocol <= PROTOCOL else "protocol")
        return
    line = Line(websocket, device)
    line.version = version
    line.rollback = connect_state.rollback_of(hello.get("update"))
    line.checks = connect_state.checks_of(hello.get("check"))
    line.chats = connect_state.chats_of(hello.get("chats"))
    line.providers, line.access, line.unsaved, line.checked = said["providers"], said["access"], said, since
    line.helpers = hello.get("consens_helpers") is True
    line.images = hello.get("consens_images") is True
    line.cloud = hello.get("consens_cloud") is True
    line.memory = hello.get("consens_memory") is True
    line.consens_chats = hello.get("consens_chats") is True
    line.files = hello.get("files") is True
    line.projects = connect_state.projects_of(hello.get("projects"))
    line.undo = connect_state.undo_of(hello.get("undo"))
    line.copies = connect_state.copies_of(hello.get("copies"))
    line.schedules = connect_state.schedules_of(hello.get("schedules"))
    line.later = connect_state.later_of(hello.get("later"))
    line.shorten = connect_state.shorten_of(hello.get("shorten"))
    line.guides = connect_state.guides_of(hello.get("guides"))
    line.coordinates = connect_state.coordinates_of(hello.get("coordinates"))
    line.note_images = hello.get("note_images") is True
    line.installs = connect_state.installs_of(hello.get("installs"))
    line.sign_in_check = type(hello.get("sign_in_check")) is int and hello["sign_in_check"] == 1
    instance = hello.get("instance")
    if line.sign_in_check and isinstance(instance, str) and re.fullmatch(r"[a-f0-9]{24}", instance):
        line.instance = instance
    _legacy_registration(line, line.providers, {})
    line.git = connect_state.git_of(hello.get("git"))
    line.carried = connect_state.carried_of(hello.get("carried"))
    line.browser = connect_state.browser_of(hello.get("browser"))
    line.auto = connect_state.auto_of(hello.get("auto"))
    line.simulator = connect_state.simulator_of(hello.get("simulator"))
    line.load = connect_state.load_of(hello.get("load"))
    line.usage = connect_state.usage_of(hello.get("usage"))
    line.warm = connect_state.warm_of(hello.get("warm"))
    line.balance = connect_state.balance_of(hello.get("balance"))
    # Before anybody can send on the line: the program ends one on which something comes ahead of the welcome.
    cloud = await _cloud_of(line)
    refused = hub.register(line, since)
    if refused:
        await _refuse_line(websocket, refused)
        return
    logging.info("Connect line open device=%s version=%s", device.device_id, version)
    account_changes.changes.computer_changed(device.uid, device.device_id)
    beside = []
    try:
        await _welcome(line, providers, cloud)
        beside = [asyncio.ensure_future(task) for task in (_ping(line), _watch(line, providers), _keep(line))]
        await _until_over(line, beside)
    except LineError:
        pass
    finally:
        for task in beside:
            task.cancel()
        hub.unregister(line)
        line.lost()
        if hub.get(device.uid, device.device_id) is None:
            live_board.computer_away(device.uid, device.device_id)
            await asyncio.shield(_save(device, {**line.unsaved, "providers": line.providers}, local=line.sign_in_check))
        logging.info("Connect line closed device=%s", device.device_id)


@router.websocket("/connect/view")
async def computer_view(websocket: WebSocket):
    """The computer's second line, for the projects and the browser somebody looks at (services/connect_views.py)."""
    if websocket.headers.get("origin") is not None:
        await websocket.close(code=1008)
        return
    try:
        api_uid_limiter.check("address:" + client_ip_key(websocket), "connect_line", 60)
        line = hub.of_token(hash_token(_bearer(websocket.headers.get("authorization"))))
    except (ApiUidRateLimitExceeded, InvalidToken):
        line = None
    if line is None:
        # The line of the chats was checked against the account. Without it nothing is known of this computer.
        await websocket.close(code=1008)
        return
    await websocket.accept()
    device = line.device
    await connect_views.serve(websocket, device.uid, device.device_id, lambda: hub.get(device.uid, device.device_id) is not None)


def _signed_in(token: object) -> str | None:
    """The account behind the first message of a page's own line, None when it may not have one."""
    if not isinstance(token, str) or not token.strip():
        return None
    try:
        uid = verify_user_token(token)
        return uid if connect_access.open_providers(uid) else None
    except Exception:
        return None


@router.websocket("/connect/screen")
async def browser_screen(websocket: WebSocket):
    """The browser of a chat on the user's computer, for the panel beside the chat (services/connect_screens.py)."""
    await websocket.accept()
    try:
        hello = json.loads(await asyncio.wait_for(websocket.receive_text(), HELLO_SECONDS))
    except Exception:
        hello = None
    hello = hello if isinstance(hello, dict) else {}
    uid = await asyncio.to_thread(_signed_in, hello.get("id_token"))
    if uid is None:
        await connect_screens.end(websocket, connect_screens.FORBIDDEN)
        return
    try:
        api_uid_limiter.check(uid, "connect_screen", 60)
    except ApiUidRateLimitExceeded:
        await connect_screens.end(websocket, connect_screens.BUSY)
        return
    device_id = str(hello.get("device_id"))
    await connect_screens.serve(websocket, uid, device_id, str(hello.get("view")), lambda: hub.get(uid, device_id) is not None)


async def _cloud_of(line: Line) -> bool:
    # Read only for a program that knows it: the tier can come from the database.
    return line.cloud and await _checked(cloud_available, line.device.uid)


async def _welcome(line: Line, providers, cloud: bool) -> None:
    await line.send({"t": "welcome", "protocol": PROTOCOL, "heartbeat": HEARTBEAT_SECONDS, "version": PROGRAM_VERSION,
                     "minimum_version": connect_state.MINIMUM_VERSION, "providers": list(providers), "consens_helpers": True, "consens_memory": True, "consens_chats": True, "consens_handbook": True, "browser": True, "beside": True, "accounts": True,
                     **({"consens_images": True} if image_generation.enabled() else {}),
                     **({"consens_cloud": True} if cloud else {}),
                     "checks": connect_access.automatic_checks(providers),
                     "check_depths": connect_access.check_depths(),
                     # Nothing is said that nobody would get.
                     **({"news": True} if push.enabled() else {}), "planned_news": True,
                     **({"live": True} if apns.configured() else {})})


def _news(line: Line, message: dict) -> None:
    """An answer on the computer ended, waits for its user or no longer does: handed on to
    their devices (services/push.py), kept nowhere, and of a task at set
    times also by mail and Telegram (planned_news.py). What it cannot read it
    leaves out, for programs newer than this server."""
    chat, kind = message.get("chat"), message.get("kind")
    task = planned_news.task_of(message)
    if not isinstance(chat, str) or not isinstance(kind, str):
        return
    question = message.get("question", "")
    main_answer = kind == "answered" and question == "main"
    if not main_answer and (not isinstance(question, str) or (question and not re.fullmatch("[0-9a-f]{32}", question))):
        return
    if kind == "answered" and not question:
        return
    # Without a chat a task tells of itself (planned_news.py).
    if not (task and kind in push.TASK_KINDS if chat == "" else _CHAT.fullmatch(chat) and kind in {*push.KINDS, push.OVER, "answered"}):
        return
    try:
        api_uid_limiter.check(line.device.uid, "connect_news", NEWS_PER_MINUTE)
    except ApiUidRateLimitExceeded:
        return
    # The chat's id as the page has it (static/js/connect.js chatId).
    name = f"pc_{line.device.device_id}_{chat}" if chat else ""
    if kind == push.OVER:
        if question:
            push.over(line.device.uid, name, question, last=True)
        else:
            push.over(line.device.uid, name)
        return
    if kind == "answered":
        push.over(line.device.uid, name, question)
        return
    # Older servers still deliver the failed run. No model or task name leaves the computer.
    if task and kind == "failed" and (reason := message["task"].get("reason")) in ("model_unavailable", "signed_out"):
        name, kind = "", reason
    if question and kind == push.WAITING:
        push.tell(line.device.uid, name, kind, question)
    else:
        push.tell(line.device.uid, name, push.LEFT if kind == push.DONE and message.get("left") is True else kind)
    if task:
        planned_news.write(line.device.uid, line.device.device_id, name, kind, task)


def _beside(line: Line, message: dict) -> None:
    """A chat there began another one: that one belongs into the same project
    of the user here. The computer says it again until it hears back."""
    chat, other = message.get("chat"), message.get("of")
    if not all(chat_projects.valid_plan_chat(one) for one in (chat, other)):
        return
    try:
        api_uid_limiter.check(line.device.uid, "connect_beside", BESIDE_PER_MINUTE)
    except ApiUidRateLimitExceeded:
        return
    # A slow database must not hold up what else the line says.
    task = asyncio.ensure_future(_place_beside(line, chat, other))
    _placing.add(task)
    task.add_done_callback(_placing.discard)


async def _place_beside(line: Line, chat: str, other: str) -> None:
    try:
        place = (chat_projects.place_beside, db_firestore, line.device.uid, chat, other)
        # Most projects are folders, of which nothing is kept here. Or the page is about to say where the other chat stands.
        if not await _in_background(*place):
            await asyncio.sleep(BESIDE_AGAIN_SECONDS)
            await _in_background(*place)
        await line.send({"t": "beside", "chat": chat})
    except LineError:
        pass
    except Exception as error:
        logging.warning("Connect chat not placed device=%s category=%s", line.device.device_id, safe_exception(error))


async def _until_over(line: Line, beside: list) -> None:
    """A computer that takes nothing more may still look connected for
    minutes: a line that is lost gives its place back without its word."""
    listening, lost = asyncio.ensure_future(_listen(line)), asyncio.ensure_future(line.closed.wait())
    beside += [listening, lost]
    await asyncio.wait({listening, lost}, return_when=asyncio.FIRST_COMPLETED)
    if not listening.done() and line.ending is not None:
        # The goodbye is said, its close still to come.
        await asyncio.wait({line.ending}, timeout=SEND_SECONDS)
    if listening.done():
        listening.result()


def _of_helpers(uid: str, device_id: str, message: dict) -> bool:
    """The cloud computer is a helper by its model's name. Only a start says
    that; whatever else is said reaches both, and each knows its own."""
    if message["t"] == "helper_start":
        return (connect_cloud if message.get("model") == CLOUD_MODEL else connect_helpers).receive(uid, device_id, message)
    return all([service.receive(uid, device_id, message) for service in (connect_helpers, connect_cloud)])


async def _listen(line: Line) -> None:
    pace = Pace()
    closing = set()
    while not line.closed.is_set():
        try:
            text = await line.websocket.receive_text()
        except Exception:
            # Closed from either side; a binary message ends it as well.
            return
        line.heard = time.monotonic()
        # Of this thread alone: a busy machine is not the computer's doing.
        began = time.thread_time()
        message = parse(text)
        if message is None:
            await line.end("protocol")
            return
        kind = message["t"]
        if kind == "providers":
            said = connect_state.providers_of(message.get("providers"))
            _legacy_registration(line, said, line.providers)
            if not connect_state.same_news(line.providers, said):
                line.unsaved["providers"] = said
            before, line.providers = line.providers, said
            if not connect_state.same_states(before, said):
                account_changes.changes.computer_changed(line.device.uid, line.device.device_id)
        elif kind in {"res", "chunk", "end", "pull"} and not line.receive(message):
            await line.end("protocol")
            return
        elif kind in HELPER_KINDS:
            if not _of_helpers(line.device.uid, line.device.device_id, message):
                await line.end("protocol")
                return
            if kind == "helper_over":
                for service in (connect_images, connect_memory, connect_chats):
                    service.withdraw(line.device.uid, line.device.device_id, message["run"], over=True)
                if message.get("confirm") is True:
                    closing.add(message["run"])
        elif kind == "news":
            _news(line, message)
        elif kind == "beside":
            _beside(line, message)
        elif kind == "live":
            # What its answers do right now, for the display on an iPhone. Kept in memory while they run.
            live_board.computer(line.device.uid, line.device.device_id, message.get("runs"))
        # A stop can take time. Keep reading the line and confirm on the last result or the next heartbeat.
        if closing and kind in {"helper_over", "helper_got", "pong"}:
            for run in tuple(closing):
                if not any(service.running(line.device.uid, line.device.device_id, run) for service in (connect_helpers, connect_cloud)):
                    await line.send({"t": "helper_closed", "run": run})
                    closing.remove(run)
        await pace.wait(time.thread_time() - began)


async def _ping(line: Line) -> None:
    """Apart from ``_watch``: a slow database must not look like a dead line."""
    number, next_ping = 0, 0.0
    try:
        while not line.closed.is_set():
            now = time.monotonic()
            if now - line.heard > DEAD_SECONDS:
                await line.end("protocol")
                return
            if now >= next_ping:
                number, next_ping = number + 1, now + HEARTBEAT_SECONDS
                await line.send({"t": "ping", "n": number})
            await asyncio.sleep(ACCESS_SECONDS)
    except LineError:
        pass


def _check_rules(providers) -> tuple:
    return connect_access.automatic_checks(providers), connect_access.check_depths()


async def _watch(line: Line, providers) -> None:
    """Whether the account may still use its plans, which, and what checks by itself."""
    checks = _check_rules(providers)
    try:
        while not line.closed.is_set():
            # Without a thread where the switch alone decides: closing must not
            # queue behind checks that hang.
            open_now = (await _checked(_providers_now, line.device.uid, providers) if connect_access.reads_account()
                        else connect_access.open_providers(line.device.uid))
            if not open_now:
                _gone(line.device.uid, line.device.device_id)
                await line.end("disabled")
                return
            if (open_now, _check_rules(open_now)) != (providers, checks):
                providers, checks = open_now, _check_rules(open_now)
                await _welcome(line, providers, await _cloud_of(line))
            await asyncio.sleep(ACCESS_SECONDS)
    except LineError:
        pass


async def _keep(line: Line) -> None:
    """The database's part of a line. Apart from ``_watch``, which must close
    a provider also while a read or a write here hangs."""
    asked, ahead = line.checked, 0.0
    while not line.closed.is_set():
        now = time.monotonic()
        recheck = now - asked >= RECHECK_SECONDS
        if recheck:
            asked, connected = now, await _in_background(_still_connected, line.device)
            if connected is False:
                _gone(line.device.uid, line.device.device_id)
                await line.end("revoked")
                return
            if connected:
                line.checked = now
        if line.used is not None and now - line.used < IN_USE_SECONDS and now - ahead >= AHEAD_SECONDS:
            ahead = now
            await _in_background(_read_ahead, line.device.uid)
        if (recheck or line.unsaved) and line.device.device_id not in _saved:
            # The list of models stays shown while the computer is off.
            fields, line.unsaved = {**line.unsaved, "providers": line.providers}, {}
            await _save(line.device, fields, local=line.sign_in_check)
        await asyncio.sleep(ACCESS_SECONDS)


def _checked(function, *args):
    return asyncio.get_running_loop().run_in_executor(_checks, function, *args)


def _in_background(function, *args):
    return asyncio.get_running_loop().run_in_executor(_background, function, *args)


def _providers_now(uid: str, before):
    try:
        return connect_access.open_providers(uid)
    except TierStatusUnavailable:
        return before


def _check(device) -> None:
    devices.current(device.token_hash)
    account_status.ensure_active(device.uid)


def _still_connected(device) -> bool | None:
    """None when it cannot be read: the line stays, but vouches for nothing."""
    try:
        _check(device)
        return True
    except (InvalidToken, ApiAccountInactive):
        return False
    except Exception as exc:
        logging.warning("Connect recheck unavailable category=%s", safe_exception(exc))
        return None


def _read_ahead(uid: str) -> None:
    try:
        refresh_account_status(uid)
    except AuthenticationUnavailable:
        # The next request reads it itself and says so if it cannot.
        pass


async def _save(device, fields: dict, *, local=False) -> None:
    """At most once a minute, except for an account that is not among those saved last: a message written
    while the computer is away names it. Signed out for a moment keeps the one before."""
    accounts = {(plan, field, said[field]) for plan, said in (fields.get("providers") or {}).items()
                for field in ("subscription", *(["sign_in"] if local else [])) if said.get(field)}
    if device.device_id not in _saved or accounts - _saved[device.device_id]:
        _saved[device.device_id] = accounts
        await _in_background(_note_seen, device, fields, local)


def _note_seen(device, fields: dict, local=False) -> None:
    # Offline messages may keep the device-scoped label only when the
    # computer compares it. A relay-generated label expires with the line.
    omit = {"path", "target", "pending", "downloading"}
    if not local:
        omit.add("sign_in")
    if "providers" in fields:
        fields = {**fields, "providers": {
            name: {key: ({k: v for k, v in value.items() if k != "id"} if key == "attempt" else value)
                   for key, value in status.items() if key not in omit
                   and not (key == "attempt" and name == "claude")}
            for name, status in fields["providers"].items()
        }}
    try:
        devices.seen(device.token_hash, **fields)
    except Exception as exc:
        # Also a computer removed meanwhile: the time is all that is lost.
        logging.info("Connect last seen not saved category=%s", safe_exception(exc))


# --- A running project ---------------------------------------------------------


class ViewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    device_id: str = Field(max_length=64)
    # What the computer answered to the signed request for it (connect/view.mjs).
    view: str = Field(max_length=64)
    key: str = Field(max_length=16)
    # In the page's own frame, or else in a tab of its own.
    framed: bool = False
    # Where in the project it goes on.
    path: str = Field(default="/", max_length=agent_apps.PATH_CHARS)


@router.post("/connect/views")
@limiter.limit("60/minute")
def open_view(request: Request, payload: ViewRequest):
    """The address on the app host behind which the project is. It grants
    nothing the computer did not: a view it does not know leads nowhere."""
    uid, _ = _allowed(request)
    if not agent_apps.host() or not connect_views.valid(payload.device_id, payload.view, payload.key):
        raise _refused("not_found")
    if hub.get(uid, payload.device_id) is None:
        raise _refused("device_offline" if _owns(uid, payload.device_id) else "not_found")
    site = connect_views.site_of(request.headers.get("origin", ""), request.headers.get("host", "")) if payload.framed else ""
    if payload.framed and not site:
        raise _refused("not_found")
    language = i18n.chosen_language(request.cookies.get(i18n.LANGUAGE_COOKIE)) or ""
    view = connect_views.View(uid, payload.device_id, payload.view, payload.key, site, language)
    return {"url": agent_apps.open_url(connect_views.issue_open(view, payload.path))}


# --- Passing through ----------------------------------------------------------


def _fields(body: bytes) -> dict:
    """Only inspect the fields needed to route and authorize this request."""
    try:
        payload = json.loads(body)
    except (ValueError, RecursionError):
        payload = None
    return payload if isinstance(payload, dict) else {}


def _model_allowed(payload: dict, providers) -> str | None:
    """Why a message may not go out, by its code."""
    several = payload.get("models")
    if payload.get("model_id") == _PLAN_AUTO and several is None:
        # The computer picks among the plans open here, the only ones it was told of.
        return None if providers else "disabled"
    asked = [payload, *(several if isinstance(several, list) else [])]
    models = [_PLAN_MODEL.fullmatch(str(one.get("model_id") or "")) if isinstance(one, dict) else None for one in asked]
    if None in models:
        return "model_unavailable"
    return None if all(model[1] in providers for model in models) else "disabled"


def _allow_helpers(uid: str, device_id: str, payload: dict) -> str | None:
    """Lets the agent on the computer hand parts of this one answer to the
    consens models its user named with @ (services/connect_helpers.py). The
    message's identity when this is new, None when it was here before."""
    run = payload.get("client_request_id")
    try:
        ids = [str(one["model_id"]).removeprefix("consens:") for one in payload["consens_models"]]
        models = known_models(ids)
    except (KeyError, TypeError, ValueError):
        raise _refused("helper_unavailable") from None
    if not isinstance(run, str) or not connect_paths.REQUEST.fullmatch(run):
        raise _refused("helper_unavailable")
    require_ai_consent(uid)
    # The default chat model is open to every tier, as in a chat of its own.
    agent.require_model_access(uid, [one for one in ids if one != default_agent_model_id()])
    key = _provider_key("helper")
    new = connect_helpers.allow(uid, device_id, run, models, reserve=_reserving(uid, "connect_helper"), api_key=key,
                                repository=chat.run_usage_repository)
    return run if new else None


def _provider_key(what: str) -> str:
    key = openrouter_api_key(resolve_developer_api_keys())
    if not key and not mock_llm_enabled():
        logging.error("Connect %s has no provider key", what)
        raise _refused(f"{what}_unavailable")
    return key


def _reserving(uid: str, purpose: str, estimate: int | None = None):
    def reserve(usage_key: str) -> bool:
        # Without the task: the receipt keeps a hash of what it is given.
        _, result, _ = chat.reserve_usage_run(uid, {"usage_run_key": usage_key}, tier=get_user_tier(uid), deep_think=False,
                                              purpose=purpose, mode="compare", planned_operations=1, estimate=estimate)
        return not result.idempotent
    return reserve


def _allow_images(uid: str, device_id: str, payload: dict) -> str | None:
    """Lets the agent on the computer have pictures made for this one answer,
    because its user named @Image (services/connect_images.py). Returns as
    ``_allow_helpers``."""
    run = payload.get("client_request_id")
    if not image_generation.enabled() or not isinstance(run, str) or not connect_paths.REQUEST.fullmatch(run):
        raise _refused("image_unavailable")
    require_ai_consent(uid)
    new = connect_images.allow(
        uid, device_id, run, reserve=_reserving(uid, "connect_image", micro_eur(image_generation.NEEDED_NANOS)), api_key=_provider_key("image"),
        remaining=lambda: agent_quota.remaining_allowance(db_firestore, uid), repository=chat.run_usage_repository)
    return run if new else None


def _allow_memory(uid: str, device_id: str, payload: dict) -> str | None:
    """Lets the agent on the computer change the user's memory for this one
    answer (services/connect_memory.py). The page says that it is no temporary
    chat and no side question; where the chat may reach the person's own files,
    or several models answer, nothing is allowed whatever it says. Never a
    reason to refuse the message. Returns as ``_allow_helpers``."""
    run, project = payload.get("client_request_id"), payload.get("project")
    own = project is None or (isinstance(project, dict) and project.get("access") == "own")
    if not own or payload.get("models") or not isinstance(run, str) or not connect_paths.REQUEST.fullmatch(run):
        return None
    return run if connect_memory.allow(uid, device_id, run) else None


def _allow_chats(uid: str, device_id: str, payload: dict) -> str | None:
    """Lets the agent on the computer look through the user's chats at consens
    for this one answer (services/connect_chats.py), whatever it may do there:
    they are read like a web page. The page says that it is no temporary chat
    and no side question; several models that answer beside each other have no
    such tool. Never a reason to refuse the message. Returns as
    ``_allow_helpers``."""
    run = payload.get("client_request_id")
    if payload.get("models") or not isinstance(run, str) or not connect_paths.REQUEST.fullmatch(run):
        return None
    return run if connect_chats.allow(uid, device_id, run) else None


def _allow_cloud(uid: str, device_id: str, run, *, asked: bool) -> str | None:
    """Lets the agent on the computer give orders for the user's cloud
    computer during this one answer (services/connect_cloud.py). ``asked``:
    the user just said so, with @Cloud or on the card, and hears why not. A
    yes from earlier in the chat is never a reason to refuse the message.
    Returns as ``_allow_helpers``."""
    try:
        if not isinstance(run, str) or not connect_paths.REQUEST.fullmatch(run) or not cloud_available(uid):
            raise _refused("cloud_unavailable")
        require_ai_consent(uid)
    except HTTPException:
        if asked:
            raise
        return None
    return run if connect_cloud.permit(uid, device_id, run) else None


def _allow(line, uid: str, device_id: str, payload: dict) -> list:
    """What this message allows beside the plan, as ``(services, run)``: a
    program that does not know a field cannot use what it names."""
    allowed = []
    if payload.get("consens_models") and line.helpers:
        allowed.append((connect_helpers, _allow_helpers(uid, device_id, payload)))
    if payload.get("consens_images") is True and line.images:
        try:
            allowed.append((connect_images, _allow_images(uid, device_id, payload)))
        except HTTPException:
            _withdraw(uid, device_id, allowed, over=False)
            raise
    if payload.get("consens_memory") is True and line.memory:
        allowed.append((connect_memory, _allow_memory(uid, device_id, payload)))
    if payload.get("consens_chats") is True and line.consens_chats:
        allowed.append((connect_chats, _allow_chats(uid, device_id, payload)))
    if payload.get("consens_cloud") in ("named", True) and line.cloud:
        try:
            allowed.append((connect_cloud, _allow_cloud(uid, device_id, payload.get("client_request_id"),
                                                        asked=payload["consens_cloud"] == "named")))
        except HTTPException:
            _withdraw(uid, device_id, allowed, over=False)
            raise
    return allowed


def _withdraw(uid: str, device_id: str, allowed: list, *, over: bool) -> None:
    for service, run in allowed:
        if run:
            service.withdraw(uid, device_id, run, over=over)


def _relay_line(request: Request, device_id: str):
    uid, providers = _allowed(request)
    _known_device(device_id)
    _throttle(uid, "connect_relay", 600)
    line = hub.get(uid, device_id)
    if line is None and not _owns(uid, device_id):
        raise _refused("not_found")
    return uid, line, providers


def _raw_tail(request: Request, device_id: str) -> bytes:
    raw = request.scope.get("raw_path") or request.url.path.encode()
    prefix = f"/connect/d/{device_id}/".encode()
    return raw[len(prefix):] if raw.startswith(prefix) else b"%"


@router.api_route("/connect/d/{device_id}/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
@limiter.limit("600/minute")
async def pass_through(request: Request, device_id: str, path: str):
    """One request of the owner's browser to their computer, and its answer.

    No header of the browser goes along and none of the computer comes back:
    from it only a status and a type out of short lists.
    """
    started = time.monotonic()
    uid, line, providers = await run_sync(_relay_line, request, device_id)
    found = connect_paths.match(request.method, _raw_tail(request, device_id))
    if found is None:
        return refusal("unknown_path")
    route, target = found

    def log(status):
        logging.info("Connect relay device=%s route=%s:%s status=%s ms=%d", device_id, route.method, route.pattern,
                     status, (time.monotonic() - started) * 1000)

    def refuse(code):
        response = refusal(code)
        log(f"{response.status_code}:{code}")
        return response

    query = connect_paths.clean_query(route, request.query_params.multi_items())
    if query is None:
        return refuse("unknown_path")
    if route.body == "file":
        # In a header: an address stands in the logs of every proxy on the way.
        query = {"name": name if connect_paths.FILE_NAME.fullmatch(name := request.headers.get("x-file-name", "")) else ""}
        # The carried answer it came out of (connect/carried.mjs).
        if connect_paths.TURN.fullmatch(turn := request.headers.get("x-file-turn", "")):
            query["turn"] = turn
    try:
        body = await request.body() if route.body else b""
    except ClientDisconnect:
        return refuse("cancelled")
    if len(body) > route.body_limit:
        return refuse("too_large")
    allowed = []
    if route.pattern in ("providers/chatgpt/login", "providers/claude/check", "providers/claude/login"):
        if target.split("/")[1] not in providers:
            return refuse("disabled")
        if route.pattern != "providers/chatgpt/login" or _fields(body).get("action") != "cancel":
            await run_sync(_throttle, uid, route.pattern, 10)
    if route.answer == "stream" and route.body:
        payload = _fields(body)
        reason = _model_allowed(payload, providers)
        if reason:
            return refuse(reason)
        # One that only asks for an answer it lost allows no new work.
        if any(payload.get(name) for name in ("consens_models", "consens_images", "consens_memory", "consens_chats", "consens_cloud")) and not payload.get("recover_only") and (
                route.pattern == "agent" and line is not None):
            allowed = await run_sync(_allow, line, uid, device_id, payload)
    elif route.pattern == HOLD and line is not None and line.cloud:
        payload = _fields(body)
        if payload.get("consens_cloud") is True and payload.get("action") in ("continue", "always"):
            # Before the computer hears the yes: its order comes right behind it.
            run = target.split("/")[-2]
            allowed = [(connect_cloud, await run_sync(lambda: _allow_cloud(uid, device_id, run, asked=True)))]
    if line is None:
        return refuse("device_offline")

    # Recheck after the last await. From here through admission a legacy
    # account switch cannot overtake the request on its way to the computer.
    login = route.pattern == "providers/chatgpt/login" and _fields(body).get("action") == "start"
    repair = route.pattern == "doctor/repair" and _fields(body).get("id") in ("chatgpt.switch", "chatgpt.login")
    if login and line.instance and _fields(body).get("instance") != line.instance:
        return refuse("sign_in_changed")
    if (login or repair) and not line.sign_in_check and line.providers.get("chatgpt", {}).get("state") in ("ready", "limited"):
        return refuse("sign_in_changed")
    placing = route.pattern in _STARTS and request.method in ("POST", "PATCH")
    if placing:
        fields = _fields(body)
        if request.method == "PATCH":
            changes = fields.keys() - {"proof", "sign_in"}
            placing = route.pattern == "planned/{task}" and not (
                changes == {"enabled"} and fields.get("enabled") is False
                or changes == {"project_instructions"} and isinstance(fields.get("project_instructions"), str))
        elif route.pattern == "agent" and fields.get("recover_only") is True:
            placing = False
        elif route.pattern.endswith("/git/checks"):
            placing = fields.get("on") is not False
    if placing:
        # A program that compares by itself also knows what one of before had reported of the same account.
        code = "" if line.sign_in_check and "sign_in" in fields else _other_account(
            line, providers, fields.get("sign_in"), fields.get("model_id"))
        if code and "sign_in" not in fields:
            code = "page_outdated"
        if code:
            if allowed:
                _withdraw(uid, device_id, allowed, over=False)
            # Only the chat itself says that it is not looking for an earlier answer. What waits for the
            # computer leaves it out and would take an event stream for a message that arrived.
            if code == "page_outdated" and route.pattern == "agent" and fields.get("recover_only") is False:
                log(f"200:{code}")
                return outdated(request_language(request))
            return refuse(code)
        line.placing += 1
    exchange = None
    gone = asyncio.ensure_future(until_gone(request.receive))
    try:
        exchange = line.open(lasting=route.answer == "stream")
        answering = asyncio.ensure_future(_answer(exchange, route, target, query, body, log))
        await asyncio.wait({gone, answering}, return_when=asyncio.FIRST_COMPLETED)
        if not answering.done():
            answering.cancel()
            await asyncio.gather(answering, return_exceptions=True)
            raise LineError("cancelled")
        response = answering.result()
    except LineError as exc:
        if exchange is not None:
            await exchange.close()
        return refuse(exc.code)
    except asyncio.TimeoutError:
        await exchange.close()
        return refuse("device_offline")
    except BaseException:
        if exchange is not None:
            await exchange.close()
        raise
    finally:
        if placing:
            line.placing -= 1
        gone.cancel()
        await asyncio.gather(gone, return_exceptions=True)
    if allowed and not isinstance(response, RelayResponse) and not (route.pattern == HOLD and response.status_code < 400):
        # The computer began no answer with it: it refused the message, or had answered it before.
        _withdraw(uid, device_id, allowed, over=response.status_code < 400)
    return response


async def _answer(exchange, route, target, query, body, log):
    body_type = {"json": connect_paths.JSON_TYPE, "file": connect_paths.BINARY_TYPE}.get(route.body, "")
    status, said = await exchange.start(method=route.method, path="/" + target, query=query, type=body_type, body=body,
                                        accept_gzip=route.answer != "stream")
    kind = connect_paths.answer_type(route, said)
    if status not in connect_paths.STATUSES or (kind is None and status != 204):
        raise LineError("provider_error")
    # A file may be JSON, too; what is no 200 is an answer of the app.
    if status == 204 or (kind == connect_paths.JSON_TYPE and not (route.answer == "file" and status == 200)):
        response = await collected(exchange, status)
        log(status)
        return response
    if status != 200:
        raise LineError("provider_error")
    return RelayResponse(exchange, status, kind, on_end=lambda: log(status))
