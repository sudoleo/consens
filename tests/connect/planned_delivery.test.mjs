import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { computer, connected, fullDisk, tempDir, until } from "./helpers.mjs";
import { planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";

const id = "c".repeat(32);
const first = "9007199254740995", second = "9007199254740996";
const run = ({ browser, server }, request) => browser.send(server, `POST /planned/${id}/run`, { request });

async function restart(t, { app, server, home, user, time }) {
  await app.stop();
  const next = await computer(t, { server, home, userHome: user, start: false, hosts: { planned: { now: () => time.now } } });
  next.app.clock.now = () => time.now;
  await next.app.start();
  await until(() => next.app.link.up);
  return next;
}

test("two adjacent clicks above 2^53 stay distinct across pause, restart and a second account", async (t) => {
  const setup = await planner(t);
  const { plan, server, drivers, settled, change, home } = setup;
  assert.equal(Number(first), Number(second));
  await plan({ text: "hush" }, { id });
  assert.equal((await run(setup, first)).status, 202);
  await until(() => drivers.claude.log.length === 1);
  const paused = await server.ask("PATCH", `/planned/${id}`, { enabled: false });
  assert.equal(paused.json.task.enabled, false);
  const replay = await run(setup, first);
  assert.equal(replay.status, 202);
  assert.equal(replay.json.task.runs.length, 1);
  // Recover the files as they were during the call, before shutdown can settle it.
  const interrupted = tempDir();
  fs.cpSync(home, interrupted, { recursive: true, verbatimSymlinks: true });
  const next = await restart(t, { ...setup, home: interrupted });
  assert.equal((await run(setup, first)).json.task.enabled, false);
  assert.equal((await change(id, { enabled: true, text: "hi again" })).status, 200);
  assert.equal((await run(setup, first)).json.task.runs.length, 1);
  assert.equal((await run(setup, second)).status, 202);
  const { runs } = await settled("done");
  assert.deepEqual(runs.map(r => [r.state, r.due]), [["done", null], ["failed", null]]);
  assert.notEqual(runs[0].turn, runs[1].turn);
  assert.deepEqual((await run(setup, second)).json.task.runs, runs);
  assert.equal(drivers.claude.log.length + next.drivers.claude.log.length, 2);

  await next.app.stop();
  connected(next.paths, { base: server.base, key: "b".repeat(24), account: "b@example.com" });
  const other = await planner(t, { home: interrupted, server });
  assert.deepEqual(await other.list(), []);
  assert.equal((await other.plan({}, { id })).status, 201);
  assert.equal((await run(other, first)).status, 202);
  assert.equal((await other.settled("done")).runs.length, 1);
  assert.equal(other.drivers.claude.log.length, 1);
});

test("a second delivery can finish before the first account check returns", async (t) => {
  const setup = await planner(t);
  const { app, drivers, plan, settled } = setup;
  await plan({}, { id });
  const { providers } = app;
  const fresh = providers.fresh;
  const reached = Promise.withResolvers(), release = Promise.withResolvers();
  providers.fresh = async function (...args) {
    providers.fresh = fresh;
    reached.resolve();
    await release.promise;
    return fresh.apply(this, args);
  };
  const delayed = run(setup, first);
  await reached.promise;
  assert.equal((await run(setup, first)).status, 202);
  await settled("done");
  release.resolve();
  const replay = await delayed;
  assert.equal(replay.status, 202);
  assert.equal(replay.json.task.runs.length, 1);
  assert.equal(drivers.claude.log.length, 1);
});

test("a click still counts after it leaves the ten visible runs and the computer restarts", async (t) => {
  const setup = await planner(t, { pace: 1 });
  await setup.plan({}, { id });
  for (const request of [first, ...Array.from({ length: 10 }, (_, n) => `click-${n}`)]) {
    assert.equal((await run(setup, request)).status, 202);
    await setup.settled("done");
  }
  const free = fullDisk(t);
  const refused = await run(setup, second);
  free();
  assert.equal(refused.json.code, "disk_full");
  assert.equal(setup.app.planned.find(id).earlierRequests.length, 1);
  const task = await setup.only();
  assert.equal(task.runs.length, 10);
  assert.equal(JSON.stringify(task).includes(first), false);
  const next = await restart(t, setup);
  assert.deepEqual((await run(setup, first)).json.task.runs, task.runs);
  assert.equal(next.drivers.claude.log.length, 0);
  assert.equal((await run(setup, second)).status, 202);
  await setup.settled("done");
  assert.equal(next.drivers.claude.log.length, 1);
});

test("a request that JSON can round or coerce is refused before a run", async (t) => {
  const setup = await planner(t);
  await setup.plan({}, { id });
  for (const request of [Number(first), true, [first]]) {
    assert.equal((await run(setup, request)).status, 422);
  }
  assert.deepEqual((await setup.only()).runs, []);
});
