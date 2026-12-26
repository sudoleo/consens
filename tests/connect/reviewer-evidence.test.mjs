import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { Findings } from "../../connect/along.mjs";
import { followUp } from "../../connect/corrections.mjs";
import { Mender, wanted } from "../../connect/mend.mjs";
import { Reviews, alongInstructions, reviewInstructions, reviewRequest } from "../../connect/review.mjs";
import { readRound } from "../../connect/rounds.mjs";
import { WorkLog } from "../../connect/worklog.mjs";

const cases = JSON.parse(fs.readFileSync("tests/fixtures/reviewer_evidence.json", "utf8"));
const logOf = (command, output) => {
  const log = new WorkLog({ folder: process.cwd() });
  log.add({ k: "tool", name: "command", state: "failed", command, output, exit_code: 1 });
  return log;
};

for (const [command, output, claim] of cases) {
  for (const plan of [false, true]) {
    for (const contradiction of [false, true]) {
      test(`${command}: ${plan ? "plan" : "statement"} ${contradiction ? "contradicted" : "in progress"}`, () => {
        const log = logOf(command, output);
        if (plan) log.add({ k: "plan", items: [{ content: command, status: contradiction ? "completed" : "in_progress" }] });
        else log.add({ k: "aside", text: contradiction ? claim : "I am reproducing the failure first." });
        log.take();
        const proof = { quote: output, claim_entry: 2, claim: plan ? command : claim };
        const { marks } = readRound(JSON.stringify([{ entry: 1, kind: "wrong", note: output, proof }]), log);
        const live = new Findings();
        live.heard("A", marks);
        assert.equal(live.take().length, Number(contradiction));
        assert.deepEqual(live.take(), []);
      });
    }
  }
}

const [command, output, claim] = cases[0];
const turn = { question: "Check it.", assistant_response: claim, agent_activity: [] };
const reviews = new Reviews({}, null);
const review = () => ({ audit: { reviewers: [{ provider_label: "A" }], feedback: wanted() } });
const mark = { entry: 1, note: output, kind: "wrong", proof: { quote: output, claim_entry: 2, claim } };
const done = (marks) => ({ k: "done", text: JSON.stringify({ marks }) });

test("only work and along receive local evidence, only along offers live checks", () => {
  const log = logOf(command, output);
  const local = done([{ ...mark, quote: claim }]);
  assert.doesNotMatch(reviewInstructions(), /"proof"/);
  assert.doesNotMatch(reviewRequest(turn, []), /test_payment/);
  assert.equal(reviews.ended(review(), local, turn).audit.claims[0].kind, "doubtful");
  assert.match(reviewInstructions(new Date(), "", true), /"proof"/);
  assert.match(reviewRequest(turn, [], log), /test_payment/);
  assert.equal(reviews.ended(review(), local, turn, log).audit.claims[0].kind, "wrong");
  assert.match(alongInstructions(), /"proof"/);
  log.add({ k: "note", text: claim });
  assert.equal(readRound(JSON.stringify([mark]), log).marks[0].kind, "doubtful");
  log.add({ k: "aside", text: claim });
  const forged = { ...mark, proof: { ...mark.proof, claim_entry: 3, quote: command } };
  assert.equal(readRound(JSON.stringify([forged]), log).marks[0].kind, "doubtful");
});

for (const outcome of ["confirmed", "withdrawn", "unconfirmed"]) {
  test(`Live work in the next message: ${outcome}`, () => {
    const log = logOf(command, output);
    log.add({ k: "aside", text: claim });
    const { marks } = readRound(JSON.stringify([mark]), log);
    const live = new Findings();
    live.heard("A", marks);
    assert.equal(live.take().length, 1);
    const result = outcome === "unconfirmed" ? { k: "failed" } : done(outcome === "withdrawn" ? [] : [{ ...mark, note: "Still broken." }]);
    const ended = reviews.ended(review(), result, turn, log, marks);
    const prepared = new Mender({}).prepare(turn, ended, { live });
    const text = followUp({ agent_review: prepared.review }, true);
    assert.equal(text.includes("Still broken."), outcome === "confirmed");
    assert.equal(text.includes("unconfirmed"), outcome === "unconfirmed");
    assert.equal(text.includes(output), outcome === "unconfirmed");
    if (outcome === "withdrawn") assert.equal(text, "");
  });
}
