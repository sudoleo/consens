"""Owner-bound delegation journal. Public messages are separate from turn traces.

The root receipt fences a producer, all paid steps and ordered event writes.
There is deliberately no resume path for paid steps after process loss.
"""
from datetime import datetime, timedelta, timezone
import logging
import re
import threading
import time
from uuid import uuid4

from firebase_admin import firestore

from app.core.observability import record_metric, safe_exception
from app.services import persistence_guard
from app.services import agent_quota, agent_budget_config
from app.services.agent_run_memory import agent_run_memory
from app.services.agent_costs import USAGE_FIELDS, aggregate_usage, remaining_reservation
from app.services.agent_runtime import AgentCapacityExceeded
from app.services.agent_provider_limits import AgentRunInterrupted
from app.services.chat_store import ChatNotFound, TurnStatusConflict, read_together
from app.services.llm.provider_runtime import AnalysisBudgetExceeded, ProviderCancelled
from app.services.llm.streaming import whole_text


PRODUCER_LEASE_SECONDS = 120
# The run's watcher looks every 10 s (agent_delegation.WATCH_SECONDS); a
# renewal writes the root, the chat's lock and the account's running
# responses. With 60 s left it renews about every 60 s and has six tries
# before the lease ends (a database blip of up to a minute is tolerated).
PRODUCER_RENEW_BEFORE_SECONDS = 60
# Size contract of the per-turn root receipt. Running steps always stay
# in the root maps; only settled steps beyond this window are folded into
# `compacted_usage`/`compacted_steps`. Each step keeps its own immutable
# llm_calls receipt, so compaction loses neither usage nor history.
ROOT_SETTLED_STEP_WINDOW = 32
ROOT_MAX_RUNNING_STEPS = 64
ROOT_MAX_BYTES = 256_000
TECHNICAL_STEP_LIMIT = ("This response reached a technical limit for one agent turn. "
                        "The available results have been saved; send a follow-up message to continue.")
# Messages the user sends into a running response (add_user_note), on its root
# receipt, which the run's watcher reads every few seconds anyway.
USER_NOTES_MAX = 10
# With the ids of those taken back: the root stays small however often
# someone sends and takes back.
USER_NOTES_KEPT = 5 * USER_NOTES_MAX


def notes_full(notes):
    """Whether the run takes no more messages; one taken back does not count."""
    return (len(notes) >= USER_NOTES_KEPT
            or sum(not (isinstance(note, dict) and note.get("withdrawn")) for note in notes) >= USER_NOTES_MAX)


# What a session keeps for itself: its assignment (the browser loads it on
# demand) and the ids of its last journal updates, by which a retried
# ambiguous commit finds that it was saved (publish_agents).
SESSION_PRIVATE = frozenset({"assignment", "event_ids"})
SESSION_EVENT_IDS = 8


# An open page may have seen live lines no document knows (show_line). What the
# reaper of a dead process writes has to come after them for it to count.
REAPED_SEQ_FROM = 1_000_000


def review_tail(turn):
    """A turn whose answer is fixed and whose reviewers still work: its run
    handed the chat over (agent_runs.hand_over). Its reviewers' steps go on
    without the chat's lock and without a place among the account's running
    responses; the chat may already run its next message."""
    return turn.get("status") == "pending" and turn.get("agent_answer_fixed_at") is not None

USER_NOTE_CHARS = 4000
# The composer's Stop (POST .../requests/{id}/stop), the agents sidebar's
# Stop run (POST .../turns/{id}/stop) and Stop on a pause card (.../hold).
STOP_SOURCES = frozenset({"stop_button", "agents_sidebar", "pause_card"})
HOLD_NOT_DENIABLE = "This pause cannot be declined. Let it continue, write to the agent or stop it."
HOLD_CHOOSE = "Choose one of the answers, write to the agent or stop it."
HOLD_NO_CHOICES = "This pause has no answers to choose from. Let it continue, write to the agent or stop it."
# Updates of a store's time under the account lock (lock_time).
_LOCK_TIMES = threading.Lock()


class NewerTurn(TurnStatusConflict):
    """The chat runs a newer message: a correction of this turn's answer
    would contradict what that message already read (agent_review_feedback)."""


class NotesFull(TurnStatusConflict):
    """A message into the run would exceed USER_NOTES_MAX (decide_hold)."""


class HoldActionRefused(ValueError):
    """The decision doesn't match the card or what the client saw."""


def deniable(hold):
    """Whether "deny" answers ``hold``: the agent's own question to allow a
    step or to give a key (agent_ask.py), or a domain it asked for
    (request_domain, a tool no longer offered). A reviewer's halt or a gate
    goes on, gets a message or stops."""
    hold = hold or {}
    return bool(hold.get("domain")) or hold.get("ask") in {"confirm", "secret"}


def check_answer(hold, action, choice=None, mcp_hash=None):
    """HoldActionRefused when ``action`` is no answer to ``hold``: "deny"
    where it does not decline (deniable), "choose" without one of a choice
    card's answers, and on a choice card (agent_ask.py) anything but a pick,
    a message or Stop."""
    from app.services.agent_ask import chosen
    # Older tabs know "confirm" but never showed the actual arguments.
    if action == "continue" and "mcp" in (hold or {}):
        if not mcp_hash or mcp_hash != (hold["mcp"] or {}).get("hash"):
            raise HoldActionRefused("Reload the page to review and allow this tool call.")
    if action == "deny" and not deniable(hold):
        raise HoldActionRefused(HOLD_CHOOSE if (hold or {}).get("ask") == "choice" else HOLD_NOT_DENIABLE)
    if action == "choose" and chosen(hold, choice) is None:
        raise HoldActionRefused(HOLD_CHOOSE if (hold or {}).get("ask") == "choice" else HOLD_NO_CHOICES)
    if action == "continue" and (hold or {}).get("ask") == "choice":
        raise HoldActionRefused(HOLD_CHOOSE)


def root_usage(root):
    """Turn usage including compacted steps and the run's paid calls that are
    no model steps (AgentRunStore.book_service), for every reader of root maps."""
    usages = list((root.get("step_usage") or {}).values())
    if root.get("compacted_steps"):
        usages.insert(0, root.get("compacted_usage"))
    if root.get("service_usage"):
        usages.append(root["service_usage"])
    return aggregate_usage(usages)


def _step_index(step):
    return int(step.rsplit(":", 1)[1])


def compact_root(patch, data):
    """Fold the oldest settled steps out of the root maps, keeping the window."""
    states = dict(patch.get("step_states", data.get("step_states") or {}))
    settled = sorted((step for step, state in states.items() if state != "running"),
                     key=lambda step: (_step_index(step), step), reverse=True)
    evicted = settled[ROOT_SETTLED_STEP_WINDOW:]
    if not evicted:
        return patch
    usage = dict(patch.get("step_usage", data.get("step_usage") or {}))
    reservations = dict(patch.get("reservations", data.get("reservations") or {}))
    folded = [usage.pop(step, None) for step in evicted]
    for step in evicted:
        states.pop(step, None)
        reservations.pop(step, None)
    previous = data.get("compacted_usage") if data.get("compacted_steps") else None
    compacted = aggregate_usage([previous, *folded] if previous is not None else folded)
    if compacted is None:
        # Every folded step was unmetered: keep a count-only aggregate, or the
        # next fold would drop these calls and report a complete usage.
        compacted = {**{field: None for field in USAGE_FIELDS}, "web_search_requests": None,
                     "complete": False, "cost_complete": False, "measured_calls": 0,
                     "unmetered_calls": len(folded), "cost_source": "catalog", "source": "provider",
                     "billing_mode": "simulation", "currency": "USD"}
    return {**patch, "step_states": states, "step_usage": usage, "reservations": reservations,
            "compacted_usage": compacted, "compacted_steps": data.get("compacted_steps", 0) + len(evicted)}


def _serialized_size(value):
    import json
    return len(json.dumps(value, default=str, ensure_ascii=False).encode("utf-8"))
# A work log chunk stays well within Firestore's 1 MiB per document: an
# entry keeps at most agent_work_log.INLINE_CHARS of content inline.
WORK_LOG_CHUNK_BYTES = 600_000
# Chunks a reader fetches at a time until it holds the page it was asked for.
WORK_LOG_PAGE_CHUNKS = 10


def work_log_chunks(entries):
    """``entries`` (in order) as chunk documents: ``seq`` and ``last_seq``
    of the entries they hold, ``entries`` themselves, each at most
    WORK_LOG_CHUNK_BYTES. The same entries make the same documents, so a
    retried save writes them again, never twice."""
    import json
    chunks, current, size = [], [], 0
    for entry in entries:
        bytes_ = len(json.dumps(entry, default=str, ensure_ascii=False).encode("utf-8"))
        if current and size + bytes_ > WORK_LOG_CHUNK_BYTES:
            chunks.append(current)
            current, size = [], 0
        current.append(entry)
        size += bytes_
    if current:
        chunks.append(current)
    return [{"seq": chunk[0]["seq"], "last_seq": chunk[-1]["seq"], "entries": chunk} for chunk in chunks]


def work_log_entries(document):
    """The entries a work log document holds: a chunk's, or itself (an
    older log with one entry per document)."""
    document = document or {}
    return list(document["entries"]) if isinstance(document.get("entries"), list) else [document]


class AgentSessionStore:
    @staticmethod
    def _read_all(tx, refs):
        """``refs`` read in one round trip of transaction ``tx``
        (chat_store.read_together): a claim reads up to eight documents while
        every other call of the account waits for the account lock
        (agent_journal)."""
        return read_together(refs, tx)

    def _agent_transaction(self, uid, operation, done=None):
        # Shared with the pipeline's usage transactions: both write the same
        # token-account document. How long this store's transactions waited
        # for it and held it (lock_time). ``done`` hears the result while
        # nobody else of this process writes yet (agent_run_memory).
        asked = time.monotonic()
        with agent_quota.account_lock(uid):
            got = time.monotonic()
            try:
                result = self._transaction(operation)
                if done is not None:
                    done(result)
                return result
            finally:
                self._lock_used(got - asked, time.monotonic() - got)

    def _lock_used(self, waited, held):
        with _LOCK_TIMES:
            meter = self.__dict__.setdefault("_lock_meter", {"calls": 0, "waited": 0.0, "held": 0.0,
                                                             "longest_wait": 0.0})
            meter["calls"] += 1
            meter["waited"] += waited
            meter["held"] += held
            meter["longest_wait"] = max(meter["longest_wait"], waited)

    def lock_time(self):
        """{calls, waited, held, longest_wait} (seconds) of this store's
        transactions under agent_quota.account_lock so far. The route makes
        one store per turn, so it is the turn's (up to six reviewers and the
        agent queue their claims and settlements there, each a Firestore
        round trip; this measures what that costs)."""
        with _LOCK_TIMES:
            return dict(self.__dict__.get("_lock_meter") or {"calls": 0, "waited": 0.0, "held": 0.0,
                                                               "longest_wait": 0.0})

    def report_lock_time(self):
        """The turn's time under the account lock as a metric and one log
        line with numbers only (DelegationLoop.run at its end)."""
        meter = self.lock_time()
        if not meter["calls"]:
            return
        record_metric("agent_account_lock", "waited", duration_ms=meter["waited"] * 1000, processed=meter["calls"])
        record_metric("agent_account_lock", "held", duration_ms=meter["held"] * 1000, processed=meter["calls"])
        logging.info("Agent account lock calls=%d waited_ms=%d held_ms=%d longest_wait_ms=%d", meter["calls"],
                     meter["waited"] * 1000, meter["held"] * 1000, meter["longest_wait"] * 1000)

    def agent_ref(self, uid, chat_id, turn_id, agent_id):
        import re
        if not re.fullmatch(r"[a-f0-9]{32}", agent_id):
            raise ValueError("Invalid agent identity")
        return self._turn_ref(uid, chat_id, turn_id).collection("agents").document(agent_id)

    def _claim_delegated(self, uid, chat_id, turn_id, model, *, step, run_token, policy, reservation, overdraft=False):
        root_ref = self.receipt_ref(uid, chat_id, turn_id)
        receipt_ref = self.receipt_ref(uid, chat_id, turn_id, step)
        chat_ref, turn_ref = self._chat_ref(uid, chat_id), self._turn_ref(uid, chat_id, turn_id)
        active_ref = self.active_ref(uid)
        agent_id = step.split(":")[1] if step.startswith("agent:") else "orchestrator"
        index = int(step.split(":")[-1])
        budget_config = agent_budget_config.get_config(self.db)
        limit = agent_budget_config.limit_for(budget_config, agent_quota.account_tier(uid))

        day = agent_quota.period_key(budget_config)
        daily_ref = agent_quota.quota_ref(self.db, uid, day)
        memory = agent_run_memory.of(uid, chat_id, turn_id, run_token)
        # A helper's session as this process saved it last; its writes and
        # this claim take turns at the account lock.
        session = memory.session(agent_id) if memory is not None and agent_id != "orchestrator" else None
        agent_refs = ([self.agent_ref(uid, chat_id, turn_id, agent_id)]
                      if agent_id != "orchestrator" and session is None else [])
        # Whether the step was claimed before: its receipt is written with
        # its state on the root, which keeps the latest steps. Only once
        # older ones left the root (compact_root) is the receipt asked.
        first = step == "completion:0"
        compacted = memory is None or bool((memory.root() or {}).get("compacted_steps"))
        extra_refs = [active_ref] if first else [receipt_ref] if compacted else []
        written = {}
        # The account holds the call's worst-case cost in micro-euros,
        # whatever kind of call it is (agent_quota.measured_charge).
        quota_amount = agent_budget_config.micro_eur(reservation[1])

        def operation(tx):
            written.clear()
            tombstone, root, chat, turn, daily_snapshot, *more = self._read_all(tx, (
                persistence_guard.deletion_ref(self.db, uid), root_ref, chat_ref, turn_ref,
                daily_ref, *extra_refs, *agent_refs))
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx, snapshot=tombstone)
            agent = (session if session is not None else more[-1].to_dict()) if agent_id != "orchestrator" else None
            receipt = root if first else more[0] if compacted else None
            if receipt is None and (root.to_dict() or {}).get("compacted_steps"):
                receipt = receipt_ref.get(transaction=tx)
            if (receipt is not None and receipt.exists) or step in ((root.to_dict() or {}).get("step_states") or {}):
                return False
            now = datetime.now(timezone.utc)
            data, chat_data, turn_data = root.to_dict() or {}, chat.to_dict() or {}, turn.to_dict() or {}
            if not chat.exists or not turn.exists or chat_data.get("status") != "active":
                raise ChatNotFound("Chat not found")
            # Revocation can commit between turn creation and permission to bill the first call.
            run = (turn_data.get("agent_settings") or {}).get("watch_run")
            if first and isinstance(run, dict) and run.get("event"):
                from app.services import agent_watches, watch_events
                ref = self.db.collection(agent_watches.COLLECTION).document(run["watch_id"])
                watch = agent_watches.watch_data(ref.get(transaction=tx))
                if (watch.get("uid") != uid or watch.get("chat_id") != chat_id
                        or not watch_events.authorized(watch, run, turn_data.get("question"))):
                    raise TurnStatusConflict("This webhook no longer holds its claim")
            # After the hand-over only the reviewers' sessions still claim.
            tail = review_tail(turn_data) and agent_id != "orchestrator"
            if (turn_data.get("status") != "pending" or chat_data.get("execution_mode") != "agent"
                    or turn_data.get("execution_mode") != "agent"
                    or (chat_data.get("agent_turn_id") != turn_id and not tail)):
                raise TurnStatusConflict("Agent turn is no longer runnable")
            # The account's running responses count when one begins. From
            # then on the root's own lease fences the run; both are written
            # together (check_delegation, hand_over, finish_run).
            stored_leases = (more[0].to_dict() or {}).get("leases") or {} if first else {}
            leases = {key: value for key, value in stored_leases.items()
                      if isinstance(value, datetime) and value > now}
            if not root.exists:
                if chat_data.get("agent_lock_until", now) <= now:
                    raise AgentRunInterrupted("The response could not start before its chat reservation expired. Send a new message to try again.")
                if step != "completion:0" or not run_token or not policy or not policy.get("delegation"):
                    raise TurnStatusConflict("Delegation root is missing")
                if len(leases) >= 2:
                    raise AgentCapacityExceeded("Two agent responses are already running.")
                data = {"run_token": run_token, "run_status": "running", "policy": policy,
                        "lease_until": now + timedelta(seconds=PRODUCER_LEASE_SECONDS if policy.get("account_budget_only") else policy["seconds"] + 30),
                        "step_states": {}, "step_usage": {}, "reservations": {}, "event_seq": 0,
                        "reserved_tokens": 0, "reserved_cost": 0}
                leases[root_ref.id] = data["lease_until"]
            elif (data.get("run_token") != run_token or data.get("run_status") != "running"
                    or data.get("lease_until", now) <= now or data.get("cancel_requested")):
                if data.get("run_token") == run_token and data.get("cancel_requested"):
                    raise ProviderCancelled("Agent run stopped")
                raise TurnStatusConflict("Delegation producer is no longer authorized")
            limits = data["policy"]
            states = dict(data["step_states"])
            prefix = "completion" if agent_id == "orchestrator" else f"agent:{agent_id}"
            previous_step = f"{prefix}:{index - 1}"
            previous_state = states.get(previous_step)
            if index and previous_state is None and data.get("compacted_steps"):
                # Compacted out of the root: its own receipt is authoritative.
                previous_receipt = self.receipt_ref(uid, chat_id, turn_id, previous_step).get(transaction=tx)
                previous_state = (previous_receipt.to_dict() or {}).get("status")
            if index and previous_state != "succeeded":
                raise TurnStatusConflict("Previous model step has not succeeded")
            if sum(state == "running" for state in states.values()) >= ROOT_MAX_RUNNING_STEPS:
                raise AnalysisBudgetExceeded(TECHNICAL_STEP_LIMIT)
            if agent_id != "orchestrator" and (not agent or agent.get("status") in {"stopped", "failed"}):
                raise TurnStatusConflict("Worker session is not runnable")
            tokens, cost = reservation
            daily = ledger = daily_snapshot.to_dict() or {}
            kind = agent.get("kind") if agent else None
            daily = agent_quota.reserve(daily, quota_amount, limit=limit,
                                        overdraft=overdraft if limits.get("account_budget_only") else False)
            if not limits.get("account_budget_only") and (len(states) + data.get("compacted_steps", 0) >= limits["max_calls"] or data["reserved_tokens"] + tokens > limits["max_tokens"]
                    or data["reserved_cost"] + cost > limits["max_cost_nano_usd"]):
                raise AnalysisBudgetExceeded("The shared agent budget was reached.")
            states[step] = "running"
            reservations = {**data["reservations"], step: list(reservation)}
            # No ``quota_day`` here: the root is completion:0's own receipt,
            # and its day is the one that step reserved from (the record
            # below, once). If each claim wrote its own day, a claim past
            # midnight or a reset would settle completion:0 there.
            patch = {**data, "step_states": states, "reservations": reservations,
                     "reserved_tokens": data["reserved_tokens"] + tokens, "reserved_cost": data["reserved_cost"] + cost}
            if agent_id == "orchestrator":
                patch["last_step"] = step
            patch = compact_root(patch, data)
            if _serialized_size(patch) > ROOT_MAX_BYTES:
                raise AnalysisBudgetExceeded(TECHNICAL_STEP_LIMIT)
            record = {"schema_version": 3, "purpose": "agent", "step": step, "agent_id": agent_id,
                      "quota_day": day, "quota_reserved": quota_amount,
                      "chat_id": chat_id, "turn_id": turn_id, "status": "running",
                      "model": model.snapshot(), "created_at": firestore.SERVER_TIMESTAMP}
            if kind:
                # The session's kind outlives the chat (scripts/audit_report.py).
                record["session_kind"] = kind
            if root.exists:
                tx.update(root_ref, patch)
                tx.set(receipt_ref, record)
            else:
                tx.set(root_ref, {**record, **patch})
                tx.update(chat_ref, {"agent_lock_until": data["lease_until"]})
            # The account's running responses change only with a new run or
            # an expired lease: a later step of the same run writes nothing
            # here.
            if leases != stored_leases:
                tx.set(active_ref, {"leases": leases})
            # The call is counted in the day's ledger it reserves from, not
            # on the user document (agent_quota.count_claim).
            daily = agent_quota.write_ledger(tx, self.db, daily_ref, ledger, agent_quota.count_claim(daily))
            written.update(root={**data, **patch}, ledger=daily)
            return True

        def done(claimed):
            if claimed and memory is not None:
                memory.saw(written["root"], checked=True)
                memory.claimed(step, {"quota_day": day, "quota_reserved": quota_amount})
                agent_run_memory.booked(uid, daily_ref.path, written["ledger"])
        return self._agent_transaction(uid, operation, done)

    def save_review(self, uid, chat_id, turn_id, run_token, review, text, *, chat_fields=None, latest=False):
        """Checkpoint exact text and review state before expensive work.
        ``chat_fields``: fields of the chat, written only while this turn is
        the chat's newest (agent_review_feedback: agent_open_findings).
        ``latest``: the save of a corrected answer, only while no newer
        message of the chat started, else NewerTurn: a corrected answer must
        not change under a message that read it. It marks turn and chat with
        one revision (turn ``agent_answer_revision``, chat
        ``agent_answer_corrected`` = "<turn>:<revision>"): a message whose
        turn is created after it finds its history read ahead of it out of
        date (AgentRunStore.history_current) and reads it again."""
        root_ref = self.receipt_ref(uid, chat_id, turn_id)
        turn_ref, chat_ref = self._turn_ref(uid, chat_id, turn_id), self._chat_ref(uid, chat_id)
        def operation(tx):
            tombstone, *snapshots = self._read_all(tx, (persistence_guard.deletion_ref(self.db, uid), root_ref, turn_ref, chat_ref))
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx, snapshot=tombstone)
            root, turn, chat = (snapshot.to_dict() or {} for snapshot in snapshots)
            if (root.get("run_token") != run_token or root.get("run_status") != "running"
                    or chat.get("status") != "active" or turn.get("status") != "pending"):
                raise TurnStatusConflict("Agent review is closed")
            if latest and chat.get("agent_turn_id") != turn_id:
                raise NewerTurn("A newer message of the chat started")
            patch = whole_text({"agent_review": review, "assistant_response": text})
            chat_patch = whole_text(dict(chat_fields)) if chat_fields and chat.get("agent_turn_id") == turn_id else {}
            if latest:
                revision = uuid4().hex
                patch["agent_answer_revision"] = revision
                chat_patch["agent_answer_corrected"] = f"{turn_id}:{revision}"
            tx.update(turn_ref, patch)
            if chat_patch:
                tx.update(chat_ref, chat_patch)
        self._agent_transaction(uid, operation)

    def begin_correction(self, uid, chat_id, turn_id, *, run_token):
        """Whether the correction pass of the turn's answer may start: no
        newer message of the chat has started (its result could not be kept,
        save_review ``latest``) and the run still holds the turn. Reads only."""
        root_ref = self.receipt_ref(uid, chat_id, turn_id)
        turn_ref, chat_ref = self._turn_ref(uid, chat_id, turn_id), self._chat_ref(uid, chat_id)
        def operation(tx):
            tombstone, *snapshots = self._read_all(tx, (persistence_guard.deletion_ref(self.db, uid), root_ref, turn_ref, chat_ref))
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx, snapshot=tombstone)
            root, turn, chat = (snapshot.to_dict() or {} for snapshot in snapshots)
            if (root.get("run_token") != run_token or root.get("run_status") != "running"
                    or chat.get("status") != "active" or turn.get("status") != "pending"
                    or chat.get("agent_turn_id") != turn_id):
                return False
            return True
        return self._agent_transaction(uid, operation)

    def save_work_log(self, uid, chat_id, turn_id, entries, *, expires_at, incomplete=False):
        """Append work log entries of the run (agent_work_log.WorkLog).

        Its own transaction, never behind the account lock: no model step
        waits for the log. It reads neither the root receipt nor anything
        else a claim, settlement or session update writes in a hurry: a
        server transaction locks what it reads, so a log write must never
        make those wait. The fence: the account is not being deleted, the
        chat is active and the turn still runs (``pending``; finish_run ends
        that, so nothing is written after the run). The turn carries the
        log's expiry for retention and, once an entry was lost,
        ``work_log_incomplete``."""
        turn_ref, chat_ref = self._turn_ref(uid, chat_id, turn_id), self._chat_ref(uid, chat_id)
        def operation(tx):
            tombstone, *snapshots = self._read_all(tx, (persistence_guard.deletion_ref(self.db, uid), turn_ref, chat_ref))
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx, snapshot=tombstone)
            turn, chat = (snapshot.to_dict() for snapshot in snapshots)
            if not turn or turn.get("status") != "pending" or (chat or {}).get("status") != "active":
                raise TurnStatusConflict("Agent work log is closed")
            for chunk in work_log_chunks(entries):
                tx.set(turn_ref.collection("work_log").document(f"{chunk['seq']:06d}"), chunk)
            patch = {}
            if turn.get("work_log_expires_at") is None:
                patch["work_log_expires_at"] = expires_at
            if entries and not turn.get("work_log_chunks"):
                # Readers take this turn's log by its chunks (read_work_log).
                patch["work_log_chunks"] = True
            if incomplete and not turn.get("work_log_incomplete"):
                patch["work_log_incomplete"] = True
            if patch:
                tx.update(turn_ref, patch)
        self._transaction(operation)

    def _work_log_turn(self, uid, chat_id, turn_id):
        """The turn's own stored fields (not its client view), owner-bound by
        path, of an active chat."""
        chat, turn = self._chat_ref(uid, chat_id).get(), self._turn_ref(uid, chat_id, turn_id).get()
        if not chat.exists or (chat.to_dict() or {}).get("status") != "active" or not turn.exists:
            raise ChatNotFound("Chat not found")
        return turn.to_dict() or {}

    def read_work_log(self, uid, chat_id, turn_id, *, after=0, limit=100):
        """The turn's work log entries after ``after``, in order. A turn
        written in chunks (``work_log_chunks``) is read
        by the chunks' last entry, which also finds the one that holds
        ``after + 1``, a few chunks at a time until ``limit`` entries are
        there; an older turn by its single entry documents."""
        turn = self._work_log_turn(uid, chat_id, turn_id)
        log = self._turn_ref(uid, chat_id, turn_id).collection("work_log")
        entries = []
        chunked = bool(turn.get("work_log_chunks"))
        if not chunked:
            query = log.order_by("seq").start_after({"seq": after}).limit(limit + 1)
            entries = [snapshot.to_dict() or {} for snapshot in query.stream()]
            # A reader that saw the turn just before its first chunked save
            # finds chunks here: it reads them as chunks. Read as one entry,
            # a chunk would make the next read after its seq skip the entries
            # in it.
            chunked = any(isinstance(entry.get("entries"), list) for entry in entries)
        if chunked:
            entries = []
            cursor = after
            while len(entries) <= limit:
                page = log.order_by("last_seq").start_after({"last_seq": cursor}).limit(WORK_LOG_PAGE_CHUNKS)
                documents = [snapshot.to_dict() or {} for snapshot in page.stream()]
                entries.extend(entry for document in documents for entry in work_log_entries(document)
                               if entry.get("seq", 0) > after)
                if len(documents) < WORK_LOG_PAGE_CHUNKS:
                    break
                cursor = documents[-1].get("last_seq")
        return {"entries": entries[:limit], "has_more": len(entries) > limit,
                "incomplete": bool(turn.get("work_log_incomplete")), "status": turn.get("status")}

    def work_log_tail(self, uid, chat_id, turn_id, *, before=None, chunks):
        """The entries of the log's last ``chunks`` chunks, or of those before
        the entry ``before``, in order (agent_resume)."""
        log = self._turn_ref(uid, chat_id, turn_id).collection("work_log")
        query = log.order_by("last_seq", direction=firestore.Query.DESCENDING)
        if before is not None:
            query = query.start_after({"last_seq": before})
        documents = [snapshot.to_dict() or {} for snapshot in query.limit(chunks).stream()]
        return [entry for document in reversed(documents) for entry in work_log_entries(document)], len(documents) == chunks

    def _recover_work(self, uid, chat_id, turn_id, value, notes):
        """What a run whose process died could not write at its end, from its
        work log: its record, its timeline, the user's messages into it and
        whether it worked in the workspace."""
        from app.services.agent_resume import Work
        try:
            entries, after, more = [], 0, True
            while more:
                page = self.read_work_log(uid, chat_id, turn_id, after=after, limit=500)
                entries.extend(page["entries"])
                more = page["has_more"] and bool(page["entries"])
                after = entries[-1]["seq"] if entries else 0
            work = Work(entries)
        except Exception as exc:
            logging.warning("Agent work log not recovered category=%s", safe_exception(exc))
            work = Work([])
        try:
            work.restore_notes(notes)
            value.work_record = work.record()
            value.user_notes = work.notes()
            work.activity(value)
            if any(re.match(r"vm_|browser$|github_|open_workspace$", call["name"]) for call in work.calls()):
                value.workspace_used = True
        except Exception as exc:
            logging.warning("Agent work not recovered category=%s", safe_exception(exc))

    def work_log_entry(self, uid, chat_id, turn_id, seq):
        """One entry with its whole content (agent_work_log.entry_content)."""
        from app.services.agent_work_log import entry_content
        turn = self._work_log_turn(uid, chat_id, turn_id)
        log = self._turn_ref(uid, chat_id, turn_id).collection("work_log")
        if turn.get("work_log_chunks"):
            documents = [snapshot.to_dict() for snapshot in
                         log.order_by("last_seq").start_after({"last_seq": seq - 1}).limit(1).stream()]
        else:
            snapshot = log.document(f"{seq:06d}").get()
            documents = [snapshot.to_dict()] if snapshot.exists else []
        entry = next((entry for document in documents for entry in work_log_entries(document)
                      if entry.get("seq") == seq), None)
        if entry is None:
            raise ChatNotFound("Work log entry not found")
        from app.services.agent_files import FileUnavailable
        try:
            return {**entry, "content": entry_content(entry)}
        except FileUnavailable:
            # The object store no longer holds it (expired, or not configured
            # here): the saved beginning is all there is.
            return {**entry, "content_unavailable": True}

    @staticmethod
    def _delegated_settlement(data, step, status, usage):
        if not (data.get("policy") or {}).get("delegation"):
            return {}
        reserved = data["reservations"][step]
        tokens, cost = remaining_reservation(reserved, usage)
        return compact_root({"step_states": {**data["step_states"], step: status},
                "step_usage": {**data["step_usage"], step: usage},
                "reserved_tokens": data["reserved_tokens"] + tokens - reserved[0],
                "reserved_cost": data["reserved_cost"] + cost - reserved[1]}, data)

    def publish_agent(self, uid, chat_id, turn_id, *, run_token, agent_id, patch=None, message=None, event_id=None,
                      seq_from=0):
        """Atomically mutate a session and append one deduplicated event/message."""
        [result] = self.publish_agents(uid, chat_id, turn_id, run_token=run_token,
                                       updates=[(agent_id, patch, message, event_id or uuid4().hex)], seq_from=seq_from)
        if isinstance(result, Exception):
            raise result
        return result

    def publish_agents(self, uid, chat_id, turn_id, *, run_token, updates, seq_from=0):
        """Several session updates of one run in one transaction (agent_journal).

        ``updates``: ``(agent_id, patch, message, event_id)`` in the order
        their events get their sequence numbers. Returns one entry per update:
        its event, or the exception that refused this update alone (a limit,
        a missing assignment, a stopped run for a status that does not end
        its session); the others are saved all the same, as if written one
        by one. An event id saved before (a retried ambiguous commit) returns
        its first commit. A deleted account, chat or closed run refuses the
        whole call. One transaction for all: six comparison answers starting
        together would otherwise queue six writes behind the account lock,
        each before its model call could be claimed.

        The session remembers the ids of its last updates (``event_ids``,
        SESSION_EVENT_IDS): a retried id returns the session as that first
        commit left it. No event document of its own, which nothing else
        would read: it would cost a write and a read more per update, a fifth
        of a message's writes. ``seq_from``: the least the sequence numbers of
        this call may follow on."""
        root_ref = self.receipt_ref(uid, chat_id, turn_id)
        chat_ref = self._chat_ref(uid, chat_id)
        agent_refs = [self.agent_ref(uid, chat_id, turn_id, agent_id) for agent_id, *_ in updates]
        # A session this process saved itself is not read back.
        memory = agent_run_memory.of(uid, chat_id, turn_id, run_token)
        known = {agent_id: memory.session(agent_id) for agent_id, *_ in updates} if memory is not None else {}
        unread = [ref for (agent_id, *_), ref in zip(updates, agent_refs) if known.get(agent_id) is None]
        written = {}

        def event(session, event_id):
            return self._session_event(session, event_id, uid, chat_id, turn_id)

        def operation(tx):
            written.clear()
            # Not the turn: it only ever goes with its chat (chat_store._purge_chat).
            tombstone, root, chat, *snapshots = self._read_all(tx, (
                persistence_guard.deletion_ref(self.db, uid), root_ref, chat_ref, *unread))
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx, snapshot=tombstone)
            stored = {snapshot.reference.path: snapshot.to_dict() for snapshot in snapshots if snapshot.exists}
            data = root.to_dict() or {}
            if not chat.exists or (chat.to_dict() or {}).get("status") != "active":
                raise ChatNotFound("Chat not found")
            if data.get("run_token") != run_token:
                raise TurnStatusConflict("Agent session is closed")
            # Past the live lines that were only shown (agent_run_memory.line).
            seq = max(data.get("event_seq", 0), memory.seq if memory is not None else 0, seq_from)
            agents, messages = data.get("agent_count", 0), data.get("message_count", 0)
            began = seq
            # Sessions as this call leaves them: one updated twice reads its own first update.
            sessions = {}
            results = []
            for (agent_id, patch, message, event_id), agent_ref in zip(updates, agent_refs):
                current = sessions.get(agent_id) or known.get(agent_id) or stored.get(agent_ref.path)
                if event_id in (current or {}).get("event_ids", ()):
                    sessions[agent_id] = current
                    results.append(event(current, event_id))
                    continue
                try:
                    if data.get("run_status") != "running":
                        raise TurnStatusConflict("Agent session is closed")
                    ending = (patch or {}).get("status") in {"stopped", "failed"}
                    if (data.get("cancel_requested") or data["lease_until"] <= datetime.now(timezone.utc)) and not ending:
                        raise ProviderCancelled("Agent run stopped")
                    if not data["policy"].get("account_budget_only") and not ending and seq + 1 > 1024:
                        raise AnalysisBudgetExceeded("Agent event limit reached")
                    session = {**(current or {}), **(patch or {}), "id": agent_id, "seq": seq + 1,
                               "updated_at": datetime.now(timezone.utc).isoformat()}
                    if current is None:
                        if not data["policy"].get("account_budget_only") and agents >= 64:
                            raise AnalysisBudgetExceeded("Agent limit reached")
                        if not session.get("assignment"):
                            raise TurnStatusConflict("Agent assignment is missing")
                    if message:
                        if not data["policy"].get("account_budget_only") and messages + 1 > data["policy"]["max_messages"]:
                            raise AnalysisBudgetExceeded("Agent message limit reached")
                        if len(message["text"]) > max(data["policy"]["message_chars"], data["policy"]["result_chars"]):
                            raise ValueError("Agent message is too long")
                except (TurnStatusConflict, ProviderCancelled, AnalysisBudgetExceeded, ValueError) as exc:
                    results.append(exc)
                    continue
                seq += 1
                agents += current is None
                if message:
                    messages += 1
                    tx.set(agent_ref.collection("messages").document(event_id),
                           {**message, "id": event_id, "seq": seq, "created_at": session["updated_at"]})
                    session["message_seq"] = seq
                session["event_ids"] = [*(current or {}).get("event_ids", ())[1 - SESSION_EVENT_IDS:], event_id]
                result = event(session, event_id)
                tx.set(agent_ref, session)
                sessions[agent_id] = session
                results.append(result)
            patch = {"event_seq": seq, "agent_count": agents, "message_count": messages} if seq != began else {}
            if patch:
                tx.update(root_ref, patch)
            written.update(root={**data, **patch}, sessions=sessions)
            return results

        def done(_results):
            if memory is not None:
                memory.saw(written["root"], checked=True)
                memory.saved(written["sessions"])
        try:
            return self._agent_transaction(uid, operation, done)
        except Exception:
            if memory is not None:
                memory.unsure()
            raise

    def show_line(self, uid, chat_id, turn_id, *, run_token, agent_id, patch):
        """A live line of a session (agent_journal) for the pages that look
        now, without a write: its event, None where this process has not
        saved the session itself. A restart ends the run and with it its
        lines, and a session's next status keeps the last one."""
        memory = agent_run_memory.of(uid, chat_id, turn_id, run_token)
        session = memory.line(agent_id, {**patch, "updated_at": datetime.now(timezone.utc).isoformat()}) if memory else None
        return self._session_event(session, uuid4().hex, uid, chat_id, turn_id) if session else None

    def _session_event(self, session, event_id, uid, chat_id, turn_id):
        public = {key: value for key, value in session.items() if key not in SESSION_PRIVATE}
        return {"type": "delegation", "version": 1, "id": event_id, "seq": session["seq"],
                "run_id": self.receipt_ref(uid, chat_id, turn_id).id, "chat_id": chat_id, "turn_id": turn_id, "agent": public}

    def check_delegation(self, uid, chat_id, turn_id, run_token, *, within=None):
        """The run may go on, else ProviderCancelled or AgentRunInterrupted;
        renews its lease in time. ``within``: a transaction of the run that
        found the chat and the root in order in the last so many seconds is
        that look, and nothing is read again."""
        ref = self.receipt_ref(uid, chat_id, turn_id)
        memory = agent_run_memory.of(uid, chat_id, turn_id, run_token)
        root = memory.root(within) if memory is not None and within else None
        active = root is not None or self.get_chat(uid, chat_id).get("status") == "active"
        if root is None:
            root = ref.get().to_dict() or {}
        if (not active or root.get("run_token") != run_token
                or root.get("run_status") != "running" or root.get("cancel_requested")):
            raise ProviderCancelled("Agent run stopped")
        # The root as read: the caller takes the user's notes from it.
        if not (root.get("policy") or {}).get("account_budget_only"):
            return root
        now = datetime.now(timezone.utc)
        if root["lease_until"] > now + timedelta(seconds=PRODUCER_RENEW_BEFORE_SECONDS):
            return root
        # Renew all three fences together, only while this producer still owns
        # a live lease. A crashed or superseded producer can never resume work.
        chat_ref, active_ref = self._chat_ref(uid, chat_id), self.active_ref(uid)
        turn_ref = self._turn_ref(uid, chat_id, turn_id)
        renewed = {}
        def operation(tx):
            renewed.clear()
            tombstone, *snapshots = self._read_all(tx, (persistence_guard.deletion_ref(self.db, uid), ref, chat_ref,
                                                        active_ref, turn_ref))
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx, snapshot=tombstone)
            data, current_chat, active, turn = (snapshot.to_dict() or {} for snapshot in snapshots)
            stamp = datetime.now(timezone.utc)
            leases = dict(active.get("leases") or {})
            if (data.get("cancel_requested") or current_chat.get("status") != "active"):
                raise ProviderCancelled("Agent run stopped")
            # Handed over: the run renews only itself, never the chat's lock
            # (it may belong to the next message) nor a place among the
            # account's running responses.
            tail = review_tail(turn)
            if (data.get("run_token") != run_token or data.get("run_status") != "running"
                    or (current_chat.get("agent_turn_id") != turn_id and not tail)
                    or data.get("lease_until", stamp) <= stamp or (leases.get(ref.id, stamp) <= stamp and not tail)):
                raise AgentRunInterrupted("The response lost its active connection to saved chat state. Reopen the saved conversation to see the available results.")
            until = stamp + timedelta(seconds=PRODUCER_LEASE_SECONDS)
            tx.update(ref, {"lease_until": until})
            renewed.update({**data, "lease_until": until})
            if tail:
                return
            leases[ref.id] = until
            tx.update(chat_ref, {"agent_lock_until": until})
            tx.set(active_ref, {"leases": leases})
        self._agent_transaction(uid, operation)
        if memory is not None:
            memory.saw(renewed, checked=True)
        # As just read: it may hold a message the look before did not.
        return renewed

    def set_hold(self, uid, chat_id, turn_id, hold, *, replaces=None):
        """The run's open hold (a reviewer paused it, agent_audit.AnswerAudit.halt,
        or the agent asked the user, agent_ask.py) or None once decided: the
        decision endpoint checks against it.
        ``replaces``: clear only while that hold is the stored one, so a
        late clear never removes a newer hold written in between."""
        ref = self.receipt_ref(uid, chat_id, turn_id)

        def operation(tx):
            data = ref.get(transaction=tx).to_dict() or {}
            if data.get("run_status") != "running":
                raise TurnStatusConflict("This response is no longer running.")
            if replaces is not None and (data.get("hold") or {}).get("id") != replaces:
                return
            tx.update(ref, {"hold": hold})
        return self._agent_transaction(uid, operation)

    def open_hold(self, uid, chat_id, turn_id):
        """The run's open hold (set_hold), or None once it is over or decided."""
        data = self.receipt_ref(uid, chat_id, turn_id).get().to_dict() or {}
        hold = data.get("hold") or None
        if (data.get("run_status") != "running" or data.get("cancel_requested") or not hold
                or (data.get("hold_decision") or {}).get("id") == hold.get("id")):
            return None
        return hold

    def decide_hold(self, uid, chat_id, turn_id, hold_id, action, text="", choice=None, revision=None, mcp_hash=None,
                    dictated=False):
        """The user's decision on an open hold: "continue", "stop" or "steer"
        (continue with ``text`` as their message into the run, like a note),
        "deny" where it declines, "choose" with the ``choice`` (an index) on a
        choice card (check_answer). ``revision``: the card's revision the
        user saw (joined_halt); a halt that joined it later stays open
        (DelegationLoop._one_hold). Without it, the decision covers the card.
        The run's watcher reads it from the root (DelegationLoop._receive_hold);
        returns the fields saved, for a run in this process (DelegationLoop.receive)."""
        from uuid import uuid4
        ref = self.receipt_ref(uid, chat_id, turn_id)

        def operation(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx)
            data = ref.get(transaction=tx).to_dict() or {}
            if data.get("run_status") != "running" or data.get("cancel_requested"):
                raise TurnStatusConflict("This response is no longer running.")
            if (data.get("hold") or {}).get("id") != hold_id or (data.get("hold_decision") or {}).get("id") == hold_id:
                raise TurnStatusConflict("This pause is already over.")
            check_answer(data.get("hold"), action, choice, mcp_hash)
            update = {"hold_decision": {"id": hold_id, "action": action,
                                        **({"mcp_hash": mcp_hash} if action == "continue" and mcp_hash else {}),
                                        **({"choice": choice} if action == "choose" else {}),
                                        **({"revision": revision} if revision is not None else {})}}
            if action == "steer":
                notes = list(data.get("user_notes") or [])
                if notes_full(notes):
                    # Nothing decided: the pause stays open for another answer.
                    raise NotesFull("This response already has the most messages it takes while it runs.")
                update["user_notes"] = [*notes, {"id": uuid4().hex[:12], "text": text[:USER_NOTE_CHARS],
                                                 **({"dictated": True} if dictated else {}),
                                                 "at": datetime.now(timezone.utc).isoformat()}]
            tx.update(ref, update)
            return update
        return self._agent_transaction(uid, operation)

    def add_user_note(self, uid, chat_id, turn_id, text, *, now=False, note_id=None, dictated=False):
        """A message of the user into the running response (DelegationLoop
        takes it before its next step; ``now``: it breaks off what runs, see
        DelegationLoop._hurry). At most USER_NOTES_MAX per response. One the
        response has by its ``note_id`` already is returned as it is."""
        from uuid import uuid4
        ref = self.receipt_ref(uid, chat_id, turn_id)

        def operation(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx)
            data = ref.get(transaction=tx).to_dict() or {}
            if data.get("run_status") != "running" or data.get("cancel_requested"):
                raise TurnStatusConflict("This response is no longer running. Send your message as a new one.")
            notes = list(data.get("user_notes") or [])
            known = next((note for note in notes if note_id and isinstance(note, dict) and note.get("id") == note_id), None)
            if known and known.get("withdrawn"):
                # Taken back before it arrived (withdraw_user_note).
                raise TurnStatusConflict("This message was taken back.")
            if known:
                if known.get("text") != text[:USER_NOTE_CHARS]:
                    raise TurnStatusConflict("This message ID is already in use.")
                return known
            if notes_full(notes):
                raise TurnStatusConflict("This response already has the most messages it takes while it runs.")
            note = {"id": note_id or uuid4().hex[:12], "text": text[:USER_NOTE_CHARS],
                    "at": datetime.now(timezone.utc).isoformat(), **({"now": True} if now else {}),
                    **({"dictated": True} if dictated else {})}
            tx.update(ref, {"user_notes": [*notes, note]})
            return note
        return self._agent_transaction(uid, operation)

    def hurry_user_note(self, uid, chat_id, turn_id, note_id):
        """"Send now" on a message the user sent into the running response:
        marked ``now`` on the root, where the run's watcher reads it too.
        Returns the root's messages as saved (DelegationLoop.receive). Raises
        TurnStatusConflict once the response no longer runs, KeyError for a
        message it does not have."""
        ref = self.receipt_ref(uid, chat_id, turn_id)

        def operation(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx)
            data = ref.get(transaction=tx).to_dict() or {}
            if data.get("run_status") != "running" or data.get("cancel_requested"):
                raise TurnStatusConflict("This response is no longer running. Send your message as a new one.")
            notes = list(data.get("user_notes") or [])
            index = next((i for i, note in enumerate(notes) if isinstance(note, dict) and note.get("id") == note_id),
                         None)
            if index is None or notes[index].get("withdrawn"):
                raise KeyError(note_id)
            if notes[index].get("now") is not True:
                notes[index] = {**notes[index], "now": True}
                tx.update(ref, {"user_notes": notes})
            return {"user_notes": notes}
        return self._agent_transaction(uid, operation)

    def withdraw_user_note(self, uid, chat_id, turn_id, note_id):
        """Takes back a message the run has not read: only its id stays, so
        its own request still under way finds it taken back (add_user_note).
        False once the run has it (claim_user_notes): one of the two comes
        first on the root, never both. Returns the root's messages as saved
        (DelegationLoop.receive). A response that ended without reading it
        gave it to nobody: taken back too."""
        ref = self.receipt_ref(uid, chat_id, turn_id)

        def operation(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx)
            data = ref.get(transaction=tx).to_dict() or {}
            notes = list(data.get("user_notes") or [])
            index = next((i for i, note in enumerate(notes) if isinstance(note, dict) and note.get("id") == note_id),
                         None)
            if index is not None and notes[index].get("read"):
                return False
            gone = {"id": note_id, "withdrawn": True}
            if data.get("run_status") != "running" or (index is not None and notes[index].get("withdrawn")):
                return {"user_notes": [gone]}
            if index is not None:
                notes[index] = gone
            elif len(notes) < USER_NOTES_KEPT:
                notes.append(gone)
            tx.update(ref, {"user_notes": notes})
            return {"user_notes": notes}
        return self._agent_transaction(uid, operation)

    def claim_user_notes(self, uid, chat_id, turn_id, note_ids, *, run_token):
        """The run is about to read these messages (DelegationLoop._take_notes):
        marked, so none can be taken back any more. Returns the ids that were
        taken back first. One the root does not know came to the run alone
        (DelegationLoop.decide_unsaved)."""
        ref = self.receipt_ref(uid, chat_id, turn_id)

        def operation(tx):
            data = ref.get(transaction=tx).to_dict() or {}
            notes = list(data.get("user_notes") or [])
            asked = [i for i, note in enumerate(notes) if isinstance(note, dict) and note.get("id") in note_ids]
            fresh = [i for i in asked if not notes[i].get("withdrawn") and not notes[i].get("read")]
            if fresh and data.get("run_token") == run_token and data.get("run_status") == "running":
                for i in fresh:
                    notes[i] = {**notes[i], "read": True}
                tx.update(ref, {"user_notes": notes})
            return {notes[i]["id"] for i in asked if notes[i].get("withdrawn")}
        return self._agent_transaction(uid, operation)

    def stop_delegation(self, uid, chat_id, turn_id):
        self.get_turn(uid, chat_id, turn_id)
        ref = self.receipt_ref(uid, chat_id, turn_id)
        chat_ref, turn_ref = self._chat_ref(uid, chat_id), self._turn_ref(uid, chat_id, turn_id)
        def operation(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx)
            root = ref.get(transaction=tx).to_dict() or {}
            chat, turn = (r.get(transaction=tx).to_dict() or {} for r in (chat_ref, turn_ref))
            if root.get("run_status") == "running":
                tx.update(ref, {"cancel_requested": True})
            elif (not root and chat.get("status") == "active" and turn.get("status") == "pending"
                    and chat.get("execution_mode") == "agent" and turn.get("execution_mode") == "agent"):
                # Fence admission in the SAME transaction, even before the
                # first receipt. Otherwise a claim between two writes loses Stop.
                tx.update(turn_ref, {"status": "failed", "error_code": "cancelled",
                    "agent_failure": {"code": "cancelled", "error": "Response stopped before a model call started."},
                    "updated_at": firestore.SERVER_TIMESTAMP})
                if chat.get("agent_turn_id") == turn_id:
                    tx.update(chat_ref, {"agent_lock_until": datetime.now(timezone.utc)})
        self._agent_transaction(uid, operation)

    def note_stop(self, uid, chat_id, turn_id, source):
        """Which control stopped the turn (``STOP_SOURCES``), on the turn.

        A stopped turn only says "cancelled"; the daily chat review
        (scripts/daily_chat_review.py) reads this to tell a person's Stop
        from a turn that ended without one. The first Stop counts: the agents
        sidebar's also stops the request a moment later. A turn that had
        finished before the Stop came keeps no mark."""
        if source not in STOP_SOURCES:
            raise ValueError(f"unknown stop source {source!r}")
        turn_ref = self._turn_ref(uid, chat_id, turn_id)

        def operation(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx)
            turn = turn_ref.get(transaction=tx).to_dict() or {}
            if not turn or turn.get("stop_source"):
                return
            if turn.get("status") != "pending" and turn.get("error_code") != "cancelled":
                return
            tx.update(turn_ref, {"stop_source": source, "stop_requested_at": firestore.SERVER_TIMESTAMP})
        self._transaction(operation)

    def delegation_view(self, uid, chat_id, turn_id, *, agent_id=None, after=0, limit=50):
        turn = self.get_turn(uid, chat_id, turn_id)
        root = self.reap_delegation(uid, chat_id, turn_id)
        if not root:
            turn = self.get_turn(uid, chat_id, turn_id)
        if agent_id:
            ref = self.agent_ref(uid, chat_id, turn_id, agent_id)
            agent = ref.get()
            if not agent.exists:
                raise ChatNotFound("Agent not found")
            page = list(ref.collection("messages").order_by("seq").start_after({"seq": after}).limit(limit + 1).stream())
            return {"agent": agent.to_dict(), "messages": [s.to_dict() for s in page[:limit]],
                    "has_more": len(page) > limit}
        agents = [s.to_dict() for s in self._turn_ref(uid, chat_id, turn_id).collection("agents").stream()]
        return self._run_view(agents, root, status=turn["status"], usage=turn.get("agent_usage"))

    def live_view(self, uid, chat_id, turn_id):
        """delegation_view of a run this process works on or just ended, from
        its memory (agent_run_memory); None for any other."""
        memory = agent_run_memory.of(uid, chat_id, turn_id)
        found = memory.view() if memory is not None else None
        if not found or not found[1]:
            return None
        agents, root, usage = found
        return self._run_view(agents, root, status="pending", usage=usage)

    def _run_view(self, agents, root, *, status, usage):
        now = datetime.now(timezone.utc)
        agents = [{key: value for key, value in agent.items() if key not in SESSION_PRIVATE} for agent in agents]
        if root.get("run_status") == "running":
            for agent in agents:
                if agent.get("status") in {"waiting", "working", "question", "rework"}:
                    agent["duration_ms"] = max(agent.get("duration_ms", 0), self._observed_duration(agent, now))
        return {"agents": agents, "seq": root.get("event_seq", 0), "status": root.get("run_status", status),
                "usage": root_usage(root) or usage}

    def _worker_receipt_usage(self, uid, chat_id, turn_id, agent_id):
        usages = []
        for index in range(100_000):
            receipt = self.receipt_ref(uid, chat_id, turn_id, f"agent:{agent_id}:{index}").get()
            if not receipt.exists:
                break
            usages.append((receipt.to_dict() or {}).get("usage"))
        return usages

    @staticmethod
    def _observed_duration(agent, observed_at):
        try:
            started = datetime.fromisoformat(agent["created_at"])
            if isinstance(observed_at, str):
                observed_at = datetime.fromisoformat(observed_at)
            return max(0, int((observed_at - started).total_seconds() * 1000))
        except (KeyError, ValueError, TypeError):
            return 0

    def reap_delegation(self, uid, chat_id, turn_id):
        """Close expired producers, preserving trustworthy saved usage when possible."""
        from app.services.llm.agent_client import AgentCompletion
        ref = self.receipt_ref(uid, chat_id, turn_id)
        root = ref.get().to_dict() or {}
        if not root:
            self.release_unclaimed(uid, chat_id, turn_id, expired_only=True, failure={
                "code": "run_interrupted", "error": "The response ended before a model call started. Send a new message to try again."})
            return root
        if (root.get("run_status") != "running" or not (root.get("policy") or {}).get("delegation")
                or root["lease_until"] > datetime.now(timezone.utc)):
            return root
        def fence_expired(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx)
            current = ref.get(transaction=tx).to_dict() or {}
            # A renewal can commit after the initial read. Check expiration and
            # fence the producer atomically before recovering any of its calls.
            if (current.get('run_status') != 'running' or not (current.get('policy') or {}).get('delegation')
                    or current['lease_until'] > datetime.now(timezone.utc)):
                return current, False, False
            chat = self._chat_ref(uid, chat_id).get(transaction=tx)
            turn = self._turn_ref(uid, chat_id, turn_id).get(transaction=tx)
            deleted = not chat.exists or not turn.exists or (chat.to_dict() or {}).get('status') != 'active'
            tx.update(ref, {'cancel_requested': True})
            return current, True, deleted
        root, expired, deleted = self._agent_transaction(uid, fence_expired)
        if not expired:
            return root
        # Billing receipts survive chat deletion; never recreate the chat.
        agents = list(self._turn_ref(uid, chat_id, turn_id).collection('agents').stream())
        sessions = {snap.id: snap.to_dict() for snap in agents}
        for step, state in root["step_states"].items():
            if state == "running":
                value = AgentCompletion()
                if step.startswith('agent:') and step.endswith(':0'):
                    aid = step.split(':')[1]
                    session = sessions.get(aid) or {}
                    usage = session.get('usage') or {}
                    steps = [key for key in root['step_states'] if key.startswith(f'agent:{aid}:')]
                    # A single terminal call's saved session is an exact receipt.
                    # Never distribute a multi-call aggregate across missing steps.
                    if (len(steps) == 1 and session.get('status') in {'completed', 'failed', 'stopped'}
                            and usage.get('complete') is True and usage.get('measured_calls') == 1
                            and not usage.get('unmetered_calls') and agent_quota.measured_charge(usage) is not None):
                        value.usage = {**usage, 'source': 'saved_agent'}
                        value.finish_reason = session.get('finish_reason') or ''
                self.settle(uid, chat_id, turn_id, completion=value, status="cancelled", step=step, final=False)
        settled = ref.get().to_dict()
        for snap in agents:
            data = snap.to_dict()
            if not deleted and data["status"] not in {"completed", "failed", "stopped"}:
                usage = aggregate_usage([value for step, value in settled.get("step_usage", {}).items()
                                         if step.startswith(f"agent:{snap.id}:")])
                if settled.get("compacted_steps"):
                    # Earlier steps may be compacted out of the root; each
                    # step's own immutable receipt is authoritative.
                    usage = aggregate_usage(self._worker_receipt_usage(uid, chat_id, turn_id, snap.id))
                # A dead process cannot report its final monotonic duration.
                # Preserve the last durable measurement as an explicit lower bound.
                observed = data.get("updated_at") or data.get("created_at")
                self.publish_agent(uid, chat_id, turn_id, run_token=root["run_token"], agent_id=snap.id,
                                   patch={"status": "stopped", "usage": usage,
                                          "duration_ms": max(data.get("duration_ms", 0), self._observed_duration(data, observed)),
                                          "duration_incomplete": True,
                                          "ended_at": datetime.now(timezone.utc).isoformat()},
                                   event_id="reaped-" + snap.id, seq_from=REAPED_SEQ_FROM)
        value = AgentCompletion()
        if not deleted:
            self._recover_work(uid, chat_id, turn_id, value, settled.get("user_notes") or [])
        value.failure = {"code": "run_interrupted", "error": "The server connection ended before the response finished. The available results have been saved."}
        data = ref.get().to_dict()
        value.usage = root_usage(data)
        self.finish_run(uid, chat_id, turn_id, completion=value, status="cancelled", run_token=root["run_token"])
        return ref.get().to_dict() or {}
