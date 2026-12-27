/** What the checks with the real programs measure, and the budget for processor time of the idle app (docs/connect.md "Budget"). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { tempDir } from "./helpers.mjs";
import { processorLimit, usageOf } from "../../desktop/tests/measure.mjs";

const allows = (app, bare) => app <= processorLimit(2, bare, { shared: true });

test("a quiet machine keeps the limit as it is", () => {
  for (const bare of [0, 0.08, 0.11]) assert.equal(processorLimit(2, bare, { shared: true }), 2);
  assert.ok(!allows(2.1, 0.1));
});

test("a slowed machine is not taken for a slow app, by what the Macs of the CI measured", () => {
  for (const [app, bare] of [[3.62, 0.38], [2.41, 0.21], [3.27, 0.38], [3.23, 0.49], [2.12, 0.4], [3.6, 0.35]]) assert.ok(allows(app, bare), `${app} beside ${bare}`);
});

test("an app that takes far more than the machine explains is found there too", () => {
  assert.ok(!allows(7, 0.38));
  assert.ok(!allows(8.5, 3));
});

test("a machine of one's own has no excuse", () => {
  assert.equal(processorLimit(1, 0.5, { shared: false }), 1);
});

test("Linux tells what a program takes in files, whatever its name, and nothing of one that has ended", (t) => {
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, "7"));
  fs.writeFileSync(path.join(root, "7", "status"), "Name:\ta) b\nVmPeak:\t  900000 kB\nVmRSS:\t   51200 kB\n");
  fs.writeFileSync(path.join(root, "7", "stat"), "7 (a) b (c) S 1 7 7 0 -1 4194560 100 0 0 0 150 25 9 9 20 0 1 0 100 0 0\n");
  assert.deepEqual(usageOf(7, root), { memory: 50, seconds: 1.75 });
  assert.deepEqual(usageOf(8, root), { memory: 0, seconds: 0 });
});
