"""One set of work transcripts for both review paths, without provider calls."""
import json
from pathlib import Path

import pytest

from app.services import connect_review
from app.services.agent_audit import ROUND_TIERS, parse_review, place_marks, review_entry, review_system_prompt
from app.services.agent_review_feedback import Findings


CASES = json.loads((Path(__file__).parent / "fixtures/reviewer_evidence.json").read_text())


class Log:
    def __init__(self, output, step):
        self.rows = [
            ({"seq": 1, "kind": "tool", "name": "vm_exec"}, json.dumps({"stdout": output, "exit_code": 1})),
            ({"seq": 2, "kind": "step"}, json.dumps(step)),
        ]

    def each(self, seq):
        return iter(self.rows[seq:])


@pytest.mark.parametrize("command,output,claim", CASES)
@pytest.mark.parametrize("plan", [False, True])
@pytest.mark.parametrize("contradiction", [False, True])
def test_local_evidence(command, output, claim, plan, contradiction):
    item = {"content": command, "status": "completed" if contradiction else "in_progress"}
    step = ({"tool_calls": [{"name": "update_plan", "arguments": json.dumps({"items": [item]})}]}
            if plan else {"text": claim if contradiction else "I am reproducing the failure first."})
    log = Log(output, step)
    proof = {"quote": output, "claim_entry": 2, "claim": command if plan else claim}
    mark = {"entry": 1, "note": output, "kind": "wrong", "proof": proof}
    marks = parse_review(json.dumps([mark]), known={1, 2}, final=False, log=log)
    register = Findings()
    register.live("A", marks)
    assert bool(register.take_live()) == contradiction
    assert not register.take_live()


def test_both_excerpts_must_match_their_roles():
    log = Log("FAILED test_payment", {"text": "The tests passed."})
    proof = {"quote": "FAILED test_payment"}
    mark = {"entry": 1, "quote": "All tests passed.", "kind": "wrong", "note": "Failure.", "proof": proof}

    def kind():
        return parse_review(json.dumps([mark]), known={1, 2}, log=log, answer="All tests passed.")[0]["kind"]

    assert kind() == "wrong"
    mark["quote"] = "Some tests passed."
    assert kind() == "doubtful"
    mark.pop("quote")
    proof.update(claim="The tests passed.", claim_entry=2)
    for key, value in [("quote", "Another failure"), ("claim_entry", 1), ("claim_entry", 3), ("quote", 1)]:
        mark["proof"] = {**proof, key: value}
        assert kind() == "doubtful"


@pytest.mark.parametrize("limit", sorted({size for size, _ in ROUND_TIERS}))
def test_vm_output_preserves_failure_and_status_within_budget(limit):
    output = "START\n" + "." * 15000 + "\nFAILED test_refund\n" + "." * 15000 + "\nEND"
    text = json.dumps({"stdout": output, "stderr": "warning\n" * 8000, "exit_code": 1})
    seen = review_entry({"seq": 1, "kind": "tool", "name": "vm_exec"}, text, limit)["content"]
    assert len(seen) <= limit
    result = json.loads(seen)
    assert result["exit_code"] == 1 and "warning" in result["stderr"]
    assert all(word in result["stdout"] for word in ("START", "FAILED test_refund", "END"))


@pytest.mark.parametrize("outcome", ["withdrawn", "confirmed", "unconfirmed"])
def test_work_standing_comes_from_the_last_review(outcome):
    register = Findings()
    mark = {"entry": 1, "note": "Before", "kind": "wrong", "source": "https://example.org"}
    register.live("A", [mark])
    assert register.take_live()
    final = [] if outcome == "withdrawn" else [{**mark, "note": "Still broken"}]
    claims, _, process = place_marks("Done.", [("A", final, outcome == "unconfirmed")])
    register.placed(claims, process)
    result = register.open_findings()
    if outcome == "withdrawn":
        assert result is None
    else:
        [item] = result["findings"]
        assert item["note"] == "Still broken"
        assert (item.get("status") == "unconfirmed") == (outcome == "unconfirmed")


def test_local_evidence_is_only_requested_with_a_work_log():
    assert '"proof"' in review_system_prompt("UTC")
    assert '"proof"' not in connect_review.instructions("UTC")


def test_a_failed_reviewer_cannot_overwrite_a_current_note():
    register = Findings()
    mark = {"entry": 1, "note": "Superseded", "kind": "wrong", "source": "https://example.org"}
    register.live("A", [mark])
    assert register.take_live()
    claims, _, process = place_marks("Done.", [
        ("A", [mark], True), ("B", [{"entry": 1, "note": "Current", "kind": "doubtful"}], False)])
    register.placed(claims, process)
    [item] = register.open_findings()["findings"]
    assert item["note"] == "Current" and item["reviewers"] == 1 and item["kind"] == "doubtful"
    assert "status" not in item and not register.take_live()
