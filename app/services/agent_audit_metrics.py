"""Anonymous daily counters of the Agent's turns (A-M1 in
docs/agent-audit-readiness-2026-10-29.md).

A deleted chat takes its turn, its sessions and its work log with it; these
counters stay. One document per UTC day, ``ops_metrics/agent-audit-{day}``,
counts every chat turn of the agent once at its end: by status and review
status, by number of reviewers and the user's reviewers setting
(``review_setting``), in histogram buckets of its times (total, until the
answer was fixed, marks after the last word, each gate's wait, each
reviewer's final round by model, the reviewers' backlog when the answer was
fixed), its halts by kind and decision, its failures by code, and with the
VM whether it had the workspace from the start, opened it or stayed without
it (``workspace``: open, opened, closed). Never an
account, a chat, a turn or any text: model ids, codes and bucket labels only.

The run's thread only copies what it holds in memory (``capture``: the times
of the work log's entries, the holds of its activity). A daemon thread reads
the saved turn once and writes one merge of Firestore increments
(``record``), so the counters are never on the critical path; errors are
logged, never raised. Fields not every turn or reviewer has (a reviewer's
``final_ms`` and ``backlog``, the turn's ``agent_holds``, a gate entry's
``gate_ms``) are read when present; without them their bucket stays empty.
``scripts/audit_report.py`` reads the documents back.

Every turn that used the workspace counts there too, because 47 % of them
lay in chats deleted later, which took all their details along: in fields of
their own (``ws_*``), its status, steps, active time (pauses for the user
left out), the first call into the workspace (browser or VM: how long it
took, how far into the message it came, whether it failed) and the
workspace's outages (VM unavailable or busy, browser off). Every turn that
ended its work at a limit counts its reason (``wrap_up``). With the account's
findings_to_agent (agent_review_feedback) ``findings_to_agent`` counts the
turns and the findings that reached the agent, that it corrected or disputed
and that its limits cut, and ``correction`` how its correction pass went
(correction_counters): why it kept nothing, each request's outcome, each
finding left with the rule it broke, by the agent's model.
``reviewer_instructions`` counts the turns whose reviewers read the account's
own instructions (user_settings.py), never their words.

``hours.{HH}`` (the UTC hour the turn ended, in the same day's document and
the same merge) holds what the owner's iPhone widget draws
(ops_snapshot.py): ``chats`` (completed turns a person started), ``watches``
(completed runs of a Watch), ``failed`` (turns of either that broke; those of
a Watch also in ``watch_failed``) and ``limited`` (turns of either that the
account's empty daily allowance ended: the limit at work, not a fault); a
cancelled or deleted turn is in none of them.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
from datetime import datetime, timedelta, timezone

from app.core.observability import safe_exception
from app.services.agent_quota import ALLOWANCE_CODES

COLLECTION = "ops_metrics"
# Upper bounds in seconds (Z1: marks p90 <= 20 s, max <= 60 s; Z5: gate p90
# <= 10 s, never over 20 s); the last bucket is "over7200".
SECOND_BOUNDS = (2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 300, 600, 1800, 3600, 7200)
# Unread log entries of a reviewer when the answer was fixed.
COUNT_BOUNDS = (0, 1, 2, 3, 5, 10, 20)
# The agent's steps in a workspace turn (up to AgentPolicy.vm_turn_steps).
STEP_BOUNDS = (1, 2, 3, 5, 10, 20, 30, 50, 100, 200)
_LABEL = re.compile(r"[^A-Za-z0-9_-]")


def document_id(day):
    return f"agent-audit-{day}"


def label(value):
    """A field name from a code, a kind or a model id: no dots, no slashes."""
    return _LABEL.sub("_", str(value if value not in (None, "") else "unknown"))[:64]


def bucket(value, bounds=SECOND_BOUNDS):
    for bound in bounds:
        if value <= bound:
            return f"le{bound}"
    return f"over{bounds[-1]}"


def _time(value):
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, str):
        try:
            return _time(datetime.fromisoformat(value.replace("Z", "+00:00")))
        except ValueError:
            return None
    return None


def _seconds(start, end):
    start, end = _time(start), _time(end)
    if start is None or end is None or end < start:
        return None
    return (end - start).total_seconds()


def _gate_ms(entry, text):
    """A gate entry's wait when it carries one (as a field or in its JSON)."""
    value = entry.get("gate_ms")
    if value is None and entry.get("format") == "json":
        try:
            value = (json.loads(text) or {}).get("gate_ms")
        except (ValueError, AttributeError):
            value = None
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0 else None


def capture(loop):
    """What the counters need from the run's memory: no text, no account."""
    entries = []
    if loop.work_log is not None:
        for entry, text in loop.work_log.each():
            if entry.get("kind") == "step" and entry.get("actor") == "agent":
                entries.append({"at": entry.get("at"), "actor": "agent", "kind": "step"})
            elif entry.get("kind") == "app" and entry.get("name") in {"answer_fixed", "checked", "paused"}:
                kept = {"at": entry.get("at"), "actor": "app", "kind": "app", "name": entry["name"]}
                if entry["name"] != "answer_fixed":
                    kept["gate_ms"] = _gate_ms(entry, text)
                entries.append(kept)
    holds = [{key: item.get(key) for key in ("halt", "gate", "ask", "domain", "state")}
             for item in loop.completion.activity or [] if item.get("kind") == "hold"]
    captured = {"entries": entries, "holds": holds, "reviewers": len(loop.comparison.auditor.reviewers),
                "review_setting": loop.comparison.auditor.setting, "ended_at": datetime.now(timezone.utc),
                # A scheduled run of a Watch (DelegationLoop.watch_run) or a
                # person's message: the widget's hours tell them apart.
                "origin": "watch" if getattr(loop, "watch_run", None) else "chat"}
    if loop.comparison.auditor.instructions:
        # The account's reviewer_instructions were in the reviewers' prompt.
        captured["instructed"] = True
    wrap_up = getattr(loop.completion, "wrap_up", None)
    if isinstance(wrap_up, dict):
        captured["wrap_up"] = wrap_up.get("reason")
    feedback = loop.comparison.auditor.feedback
    if feedback is not None:
        # findings_to_agent: how many findings reached the agent, how many it
        # corrected or disputed, how many the limits cut (counts, no text),
        # and how its correction pass went (codes, Findings.traced).
        captured["findings"] = dict(feedback.counts)
        captured["correction"] = {"skipped": feedback.skipped, **(feedback.trace or {})}
    vm_tools = getattr(loop, "vm_tools", None)
    if vm_tools is not None:
        # The workspace on demand (DelegationLoop._open_workspace): how often
        # the agent opens it, stays without it, or has it from the start.
        captured["workspace"] = ("opened" if loop.workspace_opened else "closed" if loop.workspace_closed
                                 else "open")
    if vm_tools is not None and getattr(loop, "workspace_used", False):
        vm = getattr(loop.completion, "vm", None) or {}
        browser = getattr(vm_tools, "browser_tools", None)
        first = getattr(loop, "first_workspace_call", None)
        captured["workspace_run"] = {
            "steps": loop.routing_steps, "active_s": round(max(0.0, loop._turn_elapsed()), 1),
            "first": dict(first) if isinstance(first, dict) else None,
            "outages": [code for code, hit in (("vm_unavailable", vm.get("unavailable")), ("vm_busy", vm.get("busy")),
                                               ("browser_off", getattr(browser, "off", False))) if hit is True]}
    return captured


def _add(counters, *path):
    node = counters
    for key in path[:-1]:
        node = node.setdefault(key, {})
    node[path[-1]] = node.get(path[-1], 0) + 1


def _status(turn):
    if not turn:
        return "deleted"
    if turn.get("status") == "failed" and turn.get("error_code") == "cancelled":
        return "cancelled"
    return turn.get("status") or "unknown"


def _hold_kind(hold):
    if hold.get("ask"):
        return f"ask_{hold['ask']}"
    if hold.get("domain"):
        return "domain"
    kind = hold.get("kind") or hold.get("halt")
    return f"gate_{kind}" if hold.get("gate") else kind


def workspace_counters(turn, captured, counters):
    """A workspace turn's own fields (``ws_*``) and any turn's ``wrap_up``,
    added to ``counters``: codes and buckets, never a text or an id."""
    if captured.get("wrap_up"):
        _add(counters, "wrap_up", label(captured["wrap_up"]))
    run = captured.get("workspace_run")
    if not isinstance(run, dict):
        return counters
    status = _status(turn)
    _add(counters, "ws_turns", label(status))
    if isinstance(run.get("steps"), int):
        _add(counters, "ws_steps", bucket(run["steps"], STEP_BOUNDS))
    if isinstance(run.get("active_s"), (int, float)):
        _add(counters, "ws_active_s", bucket(run["active_s"]))
    first = run.get("first") if isinstance(run.get("first"), dict) else None
    if first and isinstance(first.get("ms"), (int, float)):
        _add(counters, "ws_first_call_s", label(first.get("kind")), bucket(first["ms"] / 1000))
        if isinstance(first.get("after_s"), (int, float)):
            # From the message's start to the first result of the workspace.
            _add(counters, "ws_first_result_s", bucket(first["after_s"] + first["ms"] / 1000))
        if first.get("failed"):
            _add(counters, "ws_failures", "first_call")
    for code in run.get("outages") or []:
        _add(counters, "ws_failures", label(code))
    if status in {"failed", "cancelled"}:
        _add(counters, "ws_failures", label(f"turn_{_failure_code(turn)}"))
    return counters


def _failure_code(turn):
    failure = turn.get("agent_failure") if isinstance(turn.get("agent_failure"), dict) else {}
    return failure.get("code") or turn.get("error_code")


def hour_counters(turn, captured, counters):
    """The turn in its hour (``hours.{HH}``): a completed one as ``chats`` or
    ``watches`` by its origin, one the daily allowance ended as ``limited``,
    any other failed one as ``failed`` (a Watch's also as ``watch_failed``);
    added to ``counters``. Without an end time or with another status,
    nothing."""
    ended = _time(captured.get("ended_at"))
    status, watch = _status(turn), captured.get("origin") == "watch"
    if ended is None:
        return counters
    if status == "completed":
        kinds = ("watches" if watch else "chats",)
    elif status != "failed":
        return counters
    elif _failure_code(turn) in ALLOWANCE_CODES:
        kinds = ("limited",)
    else:
        kinds = ("failed", "watch_failed") if watch else ("failed",)
    for kind in kinds:
        _add(counters, "hours", f"{ended.astimezone(timezone.utc).hour:02d}", kind)
    return counters


def correction_counters(correction, counters):
    """The correction pass of a turn with findings_to_agent, added to
    ``counters`` under ``correction``: why it was skipped or kept nothing
    (``skipped``); for a pass that sent requests (``passes``), how its first
    request went (``first``), its second where one went (``again``) or why
    one due did not go (``not_again``), each finding a request left with why
    (``rejected``) and which link did it (``links``), and per agent model whether the pass settled anything
    (``models``). Codes and model ids only."""
    if not isinstance(correction, dict):
        return counters
    if correction.get("skipped"):
        _add(counters, "correction", "skipped", label(correction["skipped"]))
    requests = [item for item in correction.get("requests") or [] if isinstance(item, dict)]
    if not requests:
        return counters
    _add(counters, "correction", "passes")
    settled = any(item.get("outcome") == "settled" for item in requests)
    _add(counters, "correction", "models", label(correction.get("model")), "settled" if settled else "unsettled")
    for index, item in enumerate(requests[:2]):
        _add(counters, "correction", "again" if index else "first", label(item.get("outcome")))
        if item.get("again"):
            _add(counters, "correction", "not_again", label(item["again"]))
        rejected = item.get("rejected") if isinstance(item.get("rejected"), dict) else {}
        for rule in rejected.values():
            _add(counters, "correction", "rejected", label(rule))
        for kind in (item["links"] if isinstance(item.get("links"), dict) else {}).values():
            _add(counters, "correction", "links", label(kind))
    return counters


def turn_counters(turn, captured):
    """The increments one turn adds to its day: {field: {key: n}}, its
    workspace's among them (workspace_counters). ``turn``: the saved turn
    (None once its chat was deleted)."""
    counters = {}
    turn = turn or {}
    workspace_counters(turn, captured, counters)
    status = _status(turn)
    _add(counters, "turns", label(status))
    hour_counters(turn, captured, counters)
    if captured.get("workspace"):
        _add(counters, "workspace", label(captured["workspace"]))
    review = turn.get("agent_review") or {}
    audit = review.get("audit") or {}
    reviewers = [item for item in audit.get("reviewers") or [] if isinstance(item, dict)]
    _add(counters, "reviewers", f"n{len(reviewers) if reviewers else captured.get('reviewers', 0)}")
    if captured.get("review_setting"):
        # The user's reviewers setting (always, workspace, off).
        _add(counters, "review_setting", label(captured["review_setting"]))
    if captured.get("instructed"):
        _add(counters, "reviewer_instructions", "turns")
    findings = captured.get("findings")
    if isinstance(findings, dict):
        _add(counters, "findings_to_agent", "turns")
        for key in ("delivered", "corrected", "disputed", "cut"):
            count = findings.get(key)
            if isinstance(count, int) and not isinstance(count, bool) and count > 0:
                node = counters.setdefault("findings_to_agent", {})
                node[key] = node.get(key, 0) + count
    correction_counters(captured.get("correction"), counters)
    if review:
        _add(counters, "reviews", label(review.get("status")))
    ended = captured.get("ended_at")
    created = turn.get("created_at")
    total = _seconds(created, ended)
    if total is not None:
        _add(counters, "total_s", bucket(total))
    entries = captured.get("entries") or []
    fixed = [entry for entry in entries if entry.get("kind") == "app" and entry.get("name") == "answer_fixed"]
    if fixed:
        answer = _seconds(created, fixed[-1].get("at"))
        if answer is not None:
            _add(counters, "answer_s", bucket(answer))
        marks = _seconds(fixed[-1].get("at"), ended)
        # Not where the user's setting had no reviewers ("off"): no marks came.
        if (marks is not None and review.get("mode") == "audit" and review.get("status") != "off"
                and status == "completed"):
            _add(counters, "marks_s", bucket(marks))
    step_at = None
    for entry in entries:
        if entry.get("kind") == "step" and entry.get("actor") == "agent":
            step_at = entry.get("at")
        elif entry.get("kind") == "app" and entry.get("name") in {"checked", "paused"}:
            wait = entry.get("gate_ms")
            if wait is not None:
                _add(counters, "gate_s", bucket(wait / 1000))
            elif entry.get("name") == "checked":
                # Every "checked" is a gate's go: its wait since the step's entry.
                wait = _seconds(step_at, entry.get("at"))
                if wait is not None:
                    _add(counters, "gate_s", bucket(wait))
    for reviewer in reviewers:
        model = label((reviewer.get("model") or {}).get("model") if isinstance(reviewer.get("model"), dict)
                      else reviewer.get("model"))
        _add(counters, "reviewer_status", label(reviewer.get("status")))
        final_ms = reviewer.get("final_ms")
        if isinstance(final_ms, (int, float)) and not isinstance(final_ms, bool) and final_ms >= 0:
            _add(counters, "final_s", model, bucket(final_ms / 1000))
        backlog = reviewer.get("backlog")
        unread = backlog.get("entries") if isinstance(backlog, dict) else None
        if isinstance(unread, int) and not isinstance(unread, bool) and unread >= 0:
            _add(counters, "backlog_entries", bucket(unread, COUNT_BOUNDS))
        code = (reviewer.get("failure") or {}).get("code") if isinstance(reviewer.get("failure"), dict) else None
        if code:
            _add(counters, "failures", "reviewer", label(code))
    for issue in audit.get("issues") or []:
        if isinstance(issue, dict) and issue.get("code"):
            _add(counters, "failures", "review", label(issue["code"]))
    if status in {"failed", "cancelled"}:
        _add(counters, "failures", "turn", label(_failure_code(turn)))
    saved_holds = turn.get("agent_holds")
    holds = saved_holds if isinstance(saved_holds, list) else captured.get("holds") or []
    for hold in holds:
        if isinstance(hold, dict):
            decision = hold.get("decision") or hold.get("state")
            _add(counters, "halts", label(_hold_kind(hold)), label("open" if decision == "waiting" else decision))
    return counters


def _increments(counters):
    from google.cloud import firestore
    return {key: _increments(value) if isinstance(value, dict) else firestore.Increment(value)
            for key, value in counters.items()}


def write(db, turn_ref, captured):
    """Read the saved turn once and add its counters to its day (one merge)."""
    from google.cloud import firestore
    snapshot = turn_ref.get()
    turn = snapshot.to_dict() if snapshot.exists else None
    counters = turn_counters(turn, captured)
    day = captured["ended_at"].astimezone(timezone.utc).strftime("%Y-%m-%d")
    db.collection(COLLECTION).document(document_id(day)).set(
        {**_increments(counters), "day": day, "updated_at": firestore.SERVER_TIMESTAMP}, merge=True)
    return counters


def day_documents(db, days=14, today=None):
    """The counters of the last ``days`` UTC days as ``{"YYYY-MM-DD": data}``,
    one read per day in one round trip; a day without a document is absent."""
    today = today or datetime.now(timezone.utc).date()
    dates = [(today - timedelta(days=offset)).isoformat() for offset in range(days - 1, -1, -1)]
    by_id = {document_id(day): day for day in dates}
    refs = [db.collection(COLLECTION).document(doc_id) for doc_id in by_id]
    return {by_id[snapshot.id]: snapshot.to_dict() or {} for snapshot in db.get_all(refs)
            if snapshot.exists and snapshot.id in by_id}


def recent_days(db, days=14, today=None):
    """The turns of the last ``days`` UTC days by status, oldest first, as
    ``[{"day": "YYYY-MM-DD", "turns": {status: n}}]``: one read per day, for
    the admin's overview. A day without a document counts no turn. Turns the
    daily allowance ended are ``limited`` here, as in the widget's hours; the
    document counts them under ``turns.failed``, with their code in
    ``failures.turn``."""
    today = today or datetime.now(timezone.utc).date()
    found = day_documents(db, days, today)
    dates = [(today - timedelta(days=offset)).isoformat() for offset in range(days - 1, -1, -1)]

    def numbers(counts):
        return {str(key): int(value) for key, value in (counts if isinstance(counts, dict) else {}).items()
                if isinstance(value, (int, float)) and not isinstance(value, bool)}

    def turns(day):
        data = found.get(day) or {}
        counts, codes = numbers(data.get("turns")), numbers((data.get("failures") or {}).get("turn"))
        limited = min(counts.get("failed", 0), sum(codes.get(code, 0) for code in ALLOWANCE_CODES))
        if limited > 0:
            counts["failed"] -= limited
            counts["limited"] = limited
        return {status: count for status, count in counts.items() if count or status != "failed"}
    return [{"day": day, "turns": turns(day)} for day in dates]


def _enabled():
    # Test and mock profiles share the real Firestore locally: no counters.
    return not any(os.getenv(key) == "1" for key in ("UNIT_TEST_MODE", "E2E_TEST_MODE", "MOCK_LLM"))


def record(loop):
    """At the end of a chat turn of the agent: copy what it holds, count it
    off this thread."""
    if not _enabled():
        return False
    try:
        captured = capture(loop)
        turn_ref = loop.store._turn_ref(loop.uid, loop.chat_id, loop.turn_id)
        db = loop.store.db
    except Exception as exc:
        logging.warning("Agent audit metrics not captured category=%s", safe_exception(exc))
        return False

    def run():
        try:
            write(db, turn_ref, captured)
        except Exception as exc:
            logging.warning("Agent audit metrics not saved category=%s", safe_exception(exc))

    try:
        threading.Thread(target=run, name="agent-audit-metrics", daemon=True).start()
    except Exception as exc:
        logging.warning("Agent audit metrics not started category=%s", safe_exception(exc))
        return False
    return True
