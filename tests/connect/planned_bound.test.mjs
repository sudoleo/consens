/** What a task keeps of its chat, and to whose plan and which folder it belongs (connect/planned.mjs). */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { FakeServer, newChat, question, until } from "./helpers.mjs";
import { HOUR, MORNING, OPUS, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";

const DAY = 24 * HOUR;
const COLOUR = { tasks: [{ title: "Colour", model: "plan:chatgpt:gpt-test", task: "blue" }] };
const uses = (...calls) => "use " + JSON.stringify(calls);

const kept = (app) => fs.readFileSync(app.planned.file, "utf8");

// Its chat ----------------------------------------------------------------------

test("what its runs said goes with their chat, from the list and from the file, and the times stay", async (t) => {
  const { app, server, plan, go, settled, only } = await planner(t);
  await plan({ text: "hi there" });
  go(MORNING);
  const { chat, runs: [{ text, at }] } = await settled("done");
  assert.ok(text && kept(app).includes(JSON.stringify(text)));
  await server.ask("DELETE", `/chats/${chat}`);
  assert.ok(!kept(app).includes(JSON.stringify(text)), "before anybody asks for the list");
  const [run] = (await only()).runs;
  assert.deepEqual([run.state, run.at, run.text, run.chat, run.turn], ["done", at, undefined, "", ""]);
});

test("the same for a chat that is no longer there when the program starts", async (t) => {
  const { app, plan, go, settled } = await planner(t);
  await plan();
  go(MORNING);
  const { chat, runs: [{ text }] } = await settled("done");
  app.store.delete(chat);
  assert.ok(kept(app).includes(JSON.stringify(text)));
  app.planned.recover();
  assert.ok(!kept(app).includes(JSON.stringify(text)));
});

test("the list says no more of an answer than its chat does to the same page", async (t) => {
  const { server, plan, go, settled, only, folder } = await planner(t);
  await plan({ project: { id: folder, access: "folder" } });
  go(MORNING);
  const { chat } = await settled("done");
  const [run] = (await only()).runs;
  const read = await server.ask("GET", `/bookmarks/${chat}/conversation`);
  assert.equal(read.status, 200);
  assert.ok(read.json.turns[0].consensus.startsWith(run.text));
});

// Whose plan ----------------------------------------------------------------------

/** Who is signed in there: `person.id` is who it is now, "" nobody, null somebody nobody can name. */
async function signing({ app, drivers }, provider = "claude") {
  const driver = drivers[provider];
  const person = { id: "a" };
  const look = driver.look.bind(driver);
  driver.marks = () => String(person.id);
  driver.look = driver.whose = async () => {
    if (person.id === null) return { state: "error" };
    return person.id ? { ...await look(), owner: person.id } : { state: "signed_out", detail: "signed_out", account: "", models: [] };
  };
  await app.providers.look(provider);
  return person;
}

test("a task runs with the plan it was confirmed for, and one click confirms it for the one that is signed in now", async (t) => {
  const line = await FakeServer.open(t, { greeting: { news: true, planned_news: true } });
  const setup = await planner(t, { server: line });
  const { plan, go, only, change, settled, drivers } = setup;
  const person = await signing(setup);
  const { json: { task } } = await plan();
  assert.ok(!("who" in task) && !("folder_at" in task), "that stays on the computer");
  person.id = "b";
  go(MORNING);
  const off = await until(async () => { const found = await only(); return !found.enabled && found; });
  assert.deepEqual([off.off, off.runs[0].state, off.runs[0].code, off.chat, drivers.claude.log.length], ["account_changed", "failed", "account_changed", "", 0]);
  await until(() => line.said.some(({ t: about, kind }) => about === "news" && kind === "off"));
  assert.equal((await change(task.id, { enabled: true })).json.task.off, "");
  go(MORNING + 24 * HOUR);
  await settled("done");
  assert.equal(drivers.claude.log.length, 1);
});

test("a change of its words confirms no other account, and run now does not either", async (t) => {
  const setup = await planner(t);
  const { server, browser, plan, only, change, drivers } = setup;
  const person = await signing(setup);
  const { json: { task } } = await plan();
  person.id = "b";
  const early = await change(task.id, { text: "hi again", enabled: true });
  assert.deepEqual([early.status, early.json.code], [409, "claude_account_changed"], "the page still showed the other account");
  assert.equal((await change(task.id, { text: "hi again", enabled: true })).status, 200);
  const run = await browser.send(server, `POST /planned/${task.id}/run`, { request: "click-1" });
  assert.deepEqual([run.status, run.json.code, drivers.claude.log.length], [409, "account_changed", 0]);
  assert.deepEqual([(await only()).off, (await only()).enabled], ["account_changed", false]);
});

test("while nobody can say who is signed in it waits, and then asks for a new yes", async (t) => {
  const setup = await planner(t);
  const { app, plan, go, only, change, drivers } = setup;
  const person = await signing(setup);
  const { json: { task } } = await plan();
  person.id = null;
  go(MORNING);
  await until(() => app.planned.tasks.get(task.id).waits?.code === "account_unsure");
  assert.equal((await only()).enabled, true);
  go(MORNING + 2 * HOUR + 60_000);
  const off = await until(async () => { const found = await only(); return !found.enabled && found; });
  assert.deepEqual([off.off, drivers.claude.log.length], ["account_unsure", 0]);
  assert.equal((await change(task.id, { enabled: true })).json.code, "account_unsure");
  person.id = "a";
  assert.equal((await change(task.id, { enabled: true })).json.task.enabled, true);
});

test("the same account that signs in again goes on without a word", async (t) => {
  const setup = await planner(t);
  const { app, plan, go, settled, only } = setup;
  const person = await signing(setup);
  await plan();
  person.id = "";
  await app.providers.look("claude");
  go(MORNING);
  assert.equal((await settled("failed")).runs[0].code, "signed_out");
  person.id = "a";
  await app.providers.look("claude");
  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).runs.length === 2);
  assert.equal((await settled("done")).off, "");
});

test("who signs in while the run waits in line is not asked, and the task waits for a new yes", async (t) => {
  for (const [who, code, off] of [["b", "account_changed", "account_changed"], ["", "signed_out", ""]]) {
    const setup = await planner(t);
    const { app, plan, go, settled, only, drivers } = setup;
    const person = await signing(setup);
    await plan();
    const { slots } = app.runs;
    const { takes } = slots;
    slots.takes = () => false;
    go(MORNING);
    await settled("running");
    person.id = who;
    slots.takes = takes;
    app.runs.next();
    const task = await settled("failed");
    assert.deepEqual([task.runs[0].code, (await only()).off, task.enabled, drivers.claude.log.length], [code, off, !off, 0]);
  }
});

test("a scheduled retry cannot replace the confirmed account even when the marks stand still", async (t) => {
  const setup = await planner(t);
  const { plan, go, settled, drivers: { claude } } = setup;
  const person = await signing(setup);
  claude.marks = () => "a";
  await plan();
  const open = claude.open.bind(claude);
  let first = true;
  claude.open = async options => {
    const session = await open(options);
    if (first) {
      first = false;
      session.ask = async () => {
        person.id = "b";
        return { k: "failed", code: "session_lost" };
      };
    }
    return session;
  };
  go(MORNING);
  const task = await settled("failed");
  assert.deepEqual([task.runs[0].code, task.off, claude.log.length], ["account_changed", "account_changed", 0]);
});

test("a reviewer whose plan is another account's now does not check, and the answer comes all the same", async (t) => {
  const setup = await planner(t);
  const { plan, go, settled, drivers } = setup;
  const person = await signing(setup, "chatgpt");
  await plan({ check: { source: "other", model_id: "plan:chatgpt:gpt-test" } });
  person.id = "b";
  go(MORNING);
  const { runs: [run] } = await settled("done");
  assert.deepEqual([run.unchecked, drivers.chatgpt.log.length], [true, 0]);
});

// Which folder --------------------------------------------------------------------

test("another folder in the place of the chosen one is not worked in until it is chosen again", async (t) => {
  const { server, browser, plan, go, only, settled, change, folder, project, drivers } = await planner(t);
  const { json: { task } } = await plan({ project: { id: folder, access: "folder" } });
  fs.renameSync(project, `${project}-before`);
  fs.mkdirSync(project);
  go(MORNING);
  const off = await until(async () => { const found = await only(); return !found.enabled && found; });
  assert.deepEqual([off.off, off.runs[0].code, off.chat, drivers.claude.log.length], ["folder_changed", "folder_changed", "", 0]);
  // Neither resuming it nor another change chooses a folder.
  assert.equal((await change(task.id, { enabled: true })).json.code, "folder_changed");
  assert.equal((await change(task.id, { enabled: true, text: "hi again", project: { id: folder, access: "folder" } })).json.code, "folder_changed");
  assert.equal((await browser.send(server, `POST /planned/${task.id}/run`, { request: "click-1" })).json.code, "folder_changed");
  const chosen = await change(task.id, { enabled: true, project: { id: folder, access: "folder", again: true } });
  assert.deepEqual([chosen.status, chosen.json.task.enabled, chosen.json.task.project], [200, true, { id: folder, access: "folder" }]);
  go(MORNING + 24 * HOUR);
  await settled("done");
});

test("a change on the way keeps the folder it was confirmed for, and the same one that is back will do", async (t) => {
  const { plan, go, settled, change, folder, project } = await planner(t);
  const { json: { task } } = await plan({ project: { id: folder, access: "folder" } });
  fs.renameSync(project, `${project}-before`);
  fs.mkdirSync(project);
  assert.equal((await change(task.id, { text: "hi again", enabled: true, project: { id: folder, access: "folder" } })).json.code, "folder_changed");
  fs.rmdirSync(project);
  fs.renameSync(`${project}-before`, project);
  assert.equal((await change(task.id, { text: "hi again", enabled: true, project: { id: folder, access: "folder" } })).status, 200);
  go(MORNING);
  await settled("done");
});

for (const mode of ["same", "other", "previous order", "signed out"]) {
  test("a scheduled helper uses the account confirmed with the task: " + mode, async t => {
    const setup = await planner(t);
    const { app, plan, change, go, settled, drivers } = setup;
    const person = await signing(setup, "chatgpt");
    if (mode === "signed out") { person.id = ""; await app.providers.refresh("chatgpt"); }
    const text = "delegate " + JSON.stringify([{ title: "Colour", model: "plan:chatgpt:gpt-test", task: "blue" }]);
    const { json: { task } } = await plan({ text });
    if (mode === "previous order") {
      delete app.planned.find(task.id).order.who.chatgpt;
      assert.equal((await change(task.id, { text })).status, 200);
    }
    person.id = mode === "other" ? "b" : "a";
    await app.providers.refresh("chatgpt");
    go(MORNING);
    const result = await settled("done");
    assert.equal(drivers.chatgpt.log.length, mode === "same" ? 1 : 0);
    if (mode !== "same") {
      const turn = app.store.findTurn(result.chat, result.runs[0].turn);
      assert.match(turn.assistant_response, /has not confirmed .*Scheduled/);
      assert.equal((await change(task.id, { enabled: false })).status, 200);
      assert.equal((await change(task.id, { enabled: true })).status, 200);
      go(MORNING + 24 * HOUR);
      await until(() => drivers.chatgpt.log.length === 1);
    }
  });
}

/** A task of a program that did not keep whose helpers may work for it, and what consens is told. */
async function before(t, body) {
  const server = await FakeServer.open(t, { greeting: { news: true, planned_news: true } });
  const setup = await planner(t, { server });
  await signing(setup, "chatgpt");
  const { json: { task: { id } } } = await setup.plan(body);
  delete setup.app.planned.find(id).order.who.chatgpt;
  const news = () => server.said.filter(({ t: about, kind }) => about === "news" && kind !== "over").map(({ kind, chat, task }) => [kind, chat, task?.mail]);
  const ran = (count) => until(async () => { const found = await setup.only(); return found.runs.length === count && found.runs[0].state === "done" && found; });
  return { ...setup, id, news, ran, helped: () => setup.drivers.chatgpt.log.length };
}

test("a helper nobody confirmed is told once, also where only news is wanted, and one click lets it work", async (t) => {
  const { app, id, go, ran, news, change, helped } = await before(t, { text: "hi there", only_news: true, mail: true });
  go(MORNING);
  assert.equal((await ran(1)).helper, "");
  await until(() => news().length === 1);
  const version = app.planned.find(id).order;
  app.planned.find(id).order = Object.freeze({ ...version, text: uses(["delegate", COLOUR], ["nothing_new", {}]) });

  go(MORNING + DAY);
  const first = await ran(2);
  assert.deepEqual([first.helper, first.runs[0].helper, first.runs[0].quiet, first.unread, helped()], ["chatgpt", "chatgpt", undefined, true, 0]);
  await until(() => news().length === 2);
  assert.deepEqual(news()[1], ["helper", "", true], "it leads to the task, where the button is");

  go(MORNING + 2 * DAY);
  const second = await ran(3);
  assert.deepEqual([second.helper, second.runs[0].helper, second.runs[0].quiet, news().length], ["chatgpt", "chatgpt", true, 2], "not with every run again");

  const confirmed = await change(id, { confirm: true });
  assert.deepEqual([confirmed.status, confirmed.json.task.helper, confirmed.json.task.enabled, confirmed.json.task.next], [200, "", true, second.next]);
  go(MORNING + 3 * DAY);
  assert.equal((await ran(4)).runs[0].helper, undefined);
  assert.equal(helped(), 1);
});

test("a task that ran once is confirmed and runs again without a new time", async (t) => {
  const { id, go, ran, news, change, browser, server, helped } = await before(t, { text: uses(["delegate", COLOUR]), when: { every: "once", at: new Date(MORNING).toISOString() } });
  go(MORNING);
  const first = await ran(1);
  assert.deepEqual([first.over, first.helper, helped()], [true, "chatgpt", 0]);
  await until(() => news().length === 1);
  assert.equal(news()[0][0], "helper");
  const confirmed = await change(id, { confirm: true });
  assert.deepEqual([confirmed.status, confirmed.json.task.helper, confirmed.json.task.over], [200, "", true]);
  assert.equal((await browser.send(server, `POST /planned/${id}/run`, { request: "click-1" })).status, 202);
  await ran(2);
  assert.equal(helped(), 1);
});

test("a run that lacks its helper and leaves a question tells the person of both", async (t) => {
  const question = { question: "Which symbol?", options: ["Star", "Pin"] };
  const { go, ran, news } = await before(t, { text: uses(["delegate", COLOUR], ["leave_questions", { questions: [question] }]) });
  go(MORNING);
  const { chat, helper } = await ran(1);
  assert.equal(helper, "chatgpt");
  await until(() => news().length === 2);
  assert.deepEqual(news().map(([kind, where]) => [kind, where]), [["helper", ""], ["waiting", chat]]);
});

test("a second tab that still shows the button confirms nothing, so it begins no further run", async (t) => {
  const { id, go, ran, change, only } = await before(t, { text: uses(["delegate", COLOUR]), when: { every: "once", at: new Date(MORNING).toISOString() } });
  go(MORNING);
  await ran(1);
  assert.equal((await change(id, { confirm: true })).status, 200);
  const late = await change(id, { confirm: true });
  assert.deepEqual([late.status, late.json.code], [409, "task_changed"]);
  assert.equal((await only()).runs.length, 1);
});

for (const when of [{ every: "once", at: new Date(MORNING).toISOString() }, { every: "daily", time: "08:00" }]) {
  test("a helper's account changed in a terminal before anybody looked is told with that run: " + when.every, async (t) => {
    const server = await FakeServer.open(t, { greeting: { news: true, planned_news: true } });
    const setup = await planner(t, { server });
    const person = await signing(setup, "chatgpt");
    const { json: { task: { id } } } = await setup.plan({ text: uses(["delegate", COLOUR]), when });
    person.id = "b";
    setup.go(MORNING);
    const ran = await setup.settled("done");
    assert.deepEqual([ran.helper, ran.runs[0].helper, setup.drivers.chatgpt.log.length], ["chatgpt", "chatgpt", 0]);
    await until(() => server.said.some(({ t: about, kind }) => about === "news" && kind === "helper"));
    assert.equal((await setup.change(id, { confirm: true })).json.task.helper, "");
  });
}

test("the click confirms the helper alone, and only somebody who can be named", async (t) => {
  const setup = await before(t, { text: uses(["delegate", COLOUR]) });
  const { id, go, ran, change, only, app } = setup;
  go(MORNING);
  await ran(1);
  const claude = await signing(setup), chatgpt = await signing(setup, "chatgpt");
  const was = app.planned.find(id).order.who.claude;
  chatgpt.id = "";
  await app.providers.refresh("chatgpt");
  assert.deepEqual([(await change(id, { confirm: true })).json.code, (await only()).helper], ["signed_out", "chatgpt"]);
  chatgpt.id = "a";
  claude.id = "b";
  for (const plan of ["claude", "chatgpt"]) await app.providers.refresh(plan);
  assert.equal((await change(id, { confirm: true })).status, 200);
  assert.equal(app.planned.find(id).order.who.claude, was, "whose plan the task itself uses takes its own click");
});

// Signed in, and the models are not confirmed just now -----------------------------

/** What a look at Claude says: `open.models` are there, or Claude Code has not confirmed them. */
function models({ app, drivers: { claude: driver } }) {
  const open = { confirmed: false, looks: 0 }, look = driver.look.bind(driver);
  driver.look = async () => {
    open.looks += 1;
    return { ...await look(), ...(open.confirmed ? {} : { models: [], detail: "claude_models_unconfirmed" }) };
  };
  // Each look may ask anew, as it would ten seconds later.
  const seen = app.providers.seen.bind(app.providers);
  app.providers.seen = (id) => { app.providers.looked = {}; return seen(id); };
  return open;
}

test("models that are not confirmed right now make a run wait, and it begins once they are", async (t) => {
  const setup = await planner(t);
  const { app, plan, go, only, settled, drivers } = setup;
  const { json: { task } } = await plan();
  const open = models(setup);
  await app.providers.refresh("claude");
  go(MORNING);
  await until(() => app.planned.tasks.get(task.id).waits?.code === "claude_models_unconfirmed");
  assert.deepEqual([(await only()).runs, drivers.claude.log.length], [[], 0], "no run that failed");
  const before = open.looks;
  open.confirmed = true;
  go(MORNING + 60_000);
  const done = await settled("done");
  assert.deepEqual([done.runs.length, drivers.claude.log.length, open.looks > before], [1, 1, true], "it looks again by itself");
});

test("where that lasts, each run is missed with its reason and the person hears of it once", async (t) => {
  const server = await FakeServer.open(t, { greeting: { news: true, planned_news: true } });
  const setup = await planner(t, { server });
  const { app, plan, go, only, drivers } = setup;
  const { json: { task } } = await plan();
  models(setup);
  await app.providers.refresh("claude");
  for (const day of [0, 1]) {
    go(MORNING + day * DAY);
    await until(() => app.planned.tasks.get(task.id).waits?.code === "claude_models_unconfirmed");
    go(MORNING + day * DAY + 2 * HOUR + 60_000);
    await until(async () => (await only()).runs.length === day + 1);
  }
  const { runs, enabled, off } = await only();
  assert.deepEqual([runs.map(({ state, code }) => [state, code]), enabled, off, drivers.claude.log.length],
    [[["missed", "claude_models_unconfirmed"], ["missed", "claude_models_unconfirmed"]], true, "", 0]);
  const news = () => server.said.filter(({ t: about }) => about === "news").map(({ kind, chat }) => [kind, chat]);
  await until(() => news().length);
  assert.deepEqual(news(), [["missed", ""]]);
});

test("run now and a message say the same of it, and never that the model is gone", async (t) => {
  const setup = await planner(t);
  const { app, server, browser, plan, drivers } = setup;
  const { json: { task } } = await plan();
  models(setup);
  await app.providers.refresh("claude");
  const run = await browser.send(server, `POST /planned/${task.id}/run`, { request: "click-1" });
  assert.deepEqual([run.status, run.json.code], [409, "claude_models_unconfirmed"]);
  const chat = await newChat(server);
  const asked = await server.ask("POST", "/agent", question(chat, "hi", OPUS));
  assert.match(JSON.stringify(asked.json ?? asked.frames), /claude_models_unconfirmed/);
  assert.equal(drivers.claude.log.length, 0);
});
