import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { MOST_WANTED } from "../../connect/helpers.mjs";
import { turnId } from "../../connect/frames.mjs";
import { computer, newChat, question, until } from "./helpers.mjs";

const hand = 'delegate [{"title":"Sources","task":"hi","model":"plan:chatgpt:gpt-test"}]';
const turns = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;

// Keep the disk at a boundary between two writes; orderly shutdown would settle both sides.
async function restart(t, { app, home, server }, take) {
  const kept = path.join(home, "kept");
  const save = () => fs.cpSync(path.join(home, "accounts"), kept, { recursive: true });
  await take(save);
  await app.stop();
  fs.rmSync(path.join(home, "accounts"), { recursive: true });
  fs.renameSync(kept, path.join(home, "accounts"));
  return computer(t, { server, home });
}

for (const resume of [true, false]) {
  test(`helper saved before its parent: ${resume ? "two pages resume, then another interruption" : "an independent message"}`, async (t) => {
    const first = await computer(t);
    const { app, server } = first;
    const chat = await newChat(server);
    const next = await restart(t, first, async (save) => {
      const { helpers } = app.runs;
      const ended = helpers.ended.bind(helpers);
      helpers.ended = (child) => {
        const { run } = child.parent;
        run.writer.text("Main answer so far.");
        app.runs.saveNow(run);
        save();
        ended(child);
      };
      await server.ask("POST", "/agent", question(chat, hand));
    });
    const [main] = await turns(server, chat);
    const [helper] = main.agent_activity.flatMap((item) => item.helpers || []);
    assert.deepEqual([main.error_code, main.consensus, helper.state], ["interrupted", "Main answer so far.", "done"]);
    assert.equal(next.drivers.claude.log.length + next.drivers.chatgpt.log.length, 0);
    if (!resume) {
      await server.ask("POST", "/agent", question(chat, "Another question"));
      assert.doesNotMatch(next.drivers.claude.log[0].text, /Its helpers|Hello from the fake plan/);
      assert.deepEqual((await turns(server, chat)).map((turn) => turn.question), [hand, "Another question"]);
      return;
    }
    const click = (id) => server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: id, turn: main.id, question: "hush" });
    const runs = next.app.runs;
    const dispatch = runs.next.bind(runs);
    runs.next = () => {};
    const clicks = await Promise.all([click("page-a"), click("page-b")]);
    assert.deepEqual(clicks.map((one) => one.status).sort(), [200, 409]);
    assert.equal(await runs.note(helper.id, helper.request, { id: "0123456789ab", text: "more" }), false);
    assert.equal(next.app.store.get(helper.id).turn_count, 1);
    runs.next = dispatch;
    dispatch();
    await until(() => next.app.runs.running.get(chat)?.turn.assistant_response);
    const [asked] = next.drivers.claude.log;
    assert.match(asked.text, /Main answer so far\.\nIts helpers.*\n1\. Sources .*: done\n\nHello from the fake plan\.\n<\/answer_cut_off>/);
    assert.equal(next.drivers.claude.log.length, 1);
    const again = await restart(t, next, (save) => save());
    const [original, interrupted] = await turns(server, chat);
    assert.deepEqual(original, main);
    assert.equal("recalled" in interrupted, false);
    await server.ask("POST", "/agent", question(chat, "Continue", { resume: true, turn: interrupted.id }));
    assert.match(again.drivers.claude.log[0].text, /Sources .*: done, and its result was returned/);
    assert.doesNotMatch(again.drivers.claude.log[0].text, /Hello from the fake plan/);
    assert.equal(again.drivers.chatgpt.log.length, 0);
    assert.deepEqual((await turns(server, chat)).map((turn) => turn.question), [hand, "hush", "Continue"]);
  });
}

test("adoption reads one previous turn for a single interruption at any history length", async (t) => {
  const { app: { store, runs } } = await computer(t, { start: false });
  for (const length of [10, 600, 6000]) {
    const chat = store.create({});
    store.save({ ...chat, turn_count: length + 1 });
    const reads = [];
    store.turn = (id, position) => {
      reads.push(position);
      return { position, status: "failed", begun: true, agent_activity: [] };
    };
    runs.helpers.adopt({ chat: chat.id, turn: { position: length + 1 }, helpers: [] });
    assert.deepEqual(reads, [length]);
  }
});

test("three interruptions keep helper order, returned results and the exact attempt across a damaged turn", async (t) => {
  const { app: { store, runs } } = await computer(t, { start: false });
  const chat = store.create({});
  const child = () => store.create({ parent: { chat: chat.id, turn: "first" } });
  const a = child(), b = child();
  function answer(id, request, text) {
    const own = store.get(id);
    const turn = { id: turnId(id, request), chat_id: id, position: own.turn_count + 1, status: "completed", client_request_id: request,
      provider: "claude", assistant_response: text, agent_settings: { label: "Opus", selection: {} } };
    store.saveTurn(turn);
    store.save({ ...own, turn_count: turn.position, turns: [...own.turns, turn.id] });
    return { id, request, state: "done", title: text };
  }
  const old = answer(a.id, "first-helper-1", "old");
  const known = answer(b.id, "first-helper-2", "known");
  const latest = answer(a.id, "second-helper-1-again", "new");
  answer(a.id, "another-helper-1", "unrelated");
  function cut(position, id, helpers) {
    store.saveTurn({ chat_id: chat.id, id, position, provider: "claude", status: "failed", begun: true, resumed: position > 1, agent_activity: [{ helpers }] });
  }
  cut(1, "first", [old, { ...known, told: true }]);
  cut(2, "second", [latest]);
  fs.writeFileSync(store.turnFile(chat.id, 3), "{");
  cut(4, "third", []);
  store.save({ ...chat, turn_count: 5 });
  const run = { chat: chat.id, provider: "claude", turn: { position: 5 }, helpers: [] };
  runs.helpers.adopt(run);
  const key = turnId(a.id, latest.request);
  run.receipts.push({ session: turnId(run.provider, "other"), ids: [key], position: 3 },
    { session: turnId(run.provider, "original"), ids: [key], position: 5 });
  assert.deepEqual(runs.helpers.recall(run, { id: "original", begun: 4 }), ["1. known (Opus): done, and its result was returned", "2. new (Opus): done\n\nold\n\n[After what the person wrote to it then:]\n\nnew"]);
});

test("a report prepared just before a crash can be recovered once without restarting the helper", async (t) => {
  const first = await computer(t);
  const { app, server } = first;
  const chat = await newChat(server);
  const next = await restart(t, first, async (save) => {
    const { helpers } = app.runs;
    const report = helpers.report.bind(helpers);
    helpers.report = async (...args) => {
      const result = await report(...args);
      save();
      return result;
    };
    await server.ask("POST", "/agent", question(chat, hand));
  });
  const [main] = await turns(server, chat);
  assert.equal("report_session" in main, false);
  const recover = ["wait_for_helpers", { recover: 1 }];
  const use = `use ${JSON.stringify([recover, recover])}`;
  const { frames } = await server.ask("POST", "/agent", question(chat, use, { resume: true, turn: main.id }));
  assert.match(next.drivers.claude.log[0].text, /Sources .*: done \(report prepared, receipt unconfirmed/);
  assert.doesNotMatch(next.drivers.claude.log[0].text, /Hello from the fake plan/);
  const { response } = frames.at(-1).data;
  assert.match(response, /Sources .*: done\n\nHello from the fake plan\.\nREFUSED There is no missing report/);
  assert.equal(next.drivers.chatgpt.log.length, 0);
});

for (const [original, other] of [["claude", "chatgpt"], ["chatgpt", "claude"]]) {
  test(`a report given only to ${other} is still due when returning to ${original}`, async (t) => {
    const models = { claude: "plan:claude:opus", chatgpt: "plan:chatgpt:gpt-test" };
    const first = await computer(t);
    const { app, server } = first;
    const chat = await newChat(server);
    const next = await restart(t, first, async (save) => {
      const ended = app.runs.helpers.ended.bind(app.runs.helpers);
      app.runs.helpers.ended = (child) => {
        child.parent.run.writer.text("Work in progress.");
        app.runs.saveNow(child.parent.run);
        save();
        ended(child);
      };
      await server.ask("POST", "/agent", question(chat, hand, { model_id: models[original] }));
    });
    const [main] = await turns(server, chat);
    const again = await restart(t, next, async (save) => {
      const runs = next.app.runs;
      const underWay = runs.underWay.bind(runs);
      runs.underWay = (run) => {
        const firstEvent = !run.begun;
        underWay(run);
        if (firstEvent) save();
      };
      const answer = server.request("POST", "/agent", question(chat, "think hush", { resume: true, turn: main.id, model_id: models[other] }));
      await until(() => answer.text().includes("event: delta"));
      assert.match(next.drivers[other].log[0].text, /Hello from the fake plan/);
    });
    const [, cut] = await turns(server, chat);
    assert.equal(cut.consensus, "");
    await server.ask("POST", "/agent", question(chat, "Continue", { resume: true, turn: cut.id, model_id: models[original] }));
    const [asked] = again.drivers[original].log;
    assert.equal(asked.session, first.drivers[original].log[0].id);
    assert.equal(asked.text.match(/Hello from the fake plan/g)?.length, 1, asked.text);
  });
}

test("a stopped helper with no earlier text leaves a place for the newest report", async (t) => {
  const { app: { store, runs } } = await computer(t, { start: false });
  const chat = store.create({});
  const children = Array.from({ length: MOST_WANTED + 1 }, () => store.create({ parent: { chat: chat.id, turn: "first" } }));
  function round(index, request, code = "") {
    const child = store.get(children[index].id);
    const turn = { id: turnId(child.id, request), chat_id: child.id, position: child.turn_count + 1, status: code ? "failed" : "completed",
      error_code: code, client_request_id: request, provider: "claude", assistant_response: code ? "" : `report-${index}`, agent_settings: { label: "Opus", selection: {} } };
    store.saveTurn(turn);
    store.save({ ...child, turn_count: turn.position, turns: [...child.turns, turn.id] });
    return { id: child.id, request, code, state: code ? "failed" : "done", title: `part-${index}` };
  }
  const first = children.slice(0, -1).map((_, i) => round(i, `first-helper-${i + 1}`, i ? "" : "provider_error"));
  first.push(round(0, "first-helper-1-again", "cancelled"));
  const second = [round(MOST_WANTED, `second-helper-${MOST_WANTED}`)];
  for (const [position, id, helpers] of [[1, "first", first], [2, "second", second]]) {
    store.saveTurn({ chat_id: chat.id, id, position, provider: "claude", status: "failed", begun: true, resumed: position > 1, agent_activity: [{ helpers }] });
  }
  store.save({ ...chat, turn_count: 3 });
  const run = { chat: chat.id, provider: "chatgpt", turn: { position: 3 }, helpers: [] };
  runs.helpers.adopt(run);
  assert.deepEqual(run.helpers.map(one => one.helper.id), children.slice(1).map(child => child.id));
  assert.ok(runs.helpers.recall(run, null).at(-1).endsWith(`report-${MOST_WANTED}`));
});
