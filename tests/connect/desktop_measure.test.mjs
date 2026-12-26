import assert from "node:assert/strict";
import test from "node:test";

import { sameFamily, steadyFamily } from "../../desktop/tests/measure.mjs";

const shell = { pid: 10, parent: 1, name: "consens" };
const node = { pid: 11, parent: 10, name: "consens-connect" };
const helper = { pid: 12, parent: 11, name: "sysctl" };
const pause = async () => {};

test("the budget takes its baseline only after a short-lived grandchild is gone", async () => {
  const reads = [[shell, node, helper], [shell, node], [shell, node]];
  assert.deepEqual(await steadyFamily(shell.pid, () => reads.shift(), pause), [shell, node]);
  assert.equal(reads.length, 0);
});

test("a persistent third process counts, even with conhost in its arguments", async () => {
  const extra = { ...helper, name: "other --file conhost.exe" };
  const all = [shell, node, extra];
  const measured = await steadyFamily(shell.pid, () => all, pause);
  assert.deepEqual(measured, all);
  assert.equal(sameFamily([shell, node], measured), false);
  assert.equal(sameFamily(measured, [shell, extra, node]), true);
});

test("a changing tree, a missing app and a failed process listing cannot pass as idle", async () => {
  let pid = node.pid;
  await assert.rejects(steadyFamily(shell.pid, () => [shell, { ...node, pid: pid++ }], pause), /did not settle/);
  await assert.rejects(steadyFamily(shell.pid, () => [], pause), /did not settle/);
  await assert.rejects(steadyFamily(shell.pid, () => { throw new Error("ps failed"); }, pause), /ps failed/);
});
