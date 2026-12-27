import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { GRACE } from "../../connect/clock.mjs";
import { computer, until } from "./helpers.mjs";
import { HOUR, MORNING, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";
const iso = (at) => new Date(at).toISOString();
const calendar = JSON.parse(fs.readFileSync(new URL("../fixtures/schedule_times.json", import.meta.url)));

for (const { zone, local, due, next, device, device_next } of calendar) {
  for (const every of ["weekly", "once"]) {
    test(`${every} at ${local} in ${zone} reaches the provider once`, async (t) => {
      process.env.TZ = zone;
      t.after(() => { process.env.TZ = "Europe/Berlin"; });
      const { plan, go, only, settled, drivers } = await planner(t);
      const at = Date.parse(due);
      go(at - 24 * HOUR);
      const when = every === "once" ? { every, at: iso(local) } : { every, day: 7, time: local.slice(11) };
      assert.equal((await plan({ when })).json.task.next, iso(at));
      go(at - 1);
      assert.deepEqual((await only()).runs, []);
      go(at);
      const task = await settled("done");
      assert.equal(task.runs[0].due, iso(at));
      assert.equal(task.next, every === "once" ? null : iso(next));
      go(at + HOUR);
      process.env.TZ = device;
      go(at + 24 * HOUR);
      assert.equal((await only()).next, every === "once" ? null : iso(device_next));
      go(next);
      assert.equal((await only()).runs.length, 1);
      assert.equal(drivers.claude.log.length, 1);
      go(device_next);
      if (every === "weekly") {
        await until(async () => (await only()).runs[0]?.due === iso(device_next));
        await settled("done");
      }
      assert.equal(drivers.claude.log.length, every === "once" ? 1 : 2);
    });
  }
}

test("a two-day jump, correction and repeated small rollbacks never replay a due time", async (t) => {
  const { plan, go, only, settled, drivers } = await planner(t);
  await plan();
  const tomorrow = MORNING + 24 * HOUR;
  const ahead = MORNING + 48 * HOUR;
  go(MORNING);
  await settled("done");
  go(ahead);
  await until(async () => (await only()).runs[0]?.due === iso(ahead));
  await settled("done");
  for (let i = 0; i < 2; i++) {
    go(MORNING - 10 * 60_000);
    assert.equal((await only()).next, iso(tomorrow));
    go(MORNING);
  }
  go(tomorrow);
  await until(async () => (await only()).runs[0]?.due === iso(tomorrow));
  assert.equal((await settled("done")).next, iso(ahead + 24 * HOUR));
  go(ahead);
  assert.deepEqual((await only()).runs.filter(run => run.state === "done").map(run => run.due),
    [tomorrow, ahead, MORNING].map(iso));
  assert.equal(drivers.claude.log.length, 3);
});

test("a correction across restart restores intervening hours even after the visible history fills up", async (t) => {
  const { app, plan, go, settled, home, user, time } = await planner(t);
  await plan({ when: { every: "hourly" } });
  const ahead = MORNING + 48 * HOUR;
  go(ahead);
  await settled("done");
  await app.stop();
  time.now = MORNING;
  const again = await computer(t, { home, userHome: user, start: false, hosts: { planned: { now: () => time.now } } });
  again.app.clock.now = () => time.now;
  await again.app.start();
  await until(() => again.app.link.up);
  const task = () => again.app.planned.list().tasks[0];
  assert.ok(Date.parse(task().next) <= MORNING + HOUR);
  for (let i = 0; i < 12; i++) {
    time.now = MORNING + i * HOUR;
    again.app.planned.linked();
    again.app.clock.check();
    await until(() => task().runs[0]?.due === iso(time.now) && task().runs[0].state === "done");
  }
  time.now = ahead - HOUR;
  again.app.clock.check();
  await until(() => task().runs[0]?.due === iso(time.now) && task().runs[0].state === "done");
  assert.equal(task().next, iso(ahead + HOUR));
  assert.equal(again.drivers.claude.log.length, 13);
});

for (const every of ["once", "daily"]) {
  test(`a waiting ${every} run cannot begin early after a correction`, async (t) => {
    const { app, plan, go, settled, only, drivers } = await planner(t);
    app.planned.online = () => false;
    const { json: { task } } = await plan(every === "once" ? { when: { every, at: iso(MORNING) } } : {});
    go(MORNING);
    await until(() => app.planned.find(task.id).waits?.code === "offline");
    go(MORNING - HOUR);
    app.planned.online = () => true;
    app.planned.linked();
    go(MORNING - 1);
    assert.equal((await only()).next, iso(MORNING));
    assert.equal(drivers.claude.log.length, 0);
    go(MORNING + GRACE);
    assert.equal((await settled("done")).runs[0].due, iso(MORNING));
    assert.equal(drivers.claude.log.length, 1);
  });
}

test("a one-time turn still in the queue when the clock is corrected waits for its time", async (t) => {
  const { app, plan, go, only, settled, drivers } = await planner(t);
  await plan({ when: { every: "once", at: iso(MORNING) } });
  const { slots } = app.runs;
  const { takes } = slots;
  slots.takes = () => false;
  go(MORNING);
  const { chat } = await settled("running");
  go(MORNING - HOUR);
  slots.takes = takes;
  app.runs.next();
  await until(() => !app.runs.running.has(chat));
  assert.equal(drivers.claude.log.length, 0);
  assert.equal((await only()).next, iso(MORNING));
  go(MORNING);
  assert.equal((await settled("done")).runs.length, 1);
  assert.equal(drivers.claude.log.length, 1);
});

test("the catch-up deadline limits the start, not a provider already at work", async (t) => {
  const { app, plan, go, settled, drivers } = await planner(t);
  await plan({ text: "hush" });
  go(MORNING);
  const { chat } = await settled("running");
  const run = await until(() => app.runs.running.get(chat)?.begun && app.runs.running.get(chat));
  go(MORNING + GRACE + 1);
  assert.equal(app.runs.strayed(run), null);
  run.session.hurried = true;
  assert.equal((await settled("done")).runs[0].due, iso(MORNING));
  assert.equal(drivers.claude.log.length, 1);
});

test("an apparent expiry two days ahead cannot erase a future one-off or undo a pause", async (t) => {
  const { app, plan, go, only, list, settled, change, drivers } = await planner(t);
  const when = { every: "once", at: iso(MORNING) };
  const { json: { task } } = await plan({ when });
  const { json: { task: second } } = await plan({ when });
  go(MORNING + 48 * HOUR);
  assert.deepEqual((await list()).map(item => item.runs[0].state), ["missed", "missed"]);
  app.planned.pause(second.id);
  go(MORNING - 10 * 60_000);
  assert.deepEqual((await list()).map(item => item.next), [iso(MORNING), null]);
  go(MORNING);
  await settled("done");
  go(MORNING - HOUR);
  assert.equal((await change(task.id, { enabled: true })).json.code, "time_over");
  go(MORNING);
  assert.equal((await only()).enabled, false);
  assert.equal(drivers.claude.log.length, 1);
});
