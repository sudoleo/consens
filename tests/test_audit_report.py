"""scripts/audit_report.py: the spec's tables and targets from fake turns,
receipts and daily counters, offline (A-M8)."""
from datetime import datetime, timedelta, timezone

import pytest

from scripts.audit_report import is_audit, quantiles, render, report

T0 = datetime(2026, 10, 29, 10, tzinfo=timezone.utc)
OWN, GUEST = "mWKgPUowner", "guestaccount"
LUNA, FLASH, TERRA = "openai/gpt-6-luna", "xiaomi/mimo-v2.6-flash", "openai/gpt-6.1-terra"


def at(seconds):
    return T0 + timedelta(seconds=seconds)


def receipt(account, turn, step, model, start, end, *, agent_id=None, status="succeeded", quota=100, cost=1_000_000,
            **extra):
    return {"account": account, "own": account.startswith("mWKgPU"), "chat": "c1", "turn": turn, "step": step,
            "agent_id": agent_id, "model": model, "created_at": at(start), "settled_at": at(end), "status": status,
            "input": 1000, "cached": 800, "output": 50, "cost": cost, "quota_charged": quota,
            "quota_day": "2026-10-29_eur", **extra}


def log(*entries):
    return [{"seq": n + 1, "at": at(seconds).isoformat(), **entry} for n, (seconds, entry) in enumerate(entries)]


def turn(*, status="completed", reviewers, holds=(), entries=(), agents=(), vm=False, error_code=None):
    return {"audit": True, "status": status, "error_code": error_code, "failure": None, "created_at": T0,
            "completed_at": None, "failed_at": None, "updated_at": None, "model": TERRA,
            "preferences": {"vm": "off"}, "comparison_models": len(reviewers), "vm": vm, "holds": list(holds),
            "review": {"mode": "audit", "status": "succeeded" if status == "completed" else "cancelled",
                       "reviewers": [{"model": m, "status": "completed", "failure": None} for m in reviewers],
                       "issues": []},
            "agents": list(agents), "log": log(*entries)}


def data():
    reviewer, flash = "a" * 32, "b" * 32
    turns = {
        # A turn with a gate, a halt and a step that searched without a hit.
        (OWN, "c1", "t1"): turn(reviewers=[LUNA, FLASH], holds=[
            {"kind": "injection", "gate": True, "decision": "continue"}], entries=[
            (2, {"actor": "agent", "kind": "step", "model": TERRA, "searches": 2, "hits": 0}),
            (6, {"actor": "app", "kind": "app", "name": "checked", "gate_ms": None}),
            (8, {"actor": "agent", "kind": "step", "model": TERRA, "searches": 1, "hits": 3}),
            (9, {"actor": "app", "kind": "app", "name": "paused", "gate_ms": 12_000}),
            (20, {"actor": "app", "kind": "app", "name": "decision"}),
            (30, {"actor": "app", "kind": "app", "name": "answer_fixed"})],
            agents=[{"id": reviewer, "kind": "audit", "status": "completed", "created_at": at(1).isoformat()},
                    {"id": flash, "kind": "audit", "status": "completed", "created_at": at(1).isoformat()}]),
        # A turn stopped before its answer, with a live round that failed.
        (GUEST, "c1", "t2"): turn(status="failed", error_code="cancelled", reviewers=[LUNA], agents=[
            {"id": "c" * 32, "kind": "audit", "status": "failed", "created_at": at(3).isoformat()}]),
        # A chat deleted since: only its receipts are left.
        (GUEST, "c1", "t3"): None,
    }
    receipts = [
        {**receipt(OWN, "t1", "completion:0", TERRA, 0, 3, quota=300, cost=3_000_000), "finished_at": at(42)},
        receipt(OWN, "t1", "completion:1", TERRA, 7, 29, quota=300, cost=3_000_000),
        receipt(OWN, "t1", f"agent:{reviewer}:0", LUNA, 3, 7, agent_id=reviewer),
        receipt(OWN, "t1", f"agent:{flash}:0", FLASH, 3, 5, agent_id=flash),
        # Their final rounds, after the answer was fixed (at 30 s); one by its round.
        receipt(OWN, "t1", f"agent:{reviewer}:1", LUNA, 30.5, 41, agent_id=reviewer),
        receipt(OWN, "t1", f"agent:{flash}:1", FLASH, 31, 33, agent_id=flash, round="final"),
        {**receipt(GUEST, "t2", "completion:0", TERRA, 0, 4), "finished_at": at(5)},
        receipt(GUEST, "t3", "agent:" + "d" * 32 + ":0", LUNA, 3, 6, agent_id="d" * 32, session_kind="audit"),
        receipt(GUEST, "t3", "completion:0", TERRA, 0, 2, searches=1, search_hits=0),
    ]
    counters = [{"day": "2026-10-29", "turns": {"completed": 4}, "marks_s": {"le10": 3, "le30": 1}},
                {"day": "2026-10-30", "turns": {"completed": 1, "failed": 1}}]
    return {"receipts": receipts, "turns": turns, "counters": counters, "since": T0 - timedelta(days=5)}


def test_the_spec_tables_and_targets_from_turns_receipts_and_counters():
    result = report(data())
    assert result["data"] == {"audit_turns": 2, "own": 1, "other": 1, "deleted": {"audit": 1},
                              "reviewers_per_turn": {1: 1, 2: 1}}
    assert result["status"]["turns"] == {"completed": 1, "cancelled": 1}
    assert result["status"]["live_rounds"] == {"total": 2, "failed": 1}
    times = result["times"]
    assert times["total"]["p50"] == 42 and times["to_answer"]["p50"] == 30
    assert times["marks_after_last_word"] == {"n": 1, "p50": 12, "p90": 12, "max": 12}
    # 11 s of the turn waited for the user: not part of the work.
    assert times["total_without_pauses"]["p50"] == 31
    assert times["final_round_by_model"] == {FLASH: {"n": 1, "p50": 2, "p90": 2, "max": 2},
                                             LUNA: {"n": 1, "p50": 10.5, "p90": 10.5, "max": 10.5}}
    assert times["live_request_by_model"][LUNA]["p50"] == 4
    # The go 4 s after its step, the gate halt by its own wait.
    assert result["gate"] == {"rounds": 2, "results": {"go": 1, "injection": 1},
                              "wait": {"n": 2, "p50": 8, "p90": 12, "max": 12}}
    assert result["halts"]["by_kind_and_decision"] == {"gate:injection -> continue": 1}
    tokens = result["tokens"]
    assert tokens["agent"]["calls"] == 3 and tokens["reviewer"]["calls"] == 4
    assert tokens["reviewer_final"]["calls"] == 2 and tokens["reviewer"]["cached_share"] == .8
    # Reviewers: 400 of 1,100 allowance tokens, 4 of 11 dollars spent.
    assert result["quota"]["reviewer_share"] == result["quota"]["reviewer_cost_share"] == .364
    assert {(s["model"], s["source"]): (s["without_hits"], s["steps"]) for s in result["search"]} == {
        (TERRA, "receipts"): (1, 1), (TERRA, "work_log"): (1, 2)}
    assert result["counters"] == {"days": ["2026-10-29", "2026-10-30"], "turns": {"completed": 5, "failed": 1},
                                  "marks_s": {"le10": 3, "le30": 1}}
    targets = {t["id"]: t for t in result["targets"]}
    # 12 s of marks after the last word miss Z1's median; a gate at p90 12 s misses Z5.
    assert targets["Z1"]["ok"] is False and targets["Z5"]["ok"] is False
    assert targets["Z2"]["value"]["share"] == 1.0 and targets["Z3"]["ok"] and targets["Z6"]["ok"]
    assert targets["Z7"]["ok"] is None and targets["Z8"]["value"] == .364
    assert result["release"]["turns"] == 2 and result["release"]["three_reviewers"] == 0
    text = render(result)
    assert "Z5 MISSED" in text and "Z3 ok" in text and "Z7 -" in text
    # The report never names an account or a chat.
    assert OWN not in text and GUEST not in text and "c1" not in text


def test_the_turns_that_asked_the_models_and_the_clean_ones():
    """compare_models in audit mode: clean are turns that completed, were
    reviewed and got at least two answers in every comparison; a "partial"
    one with a single answer is not."""
    source = data()
    asked = {**turn(reviewers=[LUNA, FLASH]), "comparisons": ["succeeded", "partial"], "comparison_answers": [2, 2]}
    source["turns"].update({
        (OWN, "c1", "t4"): asked,
        (OWN, "c1", "t5"): {**asked, "comparisons": ["failed"], "comparison_answers": [0]},
        (OWN, "c1", "t6"): {**turn(reviewers=[LUNA]), "comparisons": [], "comparison_answers": []},
        (OWN, "c1", "t7"): {**asked, "comparisons": ["partial"], "comparison_answers": [1]}})
    result = report(source)
    assert result["compare"] == {"turns": 3, "turn_status": {"completed": 3},
                                 "comparisons": {"succeeded": 1, "partial": 2, "failed": 1},
                                 "reviews": {"succeeded": 3}, "clean": 1}
    assert "compare_models: used in 3 turns" in render(result) and "1 clean" in render(result)


@pytest.mark.parametrize("preferences,review,audit", [
    # Since the Agent's one mode (2026-10-31): only the VM, every turn audit,
    # also one that failed before any review.
    ({"vm": "off"}, None, True),
    ({"vm": "on"}, {"mode": "audit"}, True),
    # 2026-10-25 to 2026-10-31: the frozen choice.
    ({"depth": "auto", "quorum": "all", "autonomy": "guided", "judges": "on", "audit": "on", "vm": "on"}, None, True),
    ({"depth": "auto", "quorum": "all", "autonomy": "guided", "judges": "on", "audit": "off", "vm": "off"},
     {"mode": "comparison"}, False),
    # Before 2026-10-25: comparison mode.
    ({"depth": "quick", "quorum": "all", "autonomy": "guided"}, None, False),
    ({}, None, False),
])
def test_old_and_new_turns_are_told_apart_by_their_frozen_preferences(preferences, review, audit):
    assert is_audit({"preferences": preferences, "review": review}) is audit


def test_the_correction_pass_by_model_request_and_rule():
    """How each turn's pass ended per agent model, also from turns saved
    before the pass kept its requests (only ``skipped`` and counts), and
    how its requests went, from the turns and the daily counters."""
    source = data()
    source["turns"].update({
        (GUEST, "c1", "t4"): {**turn(reviewers=[LUNA]), "feedback": {
            "skipped": "unreadable", "counts": {"delivered": 1}, "pass": None}},
        (GUEST, "c1", "t5"): {**turn(reviewers=[LUNA]), "feedback": {
            "skipped": None, "counts": {"delivered": 2, "corrected": 1},
            "pass": {"model": TERRA, "requests": [{"outcome": "rejected", "rejected": {"s1": "links"}, "links": {"s1": "run"}},
                                                  {"outcome": "settled", "rejected": {"s2": "missing"}}]}}},
        (GUEST, "c1", "t6"): {**turn(reviewers=[LUNA]), "feedback": {"skipped": None, "counts": {}, "pass": None}}})
    source["counters"].append({"day": "2026-10-31", "correction": {
        "passes": 2, "first": {"rejected": 1, "settled": 1}, "again": {"settled": 1}, "rejected": {"links": 1}}})
    result = report(source)["correction"]
    assert result["turns"] == {TERRA: {"unreadable": 1, "settled": 1, "none": 1}}
    assert result["first"] == {"rejected": 1} and result["again"] == {"settled": 1}
    assert result["rejected"] == {"links": 1, "missing": 1} and result["links"] == {"run": 1}
    assert result["counters"]["passes"] == 2 and result["counters"]["rejected"] == {"links": 1}
    text = render(report(source))
    assert "Correction pass" in text and "'unreadable': 1" in text and GUEST not in text


def test_the_yield_of_each_reviewer_from_its_marks_findings_and_cost():
    """Which reviewer finds what for its cost: its final marks, the findings
    it raised alone or with another, how the agent took them."""
    source = data()
    reviewed = turn(reviewers=[LUNA, FLASH])
    reviewed["review"]["reviewers"] = [
        {"model": LUNA, "status": "completed", "failure": None, "label": "OpenAI", "marks": 3,
         "hedged": True, "hedge_won": True, "final_ms": 4500},
        {"model": FLASH, "status": "failed", "failure": "provider_rejected", "label": "Xiaomi", "marks": None}]
    reviewed["feedback"] = {"skipped": None, "counts": {}, "pass": None, "findings": [
        {"state": "corrected", "by": ["OpenAI"]}, {"state": "disputed", "by": ["OpenAI", "Xiaomi"]},
        # A name no reviewer of the turn carries counts for none.
        {"state": "open", "by": ["Other"]}]}
    source["turns"][(GUEST, "c1", "t4")] = reviewed
    source["receipts"].append(receipt(GUEST, "t4", "agent:" + "e" * 32 + ":0", LUNA, 3, 9, agent_id="e" * 32,
                                      session_kind="audit", round="hedge", cost=5_000_000))
    source["turns"][(OWN, "c1", "t1")]["review"]["reviewers"][0]["hedged"] = True
    source["receipts"].append(receipt(OWN, "t1", "agent:" + "f" * 32 + ":0", LUNA, 35, 41, agent_id="f" * 32,
                                      session_kind="audit", round="hedge", cost=None))
    result = report(source)
    assert result["times"]["final_round_by_model"][LUNA]["p50"] == 7.5
    assert result["reviewer_yield"] == {
        FLASH: {"turns": 2, "completed": 1, "marks": 0, "turns_with_marks": 0, "findings": 1, "alone": 0,
                "hedged": 0, "hedge_wins": 0, "hedge_outcomes": 0, "hedge_cost_usd": 0, "hedge_unpriced": 0,
                "corrected": 0, "disputed": 1, "cost_usd": .002, "cost_per_turn_usd": .001},
        LUNA: {"turns": 2, "completed": 2, "marks": 3, "turns_with_marks": 1, "findings": 2, "alone": 1,
               "hedged": 2, "hedge_wins": 1, "hedge_outcomes": 1, "hedge_cost_usd": .005, "hedge_unpriced": 1,
               "corrected": 1, "disputed": 1, "cost_usd": .007, "cost_per_turn_usd": .0035}}
    text = render(result)
    assert "hedged=2 wins=1/1 known hedge_cost=$0.005 unpriced=1" in text
    assert "Yield per reviewer" in text and "findings=2 alone=1" in text and GUEST not in text


def test_quantiles_by_nearest_rank():
    assert quantiles([]) == {"n": 0, "p50": None, "p90": None, "max": None}
    assert quantiles([5, 1, None, 3, 2, 4, 10, 9, 8, 7, 6]) == {"n": 10, "p50": 5.5, "p90": 9, "max": 10}


def test_the_allowance_sums_only_euro_charges_and_counts_the_token_account_apart():
    """quota_charged was tokens until 2026-10-31 and micro-euros since (the
    receipt's quota_day ends in _eur); a window across the switch once added
    both."""
    sample = data()
    sample["receipts"] += [
        receipt(OWN, "t1", "completion:2", TERRA, 29, 30, quota=900_000, cost=0, quota_day="2026-10-30"),
        receipt(OWN, "t1", "agent:" + "a" * 32 + ":2", LUNA, 41, 42, agent_id="a" * 32, quota=50_000, cost=0,
                quota_day="2026-10-30"),
    ]
    result = report(sample)
    assert result["quota"]["reviewer_share"] == .364
    assert result["quota"]["token_era_calls"] == 2
    assert result["quota"]["reviewer_micro_eur"] == 400 and result["quota"]["agent_micro_eur"] == 700
    assert result["tokens"]["agent"]["quota"] == 700
    assert "token account" in render(result)
