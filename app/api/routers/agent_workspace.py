"""The account's workspace from the browser (agent_workspace.py,
workspace-view.js, docs/agent-mode.md "Arbeitsplatz"): the live view of its
Chrome, the user's takeover, resetting the browser and the list of sites it
is logged in to (agent-sign-ins.js).

The view is a WebSocket the server carries through to the workspace's VM
(agent_vm.workspace_name) over a command on the
provider's exec API, workspace_vm/browser/relay.py, whose
stdin and stdout carry the VNC bytes. The provider's token goes only to
api.sprites.dev, never to an address of the VM (where a service could answer
that the agent can change). The
browser signs in with its first message ({"id_token"}), never in the URL.
The relay's states (setup, starting, ready, error) come as JSON lines on its
stderr and go on as text; after "ready" both ways carry VNC bytes. A view
ends after VIEW_SECONDS: an open view keeps the VM awake. An account has one
view at a time (the newest wins, agent_workspace.claim_view), its time
counts against the day's VM time (agent_vm_time.py) and never runs past it,
and opening is rate limited. Its first state ("connecting") names what is
left of the day's VM time (``left_seconds``, absent without a cap) for the
panel's head. While the server wakes
the VM, "waking" carries about when the browser's start ends
(``until``), as setup and starting do after it. A VM the provider does not
start keeps the view waiting with "repairing" while the server asks it again
and restores it (_repairing), and ends it with "stuck" (CLOSE_STUCK) when
that did not bring it back. From there the user may start a new computer in
its place (replace_workspace), and the view waits for that with "replacing"
(_replaced). Before any of it the app may ask for the workspace
(warm_workspace), so the view finds it awake with its Chrome running.

Why the server ends a view or terminal is its last message, the reason as a
state (_end, CLOSE_REASONS; "error" before a close with 1011), and the close
code after it. The message is what the browser reads: the proxies in front
of this server pass a close on without its code (prod 2026-11-28: a browser
got 1005 for 4403 and for 4503, took "stuck" for a dropped connection and
tried again instead of offering the new computer).

How a view or terminal ended goes to the log with its close code, who ended
it (the browser, the relay, the provider's socket) and the numbers they gave,
never an account; the relay's "error" state and a failed carry too. Per UTC
day ``ops_metrics/workspace-view-{day}`` counts them anonymously: opened,
refused or failed by reason, how they ended, their open seconds and a bucket
of their length (written off the event loop, never raised).

The terminal is the user's own shell in the workspace,
the same way: a WebSocket carried to an exec with a TTY on the provider's
API (agent_vm.terminal_argv), with the agent's rights and nothing more, one
per account, its time VM time. The first message also names the terminal's
size ({"id_token", "cols", "rows"}); then the browser's binary frames are
keystrokes and {"type": "resize", "cols", "rows"} resizes it; the server's
binary frames are the terminal's output. The reviewers never see it: it is
the user's work, not the agent's.

The server's safety rules (workspace_guard.py) see both:
the relay's stderr also names the host of every page a tab shows
({"visit"}), the VM's network counters ({"net"}) and its Chrome policy
({"policy"}), each page with who steered then (_steering: the user from
their takeover on, else the agent they watch); the view's bytes count, the
terminal's do not; a workspace the rules closed refuses a new view,
terminal or takeover (CLOSE_GUARDED, CLOSE_LOCKED) and ends an open one
within workspace_guard.CHECK_SECONDS.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from pydantic import Field

from app.api.routers.agent import require_agent_access, vm_allowed
from app.api.routers.chat_history import _chat_uid
from app.core.observability import safe_exception
from app.core.rate_limit import ApiUidRateLimitExceeded, api_uid_limiter, limiter
from app.core.security import db_firestore, verify_user_token
from app.services import agent_vm, agent_vm_time, agent_workspace, workspace_guard
from app.services.agent_documents import Strict

router = APIRouter()
VIEW_SECONDS = 60 * 60
# Views an account may open per minute (a reload or a second window, not a loop).
VIEWS_PER_MINUTE = 6
SIGN_IN_SECONDS = 15
UPSTREAM_OPEN_SECONDS = 30
# The relay's own limit lies this far past the view's.
RELAY_GRACE_SECONDS = 60
# The relay's first bytes on stderr: its states, one JSON line each.
STATE_LINE_BYTES = 4096
# The terminal's size, as xterm.js reports it (workspace-view.js), within reason.
TERMINAL_COLS, TERMINAL_ROWS = (2, 500), (2, 200)
RESIZE_BYTES = 200
NO_STORE = {"Cache-Control": "private, no-store"}


class Control(Strict):
    holder: str = Field(pattern=r"^(user|agent)$")


class Warm(Strict):
    # The user reaches for the workspace's button now (workspace-view.js warm).
    intent: bool = False


def allowed(uid):
    """The workspace comes with the VM (routers/agent.py vm_allowed) and a
    provider."""
    return vm_allowed(uid) and agent_vm.configured()


def owner(request):
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not allowed(uid):
        raise HTTPException(status_code=403, detail="The workspace is not available on your account.")
    return uid


def _store():
    from app.services.agent_runs import AgentRunStore
    return AgentRunStore(db_firestore)


def _backend():
    vm = agent_vm.backend()
    if vm is None:
        raise agent_vm.VMUnavailable("no provider configured")
    return vm


@router.get("/agent/workspace")
@limiter.limit("60/minute")
def workspace_status(request: Request):
    """Whether this account has the workspace, and whether a chat's message
    uses it right now (the view says so; the user may still look)."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not allowed(uid):
        return JSONResponse({"available": False}, headers=NO_STORE)
    body = {"available": True, "in_use": bool(agent_workspace.held_by(db_firestore, uid))}
    guard = workspace_guard.status(uid)
    if guard.closed:
        # Closed by the server's safety rules: until when (None: until consens.io looked at it).
        body["guard"] = {"state": guard.state, "until": guard.until.isoformat() if guard.until else None}
    return JSONResponse(body, headers=NO_STORE)


@router.post("/agent/workspace/warm")
@limiter.limit("30/minute")
def warm_workspace(request: Request, payload: Warm):
    """Wakes the account's workspace and starts its browser in the
    background, before the user opens it (agent_workspace.warm_later, which
    decides whether: often it began one a moment ago). Answers at once."""
    uid = owner(request)
    # An open view keeps the workspace awake itself (another tab of the
    # account asks all the same), and a warm-up would look at the Chrome the
    # user is watching.
    warming = not _viewing.get(uid) and agent_workspace.warm_later(_store(), uid, intent=payload.intent) is not None
    return JSONResponse({"warming": warming}, headers=NO_STORE)


# How many live views each account has open in this process (one server
# instance): none of them is warmed under (warm_workspace).
_viewing: dict[str, int] = {}

# Why a workspace gets no new computer (agent_workspace.replace_refusal), as
# the view says it.
REPLACE_REFUSALS = {
    "running": (409, "The agent is working in the workspace. Try again when its response is done."),
    "recent": (429, "Your workspace got a new computer less than an hour ago. Try again later."),
}


@router.post("/agent/workspace/replace")
@limiter.limit("5/minute")
def replace_workspace(request: Request):
    """A new computer for a workspace that does not start and that no
    restore brought back (agent_workspace.replace; the view offers it with
    "stuck"). Its files and sign-ins go with the old one, so only on the
    user's word, behind what the view itself asks for: the sign-in, the
    safety rules, today's VM time. Answers at once; the view then connects
    again and waits ("replacing"). ``replacing`` is False where this
    process knows nothing to replace (the VM answers, or its repair still
    runs): the view's new connection shows which."""
    uid = owner(request)
    guard = workspace_guard.status(uid)
    if guard.closed:
        raise HTTPException(status_code=403, detail=workspace_guard.user_text(guard))
    if _time_left(uid)[0] < 1:
        raise HTTPException(status_code=403, detail="The workspace’s time for today is used up. It is back tomorrow.")
    if not agent_workspace.replacing(uid):
        reason = agent_workspace.replace_refusal(_store(), uid)
        if reason in REPLACE_REFUSALS:
            status, text = REPLACE_REFUSALS[reason]
            return JSONResponse({"error": text, "code": reason}, status_code=status, headers=NO_STORE)
        if reason is None:
            agent_workspace.replace_later(db_firestore, uid)
    return JSONResponse({"replacing": agent_workspace.replacing(uid), **_until(uid)}, headers=NO_STORE)


@router.post("/agent/workspace/control")
@limiter.limit("30/minute")
def workspace_control(request: Request, payload: Control):
    """The user takes the browser over (refreshed by the open view every
    CONTROL_REFRESH_SECONDS, else it expires) or hands it back. Meanwhile
    the agent waits (agent_workspace.set_control)."""
    uid = owner(request)
    guard = workspace_guard.status(uid)
    if payload.holder == "user" and guard.closed:
        raise HTTPException(status_code=403, detail=workspace_guard.user_text(guard))
    record = agent_workspace.record(db_firestore, uid)
    if not record.get("name"):
        raise HTTPException(status_code=404, detail="Open the workspace first.")
    try:
        vm = _backend()
        try:
            agent_workspace.set_control(db_firestore, uid, vm, payload.holder)
        finally:
            vm.close()
    except agent_vm.VMUnavailable as exc:
        logging.warning("Agent workspace control unavailable category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="The workspace is not reachable right now. Try again.") from None
    _note_takeover(uid, payload.holder)
    return JSONResponse({"holder": payload.holder, "seconds": agent_workspace.CONTROL_SECONDS}, headers=NO_STORE)


@router.post("/agent/workspace/reset-browser")
@limiter.limit("5/minute")
def reset_workspace_browser(request: Request):
    """Signs the workspace's browser out of everything: its profile goes,
    never while a chat's message uses the workspace."""
    from app.services.llm.provider_runtime import ProviderCancellation
    uid = owner(request)
    kept = agent_workspace.record(db_firestore, uid)
    if not kept.get("name") and not kept.get("browser"):
        return JSONResponse({"status": "reset"}, headers=NO_STORE)
    if agent_workspace.held_by(db_firestore, uid):
        return JSONResponse({"error": "The agent is working in the workspace. Try again when its response is done.",
                             "code": "running"}, status_code=409)
    # No checkpoint from before brings the sign-ins back (restorable): set
    # first, so a failure here leaves the browser as it is.
    agent_workspace.raise_restore_floor(_store(), uid)
    try:
        vm = _backend()
        try:
            agent_workspace.reset_browser(vm, uid, ProviderCancellation())
            # The browser VM from before the move onto one computer, with its
            # own profile, also where the workspace was not opened since.
            agent_workspace.delete_old_browser(db_firestore, uid, vm)
        finally:
            vm.close()
    except agent_vm.VMUnavailable as exc:
        logging.warning("Agent workspace reset unavailable category=%s", safe_exception(exc))
        return JSONResponse({"error": "The workspace is not reachable right now. Try again.",
                             "code": "vm_unavailable"}, status_code=503)
    # Logged in nowhere now: the list the agent kept says so too.
    agent_workspace.clear_sign_ins(db_firestore, uid)
    return JSONResponse({"status": "reset"}, headers=NO_STORE)


class OpenApp(Strict):
    # The card's app (agent-activity.js appCard): the process that serves it and where.
    process: str = Field(pattern=r"^[a-f0-9]{8}$")
    port: int = Field(ge=1024, le=65535)
    path: str = Field(default="/", max_length=2000)


@router.post("/agent/workspace/app")
@limiter.limit("30/minute")
def open_workspace_app(request: Request, payload: OpenApp):
    """An app the agent serves in the workspace, for the user's own browser
    (agent_apps.py): where its process runs, the address a new tab opens,
    good for agent_apps.OPEN_SECONDS, on the service's host for apps.
    ``{"running": false}`` once the process has ended: the card then offers
    to ask the agent for a new start. The process counts the VM's time
    (agent_vm_processes.py), so opening its app costs none."""
    from app.services import agent_app_tunnel, agent_apps, agent_vm_processes
    uid = owner(request)
    if not agent_apps.host():
        raise HTTPException(status_code=404, detail="Apps are not available here.")
    guard = workspace_guard.status(uid)
    if guard.closed:
        return JSONResponse({"error": workspace_guard.user_text(guard), "code": "guarded"}, status_code=403)
    try:
        vm = _backend()
        try:
            name = agent_workspace.open_workspace(vm, uid, db=db_firestore)
            running, ends, chat = agent_vm_processes.app_state(vm, name, payload.process, payload.port)
        finally:
            vm.close()
    except agent_vm.VMUnavailable as exc:
        logging.warning("Agent workspace app unavailable category=%s", safe_exception(exc))
        return JSONResponse({"error": "The workspace is not reachable right now. Try again.",
                             "code": "vm_unavailable"}, status_code=503)
    if not running:
        return JSONResponse({"running": False}, headers=NO_STORE)
    # Its next request opens the tunnel again (a tab left on an app that had ended).
    agent_app_tunnel.expect(uid)
    token = agent_apps.issue_open(uid, payload.port, payload.path, agent_apps.app_key(uid, chat, payload.port))
    return JSONResponse({"running": True, "url": agent_apps.open_url(token),
                         **({"ends_at": ends * 1000} if ends else {})}, headers=NO_STORE)


class SignIn(Strict):
    site: str = Field(min_length=1, max_length=300)


@router.get("/agent/workspace/sign-ins")
@limiter.limit("30/minute")
def workspace_sign_ins(request: Request):
    """Where the workspace's browser is logged in, as the agent noted it
    (agent_workspace.sign_ins; Settings → Connections, agent-sign-ins.js)."""
    uid = owner(request)
    return JSONResponse({"sign_ins": agent_workspace.sign_ins(agent_workspace.record(db_firestore, uid))},
                        headers=NO_STORE)


@router.post("/agent/workspace/sign-ins/remove")
@limiter.limit("30/minute")
def remove_workspace_sign_in(request: Request, payload: SignIn):
    """Takes a site off the list. The browser stays logged in there: the
    user logs out on the site itself, or everywhere (reset-browser)."""
    uid = owner(request)
    entries = agent_workspace.note_sign_in(db_firestore, uid, payload.site, "", False)
    return JSONResponse({"sign_ins": entries}, headers=NO_STORE)


def _sign_in(token):
    """The account behind the view's first message, or None."""
    if not isinstance(token, str) or not token.strip():
        return None
    try:
        uid = verify_user_token(token)
        require_agent_access(uid)
    except Exception:
        return None
    return uid if allowed(uid) else None


def _open(uid, seconds, start=None):
    """The workspace for the view (created if nothing used it yet, its
    tools up to date): the exec address of its relay on the provider's API,
    for at most ``seconds`` (the VM ends the relay by itself then).
    ``start`` (agent_workspace.Start) learns what the browser's start has to do."""
    store = _store()
    agent_workspace.record_for_view(store, uid, provider="sprites")
    vm = _backend()
    try:
        name = agent_workspace.open_workspace(vm, uid, start=start, db=store.db)
        argv = agent_vm.wrapped_command(f"exec python3 {agent_workspace.BROWSER_RELAY}", seconds + RELAY_GRACE_SECONDS,
                                        False)
        return vm.exec_url(name, argv, cwd=agent_vm.SERVER_HOME, stdin=True)
    finally:
        vm.close()


def _open_terminal(uid, seconds, size):
    """The workspace for the terminal (created if nothing used it yet, its
    tools up to date): the exec address of a login shell with a TTY of
    ``size`` (cols, rows) as the agent's user, for at most ``seconds``."""
    store = _store()
    agent_workspace.record_for_view(store, uid, provider="sprites")
    vm = _backend()
    try:
        name = agent_workspace.open_workspace(vm, uid, db=store.db)
        return vm.exec_url(name, agent_vm.terminal_argv(seconds + RELAY_GRACE_SECONDS), cwd=agent_vm.SERVER_HOME,
                           stdin=True, tty=size)
    finally:
        vm.close()


def _size(cols, rows):
    """The terminal's (cols, rows) from the browser, or None when either is no whole number in range."""
    if type(cols) is not int or type(rows) is not int:
        return None
    if not (TERMINAL_COLS[0] <= cols <= TERMINAL_COLS[1] and TERMINAL_ROWS[0] <= rows <= TERMINAL_ROWS[1]):
        return None
    return cols, rows


async def connect_upstream(url):
    """The relay's exec WebSocket with the provider's token, which goes
    to the provider's API only (tests replace it)."""
    from websockets.asyncio.client import connect
    if not url.startswith("wss://" + agent_vm.SPRITES_API.split("://", 1)[1] + "/"):
        raise ValueError("The view connects to the provider's API only.")
    return await connect(url, additional_headers={"Authorization": f"Bearer {os.getenv('SPRITES_TOKEN', '').strip()}"},
                         open_timeout=UPSTREAM_OPEN_SECONDS, max_size=8 * 1024 * 1024, ping_interval=20,
                         ping_timeout=40, close_timeout=2)


async def _state(websocket, state, **fields):
    """Tells the view or terminal a state; False when it is gone already (a
    tab closed while it connected)."""
    try:
        await websocket.send_text(json.dumps({"state": state, **fields}))
    except (WebSocketDisconnect, RuntimeError):
        return False
    return True


# While the server wakes the VM for the view (_open: its status, a
# VM that slept, its tools, a new one's setup), the view hears about when
# the start ends ("waking" with "until"). With only the relay's first state,
# after the wake, a view that waited 15 s for a cold VM would show no bar.
# First after WAKE_FIRST_SECONDS: a
# VM that is up answers sooner, and the bar shows after 1.2 s anyway.
WAKE_FIRST_SECONDS = 1.0
WAKE_LOOK_SECONDS = 0.5


async def _waking(websocket, uid, seconds, start):
    """_open in a thread, telling the view each new estimate while it runs."""
    opening = asyncio.ensure_future(asyncio.to_thread(_open, uid, seconds, start))
    told, wait = {}, WAKE_FIRST_SECONDS
    while not (await asyncio.wait({opening}, timeout=wait))[0]:
        wait = WAKE_LOOK_SECONDS
        until = _until(uid)
        if until and until != told:
            told = until
            await _state(websocket, "waking", **until)
    return opening.result()


# A VM the provider did not start (its gateway's 502 after the whole wait)
# is asked again at once and, stuck, goes back to its newest checkpoint by
# itself (agent_vm.watch, agent_workspace.heal). The view waits for that
# with "repairing" instead of ending with "not reachable" and a button that
# meets the same answer: until the VM is reached again, nothing works on it
# any more (no probe, no heal: "stuck") or REPAIR_WAIT_SECONDS passed (the
# second answer and three tries of a restore, about 50 s each). What it is
# told to expect, REPAIR_SECONDS, is the second answer, one restore and the
# start after it.
REPAIR_SECONDS = agent_workspace.START_SECONDS["repair"]
REPAIR_WAIT_SECONDS = agent_workspace.REPAIR_WAIT_SECONDS
REPAIR_LOOK_SECONDS = 1.0
# The state again this often: a view that is gone ends the wait.
REPAIR_TELL_SECONDS = 10


class _Stuck(Exception):
    """The VM does not start and nothing repairs it now."""


async def _repairing(websocket, uid, seconds, start):
    """Waits while the account's stuck VM is asked again and restored, then
    opens it (_waking). Raises _Stuck when that did not bring it back."""
    from datetime import datetime, timedelta, timezone
    name = agent_vm.workspace_name(uid)
    until = (datetime.now(timezone.utc) + timedelta(seconds=REPAIR_SECONDS)).isoformat()
    deadline, told = time.monotonic() + REPAIR_WAIT_SECONDS, None
    while agent_vm.unresponsive_status(name) is not None:
        now = time.monotonic()
        if now >= deadline or not (agent_vm.checking(name) or agent_workspace.healing(uid)):
            raise _Stuck()
        if told is None or now - told >= REPAIR_TELL_SECONDS:
            told = now
            if not await _state(websocket, "repairing", until=until):
                raise WebSocketDisconnect()
        await asyncio.sleep(REPAIR_LOOK_SECONDS)
    try:
        return await _waking(websocket, uid, seconds, start)
    except agent_vm.VMUnavailable as exc:
        # Only a VM that was waited for is stuck; the provider's own answer
        # about one it never marked (its API, not the VM) is an error like any.
        if told is not None and agent_vm.unresponsive(exc):
            raise _Stuck() from None
        raise


async def _connect(uid, seconds, url, kind="view"):
    """``(id, upstream)``: this view or terminal claimed as the account's one
    (agent_workspace.claim_view) while its exec socket opens, not before
    it: each is a round trip the user waits for."""
    claim = asyncio.ensure_future(asyncio.to_thread(agent_workspace.claim_view, _store(), uid, seconds, kind))
    try:
        upstream = await connect_upstream(url)
    except BaseException:
        claim.cancel()
        # No answer at all: the next start asks the VM anew (agent_workspace._ready).
        agent_vm.lose_contact(agent_vm.workspace_name(uid))
        raise
    try:
        return await claim, upstream
    except BaseException:
        try:
            await upstream.close()
        except Exception:
            pass
        raise


def _no_answer(exc):
    """Whether the exec socket's handshake got no usable answer (broke off,
    refused, ran out of time), as against the provider's own refusal with a
    status. A VM waking from its pause breaks the first handshake off (test
    Sprite 2026-11-20: after 12 min of idle the first try failed, the second
    a second later held; agent_vm._connect_exec tries twice for the same
    reason). The view then opens the VM once more the long way, whose
    requests wait for its wake and say when it does not start, instead of
    ending with an error for the user to retry."""
    from websockets.exceptions import InvalidHandshake, InvalidStatus
    return isinstance(exc, (OSError, EOFError, InvalidHandshake)) and not isinstance(exc, InvalidStatus)


# The user started a new computer for a stuck workspace (replace_workspace):
# whoever opens the view or the terminal meanwhile waits for it instead of
# meeting a VM half deleted or half set up, at most REPLACE_WAIT_SECONDS (its
# own steps end by their limits well before).
REPLACE_WAIT_SECONDS = 600


async def _replaced(websocket, uid):
    """Waits while the account's workspace gets its new computer, telling
    the view "replacing" with about when it ends: each new estimate, and
    again every REPAIR_TELL_SECONDS. Whether it waited."""
    deadline, told, last = time.monotonic() + REPLACE_WAIT_SECONDS, None, 0.0
    while agent_workspace.replacing(uid) and time.monotonic() < deadline:
        until, now = _until(uid), time.monotonic()
        if until != told or now - last >= REPAIR_TELL_SECONDS:
            told, last = until, now
            if not await _state(websocket, "replacing", **until):
                raise WebSocketDisconnect()
        await asyncio.sleep(REPAIR_LOOK_SECONDS)
    return told is not None


async def _opened(websocket, uid, seconds, start):
    """``(url, waited)``: the VM open for the view (_waking), after its new
    computer where one is on its way (_replaced) and after its repair where
    the provider did not start it (_repairing)."""
    waited = await _replaced(websocket, uid)
    try:
        return await _waking(websocket, uid, seconds, start), waited
    except agent_vm.VMUnavailable as exc:
        if not agent_vm.unresponsive(exc):
            raise
        start.end()
        return await _repairing(websocket, uid, seconds, start), True


def _until(uid):
    """About when the browser's start ends (agent_workspace.start_until), for
    the view's progress bar: {"until": ISO time} or {}.
    A message's workbench start counts too: the view waits for its setup
    (one computer)."""
    until = agent_workspace.start_until(uid, agent_workspace.START_KINDS)
    return {"until": until.isoformat()} if until is not None else {}


def _time_left(uid):
    """``(seconds, day_left)``: how long this view may stay open, VIEW_SECONDS
    at most what is left of today's VM time (agent_vm_time.py), and what is
    left of the day (None without a cap). A failed read leaves the hour and
    says nothing about the day."""
    try:
        limit = agent_vm_time.daily_limit(uid)
        if limit is None:
            return VIEW_SECONDS, None
        left = int(limit - agent_vm_time.used(db_firestore, uid))
        return min(VIEW_SECONDS, left), max(0, left)
    except Exception as exc:
        logging.warning("Agent workspace view time unavailable category=%s", safe_exception(exc))
        return VIEW_SECONDS, None


# Anonymous daily counters of views and terminals, beside the audit's
# (agent_audit_metrics.py): one document per UTC day, labels and numbers only.
METRICS_COLLECTION = "ops_metrics"
# Upper bounds of a view's open time in seconds; the last bucket is "over3600".
OPEN_BOUNDS = (10, 30, 120, 600, 1800, 3600)


def _metrics_on():
    # Test and mock profiles share the real Firestore locally: no counters.
    return not any(os.getenv(key) == "1" for key in ("UNIT_TEST_MODE", "E2E_TEST_MODE", "MOCK_LLM"))


def _open_bucket(seconds):
    for bound in OPEN_BOUNDS:
        if seconds <= bound:
            return f"le{bound}"
    return f"over{OPEN_BOUNDS[-1]}"


def _count(kind, outcome, seconds=None):
    """Adds one ``outcome`` of a view or terminal to today's counters (and its
    open seconds with their bucket): one merge of Firestore increments. Never
    an account, a chat or any text; failures are logged, never raised."""
    if not _metrics_on():
        return
    try:
        from google.cloud import firestore
        day = agent_vm_time.day_key()
        counts = {outcome: firestore.Increment(1)}
        if seconds is not None:
            counts["seconds"] = firestore.Increment(int(seconds))
            counts["open_" + _open_bucket(seconds)] = firestore.Increment(1)
        db_firestore.collection(METRICS_COLLECTION).document(f"workspace-view-{day}").set(
            {kind: counts, "day": day, "updated_at": firestore.SERVER_TIMESTAMP}, merge=True)
    except Exception as exc:
        logging.warning("Agent workspace %s metrics not saved category=%s", kind, safe_exception(exc))


def _charge(uid, seconds):
    agent_vm_time.charge(_store(), uid, seconds)


# Why the server closed a view or terminal (workspace-view.js CLOSED, FINAL):
# the code it closes with, and the state it says right before (_end), which
# is the one that arrives. The view tries again by itself only after a close
# without a reason.
CLOSE_ENDED, CLOSE_REPLACED, CLOSE_NO_TIME, CLOSE_TOO_MANY = 4410, 4409, 4402, 4429
CLOSE_FORBIDDEN = 4403
# The server's safety rules closed the workspace: until the next UTC day, or until consens.io looked at it.
CLOSE_GUARDED, CLOSE_LOCKED = 4423, 4424
# The provider does not start the VM, and its restore did not help (_repairing).
CLOSE_STUCK = 4503
CLOSE_REASONS = {CLOSE_ENDED: "ended", CLOSE_REPLACED: "replaced", CLOSE_NO_TIME: "no_time",
                 CLOSE_TOO_MANY: "too_many", CLOSE_FORBIDDEN: "forbidden", CLOSE_GUARDED: "guarded",
                 CLOSE_LOCKED: "locked", CLOSE_STUCK: "stuck"}


def _guard_code(guard):
    return CLOSE_LOCKED if guard.state == "locked" else CLOSE_GUARDED


async def _end(websocket, code):
    """Closes a view or terminal with ``code``, its reason (CLOSE_REASONS)
    said first as the last state: the code alone does not reach the browser.
    Text among the VNC bytes is the view's to pick out (workspace-view.js
    connect)."""
    reason = CLOSE_REASONS.get(code)
    if reason is not None:
        await _state(websocket, reason)
    try:
        await websocket.close(code=code)
    except Exception:
        pass


async def _refuse(websocket, kind, code):
    """Closes a view or terminal before it opened, with its reason, logged and
    counted. Counted first: once the socket is closed, nothing guarantees the
    task runs on (a test client ends it at once; the count went missing in 1
    of 6 runs)."""
    logging.info("Agent workspace %s refused code=%d", kind, code)
    await asyncio.to_thread(_count, kind, "refused_" + CLOSE_REASONS[code])
    await _end(websocket, code)


async def _admit(websocket, kind):
    """A view's or terminal's start: the account behind its first message
    (signed in, allowed the VM), the rate limit and what is left of today's
    VM time. ``(uid, seconds, first message, day_left)``, or None once it is
    closed."""
    await websocket.accept()
    try:
        first = await asyncio.wait_for(websocket.receive_text(), SIGN_IN_SECONDS)
        hello = json.loads(first) if first.startswith("{") else {}
    except Exception:
        hello = {}
    hello = hello if isinstance(hello, dict) else {}
    uid = await asyncio.to_thread(_sign_in, hello.get("id_token"))
    if uid is None:
        await _refuse(websocket, kind, CLOSE_FORBIDDEN)
        return None
    try:
        api_uid_limiter.check(uid, f"agent:workspace_{kind}", VIEWS_PER_MINUTE)
    except ApiUidRateLimitExceeded:
        await _refuse(websocket, kind, CLOSE_TOO_MANY)
        return None
    # Two reads of the account, side by side: the user waits for both.
    guard, (seconds, day_left) = await asyncio.gather(asyncio.to_thread(workspace_guard.status, uid),
                                                      asyncio.to_thread(_time_left, uid))
    if guard.closed:
        await _refuse(websocket, kind, _guard_code(guard))
        return None
    if seconds < 1:
        await _refuse(websocket, kind, CLOSE_NO_TIME)
        return None
    return uid, seconds, hello, day_left


class Meter:
    """The bytes a view or terminal carried (both ways) since the guard last took them."""

    def __init__(self):
        self.bytes = 0

    def add(self, data):
        self.bytes += len(data)

    def take(self):
        taken, self.bytes = self.bytes, 0
        return taken


async def _carry(websocket, upstream, uid, kind, view_id, seconds, started, to_vm, to_browser, ending=None,
                 meter=None):
    """Carries both ways until one side ends, the time is up, a newer one
    of this kind took over or the server's safety rules closed the
    workspace; then counts the open time as VM time and closes with the
    reason (CLOSE_*). ``ending`` is what the two ways noted about their end
    (who, and the numbers they got), for the log; ``meter`` what they
    carried, which the safety rules count (the view's, not the terminal's)."""
    ending = ending if ending is not None else {}
    async def replaced():
        # A newer view (or terminal) of the account took over: this one ends.
        while True:
            await asyncio.sleep(agent_workspace.VIEW_CHECK_SECONDS)
            try:
                if not await asyncio.to_thread(agent_workspace.holds_view, db_firestore, uid, view_id, kind):
                    return
            except Exception as exc:
                logging.info("Agent workspace %s check failed category=%s", kind, safe_exception(exc))

    async def guarded():
        # The bytes so far go to the safety rules now and then (each hand-over
        # is a count in Firestore); a workspace they closed (also by another
        # way, the agent's calls) ends this one.
        handed = time.monotonic()
        while True:
            await asyncio.sleep(workspace_guard.CHECK_SECONDS)
            if meter is not None and time.monotonic() - handed >= workspace_guard.VIEW_BYTES_SECONDS:
                handed = time.monotonic()
                workspace_guard.note_view_bytes(uid, meter.take())
            try:
                found = await asyncio.to_thread(workspace_guard.status, uid)
            except Exception as exc:
                logging.info("Agent workspace %s guard check failed category=%s", kind, safe_exception(exc))
                continue
            if found.closed:
                return found

    watcher = asyncio.ensure_future(replaced())
    guard = asyncio.ensure_future(guarded())
    tasks = [asyncio.ensure_future(to_vm()), asyncio.ensure_future(to_browser()), watcher, guard]
    done, _ = await asyncio.wait(tasks, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
    for task in tasks:
        task.cancel()
    if meter is not None:
        workspace_guard.note_view_bytes(uid, meter.take())
    # A way that broke (the provider's socket dropped, a send into a closed
    # socket): its kind of error, never its words.
    for task in done:
        if task not in {watcher, guard} and not task.cancelled() and task.exception() is not None:
            ending.setdefault("by", "error")
            logging.warning("Agent workspace %s carry failed category=%s", kind, safe_exception(task.exception()))
    try:
        # Stdin ends (0x04, the relay's; a terminal ends with its socket).
        if kind == "view":
            await upstream.send(b"\x04")
    except Exception:
        pass
    try:
        await upstream.close()
    except Exception:
        pass
    # Open views keep the VM awake: their time counts as VM time.
    elapsed = time.monotonic() - started
    await asyncio.to_thread(_charge, uid, elapsed)
    # Its hour, or today's VM time, is over; a newer one took over; or the
    # safety rules closed the workspace.
    closed = guard.result() if guard in done and not guard.cancelled() and guard.exception() is None else None
    code = (CLOSE_ENDED if seconds >= VIEW_SECONDS else CLOSE_NO_TIME) if not done \
        else _guard_code(closed) if closed is not None else CLOSE_REPLACED if watcher in done else 1000
    by = CLOSE_REASONS.get(code) or ending.get("by") or "unknown"
    details = "".join(f" {key}={ending[key]}" for key in ("browser_code", "upstream_code", "exit")
                      if isinstance(ending.get(key), int))
    logging.info("Agent workspace %s closed seconds=%d code=%d by=%s%s", kind, int(elapsed), code, by, details)
    # Counted before the close, as in _refuse: once the socket is closed,
    # nothing guarantees the task runs on (a push CI run lost the end
    # counter).
    await asyncio.to_thread(_count, kind, "end_" + by, elapsed)
    await _end(websocket, code)


@router.websocket("/agent/workspace/view")
async def workspace_view(websocket: WebSocket):
    admitted = await _admit(websocket, "view")
    if admitted is None:
        return
    uid, seconds, _, day_left = admitted
    if not await _state(websocket, "connecting", **({} if day_left is None else {"left_seconds": day_left})):
        return
    started = time.monotonic()
    # The browser's start as the view waits for it: waking (_waking) and the
    # relay's states setup and starting carry about when it ends ("until"),
    # also that of the account's provisioning when it sets it up right now.
    start = agent_workspace.Start(uid, "browser")
    try:
        url, repaired = await _opened(websocket, uid, seconds, start)
        try:
            view_id, upstream = await _connect(uid, seconds, url)
        except Exception as exc:
            if not _no_answer(exc):
                raise
            logging.info("Agent workspace view handshake failed once category=%s", safe_exception(exc))
            # _connect forgot the last contact: this open asks the VM itself.
            url, again = await _opened(websocket, uid, seconds, start)
            repaired = repaired or again
            view_id, upstream = await _connect(uid, seconds, url)
        if repaired:
            # The wait for the repair or the new computer is not the view's time.
            started = time.monotonic()
    except WebSocketDisconnect:
        start.end()
        return
    except _Stuck:
        start.end()
        logging.warning("Agent workspace view unavailable category=stuck")
        await asyncio.to_thread(_count, "view", "failed_stuck")
        await _end(websocket, CLOSE_STUCK)
        return
    except Exception as exc:
        start.end()
        logging.warning("Agent workspace view unavailable category=%s", safe_exception(exc))
        await _state(websocket, "error")
        await websocket.close(code=1011)
        await asyncio.to_thread(_count, "view", "failed")
        return
    await asyncio.to_thread(_count, "view", "opened")
    ending = {}
    meter = Meter()

    async def to_vm():
        # The view's bytes go to the relay's stdin (exec frames 0x00).
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                ending.setdefault("by", "browser")
                ending.setdefault("browser_code", message.get("code"))
                return
            if message.get("bytes") is not None:
                meter.add(message["bytes"])
                await upstream.send(b"\x00" + message["bytes"])

    async def to_browser():
        # stdout (0x01) is VNC once the relay said "ready"; its states come
        # as JSON lines on stderr (0x02) before, and the whole time what the
        # safety rules count (relay_line); the exit (0x03) ends it.
        pending = b""
        async for message in upstream:
            if not isinstance(message, bytes) or not message:
                continue
            stream, payload = message[0], message[1:]
            if stream == 1 and payload:
                meter.add(payload)
                await websocket.send_bytes(payload)
            elif stream == 2:
                pending += payload
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    state = relay_line(uid, line)
                    if state == "error":
                        logging.warning("Agent workspace view relay error")
                    # The relay's setup may wait for one already running (the
                    # account's provisioning): that one's estimate stands.
                    if state == "setup" and agent_workspace.start_until(uid, ("browser",), besides=start) is None:
                        start.phase("install")
                    elif state == "starting":
                        start.phase("chrome")
                    elif state in {"ready", "error"}:
                        start.end()
                    if state in {"setup", "starting", "ready", "error"}:
                        await _state(websocket, state, **(_until(uid) if state in {"setup", "starting"} else {}))
                # A line longer than any the relay writes is dropped, never kept growing.
                if len(pending) > STATE_LINE_BYTES:
                    pending = b""
            elif stream == 3:
                ending.setdefault("by", "relay")
                ending.setdefault("exit", payload[0] if payload else None)
                return
        ending.setdefault("by", "upstream")
        ending.setdefault("upstream_code", getattr(upstream, "close_code", None))

    _viewing[uid] = _viewing.get(uid, 0) + 1
    try:
        await _carry(websocket, upstream, uid, "view", view_id, seconds, started, to_vm, to_browser, ending, meter)
    finally:
        start.end()
        if _viewing.get(uid, 0) <= 1:
            _viewing.pop(uid, None)
        else:
            _viewing[uid] -= 1


# Who steers the browser, for the safety rules: until when each account's
# user holds it, as its takeover said here (workspace_control; the open view
# renews it every CONTROL_REFRESH_SECONDS). In this process, no Firestore
# read per page.
_takeovers: dict[str, float] = {}


def _note_takeover(uid, holder):
    if holder == "user":
        _takeovers[uid] = time.monotonic() + agent_workspace.CONTROL_SECONDS
    else:
        _takeovers.pop(uid, None)


def _steering(uid):
    """"user" while the account's user holds the browser, else "view"."""
    return "user" if _takeovers.get(uid, 0) > time.monotonic() else "view"


def relay_line(uid, line):
    """One JSON line of the relay's stderr: its state, which the caller
    passes on, or what the safety rules count (a page's host with who
    steered then, the VM's network counters, its Chrome policy). Anything
    else is dropped: what runs on the VM is not trusted."""
    try:
        data = json.loads(line) if len(line) <= STATE_LINE_BYTES else None
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    if isinstance(data.get("visit"), str):
        workspace_guard.note_visit(uid, data["visit"], _steering(uid))
    elif isinstance(data.get("net"), dict):
        workspace_guard.note_net(uid, data["net"])
    elif isinstance(data.get("policy"), str):
        workspace_guard.note_policy(uid, data["policy"])
    state = data.get("state")
    return state if isinstance(state, str) else None


@router.websocket("/agent/workspace/terminal")
async def workspace_terminal(websocket: WebSocket):
    admitted = await _admit(websocket, "terminal")
    if admitted is None:
        return
    uid, seconds, hello, _ = admitted
    size = _size(hello.get("cols"), hello.get("rows")) or (80, 24)
    if not await _state(websocket, "connecting"):
        return
    try:
        await _replaced(websocket, uid)
    except WebSocketDisconnect:
        return
    started = time.monotonic()
    try:
        url = await asyncio.to_thread(_open_terminal, uid, seconds, size)
        try:
            terminal_id, upstream = await _connect(uid, seconds, url, "terminal")
        except Exception as exc:
            if not _no_answer(exc):
                raise
            logging.info("Agent workspace terminal handshake failed once category=%s", safe_exception(exc))
            url = await asyncio.to_thread(_open_terminal, uid, seconds, size)
            terminal_id, upstream = await _connect(uid, seconds, url, "terminal")
    except Exception as exc:
        logging.warning("Agent workspace terminal unavailable category=%s", safe_exception(exc))
        await _state(websocket, "error")
        await websocket.close(code=1011)
        await asyncio.to_thread(_count, "terminal", "failed")
        return
    await _state(websocket, "ready")
    await asyncio.to_thread(_count, "terminal", "opened")
    ending = {}

    async def to_vm():
        # Keystrokes go to the TTY as they are; a resize as the provider's
        # own message, rebuilt from two checked numbers.
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                ending.setdefault("by", "browser")
                ending.setdefault("browser_code", message.get("code"))
                return
            if message.get("bytes") is not None:
                await upstream.send(message["bytes"])
            elif message.get("text") and len(message["text"]) <= RESIZE_BYTES:
                try:
                    data = json.loads(message["text"])
                except ValueError:
                    continue
                if isinstance(data, dict) and data.get("type") == "resize":
                    resized = _size(data.get("cols"), data.get("rows"))
                    if resized:
                        await upstream.send(json.dumps({"type": "resize", "cols": resized[0], "rows": resized[1]}))

    async def to_browser():
        # A TTY's output comes as raw binary frames; the shell's end as
        # {"type": "exit"} (or the socket's close) ends the terminal.
        async for message in upstream:
            if isinstance(message, bytes):
                if message:
                    await websocket.send_bytes(message)
                continue
            try:
                data = json.loads(message)
            except ValueError:
                continue
            if isinstance(data, dict) and data.get("type") == "exit":
                ending.setdefault("by", "relay")
                ending.setdefault("exit", data.get("exit_code"))
                return
        ending.setdefault("by", "upstream")
        ending.setdefault("upstream_code", getattr(upstream, "close_code", None))

    # The terminal's bytes do not count: its output is the user's own work (a runaway
    # loop prints gigabytes), and its machine reaches only package registries.
    await _carry(websocket, upstream, uid, "terminal", terminal_id, seconds, started, to_vm, to_browser, ending)
