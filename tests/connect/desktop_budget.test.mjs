/** The budget for processor time of the idle app (docs/connect.md "Budget"). */
import assert from "node:assert/strict";
import test from "node:test";

import { processorLimit } from "../../desktop/tests/measure.mjs";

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
