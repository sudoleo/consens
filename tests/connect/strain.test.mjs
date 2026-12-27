import assert from "node:assert/strict";
import { test } from "node:test";

import { Strain, judge, readLinux, readMac, reader } from "../../connect/strain.mjs";

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const TOTAL = 32 * GB;
const good = { total: TOTAL, free: 0.5 * TOTAL, warned: 1, swap: GB, disk: 100 * GB, load: 0.5 };
/** Readings `step` apart, each a change to the one before. */
const trail = (step, ...all) => all.map((one, i) => ({ ...good, ...one, at: i * step }));

/** A computer whose readings and clock the test sets. */
function computer(first = good, more = {}) {
  const now = { at: 1_000_000, seen: { ...first }, looks: [] };
  const strain = new Strain({ platform: "darwin", read: async () => (now.seen instanceof Error ? Promise.reject(now.seen) : now.seen), clock: () => now.at, onLook: ({ name, calm }) => { now.looks.push([name, calm]); }, ...more });
  const after = async (seconds, seen = {}) => {
    now.at += seconds * 1000;
    now.seen = seen instanceof Error ? seen : { ...now.seen, ...seen };
    await strain.look();
    return strain.name;
  };
  return { now, strain, after };
}

test("what this program's own Mac said while it struggled is read as tight, though 44 percent were free", () => {
  const text = "kern.memorystatus_level: 44\nkern.memorystatus_vm_pressure_level: 2\nvm.swapusage: total = 6144.00M  used = 5698.88M  free = 445.12M  (encrypted)\n";
  const seen = readMac(text, { total: TOTAL, disk: 188 * GB });
  assert.deepEqual([seen.free / TOTAL, seen.warned, Math.round(seen.swap / MB), seen.disk], [0.44, 2, 5699, 188 * GB]);
  assert.equal(judge([{ ...seen, load: 1.2, at: 0 }]).level, 1);
  assert.equal(readMac(text.replaceAll(".", ",").replace(/kern,/g, "kern.").replace("vm,", "vm."), { total: TOTAL }).swap, seen.swap, "a German system writes its numbers with a comma");
});

test("a swap file that is nearly full says nothing as long as it does not grow", () => {
  const full = { swap: 5.7 * GB };
  assert.deepEqual(judge(trail(5000, full, full, full, full)), { level: 0, sudden: false, calm: true });
  assert.deepEqual(judge(trail(5000, { ...full, warned: 2 }, { ...full, warned: 2 }, { ...full, warned: 2 })), { level: 1, sudden: false, calm: true });
});

test("a swap that grows is tight, and with the system's own warning and at speed critical", () => {
  const grows = (rate, more = {}) => judge(trail(5000, ...[0, 1, 2, 3].map((i) => ({ swap: GB + i * 5 * rate * MB, ...more }))));
  assert.equal(grows(5).level, 0);
  assert.equal(grows(20).level, 1);
  assert.equal(grows(80).level, 1, "without a warning the system still copes");
  assert.equal(grows(80, { warned: 2 }).level, 2);
  assert.equal(grows(5, { warned: 2, disk: 2 * GB }).level, 2, "there is hardly any room left to swap to");
  assert.equal(judge(trail(3000, { swap: GB, warned: 2 }, { swap: 2 * GB, warned: 2 })).level, 1, "one burst is no growth yet");
});

test("a test run with twelve processes is seen while it still gathers, before the system warns", async () => {
  // 16 GB of which half is free, and 600 MB more in use every second.
  const small = { total: 16 * GB, free: 8 * GB, warned: 1, swap: 0, disk: 50 * GB, load: 1 };
  const { after } = computer(small);
  assert.equal(await after(0), "good");
  const said = [];
  for (let i = 1; i <= 3; i += 1) said.push(await after(5, { free: 8 * GB - i * 5 * 600 * MB }));
  assert.deepEqual(said, ["tight", "tight", "tight"], "5 GB are left at the first look");
});

test("a program that takes a gulp and stops is nothing", async () => {
  const { after } = computer();
  await after(0);
  assert.equal(await after(5, { free: 0.35 * TOTAL }), "good");
  assert.equal(await after(5), "good");
});

test("a busy processor alone is no emergency; it only keeps a computer that struggles from counting as calm", () => {
  assert.equal(judge(trail(5000, { load: 9 }, { load: 9 }, { load: 9 })).level, 0);
  assert.equal(judge(trail(5000, { warned: 2, load: 9 }, { warned: 2, load: 9 }, { warned: 2, load: 9 })).calm, false);
});

test("Linux: its programs stand still for want of memory, or next to nothing is left", () => {
  const meminfo = (free, swap) => `MemTotal: ${32 * MB} kB\nMemAvailable: ${free * MB} kB\nSwapTotal: ${8 * MB} kB\nSwapFree: ${swap * MB} kB\n`;
  const pressure = (some, full) => `some avg10=${some} avg60=1.00 avg300=0.50 total=1\nfull avg10=${full} avg60=0.00 avg300=0.00 total=1\n`;
  const level = (...said) => judge([{ ...readLinux({ meminfo: meminfo(said[0], said[1]), pressure: said.length > 2 ? pressure(said[2], said[3]) : "" }, { total: 1 }), load: 0, at: 0 }]).level;
  assert.equal(level(10, 8, "0.00", "0.00"), 0);
  assert.equal(level(10, 8), 0, "a kernel without that file");
  assert.equal(level(10, 8, "14.20", "3.00"), 1);
  assert.equal(level(10, 8, "60.00", "31.00"), 2);
  assert.equal(level(1.5, 8, "0.00", "0.00"), 1);
  assert.equal(level(0.5, 0, "0.00", "0.00"), 2);
});

test("Windows: what it can still promise counts beside what is free, and is only asked for when memory runs low", async () => {
  const asked = [];
  const now = { free: 0.5 * TOTAL, at: 0, said: `${GB / 1024} ${40 * GB / 1024}\r\n` };
  const read = reader({ platform: "win32", total: TOTAL, free: () => now.free, clock: () => now.at, execute: async (command, args) => { asked.push(args.at(-1)); return { stdout: now.said }; } });
  now.at = 100_000;
  assert.equal(judge([{ ...await read(), at: 0 }]).level, 0);
  assert.equal(asked.length, 0);
  now.free = 0.15 * TOTAL;
  assert.equal(judge([{ ...await read(), at: 0 }]).level, 2, "2.5 percent of the commit are left");
  await read();
  assert.equal(asked.length, 1, "not with every look");
  now.at += 31_000;
  now.said = "";
  assert.equal(judge([{ ...await read(), at: 0 }]).level, 0, "without an answer nothing is claimed");
});

test("what cannot be read counts as good", async () => {
  assert.equal(judge([{ ...readMac("", { total: TOTAL }), load: 0, at: 0 }]).level, 0);
  assert.equal(judge([{ ...readLinux({}, { total: TOTAL }), load: 0, at: 0 }]).level, 0);
  const { after, now } = computer();
  assert.equal(await after(0, new Error("sysctl")), "good");
  assert.deepEqual(now.looks, []);
});

test("one bad look is a hiccup, a second one counts; critical counts at once", async () => {
  const { strain, after } = computer();
  await after(0);
  assert.equal(await after(5, { warned: 2 }), "good");
  assert.equal(strain.delay, 2000, "the second look comes soon");
  assert.equal(await after(2, { warned: 1 }), "good");
  assert.equal(await after(5, { warned: 2 }), "good");
  assert.equal(await after(2), "tight");
  assert.equal(await after(5, { warned: 4 }), "critical");
});

test("it is over only after a while, step by step, and heard of once more then", async () => {
  const { strain, now, after } = computer({ ...good, warned: 4 });
  assert.equal(await after(0), "critical");
  assert.equal(await after(3, { warned: 1 }), "critical");
  assert.equal(await after(5, { warned: 4 }), "critical");
  assert.equal(await after(3, { warned: 1 }), "critical", "it begins anew");
  assert.equal(await after(11), "tight");
  assert.equal(await after(5), "tight");
  assert.equal(await after(26), "tight");
  assert.equal(await after(5), "good");
  assert.equal(now.looks.at(-1)[0], "good");
  const { length } = now.looks;
  await after(60);
  assert.equal(now.looks.length, length, "nobody is told that all is well");
  assert.equal(strain.level, 0);
});

test("a Mac that stands at its warning for hours becomes calm, and stops being so once the swap grows", async () => {
  const { strain, after } = computer({ ...good, warned: 2, swap: 5.7 * GB });
  for (const wait of [0, 2, 5, 5]) await after(wait);
  assert.deepEqual([strain.name, strain.calm], ["tight", false]);
  for (let i = 0; i < 5; i += 1) await after(5);
  assert.deepEqual([strain.name, strain.calm], ["tight", true]);
  for (let i = 1; i <= 3; i += 1) await after(5, { swap: 5.7 * GB + i * 200 * MB });
  assert.equal(strain.calm, false);
});

test("sleep is no growth", async () => {
  const { after } = computer();
  await after(0);
  await after(5, { swap: GB });
  assert.equal(await after(3600, { swap: 9 * GB, free: 0.2 * TOTAL }), "good");
});

test("it looks seldom while nothing of ours is open, more often under work, and never twice at once", async () => {
  let busy = 0;
  let reads = 0;
  const strain = new Strain({ platform: "darwin", busy: () => busy, read: async () => { reads += 1; return good; } });
  assert.equal(strain.delay, 60_000);
  busy = 1;
  assert.equal(strain.delay, 15_000);
  busy = 2;
  assert.equal(strain.delay, 5000);
  strain.going = true;
  await Promise.all([strain.look(), strain.look()]);
  assert.equal(reads, 1);
  busy = 0;
  strain.next();
  const { due } = strain;
  busy = 2;
  strain.wake();
  assert.ok(strain.due < due - 50_000, "a question does not wait for the next look of an idle minute");
  strain.stop();
});

test("under pressure an idle computer waits between samples but a new answer brings the next one forward", async t => {
  let busy = 0;
  const strain = new Strain({ platform: "darwin", busy: () => busy, clock: () => 1000 });
  t.after(() => strain.stop());
  await strain.take({ ...good, warned: 2 });
  assert.equal(strain.delay, 2000);
  await strain.take({ ...good, warned: 2 });
  assert.equal(strain.delay, 15_000);
  await strain.take({ ...good, warned: 4 });
  assert.equal(strain.delay, 15_000);
  strain.going = true;
  strain.next();
  busy = 2;
  strain.wake();
  assert.equal(strain.due, 4000);
  busy = 1;
  assert.equal(strain.delay, 3000);
});
