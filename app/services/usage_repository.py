"""Persistente Run-Belege der Consensus-Pipeline auf dem gemeinsamen Tageskonto.

Ein logischer Lauf (``usage_run_key``) ist genau ein Beleg: er bindet
Idempotenz, Request-Fingerprint und Operations-Claims. Gezaehlt werden keine
Runs, sondern Kosten in Mikro-Euro auf demselben Tageskonto wie Agent
(``agent_quota``; Limit nach Kontostufe aus ``agent_budget_config``):

* **Admission:** ein neuer Lauf startet nur, wenn das freie Budget die
  erwarteten Kosten eines typischen Laufs dieses Modus deckt (Compare,
  Consensus, Reasoning). Der Lauf haelt diese Schaetzung kurz gegen parallele
  Admissions (``pipeline_holds`` im Kontodokument), reserviert aber nichts pro
  Call. Die Admission gilt so lange wie der Hold: die erste Operation danach
  wird erneut gegen das Konto zugelassen (``admitted_at``), sonst sammelte
  ein Konto vorab zugelassene Laeufe fuer das stundenlange
  Ausfuehrungsfenster.
* **Buchung:** jede abgeschlossene Operation (``ask:<familie>``, API
  ``pipeline``) bucht ihre gemessenen Kosten genau einmal
  (``booked_operations``). Fehlt die Messung, bucht sie dieselbe begrenzte
  Schaetzung wie Agent. Ein Lauf darf das Konto dabei leicht ueberziehen.
  Die letzte Operation gibt den Rest-Hold frei: ``final`` (API) oder,
  bei Compare, die Buchung, mit der alle bei ``/prepare`` angekuendigten
  Antworten (``planned_operations``) gebucht sind. Endet ein Vergleich
  vorzeitig, verhindert ``compare_closed_at`` weitere Starts, waehrend die
  bereits gestarteten Operationen ihre Kosten noch buchen.

Firestore-Datenmodell (unter ``users/{uid}``):

* ``usage_runs/{sha256(idempotency_key)}`` enthaelt Run-Typ, UTC-Tag, Ablauf,
  kanonischen Request-Fingerprint, Status, Operations-Claims, die Konto-Periode
  der Admission (``quota_day``), Stufe/Modus/Schaetzung und die gebuchten
  Operationen. ``utc_date`` ist der Admissionstag; ``expires_at`` die davon
  getrennte Ausfuehrungs-/Retry-Gueltigkeit (mindestens bis Tagesende und
  ``MIN_EXECUTION_WINDOW``).
* ``chat_state/agent_tokens_{periode}`` ist das gemeinsame Kontodokument.

Statusuebergaenge bleiben ``reserved -> consumed`` oder ``reserved ->
released``; beide terminal. Kostenpflichtige Arbeit darf erst nach ``consume``
und einem erfolgreichen Operations-Claim beginnen; Provider-Aufrufe gehoeren
niemals in eine Firestore-Transaktion.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta, timezone
from enum import Enum
from typing import Callable, Protocol, TypeVar

from firebase_admin import firestore

from app.services import agent_budget_config, agent_quota, persistence_guard


USAGE_RUNS_COLLECTION = "usage_runs"
USAGE_SCHEMA_VERSION = 3
MAX_IDEMPOTENCY_KEY_BYTES = 256
MAX_OPERATION_NAME_BYTES = 80
FINGERPRINT_HEX_LENGTH = 64
MAX_BOOKED_OPERATIONS = 32
# Execution validity of an already admitted run, independent of its billing day.
MIN_EXECUTION_WINDOW = timedelta(hours=2)


def execution_expiry(now: datetime) -> datetime:
    """Bounded execution/retry validity of a run reserved at ``now`` (UTC)."""
    end_of_billing_day = datetime.combine(
        now.date() + timedelta(days=1), time.min, tzinfo=timezone.utc
    )
    return max(end_of_billing_day, now + MIN_EXECUTION_WINDOW)


class RunKind(str, Enum):
    REGULAR = "regular"
    # Persisted value of a run with the Reasoning switch on (formerly Deep
    # Think). Kept for stored receipts and idempotent replays.
    DEEP_THINK = "deep_think"


class RunStatus(str, Enum):
    RESERVED = "reserved"
    CONSUMED = "consumed"
    RELEASED = "released"


@dataclass(frozen=True)
class TokenAdmission:
    """What a new run must find on the account before it may start."""

    tier: str
    mode: str
    limit: int
    estimate: int
    period: str
    config: dict = field(compare=False, repr=False)

    def __post_init__(self) -> None:
        for label, value in (("limit", self.limit), ("estimate", self.estimate)):
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                raise ValueError(f"{label} must be a positive integer")
        if self.mode not in agent_budget_config.RUN_MODES:
            raise ValueError("Unsupported run mode")


def token_admission(db, tier: str, *, mode: str | None = None, deep_think: bool = False) -> TokenAdmission:
    """Admission parameters for one run of ``tier`` (a ledger tier incl. admin)."""
    config = agent_budget_config.get_config(db)
    tier = agent_budget_config.tier_key(tier)
    run_mode = agent_budget_config.run_mode(mode, deep_think=deep_think)
    return TokenAdmission(
        tier=tier, mode=run_mode,
        limit=agent_budget_config.limit_for(config, tier),
        estimate=agent_budget_config.run_estimates_for(config, tier)[run_mode],
        period=agent_quota.period_key(config), config=config,
    )


@dataclass(frozen=True)
class UsageRunResult:
    uid: str
    idempotency_hash: str
    kind: RunKind
    status: RunStatus
    utc_date: str
    token_budget: dict | None
    idempotent: bool


@dataclass(frozen=True)
class UsageOperationClaim:
    uid: str
    idempotency_hash: str
    operation: str
    request_fingerprint: str
    claimed_at: datetime
    expires_at: datetime
    idempotent: bool


class UsageRepositoryError(Exception):
    """Basisklasse fuer erwartbare Usage-Repository-Fehler."""


class UsageLimitExceeded(UsageRepositoryError):
    """The remaining allowance does not cover the expected cost of this run."""

    limiting_bucket = "tokens"

    def __init__(self, *, uid: str, kind: RunKind, utc_date: str, token_budget: dict, required: int):
        super().__init__("daily token allowance does not cover this run")
        self.uid = uid
        self.kind = kind
        self.utc_date = utc_date
        self.token_budget = token_budget
        self.required = required


class UsageCapacityExceeded(UsageRepositoryError):
    """Too many young runs on one account at once."""


class UsageRunNotFound(UsageRepositoryError):
    pass


class UsageRunConflict(UsageRepositoryError):
    pass


class UsageOperationConflict(UsageRunConflict):
    """An operation payload conflicts, rather than the logical run."""


class UsageRunReleased(UsageRepositoryError):
    pass


class UsageTransitionError(UsageRepositoryError):
    pass


class UsageRunExpired(UsageRepositoryError):
    pass


class UsageOperationAlreadyClaimed(UsageRepositoryError):
    pass


class UsageDataError(UsageRepositoryError):
    pass


def _stored_operations(data: dict, key: str) -> dict:
    entries = data.get(key)
    if entries is None:
        return {}
    if not isinstance(entries, dict):
        raise UsageDataError(f"Invalid {key} in Firestore")
    return entries


class UsageRepository(Protocol):
    def authorize_operation(
        self, uid: str, idempotency_key: str, kind: RunKind,
        admission: TokenAdmission, operation: str, operation_fingerprint: str,
        *, request_fingerprint: str, now: datetime | None = None,
    ) -> tuple[UsageRunResult, UsageOperationClaim]: ...

    def reserve(
        self, uid: str, idempotency_key: str, kind: RunKind, admission: TokenAdmission,
        *, request_fingerprint: str | None = None, planned_operations: int | None = None,
        now: datetime | None = None,
    ) -> UsageRunResult: ...

    def consume(
        self, uid: str, idempotency_key: str, *, admission: TokenAdmission | None = None,
        now: datetime | None = None,
    ) -> UsageRunResult: ...

    def release(self, uid: str, idempotency_key: str) -> UsageRunResult: ...

    def book_operation(
        self, uid: str, idempotency_key: str, operation: str, *,
        measured: int, estimated: int, final: bool = False, now: datetime | None = None,
    ) -> dict: ...

    def get_run(self, uid: str, idempotency_key: str, *, now: datetime | None = None) -> UsageRunResult: ...

    def claim_operation(
        self, uid: str, idempotency_key: str, operation: str, request_fingerprint: str,
        *, now: datetime | None = None,
    ) -> UsageOperationClaim: ...

    def token_budget(self, uid: str, admission: TokenAdmission, *, now: datetime | None = None) -> dict: ...


T = TypeVar("T")
TransactionRunner = Callable[[Callable[[object], T]], T]


class FirestoreUsageRepository:
    """Firestore-Implementierung mit atomarer Admission und Buchung.

    ``transaction_runner`` ist ein Test-Seam. In Produktion wird immer der
    Retry-faehige ``firebase_admin.firestore.transactional``-Wrapper benutzt.
    """

    def __init__(self, db, *, transaction_runner: TransactionRunner | None = None):
        self._db = db
        self._transaction_runner = transaction_runner

    # --- Admission -----------------------------------------------------------

    def admission(self, tier: str, *, mode: str | None = None, deep_think: bool = False) -> TokenAdmission:
        """Admission parameters from the same database as the account."""
        return token_admission(self._db, tier, mode=mode, deep_think=deep_think)

    def account_snapshot(self, uid: str, tier: str) -> dict:
        """The account as Agent reports it (with Agent's allowance repairs)."""
        return agent_quota.snapshot(self._db, _validate_uid(uid), tier=tier)

    def _admit(self, tx, uid, key_hash, kind, admission, now, *, readmission=False):
        """Read the account and admit one new run (no writes yet): the
        ledger's reference, what was read and what to write
        (agent_quota.write_ledger)."""
        ledger_ref = agent_quota.quota_ref(self._db, uid, admission.period)
        ledger = ledger_ref.get(transaction=tx).to_dict() or {}
        epoch = now.timestamp()
        try:
            admitted = agent_quota.admit_run(ledger, key_hash, admission.estimate,
                                             limit=admission.limit, now=epoch, readmission=readmission)
        except agent_quota.AgentTokenBudgetExceeded:
            raise UsageLimitExceeded(
                uid=uid, kind=kind, utc_date=now.date().isoformat(), required=admission.estimate,
                token_budget=self._public(ledger, admission.period, admission.config, admission.tier, epoch,
                                          limit=admission.limit),
            ) from None
        except agent_quota.PipelineCapacityExceeded as exc:
            raise UsageCapacityExceeded(str(exc)) from None
        return ledger_ref, ledger, admitted

    def _readmit(self, tx, uid, key_hash, kind, admission, now):
        """Admit a run whose admission lapsed (``_admission_lapsed``) again:
        the account write and the run's new admission fields. The new hold
        lives in today's period; the run books there."""
        ledger_ref, ledger, admitted = self._admit(tx, uid, key_hash, kind, admission, now, readmission=True)
        fields = {"admitted_at": now, "quota_day": admission.period, "token_tier": admission.tier}
        return ledger_ref, ledger, admitted, fields

    def _new_run(self, kind, admission, request_fingerprint, now, planned_operations=None):
        run = {
            "schema_version": USAGE_SCHEMA_VERSION,
            "kind": kind.value,
            "utc_date": now.date().isoformat(),
            "quota_day": admission.period,
            "token_tier": admission.tier,
            "admission_mode": admission.mode,
            "admission_estimate": admission.estimate,
            "token_limit_at_admission": admission.limit,
            "request_fingerprint": request_fingerprint,
            "expires_at": execution_expiry(now),
            "admitted_at": now,
            "operation_claims": {},
            "booked_operations": {},
            "created_at": now,
        }
        if planned_operations is not None:
            run["planned_operations"] = planned_operations
        return run

    def authorize_operation(
        self, uid: str, idempotency_key: str, kind: RunKind,
        admission: TokenAdmission, operation: str, operation_fingerprint: str,
        *, request_fingerprint: str, now: datetime | None = None,
    ) -> tuple[UsageRunResult, UsageOperationClaim]:
        """Admit (if new or lapsed)/consume/claim atomically, reading each
        document once.

        Young prepared runs only need the deletion fence and the run (two
        reads). The account is read to admit a legacy run that skipped
        /prepare, and to admit again a run whose admission lapsed with its
        hold (``_admission_lapsed``): an execution window of hours must not
        let a run admitted once start its operations without the account.
        No cached state may authorize external work.
        """
        uid = _validate_uid(uid)
        key_hash = _idempotency_hash(idempotency_key)
        kind = _coerce_kind(kind)
        operation = _validate_operation(operation)
        request_fingerprint = _validate_fingerprint(request_fingerprint)
        operation_fingerprint = _validate_fingerprint(operation_fingerprint)
        now = _as_utc(now)
        run_ref = self._run_ref(uid, key_hash)

        def authorize(tx):
            persistence_guard.ensure_account_write_allowed(
                uid=uid, db=self._db, transaction=tx
            )
            run_snap = run_ref.get(transaction=tx)
            ledger_ref = ledger = admitted = None
            if run_snap.exists:
                run_data = run_snap.to_dict() or {}
                if _stored_kind(run_data) is not kind:
                    raise UsageRunConflict(
                        "Idempotency key is already bound to a different run kind"
                    )
                if not hmac.compare_digest(
                    _stored_request_fingerprint(run_data), request_fingerprint
                ):
                    raise UsageRunConflict(
                        "Idempotency key is already bound to a different request"
                    )
                utc_date = _stored_utc_date(run_data)
                expires_at = _stored_expires_at(run_data)
                if now >= expires_at:
                    raise UsageRunExpired("Usage run has expired")
                status = _stored_status(run_data)
                if status is RunStatus.RELEASED or run_data.get("compare_closed_at"):
                    raise UsageRunReleased("This usage run was already released. Start a new run.")
            else:
                ledger_ref, ledger, admitted = self._admit(tx, uid, key_hash, kind, admission, now)
                run_data = self._new_run(kind, admission, request_fingerprint, now)
                utc_date = run_data["utc_date"]
                expires_at = run_data["expires_at"]
                status = None

            claims = _stored_operations(run_data, "operation_claims")
            existing = claims.get(operation)
            if existing is not None:
                if not isinstance(existing, dict):
                    raise UsageDataError("Invalid operation claim in Firestore")
                stored_fingerprint = _validate_fingerprint(
                    existing.get("request_fingerprint"), error_type=UsageDataError
                )
                if not hmac.compare_digest(stored_fingerprint, operation_fingerprint):
                    raise UsageOperationConflict("Operation is already bound to a different request")
                claimed_at = _stored_datetime(existing.get("claimed_at"), "claim time")
            else:
                claimed_at = now
            readmitted = None
            if run_snap.exists and existing is None and _admission_lapsed(run_data, now):
                ledger_ref, ledger, admitted, readmitted = self._readmit(tx, uid, key_hash, kind, admission, now)

            # All reads and validations precede every write, as Firestore requires.
            if admitted is not None:
                agent_quota.write_ledger(tx, self._db, ledger_ref, ledger, admitted, now=now)
            if existing is None or status is not RunStatus.CONSUMED:
                updated_claims = dict(claims)
                updated_claims[operation] = {
                    "request_fingerprint": operation_fingerprint,
                    "claimed_at": claimed_at,
                }
                updates = {
                    "status": RunStatus.CONSUMED.value,
                    "operation_claims": updated_claims, "updated_at": now,
                }
                if readmitted:
                    updates.update(readmitted)
                if status is not RunStatus.CONSUMED:
                    updates["consumed_at"] = now
                if run_snap.exists:
                    tx.update(run_ref, updates)
                else:
                    tx.set(run_ref, {**run_data, **updates})
            budget = (self._public(admitted, admission.period, admission.config, admission.tier,
                                   now.timestamp(), limit=admission.limit)
                      if admitted is not None else None)
            return (
                UsageRunResult(uid=uid, idempotency_hash=key_hash, kind=kind,
                               status=RunStatus.CONSUMED, utc_date=utc_date,
                               token_budget=budget, idempotent=status is RunStatus.CONSUMED),
                UsageOperationClaim(
                    uid=uid, idempotency_hash=key_hash, operation=operation,
                    request_fingerprint=operation_fingerprint, claimed_at=claimed_at,
                    expires_at=expires_at, idempotent=existing is not None,
                ),
            )

        return self._transaction(uid, authorize)

    def reserve(
        self,
        uid: str,
        idempotency_key: str,
        kind: RunKind,
        admission: TokenAdmission,
        *,
        request_fingerprint: str | None = None,
        planned_operations: int | None = None,
        now: datetime | None = None,
    ) -> UsageRunResult:
        """Admit a new run (idempotent per key).

        ``planned_operations`` is how many operations the run will book (the
        models of a Compare run); the booking that completes them drops the
        run's remaining hold, as ``final`` does.
        """
        uid = _validate_uid(uid)
        key_hash = _idempotency_hash(idempotency_key)
        kind = _coerce_kind(kind)
        request_fingerprint = _validate_fingerprint(
            request_fingerprint
            or canonical_request_fingerprint({"internal_idempotency_hash": key_hash})
        )
        if planned_operations is not None and (
            isinstance(planned_operations, bool) or not isinstance(planned_operations, int)
            or not 1 <= planned_operations <= MAX_BOOKED_OPERATIONS
        ):
            raise ValueError("planned_operations must be an integer within the booking limit")
        now = _as_utc(now)
        run_ref = self._run_ref(uid, key_hash)

        def operation(tx):
            persistence_guard.ensure_account_write_allowed(
                uid=uid, db=self._db, transaction=tx
            )
            run_snap = run_ref.get(transaction=tx)
            if run_snap.exists:
                run_data = run_snap.to_dict() or {}
                existing_kind = _stored_kind(run_data)
                if existing_kind is not kind:
                    raise UsageRunConflict(
                        "Idempotency key is already bound to a different run kind"
                    )
                stored_fingerprint = _stored_request_fingerprint(run_data)
                if not hmac.compare_digest(stored_fingerprint, request_fingerprint):
                    raise UsageRunConflict(
                        "Idempotency key is already bound to a different request"
                    )
                if now >= _stored_expires_at(run_data):
                    raise UsageRunExpired("Usage run has expired")
                if run_data.get("compare_closed_at"):
                    raise UsageRunConflict("This comparison has ended. Start a new run.")
                return UsageRunResult(
                    uid=uid, idempotency_hash=key_hash, kind=existing_kind,
                    status=_stored_status(run_data), utc_date=_stored_utc_date(run_data),
                    token_budget=None, idempotent=True,
                )

            ledger_ref, ledger, admitted = self._admit(tx, uid, key_hash, kind, admission, now)
            run_data = self._new_run(kind, admission, request_fingerprint, now, planned_operations)
            agent_quota.write_ledger(tx, self._db, ledger_ref, ledger, admitted, now=now)
            tx.set(run_ref, {**run_data, "status": RunStatus.RESERVED.value, "updated_at": now})
            return UsageRunResult(
                uid=uid, idempotency_hash=key_hash, kind=kind, status=RunStatus.RESERVED,
                utc_date=run_data["utc_date"],
                token_budget=self._public(admitted, admission.period, admission.config,
                                          admission.tier, now.timestamp(), limit=admission.limit),
                idempotent=False,
            )

        return self._transaction(uid, operation)

    # --- Booking -------------------------------------------------------------

    def book_operation(
        self,
        uid: str,
        idempotency_key: str,
        operation: str,
        *,
        measured: int,
        estimated: int,
        final: bool = False,
        now: datetime | None = None,
    ) -> dict:
        """Debit one finished operation's cost (micro-euros) exactly once.

        ``final`` marks the last operation of a run (the API pipeline): its
        remaining admission hold is dropped instead of waiting
        for expiry. A run with ``planned_operations`` (Compare) ends the same
        way with the booking that completes them. Returns the account's public
        snapshot after the booking.
        """
        uid = _validate_uid(uid)
        key_hash = _idempotency_hash(idempotency_key)
        operation = _validate_operation(operation)
        for label, value in (("measured", measured), ("estimated", estimated)):
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ValueError(f"{label} must be a non-negative integer")
        now = _as_utc(now)
        epoch = now.timestamp()
        config = agent_budget_config.get_config(self._db)
        run_ref = self._run_ref(uid, key_hash)

        def book(tx):
            persistence_guard.ensure_account_write_allowed(
                uid=uid, db=self._db, transaction=tx
            )
            run_snap = run_ref.get(transaction=tx)
            if not run_snap.exists:
                raise UsageRunNotFound("Usage reservation does not exist")
            run_data = run_snap.to_dict() or {}
            if _stored_status(run_data) is not RunStatus.CONSUMED:
                raise UsageTransitionError("Only a consumed usage run can be booked")
            booked = _stored_operations(run_data, "booked_operations")
            period = run_data.get("quota_day")
            if not isinstance(period, str) or not period:
                # Runs admitted before the shared account book into today's period.
                period = agent_quota.period_key(config)
            tier = agent_budget_config.tier_key(run_data.get("token_tier"))
            ledger_ref = agent_quota.quota_ref(self._db, uid, period)
            read = ledger_ref.get(transaction=tx).to_dict() or {}
            # A late answer still costs its original period. After an admin
            # reset or UTC midnight the browser needs the current ledger.
            current = agent_quota.period_key(config)
            reset_budget = None
            if period != current and (config.get("reset_epoch") or period[:10] != now.date().isoformat()):
                fresh = agent_quota.quota_ref(self._db, uid, current).get(transaction=tx)
                reset_budget = self._public(fresh.to_dict(), current, config, tier, epoch)
            if operation in booked:
                return reset_budget or self._public(read, period, config, tier, epoch)
            if len(booked) >= MAX_BOOKED_OPERATIONS:
                raise UsageDataError("Too many booked operations for one run")
            planned = run_data.get("planned_operations")
            if run_data.get("compare_closed_at"):
                claims = _stored_operations(run_data, "operation_claims")
                if operation not in claims:
                    raise UsageTransitionError("Cannot book an unstarted operation after a comparison ended")
                last = all(name == operation or name in booked for name in claims)
            else:
                last = type(planned) is int and len(booked) + 1 >= planned
            ledger = agent_quota.book_run(read, key_hash, measured=measured, estimated=estimated, now=epoch)
            if final or last:
                ledger = agent_quota.release_run(ledger, key_hash, now=epoch)
            agent_quota.write_ledger(tx, self._db, ledger_ref, read, ledger, now=now)
            tx.update(run_ref, {
                "booked_operations": {**booked, operation: {
                    "measured": measured, "estimated": estimated, "booked_at": now}},
                "updated_at": now,
            })
            return reset_budget or self._public(ledger, period, config, tier, epoch)

        return self._transaction(uid, book)

    def token_budget(self, uid: str, admission: TokenAdmission, *, now: datetime | None = None) -> dict:
        """Plain read of the account for responses (no repairs, no writes)."""
        uid = _validate_uid(uid)
        epoch = _as_utc(now).timestamp()
        ledger = agent_quota.quota_ref(self._db, uid, admission.period).get().to_dict() or {}
        return self._public(ledger, admission.period, admission.config, admission.tier, epoch,
                            limit=admission.limit)

    @staticmethod
    def _public(ledger, period, config, tier, epoch, limit=None):
        return agent_quota.public_snapshot(ledger or {}, period, config, tier, now=epoch, limit=limit)

    # --- Claims, lifecycle -----------------------------------------------------

    def claim_operation(
        self,
        uid: str,
        idempotency_key: str,
        operation: str,
        request_fingerprint: str,
        *,
        now: datetime | None = None,
    ) -> UsageOperationClaim:
        """Atomically authorize one billable logical operation once.

        Accounting idempotency and execution authorization are deliberately
        separate. Repeating a consumed run may read its state, but it may
        never acquire the same operation slot twice.
        """
        uid = _validate_uid(uid)
        key_hash = _idempotency_hash(idempotency_key)
        operation = _validate_operation(operation)
        request_fingerprint = _validate_fingerprint(request_fingerprint)
        now = _as_utc(now)
        run_ref = self._run_ref(uid, key_hash)

        def claim(tx):
            persistence_guard.ensure_account_write_allowed(
                uid=uid, db=self._db, transaction=tx
            )
            run_snap = run_ref.get(transaction=tx)
            if not run_snap.exists:
                raise UsageRunNotFound("Usage reservation does not exist")
            run_data = run_snap.to_dict() or {}
            if _stored_status(run_data) is not RunStatus.CONSUMED or run_data.get("compare_closed_at"):
                raise UsageTransitionError(
                    "Only an open, consumed usage run can authorize provider work"
                )
            expires_at = _stored_expires_at(run_data)
            if now >= expires_at:
                raise UsageRunExpired("Usage run has expired")

            claims = _stored_operations(run_data, "operation_claims")
            existing = claims.get(operation)
            if existing is None and _admission_lapsed(run_data, now):
                # Admitting again needs the account; authorize_operation does.
                raise UsageRunExpired("Usage run admission has lapsed")
            if existing is not None:
                if not isinstance(existing, dict):
                    raise UsageDataError("Invalid operation claim in Firestore")
                stored_fingerprint = _validate_fingerprint(
                    existing.get("request_fingerprint"),
                    error_type=UsageDataError,
                )
                if not hmac.compare_digest(stored_fingerprint, request_fingerprint):
                    raise UsageRunConflict(
                        "Operation is already bound to a different request"
                    )
                claimed_at = _stored_datetime(existing.get("claimed_at"), "claim time")
                return UsageOperationClaim(
                    uid=uid,
                    idempotency_hash=key_hash,
                    operation=operation,
                    request_fingerprint=stored_fingerprint,
                    claimed_at=claimed_at,
                    expires_at=expires_at,
                    idempotent=True,
                )

            updated_claims = dict(claims)
            updated_claims[operation] = {
                "request_fingerprint": request_fingerprint,
                "claimed_at": now,
            }
            tx.update(
                run_ref,
                {
                    "operation_claims": updated_claims,
                    "updated_at": now,
                },
            )
            return UsageOperationClaim(
                uid=uid,
                idempotency_hash=key_hash,
                operation=operation,
                request_fingerprint=request_fingerprint,
                claimed_at=now,
                expires_at=expires_at,
                idempotent=False,
            )

        return self._transaction(uid, claim)

    def consume(
        self, uid: str, idempotency_key: str, *, admission: TokenAdmission | None = None,
        now: datetime | None = None,
    ) -> UsageRunResult:
        """Turn a reserved run into a consumed one, right before its paid work.

        With ``admission``, a run whose admission lapsed with its hold
        (``_admission_lapsed``) is admitted against the account again, as in
        ``authorize_operation`` (``UsageLimitExceeded`` leaves it reserved):
        the Consensus API consumes when a queued run's worker starts, which
        can be long after its hold. ``/prepare`` consumes right after its
        reserve; its operations pass ``authorize_operation`` anyway.
        """
        return self._finish(uid, idempotency_key, RunStatus.CONSUMED, admission=admission, now=now)

    def release(self, uid: str, idempotency_key: str) -> UsageRunResult:
        return self._finish(uid, idempotency_key, RunStatus.RELEASED)

    def get_run(
        self,
        uid: str,
        idempotency_key: str,
        *,
        now: datetime | None = None,
    ) -> UsageRunResult:
        """Read a logical run without changing its lifecycle or the account."""
        uid = _validate_uid(uid)
        key_hash = _idempotency_hash(idempotency_key)
        now = _as_utc(now)
        snap = self._run_ref(uid, key_hash).get()
        if not snap.exists:
            raise UsageRunNotFound("Usage reservation does not exist")
        run_data = snap.to_dict() or {}
        if now >= _stored_expires_at(run_data):
            raise UsageRunExpired("Usage run has expired")
        return UsageRunResult(
            uid=uid, idempotency_hash=key_hash, kind=_stored_kind(run_data),
            status=_stored_status(run_data), utc_date=_stored_utc_date(run_data),
            token_budget=None, idempotent=True,
        )

    def _finish(
        self, uid: str, idempotency_key: str, target: RunStatus, *,
        admission: TokenAdmission | None = None, now: datetime | None = None,
    ) -> UsageRunResult:
        uid = _validate_uid(uid)
        key_hash = _idempotency_hash(idempotency_key)
        run_ref = self._run_ref(uid, key_hash)
        now = _as_utc(now)

        def operation(tx):
            persistence_guard.ensure_account_write_allowed(
                uid=uid, db=self._db, transaction=tx
            )
            run_snap = run_ref.get(transaction=tx)
            if not run_snap.exists:
                raise UsageRunNotFound("Usage reservation does not exist")
            run_data = run_snap.to_dict() or {}
            kind = _stored_kind(run_data)
            status = _stored_status(run_data)
            utc_date = _stored_utc_date(run_data)
            # /prepare consumes the receipt before the first comparison
            # starts. Closing it only fences new claims. A started model
            # keeps the hold until it has booked, even after a Stop.
            closing = (target is RunStatus.RELEASED and status is RunStatus.CONSUMED
                       and type(run_data.get("planned_operations")) is int
                       and run_data.get("admission_mode") in ("compare", "deep_think"))
            if status is target or (closing and run_data.get("compare_closed_at")):
                return UsageRunResult(uid=uid, idempotency_hash=key_hash, kind=kind, status=status,
                                      utc_date=utc_date, token_budget=None, idempotent=True)
            if status is not RunStatus.RESERVED and not closing:
                raise UsageTransitionError(
                    f"Cannot transition usage run from {status.value} to {target.value}"
                )

            if closing:
                claims = _stored_operations(run_data, "operation_claims")
                booked = _stored_operations(run_data, "booked_operations")
                updates = {"compare_closed_at": now, "updated_at": now}
                release_hold = claims.keys() <= booked.keys()
            else:
                updates = {"status": target.value, "updated_at": now, f"{target.value}_at": now}
                release_hold = target is RunStatus.RELEASED
            account = None
            period = run_data.get("quota_day")
            if release_hold and isinstance(period, str) and period:
                ledger_ref = agent_quota.quota_ref(self._db, uid, period)
                ledger = ledger_ref.get(transaction=tx).to_dict() or {}
                account = (ledger_ref, ledger, agent_quota.release_run(ledger, key_hash, now=now.timestamp()))
            if target is RunStatus.CONSUMED and admission is not None and _admission_lapsed(run_data, now):
                ledger_ref, ledger, admitted, readmitted = self._readmit(tx, uid, key_hash, kind, admission, now)
                account = (ledger_ref, ledger, admitted)
                updates.update(readmitted)
            # All reads and validations precede every write, as Firestore requires.
            if account is not None:
                agent_quota.write_ledger(tx, self._db, *account, now=now)
            tx.update(run_ref, updates)
            return UsageRunResult(uid=uid, idempotency_hash=key_hash, kind=kind, status=status if closing else target,
                                  utc_date=utc_date, token_budget=None, idempotent=False)

        return self._transaction(uid, operation)

    def _transaction(self, uid: str, operation: Callable[[object], T]) -> T:
        # Agent and pipeline write the same account document; serialize the
        # short bookkeeping transactions of one account inside this process.
        with agent_quota.account_lock(uid):
            if self._transaction_runner is not None:
                return self._transaction_runner(operation)
            # Parallel provider claims share one run document. Keep the retry
            # budget for that contention, including legacy reserve/consume callers;
            # transaction retries must never authorize an operation twice.
            transaction = self._db.transaction(max_attempts=12)

            @firestore.transactional
            def run(tx):
                return operation(tx)

            return run(transaction)

    def _user_ref(self, uid: str):
        return self._db.collection("users").document(uid)

    def _run_ref(self, uid: str, key_hash: str):
        return self._user_ref(uid).collection(USAGE_RUNS_COLLECTION).document(key_hash)


def _validate_uid(uid: str) -> str:
    value = str(uid or "").strip()
    if not value:
        raise ValueError("uid must not be empty")
    return value


def _idempotency_hash(key: str) -> str:
    if not isinstance(key, str) or not key.strip():
        raise ValueError("idempotency_key must not be empty")
    encoded = key.encode("utf-8")
    if len(encoded) > MAX_IDEMPOTENCY_KEY_BYTES:
        raise ValueError(
            f"idempotency_key must not exceed {MAX_IDEMPOTENCY_KEY_BYTES} bytes"
        )
    return hashlib.sha256(encoded).hexdigest()


def canonical_request_fingerprint(value) -> str:
    """Return a stable SHA-256 fingerprint for a JSON-compatible request."""
    try:
        encoded = json.dumps(
            value,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ValueError("Request fingerprint input must be canonical JSON") from exc
    return hashlib.sha256(encoded).hexdigest()


def _validate_fingerprint(value, *, error_type=ValueError) -> str:
    if not isinstance(value, str) or len(value) != FINGERPRINT_HEX_LENGTH:
        raise error_type("Invalid request fingerprint")
    try:
        int(value, 16)
    except ValueError:
        raise error_type("Invalid request fingerprint") from None
    return value.lower()


def _validate_operation(value: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("operation must not be empty")
    normalized = value.strip().lower()
    if len(normalized.encode("utf-8")) > MAX_OPERATION_NAME_BYTES:
        raise ValueError("operation is too long")
    if not all(char.isalnum() or char in {":", "_", "-"} for char in normalized):
        raise ValueError("operation contains invalid characters")
    return normalized


def _coerce_kind(kind: RunKind) -> RunKind:
    try:
        return RunKind(kind)
    except (TypeError, ValueError):
        raise ValueError("Unsupported usage run kind") from None


def _as_utc(value: datetime | None) -> datetime:
    if value is None:
        return datetime.now(timezone.utc)
    if value.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    return value.astimezone(timezone.utc)


def _stored_kind(data: dict) -> RunKind:
    try:
        return RunKind(data.get("kind"))
    except (TypeError, ValueError):
        raise UsageDataError("Invalid usage run kind in Firestore") from None


def _stored_status(data: dict) -> RunStatus:
    try:
        return RunStatus(data.get("status"))
    except (TypeError, ValueError):
        raise UsageDataError("Invalid usage run status in Firestore") from None


def _stored_utc_date(data: dict) -> str:
    value = data.get("utc_date")
    if not isinstance(value, str):
        raise UsageDataError("Invalid usage run UTC date in Firestore")
    try:
        parsed = datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        raise UsageDataError("Invalid usage run UTC date in Firestore") from None
    if parsed.isoformat() != value:
        raise UsageDataError("Invalid usage run UTC date in Firestore")
    return value


def _stored_request_fingerprint(data: dict) -> str:
    return _validate_fingerprint(
        data.get("request_fingerprint"), error_type=UsageDataError
    )


def _stored_datetime(value, label: str) -> datetime:
    if not isinstance(value, datetime):
        raise UsageDataError(f"Invalid usage run {label} in Firestore")
    if value.tzinfo is None:
        raise UsageDataError(f"Invalid usage run {label} in Firestore")
    return value.astimezone(timezone.utc)


def _stored_expires_at(data: dict) -> datetime:
    return _stored_datetime(data.get("expires_at"), "expiry")


def _admission_lapsed(data: dict, now: datetime) -> bool:
    """Whether a run's admission ran out with its hold
    (``agent_quota.PIPELINE_HOLD_SECONDS``). Runs stored before
    ``admitted_at`` count from their creation; without either, it lapsed."""
    admitted = data.get("admitted_at", data.get("created_at"))
    if not isinstance(admitted, datetime) or admitted.tzinfo is None:
        return True
    return now >= admitted + timedelta(seconds=agent_quota.PIPELINE_HOLD_SECONDS)
