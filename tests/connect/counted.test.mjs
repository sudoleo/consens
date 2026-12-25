import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { countPlaces } from "../../connect/counted.mjs";

const cases = JSON.parse(fs.readFileSync(new URL("../fixtures/review_places.json", import.meta.url), "utf8"));

test("the programme counts a check's notes as the chat does", () => {
  for (const { name, audit, open } of cases) {
    const corrected = (audit.feedback?.findings || []).filter(({ state }) => state === "corrected").length;
    assert.deepEqual(countPlaces(audit), { open, total: open + corrected }, name);
  }
});

test("an odd record has no notes, and work without a place stands for itself", () => {
  for (const audit of [undefined, null, {}, { claims: null, feedback: [] }, { claims: ["x", { dissent: "x" }] }]) assert.deepEqual(countPlaces(audit), { open: 0, total: 0 });
  const note = { model: "OpenAI", kind: "wrong", note: "No." };
  assert.equal(countPlaces({ process: [{ ...note, mark: 1 }, { ...note, mark: 2 }], claims: [{ anchor: "A.", dissent: [{ ...note, mark: 1 }] }] }).open, 3);
});
