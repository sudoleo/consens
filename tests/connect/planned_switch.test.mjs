/** A schedule may change while a run and its helpers are still using the previous version. */
import assert from "node:assert/strict";
import test from "node:test";

import { callTool } from "./fake_driver.mjs";
import { until } from "./helpers.mjs";
import { HOUR, MORNING, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";
const DAY = 24 * HOUR;
const GPT = "plan:chatgpt:gpt-test";
const pathOf = ({ chat, request }) => `POST /agent/chats/${chat}/requests/${request}`;

for (const [model, move] of [["plan:claude:sonnet", false], [GPT, false], [GPT, true]]) {
  test(`a fresh run keeps its own question and helper when the next run changes to ${model}${move ? " in another folder" : ""}`, async (t) => {
    const { app, plan, go, settled, change, only, browser, server, drivers, folder } = await planner(t, { most: "folder" });
    const { json: { task: { id } } } = await plan();
    go(MORNING);
    const { chat } = await settled("done");
    assert.equal((await change(id, { text: "allow choose hush" })).status, 200);
    go(MORNING + DAY);
    await settled("needs");
    const a = app.runs.running.get(chat);
    assert.ok(a.planned.fresh);
    assert.notEqual(a.session.id, drivers.claude.log[0].id);
    const answer = (run, body) => browser.send(server, `${pathOf(run)}/hold`, body);
    const call = async (name, input = {}) => {
      const { message: { result } } = await callTool(a.entry.door, "tools/call", { name, arguments: input });
      return result.content.map(part => part.text).join("\n");
    };
    const report = call("delegate", { tasks: [{ title: "Colour", model: GPT, task: "choose" }] });
    const child = await until(() => [...app.runs.running.values()].find(run => run.parent?.run === a && run.holds.hold));
    const yes = { id: a.holds.hold.id, action: "continue" };
    assert.equal((await answer(a, yes)).status, 200);
    const question = await until(() => a.holds.hold?.kind === "ask" && a.holds.hold);
    const changed = await change(id, { model_id: model, text: "allow", ...(move ? { project: { id: folder, access: "folder" } } : {}) });
    assert.equal(changed.status, 200);
    assert.deepEqual([changed.json.task.chat, changed.json.task.runs[0].state], [chat, "needs"]);
    if (move) {
      // The old chat can still be opened but must not receive the new project's instructions.
      assert.equal(changed.json.task.guide, undefined);
      assert.equal(app.planned.find(id).chat, "");
    }
    const choice = { id: question.id, action: "choose", choice: 1 };
    assert.equal((await answer(child, choice)).json.code, "hold_over");
    assert.equal((await answer(a, choice)).status, 200);
    assert.equal((await answer(a, choice)).status, 200);
    assert.equal((await only()).runs[0].state, "needs", "the helper still waits");
    assert.equal((await answer(child, { ...choice, id: child.holds.hold.id, choice: 0 })).status, 200);
    assert.deepEqual((await report).match(/"picked":\[\d\]/g), ['"picked":[0]']);
    assert.match(await call("wait_for_helpers"), /every result has been returned/);
    assert.equal((await browser.send(server, `${pathOf(a)}/notes`, { text: "finish", now: true })).status, 200);
    const finished = await settled("done");
    assert.equal(finished.chat, move ? "" : chat);
    const saved = app.store.findTurn(chat, a.turn.id);
    assert.deepEqual(saved.assistant_response.match(/"picked":\[\d\]/g), ['"picked":[1]']);
    assert.deepEqual(saved.agent_activity.flatMap(item => item.helpers || []).map(h => [h.id, h.state]), [[child.chat, "done"]]);

    go(MORNING + 2 * DAY);
    const next = await settled("needs");
    const b = app.runs.running.get(next.chat);
    assert.equal(b.turn.agent_settings.model_id, model);
    assert.equal(next.chat !== chat, move);
    assert.notEqual(b.session.id, a.session.id);
    assert.equal(b.holds.hold.access.command, "git push");
    assert.equal((await answer(a, yes)).json.code, "not_running");
    assert.equal((await answer(b, yes)).json.code, "hold_over");
    assert.equal((await answer(b, { id: b.holds.hold.id, action: "deny" })).status, 200);
    await settled("done");
    assert.equal(b.helpers.length, 0);
    assert.match(b.turn.assistant_response, /allow=\{"action":"deny"\}/);
    assert.equal(drivers.claude.log.length + drivers.chatgpt.log.length, 4);
  });
}

test("Full auto after a scheduled model switch still denies a read-only helper the editor's command", async (t) => {
  const { app, plan, go, settled, change, only, browser, server, drivers, folder } = await planner(t, { most: "folder" });
  const { json: { task: { id } } } = await plan({ project: { id: folder, access: "folder" } });
  go(MORNING);
  const { chat } = await settled("done");
  assert.equal((await browser.send(server, `PATCH /chats/${chat}/auto`, { on: true, consent: 2 })).status, 200);
  const tasks = [
    { title: "Check", task: "allow", model: GPT, read_only: true },
    { title: "Change", task: "allow" },
  ];
  assert.equal((await change(id, { model_id: "plan:claude:sonnet", text: `delegate ${JSON.stringify(tasks)}` })).status, 200);
  go(MORNING + DAY);
  await until(async () => (await only()).runs.length === 2);
  const next = await settled("done");
  const turn = app.store.findTurn(chat, next.runs[0].turn);
  assert.equal(turn.agent_settings.model_id, "plan:claude:sonnet");
  assert.equal(drivers.chatgpt.log[0].access, "read");
  assert.match(turn.assistant_response, /Check .*?allow=\{"action":"deny"\}/s);
  assert.match(turn.assistant_response, /Change .*?allow=\{"action":"continue"\}/s);
});
