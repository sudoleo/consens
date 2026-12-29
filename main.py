import asyncio
import logging
import os
import signal
import threading
from contextlib import asynccontextmanager

from dotenv import load_dotenv

from fastapi import FastAPI, HTTPException
from fastapi.exception_handlers import http_exception_handler
from fastapi.routing import APIRoute
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.exceptions import RequestValidationError
from slowapi.errors import RateLimitExceeded
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.status import HTTP_422_UNPROCESSABLE_CONTENT

# Init Environment (a unit-test process, also one a test spawns, never reads the local .env)
if os.environ.get("UNIT_TEST_MODE") != "1":
    load_dotenv()
logging.basicConfig(level=logging.INFO)

from app.core.observability import (
    CORRELATION_SCOPE_KEY,
    CorrelationMiddleware,
    configure_logging,
    correlation_scope,
    metrics_snapshot,
    new_correlation_id,
    safe_exception,
    safe_traceback,
)
from app.core.error_context import server_error_report
configure_logging()
from app.core import read_meter
from app.core.security import CustomSecurityMiddleware, _is_production, db_firestore
from app.core.background_tasks import (
    UNHEALTHY_STATES,
    mark_task_disabled,
    supervise_background_task,
    task_health_snapshot,
)
from app.core.concurrency import apply_worker_thread_budget
from app.core.request_limits import RequestBodyLimitMiddleware
from app.core.app_host import AppHostMiddleware
from app.core.network_block import NetworkBlockMiddleware
from app.core.storage_patience import StoragePatienceMiddleware, sentence_for
from app.core.static_delivery import StaticDeliveryMiddleware, compressed_files
from app.core.i18n import TRANSLATED_LANGUAGES, client_bundle
from app.core.i18n_middleware import I18nMiddleware
from app.core.e2e_profile import e2e_test_mode_enabled
from app.core.not_found import not_found_page, wants_html_page
from app.core.notice_page import notice_page
from app.core.rate_limit import (
    RATE_LIMITED_CODE, limiter, rate_limit_message, retry_after_seconds,
)
from app.services import agent_warmup, connect_handover, live_board, mcp_connections
from app.services.account_changes import changes
from app.services.agent_background import agent_background

from app.api.routers import (
    account_changes,
    agent,
    agent_files,
    agent_google,
    agent_mcp,
    agent_github,
    agent_watches,
    agent_changes,
    agent_workspace,
    admin,
    api_v1,
    auth,
    bookmarks,
    chat,
    chat_branches,
    chat_history,
    client_errors,
    firebase_auth_proxy,
    connect,
    connect_cloud,
    connect_images,
    connect_handbook,
    connect_chats,
    connect_memory,
    connect_reviews,
    connect_share,
    mcp,
    memory_connections,
    memory_import,
    pages,
    push,
    saved_prompts,
    share,
    topics,
    users,
    watch,
)
from app.core.config import load_models_from_db, model_config_sync_loop
from app.services.api_account_cleanup import FirestoreApiAccountCleanup
from app.services.account_deletion import FirestoreAccountDeletion
from app.services.api_consensus_runner import (
    api_run_maintenance_loop,
)
from app.services.llm.mock_llm import mock_llm_enabled
from app.services.retention_maintenance import retention_maintenance_loop
from app.services.memory_review import TASK_NAME as memory_review_task_name, memory_review_loop_factory
from app.services.topic_runner import topic_scheduler_loop
from app.services.watch_scheduler import watch_scheduler_loop
from app.services.seo_pulse import seo_pulse_scheduler_loop
from app.services.telegram_watch import run_startup_maintenance as telegram_startup_maintenance
from app.services.telegram_notifier import (
    dispatch_critical_error_notification,
    send_critical_error_notification,
)


def _load_startup_configuration() -> None:
    """Load the only readiness-critical document with its SDK-side 5s budget."""
    try:
        # Readiness waits for one bounded read only.  Schema backfills and the
        # initial document create are writes and run as a supervised one-shot
        # after the lifespan yields control to the server.
        load_models_from_db(persist_backfill=False)
    except Exception as exc:
        logging.error(
            "load_models_from_db failed on startup; using code defaults category=%s",
            safe_exception(exc),
        )


def _backfill_startup_configuration() -> None:
    load_models_from_db(strict=True, persist_backfill=True)

async def _disabled_loop() -> None:
    return None


def _background_writers_off_reason() -> str:
    """Why this process must not run a shared background writer, or "".

    A local server shares the production Firestore with the live deployment.
    Under MOCK_LLM it would claim due schedule slots and queued jobs, publish
    fixture answers as real snapshots, delete real accounts' data with
    unreleased code, write its own model defaults into the live config or
    re-register the prod bot webhook. Without MOCK_LLM it still repeated the
    deployment's own work: every scheduler, cleanup and startup backfill
    polled the shared database on its own (~10k reads a day per dev server,
    plus full collection scans on every --reload) and competed for the same
    slots. Production runs them; a local server opts in with
    LOCAL_BACKGROUND_JOBS=1.
    """
    if mock_llm_enabled():
        return "MOCK_LLM=1"
    if not _is_production() and os.environ.get("LOCAL_BACKGROUND_JOBS") != "1":
        return "local server (LOCAL_BACKGROUND_JOBS=1 starts it)"
    return ""


def _scheduler_task(loop_factory, name: str, *, restart: bool = True):
    """A shared background writer: started only where it belongs (above)."""
    reason = _background_writers_off_reason()
    if reason:
        logging.info("%s not started: %s", name, reason)
        mark_task_disabled(name, reason)
        return asyncio.create_task(_disabled_loop(), name=name)
    return _supervised_task(loop_factory, name, restart=restart)


def _supervised_task(loop_factory, name: str, *, restart: bool = True):
    return asyncio.create_task(
        supervise_background_task(
            name,
            loop_factory,
            restart=restart,
            alert=send_critical_error_notification,
        ),
        name=name,
    )


def _run_once(func):
    async def run_once():
        await asyncio.to_thread(func)

    return run_once


def _drain_agent_runs_on_sigterm():
    """Start the Agent drain the moment SIGTERM arrives, not after uvicorn
    waited for open connections (Render: SIGTERM, then SIGKILL after the
    service's shutdown delay). uvicorn installed its handler before the
    lifespan starts and restores the original afterwards; ours runs first and
    hands the work to the event loop, never doing it inside the signal."""
    if threading.current_thread() is not threading.main_thread():
        return
    previous = signal.getsignal(signal.SIGTERM)
    if not callable(previous):
        return
    loop = asyncio.get_running_loop()

    def on_sigterm(signum, frame):
        try:
            loop.call_soon_threadsafe(agent_background.begin_shutdown)
            # Before uvicorn closes the lines without a word: the computers
            # then connect to the next process at once.
            loop.call_soon_threadsafe(connect.hub.begin_shutdown)
            loop.call_soon_threadsafe(connect.connect_views.lines.close_all)
            loop.call_soon_threadsafe(changes.begin_shutdown)
            loop.call_soon_threadsafe(live_board.begin_shutdown)
        except RuntimeError:
            pass  # Loop already closed: nothing left to drain.
        finally:
            previous(signum, frame)

    signal.signal(signal.SIGTERM, on_sigterm)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Before the E2E early-return: the streaming endpoints are the same
    # thread-hungry code in every profile, so the budget must not depend on
    # which maintenance loops are enabled.
    apply_worker_thread_budget()

    if e2e_test_mode_enabled():
        # Request-level persistence still runs against the isolated emulator,
        # but no cleanup, recovery, backfill, webhook or scheduler writer is
        # meaningful (or allowed) in the browser-test process.
        logging.info("E2E profile active: all lifespan maintenance is disabled")
        yield
        return

    # Fail-closed Account-Tombstones bleiben bestehen; nur ihre idempotente
    # Datenbereinigung wird nach transienten Firestore-Fehlern wiederholt.
    api_account_cleanup = FirestoreApiAccountCleanup(db_firestore)
    account_deletion = FirestoreAccountDeletion(db_firestore)
    _load_startup_configuration()
    # Else the first Agent message after every start builds all of it itself,
    # between its turn and its first model request. No database, no model call.
    agent_warmup.warm_later()
    template_task = _supervised_task(_run_once(pages.warm_templates), "page-templates", restart=False)
    compressed_files.warm()
    for bundle in map(client_bundle, TRANSLATED_LANGUAGES):
        compressed_files.text(bundle.url, bundle.body, set())
    # Writes the local code's normalized defaults into app_config/models,
    # which every live process then adopts through the sync loop below.
    model_config_backfill_task = _scheduler_task(
        _run_once(_backfill_startup_configuration),
        "model-configuration-backfill",
        restart=False,
    )
    # Every process adopts a newly published model revision within one sync
    # interval instead of waiting for its next restart. Read-only, so a
    # MOCK_LLM server keeps following the live configuration.
    model_config_sync_task = _supervised_task(
        model_config_sync_loop, "model-configuration-sync"
    )
    # setWebhook points the one bot at SITE_URL with this process's secret; a
    # local run would overwrite the production registration.
    telegram_webhook_task = _scheduler_task(
        _run_once(telegram_startup_maintenance),
        "telegram-watch-startup-maintenance",
        restart=False,
    )
    watch_task = _scheduler_task(watch_scheduler_loop, "consensus-watch-scheduler")
    topic_task = _scheduler_task(topic_scheduler_loop, "topic-scheduler")
    seo_pulse_task = _scheduler_task(seo_pulse_scheduler_loop, "seo-pulse-scheduler")
    api_maintenance_task = _scheduler_task(
        api_run_maintenance_loop, "consensus-api-maintenance"
    )
    # Retention and both account cleanups delete work in the shared
    # production Firestore (and Firebase Auth), so a local mock server must
    # not run them either.
    retention_task = _scheduler_task(
        retention_maintenance_loop, "retention-maintenance"
    )
    # The agent's memory, tidied up once a day per opted-in account
    # (memory_review.py): writes memories, so production only.
    memory_review_task = _scheduler_task(
        memory_review_loop_factory(), memory_review_task_name
    )
    mcp_renewal_task = _scheduler_task(
        lambda: mcp_connections.renewal_loop(db_firestore), mcp_connections.RENEWAL_TASK
    )
    api_account_cleanup_task = _scheduler_task(
        api_account_cleanup.retry_loop, "consensus-api-account-cleanup"
    )
    account_deletion_task = _scheduler_task(
        account_deletion.retry_loop, "full-account-deletion-cleanup"
    )
    # Only the process behind the public address has something to hand over.
    connect_handover_task = _scheduler_task(
        lambda: connect_handover.watch_loop(connect.hub, connect.connect_views.lines),
        "connect-handover",
    )
    tasks = (
        template_task,
        watch_task,
        topic_task,
        seo_pulse_task,
        api_maintenance_task,
        retention_task,
        memory_review_task,
        mcp_renewal_task,
        api_account_cleanup_task,
        account_deletion_task,
        model_config_backfill_task,
        model_config_sync_task,
        telegram_webhook_task,
        connect_handover_task,
    )
    _drain_agent_runs_on_sigterm()
    try:
        yield
    finally:
        # Running Agent turns are not tied to a connection: let them finish
        # (or save what they have) before the process goes away.
        await asyncio.to_thread(agent_background.drain)
        # No iPhone goes on showing what this process alone knew.
        await asyncio.to_thread(live_board.drained, 5)
        read_meter.report()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # The commands that carry users' apps (agent_app_tunnel.py) hold
        # their workspaces awake: they end with the process.
        from app.services import agent_app_tunnel
        await agent_app_tunnel.close_all()

app = FastAPI(
    title="consens.io API",
    version="1.0.0",
    description="Asynchronous, user-bound Consensus runs.",
    lifespan=lifespan,
)


@app.get("/health/maintenance", include_in_schema=False)
def maintenance_health():
    tasks = task_health_snapshot()
    degraded = any(item.get("state") in UNHEALTHY_STATES for item in tasks.values())
    return {
        "status": "degraded" if degraded else "ok",
        "tasks": tasks,
    }


@app.get("/health/metrics", include_in_schema=False)
def operational_metrics():
    return {"status": "ok", "metrics": metrics_snapshot()}

app.add_middleware(CustomSecurityMiddleware)
app.add_middleware(StoragePatienceMiddleware)
app.add_middleware(RequestBodyLimitMiddleware)
app.add_middleware(CorrelationMiddleware)
# German pages for German readers (/de/<page>, cookie, Accept-Language); just
# inside the delivery layer, so it rewrites HTML before gzip.
app.add_middleware(I18nMiddleware)
# Long-lived caching for content-hashed static/dist bundles and gzip for static
# text and HTML. Server-Sent Events are never compressed or held.
app.add_middleware(StaticDeliveryMiddleware)
# The host of the workspaces' apps (app/core/app_host.py): outside everything
# that is consens.io's, so an app's answer passes none of it.
app.add_middleware(AppHostMiddleware)
# Outermost: a refused network costs no work at all.
app.add_middleware(NetworkBlockMiddleware)

app.state.limiter = limiter

app.mount("/static", StaticFiles(directory="static"), name="static")

# The public Consensus API keeps its documented {"error": {"code", "message"}}
# (docs/consensus-api.md); scripts parse it.
PUBLIC_API_PREFIX = "/api/v1/"


def error_body(path: str, detail, fields=None, *, status: int = 0, headers=None) -> dict:
    """One shape for every refusal the app reads: ``{error: "<sentence>",
    code, ...}``.

    A structured detail (``{error|message, error_code|code, ...}``) is laid
    flat: the sentence is ``error``, the code ``code``, every other field
    (``retry_after``, ``revision``, ``token_budget`` ...) stands next to them.
    Nested as ``{error: {...}}`` the clients found neither the sentence nor
    the code: an empty allowance read "You don't have access to this."
    ``error_code`` stays as an alias for readers written before ``code``.
    A throttle (429) without a code of its own is ``rate_limited`` with the
    ``retry_after`` of its Retry-After header, like every slowapi limit.
    """
    if not isinstance(detail, dict) or path.startswith(PUBLIC_API_PREFIX):
        content = {"error": detail}
    else:
        content = {key: value for key, value in detail.items()
                   if key not in {"error", "message", "error_code", "code"}}
        sentence = next((value for value in (detail.get("error"), detail.get("message"))
                         if isinstance(value, str) and value.strip()), "")
        code = next((value for value in (detail.get("code"), detail.get("error_code"))
                     if isinstance(value, str) and value.strip()), "")
        content["error"] = sentence
        if code:
            content["code"] = code
            content["error_code"] = code
    content.update(fields or {})
    if status == 429 and isinstance(content, dict) and not path.startswith(PUBLIC_API_PREFIX):
        content.setdefault("code", RATE_LIMITED_CODE)
        retry_after = str((headers or {}).get("Retry-After") or "")
        if retry_after.isdigit() and int(retry_after) > 0:
            content.setdefault("retry_after", int(retry_after))
    return content


# Exception Handlers
@app.exception_handler(HTTPException)
async def handle_http_exception(request, exc: HTTPException):
    # Routen setzen bewusst Header (Retry-After bei 429/503, WWW-Authenticate
    # bei 401); das JSON-Fehlerformat darf sie nicht verschlucken.
    # ``error_fields`` (z. B. ``code``, ``watch_id``) stehen neben dem Satz.
    detail = sentence_for(exc, exc.detail) if exc.status_code >= 500 else exc.detail
    content = error_body(request.url.path, detail, getattr(exc, "error_fields", None),
                         status=exc.status_code, headers=exc.headers)
    return JSONResponse(
        status_code=exc.status_code,
        content=content,
        headers=dict(exc.headers) if exc.headers else None,
    )


@app.exception_handler(RateLimitExceeded)
async def handle_rate_limit(request, exc: RateLimitExceeded):
    """Every slowapi limit: an everyday sentence, ``code: "rate_limited"``
    and ``retry_after`` seconds (also as Retry-After). A browser that
    submitted a page form (mail links) gets the same as a page."""
    retry_after = retry_after_seconds(request, exc)
    message = rate_limit_message(retry_after)
    headers = {"Retry-After": str(retry_after)}
    if (
        not request.url.path.startswith(PUBLIC_API_PREFIX)
        and "text/html" in request.headers.get("accept", "").lower()
    ):
        response = notice_page(
            request, status_code=429, heading="One moment, please", message=message,
            links=[{"href": "/", "label": "Open consens.io"}],
        )
        response.headers.update(headers)
        return response
    return JSONResponse(
        status_code=429,
        content={"error": message, "code": RATE_LIMITED_CODE, "retry_after": retry_after},
        headers=headers,
    )


@app.exception_handler(StarletteHTTPException)
async def handle_routing_exception(request, exc: StarletteHTTPException):
    # Raised by routing and StaticFiles, not by our routes (those raise
    # FastAPI's subclass, handled above). A navigation to an unknown path
    # gets the HTML 404 page instead of raw JSON; a script keeps FastAPI's
    # {"detail": ...}.
    if exc.status_code == 404 and wants_html_page(request):
        return not_found_page(request)
    return await http_exception_handler(request, exc)


# A 422 names this many problems; the rest are only counted.
MAX_VALIDATION_DETAILS = 20


@app.exception_handler(RequestValidationError)
async def handle_validation_exception(request, exc: RequestValidationError):
    """422 mit einer garantiert serialisierbaren Fehlerliste.

    exc.errors() enthaelt bei Pydantic v2 zwei Felder, die hier nicht
    hingehoeren: "ctx" traegt das ROHE Exception-Objekt (jeder Validator, der
    wie ueberall in diesem Projekt ValueError wirft, liess json.dumps damit
    platzen -- die Antwort war dann ein 500er statt eines 422ers), und "input"
    spiegelt den eingesendeten Wert zurueck, also potentiell einen Key oder ein
    Token aus einem abgelehnten Feld. Deshalb werden nur Ort, Typ und Meldung
    uebernommen, jeweils als reiner String.
    """
    errors = exc.errors()
    details = []
    # A hostile body can carry one error per key; the answer names a few.
    for error in errors[:MAX_VALIDATION_DETAILS]:
        location = error.get("loc") or ()
        details.append({
            "loc": [str(part) for part in location],
            "type": str(error.get("type") or ""),
            "msg": str(error.get("msg") or ""),
        })
    content = {"error": "Validation failed", "details": details}
    if len(errors) > MAX_VALIDATION_DETAILS:
        content["omitted"] = len(errors) - MAX_VALIDATION_DETAILS
    return JSONResponse(status_code=HTTP_422_UNPROCESSABLE_CONTENT, content=content)

@app.exception_handler(Exception)
async def handle_unexpected_exception(request, exc: Exception):
    route = getattr(request.scope.get("route"), "path", "unmatched")
    # Starlette ruft diesen Handler ausserhalb der CorrelationMiddleware auf;
    # die Request-ID kommt deshalb aus dem Scope (oder wird hier vergeben).
    corr = request.scope.get(CORRELATION_SCOPE_KEY) or new_correlation_id("err")
    with correlation_scope(corr):
        logging.error(
            "Unhandled request exception method=%s route=%s category=%s at=%s",
            request.method,
            route,
            safe_exception(exc),
            safe_traceback(exc),
        )
    # Keine Exception-Message: sie kann Nutzerinhalt tragen. Frames, Commit
    # und Correlation-ID sind der Fundort (app/core/error_context.py).
    try:
        report = server_error_report(
            exc,
            phase="request",
            path=f"{request.method} {route}",
            message="Unhandled server exception.",
            correlation=corr,
            status=500,
        )
        # Unabhaengig von der Antwort versenden: ein BackgroundTask am 500er
        # lief nie, wenn die Antwort schon begonnen hatte (SSE-Streams).
        dispatch_critical_error_notification(report)
    except Exception as alert_error:
        logging.warning("Critical alert could not be prepared category=%s", safe_exception(alert_error))
    return JSONResponse(
        status_code=500,
        content={"error": sentence_for(exc, "Internal server error")},
        headers={"x-correlation-id": corr},
    )


def allow_head_on_get_routes(routes) -> None:
    """Answer HEAD wherever GET works, as Starlette's plain routes do.

    FastAPI routes list only the methods they were declared with, so HEAD on
    /, /benchmark, /sitemap.xml or a share page was a 405; uptime monitors and
    link checkers use HEAD. uvicorn sends the headers without the body. Called
    on each internal router BEFORE it is included: since FastAPI 0.14x,
    include_router no longer copies routes into app.routes, so changing them
    afterwards has no effect. Not called for the documented /api/v1 router (its
    schema would grow HEAD operations); the Firebase auth proxy is skipped
    because it forwards the method it receives.
    """
    for route in routes:
        if not isinstance(route, APIRoute) or "GET" not in route.methods:
            continue
        if route.path.startswith("/__/"):
            continue
        route.methods.add("HEAD")


# Include Routers
#
# Nur /api/v1 ist die dokumentierte, oeffentliche Consensus-API und erscheint
# in /docs bzw. /openapi.json. Alle uebrigen Router sind interne App- und
# Admin-Endpunkte: sie sind zwar einzeln autorisiert, muessen einem Angreifer
# aber nicht als fertige Landkarte samt Parametern serviert werden.
for internal_router in (
    account_changes.router,
    agent.router,
    agent_files.router,
    agent_google.router,
    agent_mcp.router,
    agent_github.router,
    agent_watches.router,
    agent_workspace.router,
    agent_changes.router,
    auth.router,
    users.router,
    connect.router,
    connect_cloud.router,
    connect_images.router,
    connect_handbook.router,
    connect_memory.router,
    connect_chats.router,
    connect_reviews.router,
    connect_share.router,
    memory_connections.router,
    memory_import.router,
    mcp.router,
    bookmarks.router,
    chat.router,
    chat_branches.router,
    chat_history.router,
    client_errors.router,
    firebase_auth_proxy.router,
    pages.router,
    push.router,
    saved_prompts.router,
    admin.router,
    share.router,
    watch.router,
    topics.router,
):
    allow_head_on_get_routes(internal_router.routes)
    app.include_router(internal_router, include_in_schema=False)

app.include_router(api_v1.router)

# Routes declared on the app itself (health endpoints) stay in app.routes.
allow_head_on_get_routes(
    route for route in app.routes
    if isinstance(route, APIRoute) and not route.include_in_schema
)
