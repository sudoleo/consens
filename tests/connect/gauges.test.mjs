import assert from "node:assert/strict";
import { test } from "node:test";

import { Gauges } from "../../connect/gauges.mjs";
import { Strain } from "../../connect/strain.mjs";
import { computer } from "./helpers.mjs";
import { TOTAL, WELL } from "./struggles.mjs";

const GB = 1024 ** 3;

/** Two cores whose busy share the test sets, a clock that waiting moves, and a sensor with made-up readings. */
function made({ seen = WELL, disk = { bavail: 412 * GB, bsize: 1, blocks: 1000 * GB }, cores = 2 } = {}) {
  const state = { now: 1_000_000, busy: 0.25, seen, disk, looks: 0, waits: 0, spent: { idle: 0, user: 0 } };
  const pass = (ms) => { state.now += ms; state.spent.idle += ms * (1 - state.busy); state.spent.user += ms * state.busy; };
  const strain = new Strain({ platform: "darwin", clock: () => state.now, read: async () => { state.looks += 1; return state.seen; } });
  const gauges = new Gauges({ strain, clock: () => state.now, cpus: () => Array.from({ length: cores }, () => ({ times: { ...state.spent, nice: 0, sys: 0, irq: 0 } })),
    disk: async () => { if (!state.disk) throw new Error("gone"); return state.disk; },
    wait: async (ms) => { if (ms === 400) { state.waits += 1; pass(ms); } else await new Promise(() => {}); } });
  return { state, gauges, strain, pass };
}

test("the processor is told over all cores and a few seconds, not for one moment", async () => {
  const { state, gauges, pass } = made();
  assert.equal(await gauges.cpu(), 0.75, "the first one waits a moment for something to compare with");
  assert.equal(state.waits, 1);
  pass(2000);
  state.busy = 1;
  pass(2000);
  const said = await gauges.cpu();
  assert.equal(state.waits, 1, "and none after that");
  assert.ok(said > 0.3 && said < 0.5, String(said));
  pass(60_000);
  await gauges.cpu();
  assert.equal(state.waits, 2, "what is a minute old counts no more");
  assert.equal(await made({ cores: 0 }).gauges.cpu(), null);
});

test("the memory is what the system calls available, and only its own warning makes it short", async () => {
  const { state, gauges, pass } = made({ seen: { ...WELL, free: 0.06 * TOTAL } });
  assert.deepEqual(await gauges.memory(), { free: Math.round(0.06 * TOTAL), total: TOTAL, state: "good" });
  await gauges.memory();
  assert.equal(state.looks, 1, "a look that is fresh is not taken again");
  state.seen = { ...WELL, free: 0.48 * TOTAL, warned: 4 };
  pass(6000);
  assert.equal((await gauges.memory()).state, "critical");
  const mute = made({ seen: null });
  assert.equal(await mute.gauges.memory(), null);
});

test("the disk is only short where hardly anything is left, whatever its size", async () => {
  const at = async (free, total) => (await made({ disk: { bavail: free * GB, bsize: 1, blocks: total * GB } }).gauges.disk()).low;
  assert.deepEqual([await at(412, 1000), await at(60, 4000), await at(9, 1000), await at(9, 64), await at(5, 64)], [false, false, true, false, true]);
  assert.equal(await made({ disk: null }).gauges.disk(), null);
});

test("a disk that does not answer keeps the others from nobody", async () => {
  const { strain } = made();
  const gauges = new Gauges({ strain, disk: () => new Promise(() => {}), patience: 20 });
  const said = await gauges.now();
  assert.equal(said.disk, null);
  assert.equal(typeof said.cpu, "number");
});

test("everybody who asks at the same time gets the one answer", async () => {
  const { state, gauges, pass } = made();
  const [one, two] = await Promise.all([gauges.now(), gauges.now()]);
  assert.equal(one, two);
  assert.deepEqual([state.looks, state.waits], [1, 1]);
  assert.equal(await gauges.now(), one);
  pass(2000);
  assert.notEqual(await gauges.now(), one);
});

test("the page gets numbers alone, without a signature and in a few bytes", async (t) => {
  const { server } = await computer(t);
  const { status, json } = await server.ask("GET", "/load");
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(json), ["cpu", "memory", "disk", "easy"]);
  assert.deepEqual(Object.keys(json.memory), ["free", "total", "state"]);
  assert.deepEqual(Object.keys(json.disk), ["free", "total", "low"]);
  assert.deepEqual(json.easy, { on: false, times: 0, ms: 0 });
  assert.ok(JSON.stringify(json).length < 250);
});
