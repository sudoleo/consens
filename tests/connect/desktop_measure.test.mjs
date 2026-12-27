import assert from "node:assert/strict";
import test from "node:test";

import { programMemory, sameFamily, steadyFamily } from "../../desktop/tests/measure.mjs";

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

test("Linux measures the provider and its children from one ps snapshot without a desktop helper", async () => {
  let calls = 0;
  const execute = async (command, args) => {
    calls++;
    assert.equal(command, "/bin/ps");
    assert.deepEqual(args, ["-axo", "pid=,ppid=,pgid=,rss="]);
    return { stdout: " 12 11 12 512\n 20 1 20 8192\n 11 10 10 2048\n 10 1 10 1024\n" };
  };
  assert.equal(await programMemory(10, { platform: "linux", execute }), 3.5);
  assert.equal(calls, 1);
});

test("a missing Linux program or failed ps cannot be reported as zero memory", async () => {
  const platform = "linux";
  await assert.rejects(programMemory(10, { platform, execute: async () => ({ stdout: "11 1 10 512" }) }), /Missing provider process 10/);
  await assert.rejects(programMemory(10, { platform, execute: async () => { throw new Error("ps failed"); } }), /ps failed/);
});

test("the Linux provider probe sees a running Node on the system process list", { skip: process.platform === "win32" }, async () => {
  assert.ok(await programMemory(process.pid, { platform: "linux" }) > 0);
});
