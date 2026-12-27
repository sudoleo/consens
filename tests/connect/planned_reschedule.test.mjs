import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import test from "node:test";

import { computer, tempDir, until } from "./helpers.mjs";
import { HOUR, MORNING, daily, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";

for (const mode of ["change", "stop", "resume"]) {
  test(`a daily schedule survives a hard exit during an hourly run: ${mode}`, async (t) => {
    const home = tempDir(), tmp = tempDir();
    const child = fork(new URL("./planned_crash.mjs", import.meta.url), [home, mode], {
      env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp },
    });
    t.after(() => child.kill("SIGKILL"));
    const exit = once(child, "exit");
    const [{ user }] = await Promise.race([once(child, "message", { signal: AbortSignal.timeout(30000) }), exit]);
    assert.ok(user);
    child.kill("SIGKILL");
    await exit;

    let now = MORNING + HOUR;
    const { app, drivers } = await computer(t, { home, userHome: user, start: false, hosts: { planned: { now: () => now } } });
    app.clock.now = () => now;
    await app.start();
    await until(() => app.link.up);
    const task = () => app.planned.list().tasks[0];
    const tomorrow = MORNING + 24 * HOUR;
    assert.deepEqual([task().enabled, task().when, task().next], [true, daily, new Date(tomorrow).toISOString()]);
    assert.equal(task().runs[0].state, mode === "change" ? "failed" : "stopped");
    assert.equal(drivers.claude.log.length, 0);

    now = tomorrow + 20 * 60_000;
    app.clock.check();
    await until(() => task().runs[0].state === "done");
    app.clock.check();
    assert.deepEqual(task().runs.map(({ due }) => due), [tomorrow, MORNING].map((at) => new Date(at).toISOString()));
    assert.equal(drivers.claude.log.length, 1);
    assert.match(drivers.claude.log[0].text, /hi tomorrow/);
    assert.equal(task().next, new Date(tomorrow + 24 * HOUR).toISOString());
  });
}

test("saving the same schedule leaves a due run waiting for the connection", async (t) => {
  const { app, plan, go, change, settled, drivers } = await planner(t);
  const { json: { task } } = await plan();
  app.planned.online = () => false;
  go(MORNING);
  await until(() => app.planned.find(task.id).waits?.code === "offline");
  assert.equal((await change(task.id, { when: daily })).status, 200);
  app.planned.online = () => true;
  app.planned.linked();
  go(MORNING + 60_000);
  const { runs, next } = await settled("done");
  assert.deepEqual([runs[0].due, next, drivers.claude.log.length],
    [new Date(MORNING).toISOString(), new Date(MORNING + 24 * HOUR).toISOString(), 1]);
});
