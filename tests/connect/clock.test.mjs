/** Alarms over a restart, a computer that slept, a clock that was set and a disk that takes nothing. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { Clock, GRACE, zoneNow } from "../../connect/clock.mjs";

const HOUR = 3600_000;

/** A clock of its own whose time only moves when the test says so. */
function fixture(t, { file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "clock-")), "clock.json"), at = 1_000_000_000_000 } = {}) {
  const time = { now: at, zone: "Europe/Berlin" };
  const heard = [];
  const logged = [];
  const open = (kinds = ["task"]) => {
    const clock = new Clock({ file, now: () => time.now, zone: () => time.zone, log: (event, more) => logged.push([event, more.error]) });
    for (const kind of kinds) {
      clock.on(kind, {
        ring: ({ id, late, data }) => heard.push(["ring", id, late, data]),
        missed: ({ id, late }) => heard.push(["missed", id, late]),
        turned: () => heard.push(["turned"]),
      });
    }
    t.after(() => clock.stop());
    clock.start();
    return clock;
  };
  return { file, time, heard, logged, open, go: (clock, by) => { time.now += by; clock.check(); } };
}

test("an alarm rings once, at its time, with what it was given", (t) => {
  const { time, heard, open, go } = fixture(t);
  const clock = open();
  clock.set({ id: "a", kind: "task", at: time.now + HOUR, data: { chat: "x" } });
  go(clock, HOUR - 1);
  assert.deepEqual(heard, []);
  go(clock, 1);
  go(clock, 1000);
  assert.deepEqual(heard, [["ring", "a", 0, { chat: "x" }]]);
  assert.equal(clock.get("a"), null);
});

test("of a kind that says itself when it is done an alarm stays until then, over a restart too, and rings once meanwhile", async (t) => {
  const { file, time } = fixture(t);
  const heard = [];
  const open = () => {
    const clock = new Clock({ file, now: () => time.now, zone: () => "Europe/Berlin" });
    clock.on("own", { stays: true, ring: ({ id }) => { heard.push(id); return new Promise((done) => { clock.done = done; }); }, missed: ({ id }) => heard.push(`missed ${id}`) });
    t.after(() => clock.stop());
    clock.start();
    return clock;
  };
  const first = open();
  first.set({ id: "a", kind: "own", at: time.now, grace: HOUR });
  first.check();
  first.check();
  assert.deepEqual([heard, first.busy], [["a"], true]);
  first.done();
  await new Promise(setImmediate);
  assert.equal(first.busy, false);
  first.check();
  assert.deepEqual(heard, ["a"]);
  first.stop();
  const second = open();
  assert.deepEqual(heard, ["a", "a"], "nobody said that it was done");
  // Set anew from within it rings again.
  second.set({ id: "a", kind: "own", at: time.now, grace: HOUR });
  second.check();
  assert.equal(heard.length, 3);
  second.drop("a");
  second.stop();
  open();
  assert.equal(heard.length, 3);
});

test("it is on time without anybody asking", async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "clock-")), "clock.json");
  const clock = new Clock({ file });
  t.after(() => clock.stop());
  clock.start();
  const at = Date.now() + 60;
  const { late } = await new Promise((ring) => {
    clock.on("task", { ring });
    clock.set({ id: "a", kind: "task", at });
  });
  assert.ok(late >= 0 && late < 2000, `${late} ms late`);
});

test("it outlives the program, and rings when that comes back in time", (t) => {
  const { time, heard, open } = fixture(t);
  const first = open();
  first.set({ id: "a", kind: "task", at: time.now + HOUR });
  first.stop();
  time.now += HOUR + GRACE;
  open();
  assert.deepEqual(heard, [["ring", "a", GRACE, null]]);
});

test("what is later than it may be is missed, once, and never made up for", (t) => {
  const { time, heard, open, go } = fixture(t);
  const clock = open();
  clock.set({ id: "late", kind: "task", at: time.now + HOUR });
  clock.set({ id: "soon", kind: "task", at: time.now + HOUR, grace: 60_000 });
  clock.set({ id: "patient", kind: "task", at: time.now + HOUR, grace: 24 * HOUR });
  // The lid was closed.
  go(clock, HOUR + GRACE + 1);
  go(clock, 1);
  assert.deepEqual(heard, [["missed", "late", GRACE + 1], ["missed", "soon", GRACE + 1], ["ring", "patient", GRACE + 1, null]]);
});

test("a program that dies while it rings does not ring again", (t) => {
  const { file, time, heard, open, go } = fixture(t);
  const clock = open([]);
  let left;
  clock.on("task", { ring: () => { left = JSON.parse(fs.readFileSync(file, "utf8")).alarms; } });
  clock.set({ id: "a", kind: "task", at: time.now + 1 });
  go(clock, 1);
  assert.deepEqual(left, []);
  clock.stop();
  open();
  assert.deepEqual(heard, []);
});

test("one can be moved and dropped, also by another that rings first", (t) => {
  const { time, heard, open, go } = fixture(t);
  const clock = open([]);
  clock.on("task", { ring: ({ id }) => { heard.push(id); clock.drop("b"); clock.set({ id: "c", kind: "task", at: time.now + HOUR }); } });
  for (const [index, id] of ["a", "b", "c"].entries()) clock.set({ id, kind: "task", at: time.now + 1 + index });
  assert.deepEqual(clock.of("task").map(({ id }) => id), ["a", "b", "c"]);
  go(clock, 10);
  assert.deepEqual(heard, ["a"]);
  assert.deepEqual(clock.of("task").map(({ id }) => id), ["c"]);
});

test("one that fails does not keep the others from ringing", async (t) => {
  const { time, heard, logged, open, go } = fixture(t);
  const clock = open([]);
  clock.on("bad", { ring: () => { throw Object.assign(new Error("no"), { code: "broken" }); } });
  clock.on("worse", { ring: async () => { throw Object.assign(new Error("no"), { code: "later" }); } });
  clock.on("task", { ring: ({ id }) => heard.push(id) });
  for (const [index, kind] of ["bad", "worse", "task"].entries()) clock.set({ id: kind, kind, at: time.now + index });
  go(clock, 5);
  await new Promise(setImmediate);
  assert.deepEqual(heard, ["task"]);
  assert.deepEqual(logged, [["alarm_failed", "broken"], ["alarm_failed", "later"]]);
});

test("a clock that was set back and another time zone are told before anything rings", (t) => {
  const { time, heard, open, go } = fixture(t);
  const clock = open();
  clock.set({ id: "a", kind: "task", at: time.now + HOUR });
  go(clock, -30_000);
  assert.deepEqual(heard, [], "a clock is corrected by seconds all the time");
  go(clock, -HOUR);
  assert.deepEqual(heard.splice(0), [["turned"]]);
  time.zone = "America/New_York";
  go(clock, 2 * HOUR + 30_000);
  assert.deepEqual(heard.splice(0), [["turned"], ["ring", "a", 0, null]]);
  clock.set({ id: "b", kind: "task", at: time.now + HOUR });
  clock.stop();
  time.zone = "Asia/Tokyo";
  open();
  assert.deepEqual(heard, [["turned"]], "also when the computer travelled while this program was off");
});

test("a full disk refuses a new alarm and leaves the one before", (t) => {
  const { time, open } = fixture(t);
  const clock = open();
  clock.set({ id: "a", kind: "task", at: time.now + HOUR });
  clock.save = () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
  assert.throws(() => clock.set({ id: "a", kind: "task", at: time.now + 2 * HOUR }), { code: "ENOSPC" });
  assert.throws(() => clock.set({ id: "b", kind: "task", at: time.now + 2 * HOUR }), { code: "ENOSPC" });
  assert.deepEqual(clock.of("task").map(({ id, at }) => [id, at - time.now]), [["a", HOUR]]);
});

test("one that cannot be crossed out does not ring until it can", (t) => {
  const { time, heard, open, go } = fixture(t);
  const clock = open();
  clock.set({ id: "a", kind: "task", at: time.now + 1 });
  const { save } = clock;
  clock.save = () => { throw Object.assign(new Error("io"), { code: "EIO" }); };
  go(clock, 1);
  assert.deepEqual(heard, []);
  assert.ok(clock.timer._idleTimeout >= 30_000, "it does not try without end");
  clock.save = save;
  go(clock, HOUR);
  assert.deepEqual(heard, [["ring", "a", HOUR, null]]);
});

test("a damaged file is an empty one, and an alarm of a kind nobody knows stays for a while", (t) => {
  const { file, time, heard, open, go } = fixture(t);
  fs.writeFileSync(file, "{\"alarms\": [");
  const clock = open();
  clock.set({ id: "a", kind: "newer", at: time.now + 1 });
  go(clock, HOUR);
  assert.ok(clock.get("a"));
  go(clock, 31 * 24 * HOUR);
  assert.equal(clock.get("a"), null);
  assert.deepEqual(heard, []);
  fs.writeFileSync(file, JSON.stringify({ alarms: [null, 7, { id: "../x", kind: "task", at: 1 }, { id: "b", kind: "task", at: "soon" }] }));
  clock.stop();
  assert.deepEqual(open().of("task"), []);
});

test("nonsense is no alarm", (t) => {
  const clock = fixture(t).open();
  for (const alarm of [{ id: "a b", kind: "task", at: 1 }, { id: "a", kind: "", at: 1 }, { id: "a", kind: "task", at: NaN }, { id: "a", kind: "task", at: 1, grace: Infinity }]) assert.throws(() => clock.set(alarm), { code: "bad_alarm" });
});

test("the time zone is one a date can be told in, and a chosen one stays", () => {
  const before = process.env.TZ;
  assert.doesNotThrow(() => new Intl.DateTimeFormat("en", { timeZone: zoneNow() }));
  process.env.TZ = "Asia/Tokyo";
  assert.equal(zoneNow(), "Asia/Tokyo");
  if (before === undefined) delete process.env.TZ;
  else process.env.TZ = before;
});

test("the system zone stays readable with and without Temporal", t => {
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  delete process.env.TZ;
  const system = zoneNow();
  assert.ok(system);
  assert.doesNotThrow(() => new Intl.DateTimeFormat("en", { timeZone: system }));
  if (globalThis.Temporal) {
    assert.equal(system, Temporal.Now.timeZoneId());
    t.mock.property(globalThis, "Temporal", undefined);
  }
  assert.equal(zoneNow(), Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test("what is dropped stays quiet and says whether that is written down, which it makes up for", (t) => {
  const { file, time, heard, open, go } = fixture(t);
  const clock = open();
  clock.set({ id: "a", kind: "task", at: time.now + HOUR });
  const { save } = clock;
  clock.save = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  assert.deepEqual([clock.drop("a"), clock.drop("a"), clock.get("a")], [false, false, null]);
  const left = () => JSON.parse(fs.readFileSync(file, "utf8")).alarms.length;
  go(clock, HOUR);
  assert.deepEqual([heard, left()], [[], 1]);
  clock.save = save;
  go(clock, 30_000);
  assert.deepEqual([heard, left()], [[], 0]);
  assert.equal(clock.drop("a"), true);
});
