/**
 * What may come between the time of a task and its question: a change, a pause,
 * sleep, a line that is away, a program that dies, a disk that takes nothing.
 * One rule holds through all of it: for each time at most one run, never after
 * its two hours, and never with words that count no more.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { GRACE } from "../../connect/clock.mjs";
import { afterEachChange } from "./each_change.mjs";
import { computer, fullDisk, question, sleep, tempDir, until } from "./helpers.mjs";
import { HOUR, MORNING, daily, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";

const iso = (at) => new Date(at).toISOString();
const once = (at) => ({ every: "once", at: iso(at) });
const hourly = { every: "hourly" };

/** Holds the next look at who is signed in until `free`: it can take its time. */
function held({ providers }) {
  const real = providers.fresh;
  const gate = {};
  const open = new Promise((resolve) => { gate.open = resolve; });
  const free = () => { providers.fresh = real; gate.open(); };
  providers.fresh = async (...args) => { providers.fresh = real; gate.waits = true; await open; return real.apply(providers, args); };
  return { waits: () => until(() => gate.waits), free, missed: () => !gate.waits };
}

// Changed or taken back meanwhile ------------------------------------------------

test("what is changed while a run is about to begin counts for that run already", async (t) => {
  const { app, plan, go, only, change, settled, drivers } = await planner(t);
  const { json: { task } } = await plan({ text: "hi today" });
  const look = held(app);
  go(MORNING);
  await look.waits();
  assert.equal((await change(task.id, { text: "hi tomorrow", when: once(MORNING + 24 * HOUR) })).status, 200);
  look.free();
  await sleep(40);
  assert.deepEqual([drivers.claude.log.length, (await only()).runs], [0, []]);
  go(MORNING + 24 * HOUR);
  await settled("done");
  assert.equal(drivers.claude.log.length, 1);
  assert.match(drivers.claude.log[0].text, /hi tomorrow/);
});

test("other words at the same time run at that time", async (t) => {
  const { app, plan, go, change, settled, drivers } = await planner(t);
  const { json: { task } } = await plan({ text: "hi one" });
  const look = held(app);
  go(MORNING);
  await look.waits();
  await change(task.id, { text: "hi two" });
  look.free();
  const { runs } = await settled("done");
  assert.deepEqual([runs.length, runs[0].due, drivers.claude.log.length], [1, iso(MORNING), 1]);
  assert.match(drivers.claude.log[0].text, /hi two/);
});

for (const [what, act, code] of [
  ["changed", ({ change }, id) => change(id, { text: "hi two" }), "task_changed"],
  ["paused", ({ server }, id) => server.ask("PATCH", `/planned/${id}`, { enabled: false }), "task_changed"],
  ["paused and resumed", async ({ server, change }, id) => { await server.ask("PATCH", `/planned/${id}`, { enabled: false }); await change(id, { enabled: true }); }, "task_changed"],
  ["of a browser that was taken away", ({ app, browser }) => app.access.removeDevice(browser.id), ""],
  ["slept through", ({ time }) => { time.now += GRACE + 60_000; }, "too_late"],
]) {
  test(`one that waits in line and is ${what} is not asked`, async (t) => {
    const setup = await planner(t);
    const { app, plan, go, settled, only, drivers } = setup;
    const { json: { task } } = await plan({ text: "hi one" });
    const { slots } = app.runs;
    const { takes } = slots;
    slots.takes = () => false;
    go(MORNING);
    const { chat } = await settled("running");
    await act(setup, task.id);
    slots.takes = takes;
    app.runs.next();
    await until(() => !app.runs.running.has(chat));
    const { runs } = await only();
    assert.deepEqual([drivers.claude.log.length, runs.length], [0, 1]);
    if (code) assert.deepEqual([runs[0].state, runs[0].code], code === "too_late" ? ["missed", code] : ["failed", code]);
  });
}

test("a task paused during opening contributes only its earlier dispatched run to history", async t => {
  const { app, browser, drivers, go, plan, server, settled } = await planner(t);
  await plan({ text: "scheduled question" });
  go(MORNING);
  const { id, chat } = await settled("done");
  app.runs.closeWarm();
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  let opening = false;
  drivers.claude.before = () => { opening = true; return gate.promise; };
  go(MORNING + 24 * HOUR);
  await until(() => opening);
  assert.equal((await server.ask("PATCH", `/planned/${id}`, { enabled: false })).status, 200);
  gate.resolve();
  await until(() => app.runs.idle);
  assert.equal(app.store.turn(chat, 2).error_code, "task_changed");
  assert.equal(drivers.claude.log.length, 1);
  const body = question(chat, "next", { model_id: "plan:chatgpt:gpt-test", project: { id: "", access: "own" } });
  await browser.send(server, "POST /agent", body);
  assert.equal(drivers.chatgpt.log[0].text.match(/scheduled question/g)?.length, 1);
});

test("what does not change the work itself does not hold it up", async (t) => {
  const { app, plan, go, settled, change, drivers } = await planner(t);
  const { json: { task } } = await plan();
  const { slots } = app.runs;
  const { takes } = slots;
  slots.takes = () => false;
  go(MORNING);
  await settled("running");
  await change(task.id, { mail: false, name: "Another name" });
  slots.takes = takes;
  app.runs.next();
  await settled("done");
  assert.equal(drivers.claude.log.length, 1);
});

// Late ----------------------------------------------------------------------------

test("two hours after its time nothing begins, however the line comes back", async (t) => {
  for (const [first, back] of [[MORNING, MORNING + 12 * HOUR], [MORNING + 1.95 * HOUR, MORNING + 3.9 * HOUR]]) {
    const { app, plan, go, settled, time, drivers } = await planner(t);
    let line = false;
    app.planned.online = () => line;
    await plan();
    go(first);
    await sleep(20);
    line = true;
    time.now = back;
    app.planned.linked();
    app.clock.check();
    const { runs } = await settled("missed");
    assert.deepEqual([runs[0].due, runs[0].code, drivers.claude.log.length], [iso(MORNING), "offline", 0]);
  }
});

test("after waking up only the newest of its times runs", async (t) => {
  const { app, plan, go, only, settled, drivers } = await planner(t);
  let line = false;
  app.planned.online = () => line;
  await plan({ when: hourly });
  go(MORNING);
  await sleep(20);
  line = true;
  go(MORNING + HOUR + 5000);
  await settled("done");
  go(MORNING + HOUR + 45_000);
  await sleep(30);
  assert.deepEqual((await only()).runs.map(({ state, due }) => [state, due]), [["done", iso(MORNING + HOUR)], ["missed", iso(MORNING)]]);
  assert.equal(drivers.claude.log.length, 1);
});

// A disk that takes nothing ----------------------------------------------------------

/** Nothing can be written to the list any more, not even in its place. */
function stuck(t, file) {
  const { openSync } = fs;
  const free = () => { fs.openSync = openSync; };
  t.after(free);
  fs.openSync = (name, flags = "r", ...rest) => {
    if (String(name).startsWith(file) && flags !== "r") throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    return openSync(name, flags, ...rest);
  };
  return free;
}

for (const [what, method, body] of [["pausing", "PATCH", { enabled: false }], ["deleting", "DELETE", undefined]]) {
  test(`${what} says so when it cannot be written down, holds all the same, and is written down later`, async (t) => {
    const { app, server, plan, go, list, only, drivers, home, user, time } = await planner(t);
    const { json: { task } } = await plan();
    const free = stuck(t, app.planned.file);
    const no = await server.ask(method, `/planned/${task.id}`, body);
    assert.deepEqual([no.status, no.json.code], [500, "not_saved"]);
    const locked = await only();
    assert.deepEqual([locked.enabled, locked.off, locked.next], [false, "not_saved", null]);
    go(MORNING);
    await sleep(30);
    assert.equal(drivers.claude.log.length, 0);
    free();
    app.clock.check();
    const expected = method === "DELETE" ? [] : [[false, ""]];
    await until(async () => { const found = await list(); return JSON.stringify(found.map(({ enabled, off }) => [enabled, off])) === JSON.stringify(expected); });
    await app.stop();
    const next = await computer(t, { server, home, userHome: user, start: false, hosts: { planned: { now: () => time.now, again: 0 } } });
    next.app.clock.now = () => time.now;
    await next.app.start();
    assert.deepEqual(next.app.planned.list().tasks.map(({ enabled }) => enabled), method === "DELETE" ? [] : [false]);
  });
}

test("a run whose beginning cannot be written down waits and does not begin", async (t) => {
  const { app, plan, go, only, settled, drivers } = await planner(t);
  await plan();
  const free = stuck(t, app.planned.file);
  go(MORNING);
  await sleep(40);
  assert.deepEqual([drivers.claude.log.length, (await only()).runs], [0, []]);
  assert.equal([...app.store.chats.values()].length, 0, "and leaves no empty chat behind");
  free();
  app.clock.check();
  await settled("done");
  assert.equal(drivers.claude.log.length, 1);
});

test("a click that comes to nothing on a full disk leaves the task free for the next one", async (t) => {
  const { app, server, browser, plan, only, settled } = await planner(t);
  const { json: { task } } = await plan();
  const run = (request) => browser.send(server, `POST /planned/${task.id}/run`, { request });
  const { start } = app.runs;
  app.runs.start = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  assert.equal((await run("click-1")).status, 500);
  app.runs.start = start;
  assert.deepEqual([(await only()).runs[0].state, (await only()).runs[0].code], ["failed", "disk_full"]);
  assert.equal((await run("click-2")).status, 202);
  await settled("done");
});

// Everything at once ---------------------------------------------------------------

/**
 * A computer with one task and the truth about it. `asked` is what reached the
 * provider, with the time it was meant for; `counts` the words that may be
 * asked: those last confirmed, and while a change is on its way the new ones.
 */
async function watched(setup, { asked = [], counts = ["hi v1"] } = {}) {
  const { app, drivers, time } = setup;
  // The snapshot's length separates the questions before the restart from those after it.
  const state = { asked: [...asked], counts };
  for (const driver of Object.values(drivers)) {
    driver.log = Object.assign([], { push({ text }) {
      const run = [...app.runs.running.values()].find(({ planned }) => planned);
      state.asked.push({ words: /hi v\d+/.exec(text.slice(text.lastIndexOf("hi v")))?.[0], due: run?.planned.due, at: time.now, counted: [...state.counts] });
    } });
  }
  return state;
}

/** "" while the rule holds, else what broke it. */
function broken(asked) {
  const dues = asked.map(({ due }) => due);
  const twice = dues.find((due, index) => dues.indexOf(due) !== index);
  if (twice) return `twice for ${twice}`;
  for (const { words, due, at, counted } of asked) {
    if (!due) return "a run nobody planned";
    if (at - Date.parse(due) > GRACE || at < Date.parse(due)) return `${due} at ${iso(at)}`;
    if (!counted.includes(words)) return `${words} where ${counted.join(" or ") || "nothing"} counted`;
  }
  return "";
}

// While the clock checks the account, the run is not yet in the list of running answers.
const calm = (app) => until(() => app.idle, 20_000);

/** The program again, on what is left in `home`. */
async function next(t, { home, user, server, time }) {
  const setup = await computer(t, { server, home, userHome: user, pace: 1, start: false, times: { tick: 3_600_000 }, hosts: { planned: { now: () => time.now, again: 0 } } });
  setup.app.clock.now = () => time.now;
  return { ...setup, user, time };
}

test("restart copies omit the program's temporary directory even when it is a folder and keep the project's own tmp", (t) => {
  const home = tempDir();
  const project = path.join(home, "files", "project", "tmp");
  fs.mkdirSync(path.join(home, "tmp"));
  fs.writeFileSync(path.join(home, "tmp", "session"), "temporary");
  fs.mkdirSync(project, { recursive: true });
  const { copies, back } = afterEachChange(t, home, () => null);
  fs.writeFileSync(path.join(project, "notes.txt"), "keep");
  back();
  const { dir } = copies.at(-1);
  assert.equal(fs.existsSync(path.join(dir, "tmp")), false);
  assert.equal(fs.readFileSync(path.join(dir, "files", "project", "tmp", "notes.txt"), "utf8"), "keep");
});

test("restart at the first model call catches up only before the claim and shows interruptions", async (t) => {
  const { app, plan, go, settled, user, time, home, drivers } = await planner(t);
  await plan({ when: once(MORNING) });
  const copies = [];
  function snapshot(state) {
    const dir = path.join(tempDir(), "home");
    fs.cpSync(home, dir, { recursive: true, verbatimSymlinks: true });
    copies.push({ dir, state, sent: drivers.claude.log.length });
  }
  const { claim } = app.planned;
  app.planned.claim = function (...args) {
    snapshot("done");
    const run = claim.apply(this, args);
    snapshot("missed");
    return run;
  };
  drivers.claude.log.push = function (call) {
    const count = Array.prototype.push.call(this, call);
    snapshot("failed");
    return count;
  };
  go(MORNING);
  const { runs: [original] } = await settled("done");
  await app.stop();
  assert.equal(copies.length, 3);

  for (const { dir, state, sent } of copies) {
    const again = await next(t, { home: dir, user, time });
    await again.app.start();
    again.app.clock.check();
    await until(() => again.app.planned.list().tasks[0].runs[0]?.state === state);
    again.app.clock.check();
    await calm(again.app);
    const [task] = again.app.planned.list().tasks;
    assert.equal(sent + again.drivers.claude.log.length, state === "missed" ? 0 : 1);
    assert.deepEqual(task.runs.map((run) => [run.due, run.state]), [[iso(MORNING), state]]);
    if (state !== "done") assert.deepEqual([task.runs[0].turn, task.runs[0].code], [original.turn, "interrupted"]);
    await again.app.stop();
  }
});

test("wherever the program dies on the way, the rule holds after the next start", { timeout: 240_000 }, async (t) => {
  const setup = await planner(t, { pace: 1, times: { tick: 3_600_000 } });
  const { app, server, plan, go, change, time, home, user } = setup;
  const state = await watched(setup);
  const { copies, back } = afterEachChange(t, home, () => structuredClone({ ...state, now: time.now }));
  const id = "a".repeat(32);
  /** What counts is open while the change is on its way. */
  const act = async (words, call) => {
    state.counts = [...state.counts, ...words];
    const { status, json } = await call();
    assert.ok(status >= 200 && status < 300, `${words}: ${status} ${json?.code || ""}`);
    state.counts = words;
  };
  const runAt = async (at) => {
    const task = app.planned.tasks.get(id);
    go(at);
    // Between attempts the app is idle, but the same due time still waits to be claimed.
    await until(() => app.idle && !task.waits, 20_000);
    const latest = task.runs[0];
    assert.equal(latest?.state, "done", `${task.order.text}: ${latest?.code || latest?.state}`);
    assert.equal(state.asked.at(-1)?.words, task.order.text);
  };
  await act(["hi v1"], () => plan({ text: "hi v1", when: once(MORNING + 24 * HOUR) }, { id }));
  await act(["hi v2"], () => change(id, { text: "hi v2", when: once(MORNING + HOUR) }));
  await runAt(MORNING + HOUR);
  await act(["hi v3"], () => change(id, { text: "hi v3", enabled: true, when: hourly }));
  await runAt(MORNING + 2 * HOUR);
  await act([], () => server.ask("PATCH", `/planned/${id}`, { enabled: false }));
  await act(["hi v4"], () => change(id, { text: "hi v4", enabled: true }));
  await runAt(MORNING + 4 * HOUR + 60_000);
  await act([], () => server.ask("DELETE", `/planned/${id}`));
  back();
  await app.stop();
  assert.equal(broken(state.asked), "");
  assert.equal(state.asked.length, 3);
  t.diagnostic(`${copies.length} moments`);
  assert.ok(copies.length > 60);

  const wrong = [];
  const look = async ({ dir, after, known }) => {
    const mine = { now: known.now };
    const again = await next(t, { home: dir, user, time: mine });
    const found = await watched(again, known);
    try {
      await again.app.start();
      await until(() => again.app.link.up);
      for (const later of [0, 10 * 60_000, HOUR, 3 * HOUR, 24 * HOUR]) {
        mine.now = known.now + later;
        again.app.clock.check();
        await calm(again.app);
      }
      const why = broken(found.asked) || (new Set(found.asked.slice(known.asked.length).map(({ words }) => words)).size > 1 ? "two versions after one start" : "");
      if (why) wrong.push(`${why} (after ${after})`);
    } finally {
      await again.app.stop();
      again.server.close();
    }
  };
  await Promise.all(Array.from({ length: 8 }, async () => { for (let copy = copies.pop(); copy; copy = copies.pop()) await look(copy); }));
  assert.deepEqual(wrong, []);
});

/** Numbers that come again with the same seed. */
function luck(seed) {
  let state = seed >>> 0;
  return (most) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) % most;
  };
}

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`changes, sleep, a line that comes and goes, a full disk and hard ends, seed ${seed}`, { timeout: 120_000 }, async (t) => {
    const pick = luck(seed);
    const id = "b".repeat(32);
    const steps = [];
    let setup = await planner(t, { pace: 1, times: { tick: 3_600_000 } });
    const { server, browser, time, user } = setup;
    let state = await watched(setup, { counts: [] });
    let version = 1;
    let line = true;
    const wire = () => { setup.app.planned.online = () => line; };
    wire();
    const act = async (words, call) => {
      const before = state.counts;
      state.counts = [...before, ...words];
      const { status, json } = await call();
      // A no leaves what was, but what was to end does not go on.
      state.counts = status < 300 || json?.code === "not_saved" ? words : before;
      return status;
    };
    const whens = () => [hourly, { every: "every_6_hours" }, daily, once(time.now + (1 + pick(200)) * 60_000)][pick(4)];
    assert.equal(await act(["hi v1"], () => browser.send(server, "POST /planned", { id, text: "hi v1", when: hourly, project: { id: "", access: "own" }, model_id: "plan:claude:opus", reasoning_effort: "default" })), 201);
    const patch = (body) => { version += 1; return act([`hi v${version}`], () => browser.send(server, `PATCH /planned/${id}`, { text: `hi v${version}`, enabled: true, ...body })); };
    const weather = {
      sleep: async () => { time.now += [20_000, 30 * 60_000, HOUR, 2.5 * HOUR, 13 * HOUR][pick(5)]; setup.app.clock.check(); },
      words: () => patch({}),
      times: () => patch({ when: whens() }),
      pause: () => act([], () => server.ask("PATCH", `/planned/${id}`, { enabled: false })),
      line: async () => { line = !line; if (line) setup.app.planned.linked(); setup.app.clock.check(); },
      /** A look at the account that lasts longer than the next step. */
      slow: async () => {
        const look = held(setup.app);
        time.now += HOUR;
        setup.app.clock.check();
        await sleep(5);
        // Nothing was due, so the next look is not that of a run.
        if (look.missed()) look.free();
        await weather[["words", "times", "pause", "sleep"][pick(4)]]();
        look.free();
      },
      full: async () => {
        const free = fullDisk(t);
        try { await weather[["sleep", "pause"][pick(2)]](); await sleep(10); } finally { free(); }
        setup.app.clock.check();
      },
      /** The program dies somewhere in the next step, and starts again on what is there then. */
      die: async () => {
        const { copies, back } = afterEachChange(t, setup.home, () => structuredClone({ ...state, now: time.now }));
        await weather[["words", "times", "pause", "sleep"][pick(4)]]();
        await sleep(15);
        back();
        if (!copies.length) return;
        const { dir, known, after } = copies[pick(copies.length)];
        steps.push(after);
        await setup.app.stop();
        time.now = known.now;
        setup = await next(t, { home: dir, user, server, time });
        state = await watched(setup, known);
        wire();
        await setup.app.start();
        await until(() => setup.app.link.up);
      },
    };
    const kinds = Object.keys(weather);
    for (let i = 0; i < 25; i += 1) {
      const kind = kinds[pick(kinds.length)];
      steps.push(kind);
      await weather[kind]();
      if (pick(2)) await calm(setup.app);
      assert.equal(broken(state.asked), "", steps.join(" · "));
    }
    line = true;
    for (let i = 0; i < 3; i += 1) { setup.app.planned.linked(); time.now += HOUR; setup.app.clock.check(); await calm(setup.app); }
    assert.equal(broken(state.asked), "", steps.join(" · "));
  });
}

for (const stage of ["in line", "waiting for the provider"]) {
  test(`pausing the first of two due tasks ${stage} leaves the only slot to the second`, async (t) => {
    const { app, plan, go, server, drivers } = await planner(t);
    const { runs } = app;
    let room = false;
    runs.slots.takes = (_, busy) => room && !busy;
    await plan({ text: "hi one" });
    await plan({ text: "hi two" });
    go(MORNING);
    await until(() => runs.running.size === 2);
    const [first, second] = runs.running.values();
    assert.ok(first.queued && second.queued);

    // Keep the first provider suspended until the other task has finished.
    const gate = Promise.withResolvers();
    const driver = drivers.claude;
    let pending;
    try {
      if (stage !== "in line") {
        const open = driver.open.bind(driver);
        driver.open = async (options) => {
          driver.open = open;
          const session = await open(options);
          const ask = session.ask.bind(session);
          session.ask = (...args) => {
            session.options.before = () => gate.promise;
            pending = ask(...args);
            return pending;
          };
          return session;
        };
        room = true;
        runs.next();
        await until(() => Boolean(pending));
        assert.ok(second.queued);
      }
      const paused = await server.ask("PATCH", `/planned/${first.planned.task}`, { enabled: false });
      assert.equal(paused.status, 200);
      if (!room) {
        assert.ok(!runs.running.has(first.chat), "the withdrawn task must leave even while no slot is free");
        room = true;
        runs.next();
      }
      await until(() => second.over, 5000);
      assert.equal(first.turn.error_code, "task_changed");
      assert.equal(second.turn.status, "completed");
    } finally {
      gate.resolve();
    }
    if (pending) assert.equal((await pending).k, "failed");
    await until(() => runs.idle);
    assert.deepEqual(driver.log.map(entry => entry.chat), [second.chat]);
  });
}

test("pausing after dispatch keeps the answer even before the provider acknowledges it", async t => {
  const { app, plan, go, server, drivers } = await planner(t);
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  const driver = drivers.claude;
  const open = driver.open.bind(driver);
  driver.open = async options => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = (text, emit, given) => ask(text, emit, {
      ...given,
      begin: async () => {
        const refused = await given.begin();
        if (!refused) await gate.promise;
        return refused;
      },
    });
    return session;
  };
  await plan();
  go(MORNING);
  await until(() => [...app.runs.running.values()][0]?.sentAt);
  const [run] = app.runs.running.values();
  assert.ok(!run.begun);
  const paused = await server.ask("PATCH", `/planned/${run.planned.task}`, { enabled: false });
  assert.equal(paused.status, 200);
  assert.ok(!run.stopping);
  gate.resolve();
  await until(() => run.over);
  assert.equal(run.turn.status, "completed");
  assert.equal(driver.log.length, 1);
});
