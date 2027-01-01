import asyncio
import logging
import threading
from datetime import datetime, timezone
from typing import Annotated, Literal, Optional
from firebase_admin import auth
from fastapi import APIRouter, Request, Body, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from app.core.security import (
    TierStatusUnavailable,
    extract_id_token,
    verify_user_token,
    is_user_admin,
    db_firestore,
    AuthenticationUnavailable,
    auth_unavailable_error,
)
from app.core.rate_limit import (
    RATE_LIMITED_CODE,
    ApiUidRateLimitExceeded,
    api_uid_limiter,
    limiter,
    rate_limit_message,
)
import app.core.config as cfg
from app.core import read_meter
from app.core.observability import safe_exception
from app.core.config import get_limits_config, load_models_from_db, normalize_limits_config
from app.services import share_snapshots as snapshots
from app.services import (
    account_tier,
    agent_audit_metrics,
    agent_budget_config,
    agent_watches,
    mailer,
    ops_snapshot,
    persistence_guard,
    prompt_config,
    seo_pulse,
    watch_scheduler,
    watch_service,
)
from app.services.llm import provider_transport
from app.services.ops_tokens import FirestoreOpsTokens, InvalidToken, OpsTokenError
from app.services.share_snapshots import ShareError
from app.services.api_key_repository import (
    ApiKeyNotFound,
    FirestoreApiKeyRepository,
)
from app.services.api_account_cleanup import FirestoreApiAccountCleanup

router = APIRouter()
api_key_repository = FirestoreApiKeyRepository(db_firestore)
api_account_cleanup = FirestoreApiAccountCleanup(db_firestore)
ops_tokens = FirestoreOpsTokens(db_firestore)
_MODEL_CONFIG_UPDATE_LOCK = threading.Lock()


class ModelConfigConflict(Exception):
    """The stored model configuration changed since the admin loaded it."""


def _model_config_transaction(operation):
    return persistence_guard._run_transaction(db_firestore, operation)


def _persist_and_activate_models(doc_ref, document: dict, expected_revision=None) -> int:
    """Persist one model config revision and roll back only our own revision.

    The write is a compare-and-swap on the monotonic ``revision`` field:
    a save from a stale admin tab is refused instead of overwriting a
    newer configuration. If runtime activation fails, the previous document
    is restored only while our revision is still the stored one; a revision
    written meanwhile by another process or admin is never replaced.
    """
    with _MODEL_CONFIG_UPDATE_LOCK:
        def write(transaction):
            snapshot = persistence_guard._get(doc_ref, transaction)
            previous = (snapshot.to_dict() or {}) if snapshot.exists else None
            current_revision = cfg.model_config_revision_of(previous)
            if expected_revision is not None and int(expected_revision) != current_revision:
                raise ModelConfigConflict()
            new_revision = current_revision + 1
            persistence_guard._set(transaction, doc_ref, {**document, "revision": new_revision})
            return previous, new_revision

        previous_document, new_revision = _model_config_transaction(write)
        try:
            load_models_from_db(strict=True)
        except Exception as exc:
            def rollback(transaction):
                snapshot = persistence_guard._get(doc_ref, transaction)
                current = (snapshot.to_dict() or {}) if snapshot.exists else None
                if cfg.model_config_revision_of(current) != new_revision:
                    return False
                if previous_document is None:
                    persistence_guard._delete(transaction, doc_ref)
                else:
                    # A new revision number makes every process reload it.
                    persistence_guard._set(
                        transaction, doc_ref,
                        {**previous_document, "revision": new_revision + 1},
                    )
                return True

            try:
                if not _model_config_transaction(rollback):
                    logging.warning(
                        "Model configuration rollback skipped: a newer revision was stored meanwhile"
                    )
            except Exception as rollback_exc:
                logging.critical(
                    "Model configuration activation and persistence rollback both failed "
                    "activation_category=%s rollback_category=%s",
                    safe_exception(exc),
                    safe_exception(rollback_exc),
                )
            raise
        return new_revision


class AdminIssueApiKeyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    uid: str = Field(min_length=1, max_length=128)
    label: str = Field(default="", max_length=80)
    scopes: list[Literal["consensus:run", "share:write", "share:index"]] = Field(
        default_factory=lambda: ["consensus:run", "share:write"]
    )


class AdminPromptConfigRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    revision: int = Field(ge=0)
    config: dict


class AdminSeoPulseConfigRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    enabled: bool


class AdminWatchStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    status: Literal["active", "paused"]


class AdminAccountTierRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # UID oder E-Mail -- der Admin tippt, was er gerade zur Hand hat.
    identifier: str = Field(min_length=1, max_length=320)
    tier: Literal["free", "plus", "pro"]
    note: str = Field(default="", max_length=account_tier.MAX_NOTE_CHARS)


class AdminConnectTesterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    identifier: str = Field(min_length=1, max_length=320)
    tester: bool
    note: str = Field(default="", max_length=account_tier.MAX_NOTE_CHARS)


def _require_admin(request, data):
    id_token = extract_id_token(request, data)
    if not id_token:
        raise HTTPException(status_code=401, detail="Authentication required")
    try:
        uid = verify_user_token(id_token, check_revoked=True)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed")
    try:
        is_admin = is_user_admin(uid)
    except TierStatusUnavailable:
        raise auth_unavailable_error() from None
    if not is_admin:
        raise HTTPException(status_code=403, detail="Admin privileges required")
    return uid


_SHARE_ERROR_STATUS = {"not_found": 404, "bad_request": 400}


# Micro-euros (agent_budget_config.MICRO_EUR); the Limits tab enters euros.
TokenLimit = Annotated[int, Field(ge=1, le=agent_budget_config.MAX_DAILY_LIMIT)]
RunEstimate = Annotated[int, Field(ge=1, le=agent_budget_config.MAX_RUN_ESTIMATE)]


class TierLimits(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    free: Optional[TokenLimit] = None
    plus: Optional[TokenLimit] = None
    pro: Optional[TokenLimit] = None
    admin: Optional[TokenLimit] = None


class ModeEstimates(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    compare: Optional[RunEstimate] = None
    consensus: Optional[RunEstimate] = None
    # Compatibility key: the estimate of a run with Reasoning on.
    deep_think: Optional[RunEstimate] = None


class RunEstimates(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    free: Optional[ModeEstimates] = None
    plus: Optional[ModeEstimates] = None
    pro: Optional[ModeEstimates] = None
    admin: Optional[ModeEstimates] = None


class AgentBudgetRequest(BaseModel):
    """The shared daily allowance in micro-euros: limits per tier, run estimates per tier/mode."""
    model_config = ConfigDict(extra="forbid", strict=True)
    revision: int = Field(ge=0)
    tier_limits: Optional[TierLimits] = None
    run_estimates: Optional[RunEstimates] = None


class AgentBudgetResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    revision: int = Field(ge=0)


@router.get("/api/admin/agent-budget")
def admin_get_agent_budget(request: Request):
    _require_admin(request, {})
    try:
        return {"config": agent_budget_config.store(db_firestore).read(force=True),
                "cache_seconds": agent_budget_config.CACHE_SECONDS,
                "unit": "micro_eur", "usd_per_eur": agent_budget_config.NANO_USD_PER_MICRO_EUR / 1000,
                "defaults": {"tier_limits": agent_budget_config.DEFAULT_TIER_LIMITS,
                             "run_estimates": agent_budget_config.DEFAULT_RUN_ESTIMATES}}
    except Exception as exc:
        logging.error("Agent budget read failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Agent budget could not be loaded.") from None


def _save_agent_budget(uid, revision, **changes):
    try:
        return {"config": agent_budget_config.store(db_firestore).save(expected_revision=revision, updated_by=uid, **changes)}
    except agent_budget_config.BudgetConfigConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except Exception as exc:
        logging.error("Agent budget write failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Agent budget could not be updated. Reload to check its revision before retrying.") from None


@router.put("/api/admin/agent-budget")
@limiter.limit("20/minute")
def admin_save_agent_budget(request: Request, data: AgentBudgetRequest):
    uid = _require_admin(request, {})
    tier_limits = data.tier_limits.model_dump(exclude_none=True) if data.tier_limits else None
    run_estimates = ({tier: modes for tier, modes in data.run_estimates.model_dump(exclude_none=True).items() if modes}
                     if data.run_estimates else None)
    if not tier_limits and not run_estimates:
        raise HTTPException(status_code=422, detail="Nothing to save.")
    return _save_agent_budget(uid, data.revision, tier_limits=tier_limits or None, run_estimates=run_estimates or None)


@router.post("/api/admin/agent-budget/reset")
@limiter.limit("3/minute")
def admin_reset_agent_budgets(request: Request, data: AgentBudgetResetRequest):
    uid = _require_admin(request, {})
    return _save_agent_budget(uid, data.revision, reset=True)


@router.get("/api/admin/prompt-config")
def admin_get_prompt_config(request: Request):
    _require_admin(request, {})
    try:
        return prompt_config.admin_config()
    except Exception as exc:
        logging.error("Admin prompt config read failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Prompt configuration could not be loaded. Please retry.") from None


@router.put("/api/admin/prompt-config")
@limiter.limit("20/minute")
def admin_save_prompt_config(request: Request, data: AdminPromptConfigRequest):
    uid = _require_admin(request, {})
    try:
        saved = prompt_config.save_config(data.config, expected_revision=data.revision, updated_by=uid)
        return {"config": saved}
    except prompt_config.PromptConfigConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except prompt_config.PromptConfigError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except Exception as exc:
        logging.error("Admin prompt config write failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Prompt configuration could not be saved. Reload to check the saved revision before retrying.") from None


@router.get("/api/admin/connect-funnel")
@limiter.limit("30/minute")
def admin_connect_funnel(request: Request):
    from app.services import connect_funnel
    _require_admin(request, {})
    try:
        return connect_funnel.recent(db_firestore)
    except Exception as exc:
        logging.warning("Setup counts unavailable category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Setup counts are unavailable.") from None


@router.get("/api/admin/overview")
@limiter.limit("30/minute")
async def admin_get_overview(request: Request):
    """The admin's start page: the Agent's answers per day of the last two
    weeks and what needs the admin, the same list the iPhone widget shows
    (ops_snapshot.read_attention), read now, and who reads how much from the
    database (read_meter.py); the rest of the overview comes from the other
    admin lists."""
    await asyncio.to_thread(_require_admin, request, {})

    def read():
        now = datetime.now(timezone.utc)
        return (agent_audit_metrics.recent_days(db_firestore, today=now.date()),
                ops_snapshot.attention_list(ops_snapshot.read_attention(db_firestore, now)))
    try:
        days, attention = await asyncio.to_thread(read)
    except Exception as exc:
        logging.error("admin_get_overview failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="The overview could not be loaded.") from None
    return {"agent_days": days, "attention": attention, "db_reads": read_meter.snapshot()}


class OpsTokenCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # The service trims and caps the label (ops_tokens.MAX_LABEL_CHARS);
    # this only keeps a hostile body small.
    label: str = Field(max_length=200)


OPS_TOKEN_CREATES_PER_HOUR = 20
# The widget asks every 15 to 60 minutes; several widgets and the app may
# ask together. Beyond that a token is being misused.
OPS_SNAPSHOT_PER_TOKEN_PER_MINUTE = 20
OPS_SNAPSHOT_PER_ACCOUNT_PER_MINUTE = 40
OPS_REALM = "consens.io"


def _raise_ops_token_error(exc: OpsTokenError):
    if exc.code == "invalid_label":
        raise HTTPException(status_code=422, detail={
            "error_code": "invalid_label", "message": "Give the token a label of up to 60 characters."}) from None
    if exc.code == "limit_reached":
        raise HTTPException(status_code=409, detail={
            "error_code": "limit_reached", "message": "You can have up to 5 widget tokens. Revoke one first."}) from None
    raise HTTPException(status_code=404, detail={
        "error_code": "not_found", "message": "This token no longer exists."}) from None


def _throttle(key: str, operation: str, limit: int, window_seconds: int = 60) -> None:
    try:
        api_uid_limiter.check(key, operation, limit, window_seconds=window_seconds)
    except ApiUidRateLimitExceeded as exc:
        raise HTTPException(status_code=429, detail={"error_code": RATE_LIMITED_CODE,
                                                     "message": rate_limit_message(exc.retry_after)},
                            headers=exc.headers) from None


@router.post("/api/admin/ops-tokens", status_code=201)
@limiter.limit("10/minute")
def admin_create_ops_token(request: Request, data: OpsTokenCreateRequest):
    """A token for the owner's iPhone widget. Its plaintext is in this answer
    and nowhere else, ever; the page hands it straight to the iPhone app."""
    uid = _require_admin(request, {})
    _throttle(uid, "ops_token_create", OPS_TOKEN_CREATES_PER_HOUR, window_seconds=3600)
    try:
        token, plaintext = ops_tokens.create(uid, data.label)
    except OpsTokenError as exc:
        _raise_ops_token_error(exc)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("admin_create_ops_token failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="The token could not be created.") from None
    return {**token, "token": plaintext}


@router.get("/api/admin/ops-tokens")
@limiter.limit("30/minute")
def admin_list_ops_tokens(request: Request):
    """The calling admin's widget tokens, never a plaintext."""
    uid = _require_admin(request, {})
    try:
        tokens = ops_tokens.list(uid)
    except Exception as exc:
        logging.error("admin_list_ops_tokens failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="The widget tokens could not be loaded.") from None
    return {"tokens": [{key: token[key] for key in ("id", "label", "created_at", "last_used_at")}
                       for token in tokens]}


@router.delete("/api/admin/ops-tokens/{token_id}")
@limiter.limit("20/minute")
def admin_revoke_ops_token(request: Request, token_id: str):
    """Revoked at once: the widget's next request with it gets 401."""
    uid = _require_admin(request, {})
    try:
        ops_tokens.revoke(uid, token_id)
    except OpsTokenError as exc:
        _raise_ops_token_error(exc)
    except Exception as exc:
        logging.error("admin_revoke_ops_token failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="The token could not be revoked.") from None
    return {"status": "success"}


def _ops_refusal(status: int, code: str, message: str, headers: dict | None = None) -> HTTPException:
    return HTTPException(status_code=status, detail={"error_code": code, "message": message}, headers=headers)


def _ops_reader(authorization: str | None) -> str:
    """The UID behind a valid ops token whose account is still an admin."""
    scheme, _, token = str(authorization or "").strip().partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise _ops_refusal(401, "token_required", "Send Authorization: Bearer with a widget token.",
                           {"WWW-Authenticate": f'Bearer realm="{OPS_REALM}"'})
    try:
        identity = ops_tokens.authenticate(token.strip())
    except InvalidToken:
        raise _ops_refusal(401, "invalid_token", "The widget token is invalid or was revoked.",
                           {"WWW-Authenticate": f'Bearer realm="{OPS_REALM}", error="invalid_token"'}) from None
    except Exception as exc:
        logging.error("ops token check failed category=%s", safe_exception(exc))
        raise _ops_refusal(503, "unavailable", "consens.io cannot check the token right now.") from None
    _throttle("ops-token:" + identity.token_id, "ops_snapshot", OPS_SNAPSHOT_PER_TOKEN_PER_MINUTE)
    try:
        # Asked on every use (cached, security.TIER_CACHE_TTL_SECONDS): a token outlives no role.
        allowed = is_user_admin(identity.uid)
    except TierStatusUnavailable:
        raise _ops_refusal(503, "unavailable", "consens.io cannot check the account right now.") from None
    if not allowed:
        raise _ops_refusal(403, "not_admin", "This account is no longer an admin.")
    _throttle(identity.uid, "ops_snapshot", OPS_SNAPSHOT_PER_ACCOUNT_PER_MINUTE)
    return identity.uid


@router.get("/api/admin/ops-snapshot")
@limiter.limit("30/minute")
async def admin_ops_snapshot(request: Request):
    """The owner's iPhone widget (ops_snapshot.py, schema 1): aggregate
    numbers only, for an ops token, never for a Firebase login."""
    await asyncio.to_thread(_ops_reader, request.headers.get("authorization"))
    try:
        return await asyncio.to_thread(ops_snapshot.snapshot)
    except Exception as exc:
        logging.error("admin_ops_snapshot failed category=%s", safe_exception(exc))
        raise _ops_refusal(503, "unavailable", "The numbers could not be loaded. Try again in a minute.") from None


@router.get("/api/admin/seo")
async def admin_get_seo_pulse(request: Request):
    await asyncio.to_thread(_require_admin, request, {})
    try:
        return await asyncio.to_thread(seo_pulse.default_service.status)
    except Exception as exc:
        logging.error("admin_get_seo_pulse failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to load the SEO pulse")


@router.put("/api/admin/seo/config")
async def admin_save_seo_pulse_config(request: Request, data: AdminSeoPulseConfigRequest):
    await asyncio.to_thread(_require_admin, request, {})
    try:
        return await asyncio.to_thread(seo_pulse.default_service.set_enabled, data.enabled)
    except Exception as exc:
        logging.error("admin_save_seo_pulse_config failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to save the SEO pulse setting")


@router.post("/api/admin/seo/run")
@limiter.limit("6/hour")
async def admin_run_seo_pulse(request: Request, data: dict = Body(default={})):
    await asyncio.to_thread(_require_admin, request, data)
    try:
        await asyncio.to_thread(seo_pulse.default_service.run, force=True)
        return await asyncio.to_thread(seo_pulse.default_service.status)
    except seo_pulse.PulseAlreadyRunning:
        raise HTTPException(status_code=409, detail="The SEO pulse is already running")
    except Exception as exc:
        logging.error("admin_run_seo_pulse failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The SEO pulse failed safely")


@router.post("/api/admin/seo/shares/{share_id}/keep")
async def admin_keep_seo_share_indexed(request: Request, share_id: str, data: dict = Body(default={})):
    admin_uid = await asyncio.to_thread(_require_admin, request, data)
    try:
        return await asyncio.to_thread(
            seo_pulse.default_service.keep_indexed, share_id, admin_uid=admin_uid
        )
    except ShareError as exc:
        raise HTTPException(status_code=404 if exc.code == "not_found" else 409, detail=exc.message)
    except Exception as exc:
        logging.error("admin_keep_seo_share_indexed failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to re-index the page")


@router.post("/api/admin/api-keys", status_code=201)
@limiter.limit("10/minute")
def admin_issue_api_key(
    request: Request, data: AdminIssueApiKeyRequest = Body(...)
):
    """Issue a user-bound key. The plaintext secret is returned exactly once."""
    admin_uid = _require_admin(request, {})
    try:
        user = auth.get_user(data.uid.strip())
        if user.disabled:
            raise HTTPException(status_code=409, detail="Cannot issue a key for a disabled user")
        if not user.email_verified:
            raise HTTPException(status_code=409, detail="Cannot issue a key for an unverified user")
        if api_account_cleanup.is_blocked(data.uid.strip()):
            raise HTTPException(status_code=409, detail="API access is blocked for this account")
        if "share:index" in data.scopes and not is_user_admin(data.uid.strip()):
            raise HTTPException(
                status_code=409,
                detail="Direct indexing scope can only be issued to an admin UID",
            )
        return api_key_repository.issue(
            data.uid.strip(),
            label=data.label.strip(),
            created_by=admin_uid,
            scopes=data.scopes,
        )
    except HTTPException:
        raise
    except auth.UserNotFoundError:
        raise HTTPException(status_code=404, detail="User not found") from None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except Exception as exc:
        logging.error("admin_issue_api_key failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to issue API key")


@router.get("/api/admin/api-keys")
@limiter.limit("30/minute")
def admin_list_api_keys(request: Request, uid: Optional[str] = None):
    _require_admin(request, {})
    try:
        return {"keys": api_key_repository.list(uid=uid.strip() if uid else None)}
    except Exception as exc:
        logging.error("admin_list_api_keys failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to list API keys")


@router.delete("/api/admin/api-keys/{key_id}")
@limiter.limit("20/minute")
def admin_revoke_api_key(request: Request, key_id: str):
    _require_admin(request, {})
    try:
        key = api_key_repository.revoke(key_id)
    except ApiKeyNotFound:
        raise HTTPException(status_code=404, detail="API key not found") from None
    except Exception as exc:
        logging.error(
            "admin_revoke_api_key failed category=%s", safe_exception(exc)
        )
        raise HTTPException(status_code=500, detail="Failed to revoke API key")
    return {"key_id": key_id, "status": key["status"]}


_ACCOUNT_TIER_ERROR_STATUS = {
    "not_found": 404,
    "invalid_tier": 400,
    "invalid_request": 400,
}


def _raise_account_tier_error(exc: account_tier.AccountTierError):
    raise HTTPException(
        status_code=_ACCOUNT_TIER_ERROR_STATUS.get(exc.code, 400),
        detail={"error_code": exc.code, "message": exc.message},
    ) from None


@router.get("/api/admin/account-tier")
@limiter.limit("30/minute")
def admin_get_account_tier(request: Request, identifier: str = Query(min_length=1, max_length=320)):
    """Stufe eines Kontos nachschlagen -- per UID oder E-Mail."""
    _require_admin(request, {})
    try:
        return {"account": account_tier.get_account(identifier)}
    except account_tier.AccountTierError as exc:
        _raise_account_tier_error(exc)
    except Exception as exc:
        logging.error("admin_get_account_tier failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to look up the account")


@router.put("/api/admin/account-tier")
@limiter.limit("20/minute")
def admin_set_account_tier(
    request: Request, data: AdminAccountTierRequest = Body(...)
):
    """Stufe setzen. Schreibt users/{uid}.tier, protokolliert die Aenderung und
    verwirft den Tier-Cache, damit sie sofort greift."""
    admin_uid = _require_admin(request, {})
    try:
        account = account_tier.set_tier(
            data.identifier,
            data.tier,
            admin_uid=admin_uid,
            note=data.note,
        )
    except account_tier.AccountTierError as exc:
        _raise_account_tier_error(exc)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=409, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("admin_set_account_tier failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to update the account tier")
    return {"status": "success", "account": account}


@router.put("/api/admin/connect-tester")
@limiter.limit("20/minute")
def admin_set_connect_tester(
    request: Request, data: AdminConnectTesterRequest = Body(...)
):
    """The test group of the own AI plans (docs/connect.md): one account in or out."""
    admin_uid = _require_admin(request, {})
    try:
        account = account_tier.set_connect_tester(data.identifier, data.tester, admin_uid=admin_uid, note=data.note)
    except account_tier.AccountTierError as exc:
        _raise_account_tier_error(exc)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=409, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("admin_set_connect_tester failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to update the test group")
    return {"status": "success", "account": account}


@router.get("/api/admin/account-tiers")
@limiter.limit("20/minute")
def admin_list_account_tiers(request: Request, changes: int = 25):
    """Alle Konten oberhalb von Free, die Testgruppe und die letzten Aenderungen."""
    _require_admin(request, {})
    try:
        return {
            "accounts": account_tier.list_elevated_accounts(),
            "testers": account_tier.list_connect_testers(),
            "changes": account_tier.list_recent_changes(changes),
        }
    except Exception as exc:
        logging.error("admin_list_account_tiers failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to list account tiers")


@router.get("/api/admin/watches")
def admin_list_watches(
    request: Request,
    cursor: str = Query(default="", max_length=128),
    limit: int = Query(default=100, ge=1, le=200),
):
    _require_admin(request, {})
    try:
        page = watch_service.list_watches_for_admin_page(
            cursor=cursor, max_items=limit
        )
    except Exception as exc:
        logging.error("admin_list_watches failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to load watches")
    return {
        "status": "success",
        "smtp_configured": mailer.is_configured(),
        # Archived, these never run again (watch_scheduler.run_watch_tick):
        # the admin shows them as a record, without run or pause.
        "archived": cfg.consensus_watches_archived(),
        "watches": page["items"],
        "next_cursor": page["next_cursor"],
        "has_more": page["has_more"],
    }


@router.get("/api/admin/agent-watches")
@limiter.limit("30/minute")
def admin_list_agent_watches(request: Request):
    """Every account's Agent Watch with its owner's address and whether it is
    ``failing`` or ``overdue`` (agent_watches, the rule the Overview and the
    iPhone widget count by), for the admin's Watches page (read only: users
    manage their Watches)."""
    _require_admin(request, {})
    try:
        watches = agent_watches.list_all()
        emails = account_tier.emails_of(watch["uid"] for watch in watches)
    except Exception as exc:
        logging.error("admin_list_agent_watches failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="The Watches could not be loaded.") from None
    for watch in watches:
        watch["owner_email"] = emails.get(watch["uid"], "")
    return {"watches": watches}


@router.post("/api/admin/watches/{watch_id}/run")
async def admin_run_watch(request: Request, watch_id: str, data: dict = Body(default={})):
    await asyncio.to_thread(_require_admin, request, data)
    try:
        watch = await asyncio.to_thread(watch_service.queue_watch_run, watch_id)
        watch_scheduler.wake_watch_scheduler()
    except watch_service.WatchError as exc:
        status = 404 if exc.code == "not_found" else 409
        raise HTTPException(status_code=status, detail=exc.message)
    except Exception as exc:
        logging.error("admin_run_watch failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to start watch")
    return {"status": "success", "watch": watch, "run_requested": True}


@router.post("/api/admin/watches/{watch_id}/status")
async def admin_set_watch_status(request: Request, watch_id: str, data: AdminWatchStatusRequest):
    await asyncio.to_thread(_require_admin, request, {})
    try:
        watch = await asyncio.to_thread(watch_service.set_watch_status_admin, watch_id, data.status)
    except watch_service.WatchError as exc:
        status = 404 if exc.code == "not_found" else 409
        raise HTTPException(status_code=status, detail=exc.message)
    except Exception as exc:
        logging.error("admin_set_watch_status failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to change the watch status")
    return {"status": "success", "watch": watch}


@router.post("/api/admin/watches/test-email")
async def admin_send_watch_test_email(request: Request, data: dict = Body(default={})):
    uid = await asyncio.to_thread(_require_admin, request, data)
    if not mailer.is_configured():
        raise HTTPException(status_code=503, detail="SMTP_HOST and MAIL_FROM must be configured")
    try:
        user = await asyncio.to_thread(auth.get_user, uid)
        recipient = getattr(user, "email", None)
        if not getattr(user, "email_verified", False) or not recipient:
            raise HTTPException(status_code=409, detail="The admin account needs a verified email address")
        accepted = await mailer.send_message(mailer.build_test_message(recipient=recipient))
        if not accepted:
            raise HTTPException(status_code=502, detail="SMTP did not accept the test message")
    except HTTPException:
        raise
    except Exception as exc:
        logging.error(
            "admin_send_watch_test_email failed category=%s", safe_exception(exc)
        )
        raise HTTPException(status_code=500, detail="Failed to send watch test email")
    return {"status": "success", "recipient": recipient}


@router.get("/api/admin/shares")
def admin_list_shares(
    request: Request,
    filter: str = "reported",
    cursor: str = Query(default="", max_length=64),
    limit: int = Query(default=200, ge=1, le=500),
):
    _require_admin(request, {})
    try:
        page = snapshots.list_shares_for_admin_page(
            only_reported=(filter != "all"), cursor=cursor, max_items=limit,
        )
    except Exception as exc:
        logging.error("admin_list_shares failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to load shares")
    return {
        "status": "success",
        "shares": page["items"],
        "has_more": page["has_more"],
        "next_cursor": page["next_cursor"],
        "site_url": snapshots_site_url(),
    }


def snapshots_site_url():
    # Lazy-Import, um den Router-Importgraphen (pages -> LLM-SDKs) nicht in
    # jeden admin.py-Import zu ziehen.
    from app.core.site import SITE_URL
    return SITE_URL


@router.post("/api/admin/shares/{share_id}/moderate")
def admin_moderate_share(request: Request, share_id: str, data: dict = Body(...)):
    admin_uid = _require_admin(request, data)
    action = data.get("action")
    indexed = data.get("indexed")
    if indexed is not None and not isinstance(indexed, bool):
        raise HTTPException(status_code=400, detail="indexed must be a boolean")
    try:
        result = snapshots.moderate_share(
            share_id,
            action=action,
            indexed=indexed,
            actor_uid=admin_uid,
            source="admin_ui",
        )
    except ShareError as exc:
        raise HTTPException(status_code=_SHARE_ERROR_STATUS.get(exc.code, 400), detail=exc.message)
    except Exception as exc:
        logging.error(
            "admin_moderate_share failed category=%s", safe_exception(exc)
        )
        raise HTTPException(status_code=500, detail="Failed to moderate share")
    return {
        "status": "success",
        "share": {
            "share_id": share_id,
            "share_status": result.get("status"),
            "indexed": bool(result.get("indexed")),
            "index_eligible": bool(result.get("index_eligible")),
        },
    }


@router.delete("/api/admin/shares/{share_id}")
@limiter.limit("10/minute")
def admin_delete_share(request: Request, share_id: str):
    _require_admin(request, {})
    try:
        deleted = snapshots.hard_delete_share(share_id)
    except ShareError as exc:
        raise HTTPException(status_code=_SHARE_ERROR_STATUS.get(exc.code, 400), detail=exc.message)
    except Exception as exc:
        logging.error("admin_delete_share failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to delete share")
    return {"status": "success", "deleted": deleted}


@router.get("/api/admin/benchmark/runs")
def admin_list_benchmark_runs(request: Request):
    _require_admin(request, {})
    from app.services import benchmark_reports
    try:
        runs = benchmark_reports.list_runs_with_disk_fallback()
    except Exception as exc:
        logging.error(
            "admin_list_benchmark_runs failed category=%s", safe_exception(exc)
        )
        raise HTTPException(status_code=500, detail="Failed to load benchmark runs")
    return {"status": "success", "runs": runs}


@router.get("/api/admin/benchmark/runs/{run_id}")
def admin_get_benchmark_run(request: Request, run_id: str):
    _require_admin(request, {})
    from app.services import benchmark_reports
    try:
        run = benchmark_reports.get_run_with_disk_fallback(run_id)
    except Exception as exc:
        logging.error(
            "admin_get_benchmark_run failed category=%s", safe_exception(exc)
        )
        raise HTTPException(status_code=500, detail="Failed to load benchmark run")
    if run is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return {"status": "success", "run": run}


PROVIDER_KEYS = tuple(cfg.PROVIDERS)
# Schluessel der Metadaten in der /api/admin/models-Antwort. Bewusst mit
# Unterstrich, damit kein Provider-Key ihn je verdecken kann.
ADMIN_META_KEY = "_meta"
if ADMIN_META_KEY in PROVIDER_KEYS:  # pragma: no cover - Konfigurationsfehler
    raise RuntimeError(f"Provider key '{ADMIN_META_KEY}' collides with the admin meta envelope")


def _ordered_unique(items, drop=None, ensure=None) -> list:
    """Dedupliziert unter Erhalt der Reihenfolge, entfernt `drop` und haengt
    fehlende Pflichtmodelle aus `ensure` (in dieser Reihenfolge) hinten an."""
    drop = set(drop or ())
    seen = set()
    out = []
    for item in items or []:
        value = str(item).strip()
        if value and value not in drop and value not in seen:
            seen.add(value)
            out.append(value)
    for value in (ensure or ()):
        if value not in seen:
            seen.add(value)
            out.append(value)
    return out


def normalize_models_document(data: dict) -> dict:
    missing_provider_keys = [
        provider for provider in PROVIDER_KEYS if provider not in (data or {})
    ]
    pre_merge_grok = cfg.predates_grok_merge(data)
    normalized = dict(data or {})
    # Provider-Listen behalten ihre (Admin-)Reihenfolge bei. Alte IDs werden
    # migriert, entfernte/stillgelegte bei jedem Admin-Read/-Save bereinigt.
    for provider in PROVIDER_KEYS:
        source_models = (
            normalized.get(provider)
            if provider in normalized
            else cfg.get_ordered_models(provider)
        )
        normalized[provider] = _ordered_unique(
            cfg.canonical_model_ids(source_models, provider),
            drop=cfg.REMOVED_MODEL_IDS | cfg.PROVIDER_DEPRECATED_MODELS.get(provider, set()),
        )

    configured_models = set().union(
        *(set(normalized.get(provider) or []) for provider in PROVIDER_KEYS)
    )
    premium = {
        cfg.canonical_model_id(model)
        for model in (normalized.get("premium") or [])
    }
    premium.difference_update(cfg.REMOVED_MODEL_IDS)
    for deprecated in cfg.PROVIDER_DEPRECATED_MODELS.values():
        premium.difference_update(deprecated)
    premium.intersection_update(configured_models)
    if pre_merge_grok:
        # Same rule as cfg.load_models_from_db: "grok-4.3" was the Pro variant.
        premium.discard(cfg.GROK_BASE_MODEL)
    premium.update(
        cfg.PROVIDERS[provider].pro_model
        for provider in PROVIDER_KEYS
        if cfg.PROVIDERS[provider].pro_model in set(normalized.get(provider) or [])
    )
    premium.difference_update(cfg.FREE_PRO_MODELS)
    normalized["premium"] = sorted(premium)

    # Free-Default je Provider: nur gueltig, wenn das Modell im Provider gelistet
    # und nicht Premium ist (sonst saehe ein Free-Nutzer einen Sperr-Default).
    incoming_defaults = normalized.get("defaults") or {}
    clean_defaults = {}
    for provider in PROVIDER_KEYS:
        chosen = cfg.canonical_model_id(incoming_defaults.get(provider), provider)
        allowed = list(normalized.get(provider) or [])
        if not (chosen and chosen in allowed and chosen not in premium):
            base = cfg._BASE_FREE_DEFAULTS.get(provider)
            chosen = next(
                (
                    candidate for candidate in (base, *allowed)
                    if candidate in allowed and candidate not in premium
                ),
                "",
            )
        if chosen:
            clean_defaults[provider] = chosen
    normalized["defaults"] = clean_defaults

    # Watch-Antwortmodelle: je Tier hoechstens ein Modell pro Provider. Free
    # darf keine Premium-Modelle verwenden. Dokumente ohne dieses Feld
    # bekommen die Basis (_BASE_WATCH_MODELS_BY_TIER).
    incoming_watch = normalized.get("watch_models")
    incoming_watch = incoming_watch if isinstance(incoming_watch, dict) else {}
    clean_watch = {}
    for tier in ("free", "pro"):
        supplied = incoming_watch.get(tier)
        source = supplied if isinstance(supplied, dict) else cfg._BASE_WATCH_MODELS_BY_TIER[tier]
        tier_models = {}
        for provider in PROVIDER_KEYS:
            chosen = cfg.canonical_model_id(source.get(provider), provider)
            if not chosen or chosen not in set(normalized.get(provider) or []):
                continue
            if tier == "free" and chosen in premium:
                continue
            tier_models[provider] = chosen
        if len(tier_models) < 2:
            tier_models = {}
            for provider in PROVIDER_KEYS:
                candidates = (
                    clean_defaults.get(provider),
                    cfg._BASE_WATCH_MODELS_BY_TIER[tier].get(provider),
                    *(normalized.get(provider) or []),
                )
                chosen = next(
                    (
                        candidate for candidate in candidates
                        if candidate in set(normalized.get(provider) or [])
                        and (tier == "pro" or candidate not in premium)
                    ),
                    "",
                )
                if chosen:
                    tier_models[provider] = chosen
                if len(tier_models) >= 3:
                    break
        clean_watch[tier] = tier_models
    normalized["watch_models"] = clean_watch

    allowed_direct_consensus = set()
    for provider in PROVIDER_KEYS:
        allowed_direct_consensus.update(normalized.get(provider) or [])

    # Je Preset genau die bis zu sechs tatsaechlich laufenden Familienmodelle.
    # Das alte Schema mit einem Top-Level-Key je Provider wird beim Lesen
    # akzeptiert und als ``answers``-Mapping zurueckgegeben.
    incoming_presets = normalized.get("preset_models")
    incoming_presets = incoming_presets if isinstance(incoming_presets, dict) else {}
    preset_definitions = {
        preset["id"]: preset for preset in cfg.CONSENSUS_PRESET_DEFINITIONS
    }
    clean_presets = {}
    for preset_id, base in cfg._BASE_CONSENSUS_PRESET_MODELS.items():
        supplied = incoming_presets.get(preset_id)
        supplied = supplied if isinstance(supplied, dict) else {}
        pro_only = bool(preset_definitions[preset_id]["pro_only"])
        clean_answers = cfg._normalize_preset_answers(
            preset_id,
            supplied,
            allowed_sets={
                provider: set(normalized.get(provider) or [])
                for provider in PROVIDER_KEYS
            },
            premium_models=premium,
            defaults=clean_defaults,
        )

        consensus_model = cfg.canonical_model_id(supplied.get("consensus"))
        consensus_valid = (
            consensus_model in cfg.CONSENSUS_ENGINE_ALIASES
            or consensus_model in allowed_direct_consensus
        )
        consensus_locked = (
            consensus_model.endswith("-Pro")
            or consensus_model in premium
        )
        if not consensus_valid or (not pro_only and consensus_locked):
            fallback = cfg.canonical_model_id(base["consensus"])
            fallback_valid = (
                fallback in cfg.CONSENSUS_ENGINE_ALIASES
                or fallback in allowed_direct_consensus
            )
            if (
                fallback_valid
                and (pro_only or not (
                    fallback.endswith("-Pro") or fallback in premium
                ))
            ):
                consensus_model = fallback
            else:
                consensus_model = "Gemini"
        clean_presets[preset_id] = {
            "answers": clean_answers,
            "consensus": consensus_model,
        }
    normalized["preset_models"] = clean_presets

    consensus = [
        str(model).strip()
        for model in (normalized.get("consensus") or cfg.DEFAULT_CONSENSUS_MODELS)
        if str(model or "").strip()
    ]
    normalized_consensus = []
    for model in consensus:
        if model in normalized_consensus:
            continue
        if model in cfg.CONSENSUS_ENGINE_ALIASES or model in allowed_direct_consensus:
            normalized_consensus.append(model)
    for provider in missing_provider_keys:
        label = cfg.PROVIDERS[provider].label
        for alias in (label, f"{label}-Pro"):
            if alias not in normalized_consensus:
                normalized_consensus.append(alias)
    for preset in clean_presets.values():
        if preset["consensus"] not in normalized_consensus:
            normalized_consensus.append(preset["consensus"])

    # Das Feld "deep_think_model" alter Dokumente/Clients wird verworfen.
    normalized.pop("deep_think_model", None)

    # Watch-Synthese-Engine: getrennt nach Free/Pro, aber unabhaengig von den
    # Antwortmodellen. Direkte Modell-IDs muessen in einer Providerliste
    # stehen; Free darf weder Premium-IDs noch *-Pro-Aliasse verwenden.
    incoming_watch_consensus = normalized.get("watch_consensus_models")
    incoming_watch_consensus = (
        incoming_watch_consensus
        if isinstance(incoming_watch_consensus, dict)
        else {}
    )
    clean_watch_consensus = {}
    for tier in ("free", "pro"):
        chosen = cfg.canonical_model_id(incoming_watch_consensus.get(tier))
        valid = (
            chosen in cfg.CONSENSUS_ENGINE_ALIASES
            or chosen in allowed_direct_consensus
        )
        locked = chosen.endswith("-Pro") or chosen in premium
        if not valid or (tier == "free" and locked):
            chosen = cfg._BASE_WATCH_CONSENSUS_MODELS_BY_TIER[tier]
        clean_watch_consensus[tier] = chosen
        if chosen not in normalized_consensus:
            normalized_consensus.append(chosen)
    normalized["watch_consensus_models"] = clean_watch_consensus

    normalized["consensus"] = normalized_consensus

    # Differences-Judges je Provider: Firestore speichert immer eine vollstaendige
    # gueltige Zuordnung. Fallbacks stammen aus derselben Providerliste statt
    # unsichtbar ein hardcodiertes Modell wieder einzuschleusen.
    # "chat_memory_models" laeuft bewusst durch dieselbe Normalisierung: es ist
    # dieselbe Form (ein gueltiges Modell je Provider-Familie).
    for field, base_map in (
        ("judge_models", cfg._BASE_DIFFERENCES_JUDGE_BY_PROVIDER),
        ("judge_models_pro", cfg._BASE_PRO_JUDGE_BY_PROVIDER),
        ("chat_memory_models", cfg._BASE_CHAT_MEMORY_MODEL_BY_PROVIDER),
    ):
        incoming_judges = normalized.get(field) or {}
        clean_judges = {}
        for provider in PROVIDER_KEYS:
            chosen = cfg.canonical_model_id(incoming_judges.get(provider), provider)
            allowed = list(normalized.get(provider) or [])
            if not (chosen and chosen in allowed):
                candidates = (
                    base_map.get(provider),
                    clean_defaults.get(provider),
                    *allowed,
                )
                chosen = next(
                    (candidate for candidate in candidates if candidate in allowed),
                    "",
                )
            if chosen:
                clean_judges[provider] = chosen
        normalized[field] = clean_judges

    # Mapping Engine-Familie -> bevorzugte Judge-Familie: nur bekannte
    # Provider (die eigene Familie ist erlaubt). Fehlende
    # Eintraege bedeuten Auto (Prioritaetsliste).
    incoming_families = normalized.get("judge_families") or {}
    clean_families = {}
    for engine_provider in PROVIDER_KEYS:
        chosen = str(incoming_families.get(engine_provider) or "").strip()
        if chosen in PROVIDER_KEYS:
            clean_families[engine_provider] = chosen
    normalized["judge_families"] = clean_families

    return normalized


def _server_enforced_models() -> dict:
    """Kompatibilitaetsfeld fuer das Admin-Frontend.

    Providerlisten und Premium-Zuordnung kommen vollstaendig aus Firestore.
    Interne Alias-Fallbacks muessen nicht im normalen Picker stehen
    und werden deshalb nicht als unsichtbare Pflichtzeilen erzwungen.
    """
    return {provider: [] for provider in PROVIDER_KEYS}


def _provider_credentials() -> dict:
    """Which providers the server can actually call right now.

    A configured Watch model whose provider has no server credential is skipped
    at run time. Reporting the plain availability flag lets the Admin UI say so
    right where the model is picked, instead of leaving it to a log line and a
    surprisingly short model list in the next run. Only booleans leave here.
    """
    try:
        keys = provider_transport.developer_keys()
    except Exception as exc:
        logging.warning(
            "Provider credential probe unavailable category=%s", safe_exception(exc)
        )
        return {}
    return {
        provider: bool(provider_transport.provider_available(provider, keys))
        for provider in PROVIDER_KEYS
    }


def _model_dependencies(data: dict) -> dict:
    """Liefert rein informative In-use-Gruende je Provider/Modell.

    Das sperrt keine Zeile. Das Admin-UI
    kann eine Referenz zuerst umstellen oder beim Entfernen direkt sehen, welche
    abhaengige Auswahl noch angepasst werden muss.
    """
    dependencies = {provider: {} for provider in PROVIDER_KEYS}

    def add(provider, model, reason):
        if model not in set(data.get(provider) or []):
            return
        dependencies[provider].setdefault(model, [])
        if reason not in dependencies[provider][model]:
            dependencies[provider][model].append(reason)

    for provider, model in (data.get("defaults") or {}).items():
        add(provider, model, "Free default")
    for preset_id, preset in (data.get("preset_models") or {}).items():
        for provider, model in cfg._preset_answer_mapping(preset).items():
            add(provider, model, f"{preset_id} preset")
    for tier, models in (data.get("watch_models") or {}).items():
        for provider, model in (models or {}).items():
            add(provider, model, f"{tier} Watch")
    for tier, model in (data.get("watch_consensus_models") or {}).items():
        if model in cfg.CONSENSUS_ENGINE_ALIASES:
            continue
        for provider in PROVIDER_KEYS:
            add(provider, model, f"{tier} Watch consensus")
    for field, label in (
        ("judge_models", "Standard judge"),
        ("judge_models_pro", "Pro judge"),
        ("chat_memory_models", "Chat memory"),
    ):
        for provider, model in (data.get(field) or {}).items():
            add(provider, model, label)
    return dependencies


def _reasoning_admin_meta(data: dict) -> dict:
    """Read-only projection of the effective runtime reasoning policy.

    This deliberately derives from ``app.core.config`` instead of maintaining
    an Admin-only explanation. A changed model override or fixed flow effort is
    therefore visible on the next GET without another UI edit.
    """
    model_answers = {}
    judges = {}
    chat_memory = {}
    policy = data.get("reasoning_policy", cfg.get_reasoning_policy())
    controls = []

    def entry(provider: str, model: str, reasoning, source: str) -> dict:
        model_config = cfg.get_model_config(model, provider)
        return {
            "model": model,
            "label": cfg.get_model_label(model),
            "api_model": model_config.api_model if model_config else model,
            "reasoning": dict(reasoning) if isinstance(reasoning, dict) else None,
            "source": source,
        }

    def capped_reasoning(provider: str, model: str) -> tuple[dict, str]:
        """Effort cap shared by every _call_engine_text caller.

        Judges and the chat-memory compressor pass ``effort`` into the same
        ``setdefault``, so an explicit model policy keeps winning there too.
        """
        return cfg.effective_engine_reasoning(
            provider, model, effort=cfg.judge_reasoning_effort(provider), policy=policy,
        )

    for provider in PROVIDER_KEYS:
        model_answers[provider] = {}
        for model in data.get(provider) or []:
            reasoning, source = cfg.effective_model_reasoning(provider, model, policy=policy)
            model_answers[provider][model] = entry(
                provider, model, reasoning, source
            )
            supported = model in cfg.reasoning_savings_models()
            note = "Low cap; existing off/minimal settings stay off/minimal."
            if model in (cfg.DEFAULT_MISTRAL_MODEL, cfg.MISTRAL_PRO_MODEL):
                note = "Savings uses none (minimal thinking); this model supports none/high, not low. Keep existing for demanding reasoning tasks."
            if not supported:
                if reasoning and (reasoning.get("enabled") is False or reasoning.get("effort") == "none"):
                    note = "Already off; preserved."
                elif reasoning and reasoning.get("effort") == "low":
                    note = "Already low; no verified further reduction."
                else:
                    note = "Existing behavior preserved; no verified savings control. Provider default is not an off switch."
            if model in (cfg.MUSE_BASE_MODEL, cfg.MUSE_GLIMMER_MODEL, cfg.MUSE_PRO_MODEL):
                note = "Required reasoning; already low. Cannot be switched off."
            previews = {}
            for choice in ("existing", "economy"):
                preview_policy = {"profile": choice, "models": {}}
                previews[choice] = {
                    "answers": cfg.effective_model_reasoning(provider, model, policy=preview_policy)[0],
                    "reasoning": cfg.effective_model_reasoning(provider, model, reasoning=True, policy=preview_policy)[0],
                    "synthesis": cfg.effective_engine_reasoning(provider, model, policy=preview_policy)[0],
                    "helpers": cfg.effective_engine_reasoning(provider, model, effort=cfg.judge_reasoning_effort(provider), policy=preview_policy)[0],
                }
            controls.append({
                "model": model, "provider": provider, "label": cfg.get_model_label(model),
                "supported": supported, "note": note, "previews": previews,
            })

        judges[provider] = {}
        for tier, field in (
            ("standard", "judge_models"),
            ("pro", "judge_models_pro"),
        ):
            model = str((data.get(field) or {}).get(provider) or "")
            reasoning, source = capped_reasoning(provider, model)
            judges[provider][tier] = entry(
                provider, model, reasoning, source
            )

        memory_model = str(
            (data.get("chat_memory_models") or {}).get(provider) or ""
        )
        memory_reasoning, memory_source = capped_reasoning(provider, memory_model)
        chat_memory[provider] = entry(
            provider, memory_model, memory_reasoning, memory_source
        )

    return {
        "controls": controls,
        "model_answers": model_answers,
        "judges": judges,
        "chat_memory": chat_memory,
        "flows": [
            {
                "name": "Standard answers",
                "setting": "Per model",
                "detail": "Model policy and Admin savings cap; otherwise provider default.",
                "code": "app/core/config.py · MODEL_REQUEST_CONFIG",
            },
            {
                "name": "Answers with Reasoning on",
                "setting": f"{cfg.REASONING_EFFORT_ON} fallback",
                "detail": (
                    "Same selected model; fills only an unset model policy. "
                    "The Admin savings cap also applies here."
                ),
                "code": "app/core/config.py · effective_model_reasoning",
            },
            {
                "name": "Differences & coverage judges",
                "setting": (
                    f"{cfg.REASONING_EFFORT_FOR_JUDGE}; Mistral "
                    f"{cfg.judge_reasoning_effort('mistral')}"
                ),
                "detail": "Reduced effort unless the selected model has an explicit reasoning policy.",
                "code": "app/core/config.py · judge_reasoning_effort",
            },
            {
                "name": "Chat memory & follow-up rewrite",
                "setting": (
                    f"{cfg.REASONING_EFFORT_FOR_JUDGE}; Mistral "
                    f"{cfg.judge_reasoning_effort('mistral')}"
                ),
                "detail": "Same cap as the judges, on the family's chat memory model.",
                "code": "app/core/config.py · judge_reasoning_effort",
            },
            {
                "name": "Consensus synthesis",
                "setting": "Per model",
                "detail": "Selected engine policy, including the Admin savings cap.",
                "code": "app/core/config.py · MODEL_REQUEST_CONFIG",
            },
            {
                "name": "Memory edit",
                "setting": cfg.REASONING_EFFORT_FOR_MEMORY_EDIT,
                "detail": "Fixed extraction task.",
                "code": "app/core/config.py · REASONING_EFFORT_FOR_MEMORY_EDIT",
            },
        ],
    }


def _admin_meta(data: dict) -> dict:
    """Metadaten fuer Alias-Aufloesung, Labels und sichtbare Abhaengigkeiten."""
    aliases = {
        alias: {
            "provider": provider,
            "model": api_model,
            "label": cfg.get_model_label(api_model),
        }
        for alias, (provider, api_model) in cfg.CONSENSUS_ENGINE_ALIASES.items()
    }
    enforced = _server_enforced_models()
    labels = {}
    for models in enforced.values():
        for model in models:
            labels[model] = cfg.get_model_label(model)
    for model in cfg.ALL_ALLOWED_MODELS:
        labels.setdefault(model, cfg.get_model_label(model))
    # Nur virtuelle Modelle, deren API-Modell von der internen ID abweicht
    # (z. B. claude-haiku-4-5 -> claude-haiku-4.5). Die Admin-UI blendet das ein,
    # damit sichtbar ist, was tatsaechlich beim Provider ankommt.
    api_models = {
        model: api_model
        for model, api_model in cfg.virtual_model_ids().items()
        if model in labels
    }
    return {
        "aliases": aliases,
        "enforced": enforced,
        "provider_credentials": _provider_credentials(),
        "dependencies": _model_dependencies(data),
        "labels": labels,
        "api_models": api_models,
        "judge_defaults": dict(cfg._BASE_DIFFERENCES_JUDGE_BY_PROVIDER),
        "judge_pro_defaults": dict(cfg._BASE_PRO_JUDGE_BY_PROVIDER),
        "chat_memory_defaults": dict(cfg._BASE_CHAT_MEMORY_MODEL_BY_PROVIDER),
        "judge_priority": list(cfg.JUDGE_FAMILY_PRIORITY),
        "preset_definitions": list(cfg.CONSENSUS_PRESET_DEFINITIONS),
        "provider_keys": list(PROVIDER_KEYS),
        "provider_labels": dict(cfg.PROVIDER_LABEL_BY_ID),
        "reasoning": _reasoning_admin_meta(data),
    }


def _validate_admin_models_input(data: dict, normalized: dict) -> None:
    """Verhindert stille Server-Korrekturen bei Admin-Saves.

    Legacy-Dokumente duerfen beim GET normalisiert/migriert werden. Ein neuer
    Admin-POST muss dagegen bereits intern konsistent sein; sonst erhaelt die UI
    einen konkreten 400er statt eines scheinbar erfolgreichen Saves, nach dem
    Werte verschwinden oder wieder auftauchen.
    """
    premium = set(normalized["premium"])
    for provider in PROVIDER_KEYS:
        models = normalized[provider]
        if not models:
            raise HTTPException(
                status_code=400,
                detail=f"Configure at least one {provider} model.",
            )
        chosen_default = cfg.canonical_model_id(
            (data.get("defaults") or {}).get(provider), provider
        )
        if (
            not chosen_default
            or chosen_default not in models
            or chosen_default in premium
        ):
            raise HTTPException(
                status_code=400,
                detail=f"Select a valid non-Premium default for {provider}.",
            )

    configured_models = set().union(
        *(set(normalized[provider]) for provider in PROVIDER_KEYS)
    )
    invalid_premium = {
        cfg.canonical_model_id(model)
        for model in (data.get("premium") or [])
        if cfg.canonical_model_id(model) not in configured_models
    }
    if invalid_premium:
        raise HTTPException(
            status_code=400,
            detail="Premium contains models missing from provider lists: "
            + ", ".join(sorted(invalid_premium)),
        )

    incoming_consensus = [
        cfg.canonical_model_id(model)
        for model in (data.get("consensus") or [])
        if str(model or "").strip()
    ]
    if incoming_consensus != normalized["consensus"][:len(incoming_consensus)]:
        raise HTTPException(
            status_code=400,
            detail="Consensus contains an unknown or removed model.",
        )

    for field, label in (
        ("judge_models", "Standard judge"),
        ("judge_models_pro", "Pro judge"),
        ("chat_memory_models", "Chat memory model"),
    ):
        incoming = data.get(field)
        if not isinstance(incoming, dict):
            raise HTTPException(status_code=400, detail=f"{field} must be a provider mapping")
        for provider in PROVIDER_KEYS:
            chosen = cfg.canonical_model_id(incoming.get(provider), provider)
            if not chosen or normalized[field].get(provider) != chosen:
                raise HTTPException(
                    status_code=400,
                    detail=f"Select a valid {label} for {provider}.",
                )

@router.get("/api/admin/models")
def get_models(request: Request):
    _require_admin(request, {})
    try:
        doc_ref = db_firestore.collection("app_config").document("models")
        doc = doc_ref.get()
        if doc.exists:
            raw_data = doc.to_dict() or {}
            data = normalize_models_document(raw_data)
            data["reasoning_policy"] = cfg.validate_reasoning_policy(
                raw_data.get("reasoning_policy", {"profile": "existing", "models": {}}), drop_retired=True)
            data["limits"] = normalize_limits_config(raw_data.get("limits"))
            data["memory_edit"] = cfg.normalize_memory_edit_config(
                raw_data.get("memory_edit")
            )
            # GET bleibt strikt read-only: ein Schreiben hier koennte einen
            # kurz zuvor gespeicherten Judge-Family-Wert mit dem veralteten
            # Snapshot eines parallelen Admin-Reads ueberschreiben.
            # Persistiert wird ausschliesslich ueber POST; die normalisierte
            # GET-Response bleibt direkt darstellbar.
        else:
            data = {
                **{
                    provider.key: list(provider.models)
                    for provider in cfg.PROVIDERS.values()
                },
                "premium": list(cfg.PREMIUM_MODELS),
                "consensus": list(cfg.ALLOWED_CONSENSUS_MODELS),
                "preset_models": cfg.get_consensus_preset_models(),
                "defaults": dict(cfg.FREE_DEFAULT_MODEL_BY_PROVIDER),
                "watch_models": {
                    tier: dict(models) for tier, models in cfg.WATCH_MODELS_BY_TIER.items()
                },
                "watch_consensus_models": dict(cfg.WATCH_CONSENSUS_MODELS_BY_TIER),
                "judge_models": cfg.get_judge_models(),
                "judge_models_pro": cfg.get_pro_judge_models(),
                "judge_families": cfg.get_judge_families(),
                "chat_memory_models": cfg.get_chat_memory_models(),
                "limits": get_limits_config(),
                "memory_edit": cfg.get_memory_edit_config(),
                "reasoning_policy": cfg.get_reasoning_policy(),
            }
        # The stored revision is the compare-and-swap token the save sends back.
        data["revision"] = cfg.model_config_revision_of(raw_data if doc.exists else None)
        # Der Umschlag-Key darf nie wie ein Provider heissen: die Familie
        # "meta" (Muse) haette sonst ihre Modell-Liste verloren.
        data[ADMIN_META_KEY] = _admin_meta(data)
        return data
    except Exception as exc:
        logging.error("Error fetching models category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to fetch models")

@router.post("/api/admin/models")
def update_models(request: Request, data: dict = Body(...)):
    _require_admin(request, data)
    required_keys = [*PROVIDER_KEYS, "premium"]
    for k in required_keys:
        if k not in data or not isinstance(data[k], list):
            raise HTTPException(status_code=400, detail=f"Missing or invalid format for {k}. Must be a list of strings.")

    try:
        normalization_input = dict(data)
        # Ein bereits geoeffneter Admin-Tab aus der Version vor dieser
        # additiven Einstellung darf den aktiven Watch-Consensus-Wert nicht
        # unbemerkt auf den Default zuruecksetzen.
        if data.get("watch_consensus_models") is None:
            normalization_input["watch_consensus_models"] = dict(
                cfg.WATCH_CONSENSUS_MODELS_BY_TIER
            )
        normalized = normalize_models_document(normalization_input)
        try:
            normalized["reasoning_policy"] = cfg.validate_reasoning_policy(data.get("reasoning_policy", cfg.get_reasoning_policy()))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        normalized["limits"] = normalize_limits_config(data.get("limits"))
        incoming_memory_edit = data.get("memory_edit")
        # Kompatibilitaet fuer einen bereits offenen Admin-Tab aus der Version
        # vor Edit Memory: ein fehlendes additives Feld behaelt den aktiven
        # sicheren Stand. Die aktuelle UI sendet stets das vollstaendige Objekt.
        if incoming_memory_edit is None:
            normalized["memory_edit"] = cfg.get_memory_edit_config()
        elif not isinstance(incoming_memory_edit, dict):
            raise HTTPException(status_code=400, detail="memory_edit must be a configuration object")
        else:
            expected_memory_keys = set(cfg.DEFAULT_MEMORY_EDIT_CONFIG)
            if set(incoming_memory_edit) != expected_memory_keys:
                raise HTTPException(status_code=400, detail="memory_edit has missing or unknown fields")
            memory_model = str(incoming_memory_edit.get("memory_edit_model") or "").strip()
            if (
                memory_model not in normalized["openai"]
                and memory_model != cfg.DEFAULT_MEMORY_EDIT_CONFIG["memory_edit_model"]
            ):
                raise HTTPException(status_code=400, detail="Select a configured OpenAI memory-edit model")
            memory_candidate = dict(incoming_memory_edit)
            memory_candidate["memory_edit_model"] = cfg.DEFAULT_MEMORY_EDIT_CONFIG["memory_edit_model"]
            normalized_memory_edit = cfg.normalize_memory_edit_config(memory_candidate)
            normalized_memory_edit["memory_edit_model"] = memory_model
            for key in expected_memory_keys - {"memory_edit_model"}:
                if incoming_memory_edit.get(key) != normalized_memory_edit.get(key):
                    raise HTTPException(status_code=400, detail=f"Invalid memory-edit setting: {key}")
            normalized["memory_edit"] = normalized_memory_edit
        _validate_admin_models_input(data, normalized)
        incoming_presets = data.get("preset_models")
        if not isinstance(incoming_presets, dict):
            raise HTTPException(status_code=400, detail="preset_models must contain Daily, Open Models and High Quality mappings")
        for preset in cfg.CONSENSUS_PRESET_DEFINITIONS:
            preset_id = preset["id"]
            supplied = incoming_presets.get(preset_id)
            if not isinstance(supplied, dict):
                raise HTTPException(status_code=400, detail=f"preset_models.{preset_id} must be a model mapping")
            supplied_answers = supplied.get("answers")
            most = min(cfg.MAX_RUN_FAMILIES, len(PROVIDER_KEYS))
            if not isinstance(supplied_answers, dict):
                raise HTTPException(
                    status_code=400,
                    detail=f"preset_models.{preset_id}.answers must be a provider mapping",
                )
            if not cfg.MIN_PRESET_FAMILIES <= len(supplied_answers) <= most:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"preset_models.{preset_id}.answers must select "
                        f"{cfg.MIN_PRESET_FAMILIES} to {most} model families"
                    ),
                )
            normalized_answers = normalized["preset_models"][preset_id]["answers"]
            if set(supplied_answers) != set(normalized_answers):
                raise HTTPException(
                    status_code=400,
                    detail=f"preset_models.{preset_id}.answers contains an invalid or duplicate family",
                )
            for provider, raw_model in supplied_answers.items():
                chosen = cfg.canonical_model_id(raw_model, provider)
                if normalized_answers.get(provider) != chosen:
                    raise HTTPException(
                        status_code=400,
                        detail=f"preset_models.{preset_id}.answers.{provider} is invalid for this tier",
                    )
            chosen_consensus = cfg.canonical_model_id(supplied.get("consensus"))
            if normalized["preset_models"][preset_id]["consensus"] != chosen_consensus:
                raise HTTPException(
                    status_code=400,
                    detail=f"preset_models.{preset_id}.consensus is invalid for this tier",
                )
        incoming_watch = data.get("watch_models")
        if not isinstance(incoming_watch, dict):
            raise HTTPException(status_code=400, detail="watch_models must contain free and pro mappings")
        for tier in ("free", "pro"):
            if not isinstance(incoming_watch.get(tier), dict):
                raise HTTPException(status_code=400, detail=f"watch_models.{tier} must be a provider mapping")
            for provider, chosen in incoming_watch[tier].items():
                canonical = cfg.canonical_model_id(chosen, provider)
                if normalized["watch_models"][tier].get(provider) != canonical:
                    raise HTTPException(
                        status_code=400,
                        detail=f"watch_models.{tier}.{provider} is invalid for this tier",
                    )
            if len(normalized["watch_models"][tier]) < 2:
                raise HTTPException(status_code=400, detail=f"Select at least two valid {tier} Watch models")
        incoming_watch_consensus = data.get("watch_consensus_models")
        if incoming_watch_consensus is not None:
            if not isinstance(incoming_watch_consensus, dict):
                raise HTTPException(
                    status_code=400,
                    detail="watch_consensus_models must contain free and pro engines",
                )
            for tier in ("free", "pro"):
                chosen = cfg.canonical_model_id(incoming_watch_consensus.get(tier))
                if normalized["watch_consensus_models"].get(tier) != chosen:
                    raise HTTPException(
                        status_code=400,
                        detail=f"watch_consensus_models.{tier} is invalid for this tier",
                    )
        doc_ref = db_firestore.collection("app_config").document("models")
        models_document = {
            **{provider: normalized[provider] for provider in PROVIDER_KEYS},
            "premium": normalized["premium"],
            "consensus": normalized["consensus"],
            "preset_models": normalized["preset_models"],
            "preset_models_version": cfg.PRESET_MODELS_VERSION,
            "defaults": normalized["defaults"],
            "watch_models": normalized["watch_models"],
            "watch_consensus_models": normalized["watch_consensus_models"],
            "judge_models": normalized["judge_models"],
            "judge_models_pro": normalized["judge_models_pro"],
            "judge_families": normalized["judge_families"],
            "chat_memory_models": normalized["chat_memory_models"],
            "limits": normalized["limits"],
            "memory_edit": normalized["memory_edit"],
            "reasoning_policy": normalized["reasoning_policy"],
        }
        expected_revision = data.get("revision")
        if expected_revision is not None and (
            isinstance(expected_revision, bool) or not isinstance(expected_revision, int)
            or expected_revision < 0
        ):
            raise HTTPException(status_code=400, detail="revision must be a non-negative integer")
        revision = _persist_and_activate_models(
            doc_ref, models_document, expected_revision=expected_revision,
        )

        return {
            "status": "success",
            "message": "Configuration updated successfully.",
            "revision": revision,
        }
    except ModelConfigConflict:
        raise HTTPException(
            status_code=409,
            detail="The model configuration was changed elsewhere. Reload to see the saved revision before saving again.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logging.error("Error updating models category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Failed to update models")
