/** The test kills this process while the old hourly run is still at its provider. */
import assert from "node:assert/strict";
import { Browser } from "./browser.mjs";
import { until } from "./helpers.mjs";
import { MORNING, daily, planner } from "./planner.mjs";

const [home, mode] = process.argv.slice(2);
const { app, server, plan, change, go, only, drivers, user } = await planner({ after() {} }, { home });
const second = await (await Browser.make("Second browser")).approved(app);
const { json: { task } } = await plan({ text: "hush", when: { every: "hourly" } });
go(MORNING);
await until(() => drivers.claude.log.length === 1);
const { chat } = await only();
const run = app.runs.running.get(chat);
assert.equal((await change(task.id, { when: daily, text: "hi tomorrow" })).status, 200);
if (mode !== "change") {
  if (mode === "resume") assert.equal((await server.ask("PATCH", `/planned/${task.id}`, { enabled: false })).status, 200);
  // The provider has not acknowledged the stop yet.
  run.session.stop = () => {};
  const stopped = await second.send(server, `POST /agent/chats/${chat}/requests/${run.request}/stop`);
  assert.equal(stopped.json.status, "stopping");
  if (mode === "resume") assert.equal((await change(task.id, { enabled: true })).status, 200);
  assert.equal(run.stopping, "cancelled");
}
assert.equal((await only()).runs[0].state, "running");
process.send({ user });
