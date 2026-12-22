import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { placeMarks, readMarks } from "../../connect/marks.mjs";

const { answers, cases, model } = JSON.parse(fs.readFileSync("tests/fixtures/connect_marks.json", "utf8"));

test("a review is read and placed exactly as consens' own reviewers' (tests/test_connect_marks.py)", () => {
  for (const { answer, reply, ...expected } of cases) {
    const marks = readMarks(reply);
    assert.deepEqual(marks ? { marks, ...placeMarks(answers[answer], model, marks) } : { marks }, expected, reply);
  }
});
