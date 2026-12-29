import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { foreignReview } from "../../connect/foreign_review.mjs";
import { placeMarks, readMarks, readSummary } from "../../connect/marks.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";
import { readRound } from "../../connect/rounds.mjs";

const { answers, cases, model, summaries } = JSON.parse(fs.readFileSync("tests/fixtures/connect_marks.json", "utf8"));

test("a review is read and placed exactly as consens' own reviewers' (tests/test_connect_marks.py)", () => {
  for (const { answer, reply, ...expected } of cases) {
    const marks = readMarks(reply);
    assert.deepEqual(marks ? { marks, ...placeMarks(answers[answer], model, marks) } : { marks }, expected, reply);
  }
});

test("so is what a reviewer says about the whole, and what signs in somewhere is no part of it", () => {
  for (const { reply, summary } of summaries) assert.equal(readSummary(reply), summary, reply);
  assert.equal(readSummary(JSON.stringify({ marks: [], summary: `See ${KEYED}` })), `See ${OPEN}`);
  const [reviewer, silent] = foreignReview({ reviewers: [{ provider: "gemini", status: "completed", summary: `See ${KEYED}` }, { provider: "deepseek", status: "completed", summary: { a: 1 } }] }, "").reviewers;
  assert.deepEqual([reviewer.summary, "summary" in silent], [`See ${OPEN}`, false]);
});

const KEYED = "https://example.org/study?page=2&sig=sample1234567890";
const OPEN = "https://example.org/study?page=2&sig=[removed]";

test("what a reviewer writes is kept without what signs in somewhere, whichever way it comes", () => {
  const answer = "The study is there. See https://example.org/mine?sig=sample0987654321 for more.";
  const said = { kind: "wrong", note: `Shown at ${KEYED} password: hunter2hunter2`, source: KEYED };
  const [placed, lost] = readMarks(JSON.stringify({ marks: [{ ...said, quote: "The study is there" }, { ...said, quote: `Not there, ${KEYED}` }] }));
  assert.deepEqual([placed.source, placed.note], [OPEN, `Shown at ${OPEN} password: [removed]`]);
  const { claims, unplaced } = placeMarks(answer, "OpenAI", [placed, lost]);
  assert.deepEqual([claims.length, unplaced[0].quote], [1, `Not there, ${OPEN}`]);
  // The answer's own words are found as they stand there.
  assert.equal(placeMarks(answer, "OpenAI", readMarks(JSON.stringify({ marks: [{ ...said, quote: "https://example.org/mine?sig=sample0987654321" }] }))).claims.length, 1);

  const log = { place: () => ({ step: "x" }), holds: () => true };
  const round = readRound(JSON.stringify({ marks: [{ ...said, entry: 1 }], halt: { entry: 1, kind: "harm", quote: "x", reason: `It sends ${KEYED} away` } }), log);
  assert.deepEqual([round.marks[0].source, round.halt.reason], [OPEN, `It sends ${OPEN} away`]);

  const foreign = foreignReview({
    reviewers: [{ provider: "gemini", status: "failed", failure: { code: "x", error: KEYED } }],
    claims: [{ anchor: "The study is there.", kind: "wrong", dissent: [{ ...said, target: `Elsewhere ${KEYED}`, quote: KEYED, check_question: `Is ${KEYED} right?` }] }],
    unplaced: [{ ...said, target: "https://example.org/mine?sig=sample0987654321", quote: KEYED }],
  }, answer);
  assert.ok(!JSON.stringify(foreign).includes("sample1234567890"), JSON.stringify(foreign));
  assert.deepEqual([foreign.claims[0].dissent[0].source, foreign.unplaced[0].target], [OPEN, "https://example.org/mine?sig=sample0987654321"]);
});

test("introductory words keep the whole list, including marks after the first", () => {
  const mark = { quote: "Text", kind: "doubtful", note: "Alt" };
  const more = { ...mark, note: "Neu" };
  assert.deepEqual(readMarks(`Review: [${JSON.stringify(mark)},${JSON.stringify(more)},] Done.`), [mark, more]);
  assert.deepEqual(readMarks(JSON.stringify({ marks: [null, mark] })), [mark]);
  assert.deepEqual(readMarks('{"marks":[]}'), []);
});

test("Claude's final text blocks can hold the report before the sources in result", () => {
  const mark = { quote: "The tower opened in 1925.", kind: "doubtful", note: "Check the year." };
  const report = JSON.stringify({ marks: [mark], summary: "Check the year." });
  const sources = "\nSources:\n- [2026 Report](https://example.org/year)\n- [1](https://example.org/1)";
  const answer = (result, review = true) => {
    let done;
    const turn = new ClaudeTurn({ review, workspace: "/chat", emit() {}, finish: event => { done = event; } });
    const assistant = (...content) => turn.message({ type: "assistant", message: { id: "final", content } });
    assistant({ type: "text", text: '{"marks":[]}' }, { type: "tool_use", id: "web", name: "WebSearch", input: {} });
    assistant({ type: "thinking", thinking: '{"marks":[]}' }, { type: "text", text: report });
    turn.message({ type: "assistant", parent_tool_use_id: "web", message: { content: [{ type: "text", text: '{"marks":[]}' }] } });
    assistant({ type: "text", text: sources });
    turn.message({ type: "result", subtype: "success", result });
    return done.text;
  };
  for (const result of [sources, "", report + sources]) {
    const text = answer(result);
    assert.deepEqual(readMarks(text), [mark]);
    assert.equal(readSummary(text), "Check the year.");
  }
  assert.equal(readMarks(answer('{"marks":[')), null);
  assert.equal(answer(sources, false), sources);
});

test("quoted step numbers identify work only if the reviewer saw the step", () => {
  const read = entry => readMarks(JSON.stringify({ marks: [{ entry, kind: "wrong", note: "Check the result." }] }), number => number === 3);
  for (const entry of ["3", " #3 "]) assert.deepEqual(read(entry), [{ entry: 3, kind: "doubtful", note: "Check the result." }]);
  for (const entry of ["#4", "3rd", "3.0", "3e0", true]) assert.equal(read(entry), null);
});

test("broken or competing verdicts cannot clear an answer", () => {
  for (const reply of [
    '{"marks":[null]}', '{"marks":[{"quote":"Text","kind":"wrong"}]}',
    '{"marks":[1],"marks":[]}', '{"marks":[1],"m\\u0061rks":[]}',
    '[] {"marks":[]}', '{"marks":[]} []', '{"marks":[]} {"marks":[',
    'Review: [{"marks":[]}', 'Review: [{"marks":[]}]',
    'Review: [null,{"marks":[]}]', '{"marks":[]} [null]',
    '{"marks":[]} {"summary":"problem", "marks":[', 'Review: [] {"marks":[]}',
  ]) assert.equal(readMarks(reply), null, reply);
});

test("a shortened quote must identify one passage through all its parts", () => {
  const mark = { quote: "Anfang … Mitte … Ende", kind: "wrong", note: "Alt" };
  for (const answer of ["Anfang ohne Ende.", "Anfang Ende Mitte.", "Anfang Anfang Mitte Ende.", "Anfang Mitte Ende Ende."]) {
    assert.equal(placeMarks(answer, model, [mark]).unplaced.length, 1, answer);
  }
  assert.equal(placeMarks("Anfang Mitte Mitte Ende.", model, [mark]).claims.length, 1);
});
