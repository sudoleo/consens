/** Whom the yes to balancing covers (connect/balancer.mjs), up to the moment a question goes out, and that no message is lost or leaves too early on the way there. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { computer, granted, newChat, question, until } from "./helpers.mjs";

const AUTO = "plan:auto", OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";
const HOUR = 3600_000, DAY = 24 * HOUR;
const later = { after: 0, waits: 60_000, again: 20, settles: 0, hop: 0 };
const window = (name, used, ms) => ({ window: name, used, resets_at: (Date.now() + ms) / 1000 });
const uses = (app, id, week, hours = 0) => app.providers.report(id, [window("five_hour", hours, 3 * HOUR), window("seven_day", week, 3 * DAY)]);
const planOf = (turn) => turn.agent_settings.selection.model_id.split(":")[1];

/** Somebody else is signed in there from now on, and nobody has looked yet. "" for nobody. */
function signIn(driver, account) {
  driver.first ||= driver.look;
  driver.look = async () => (account ? { ...await driver.first.call(driver), account } : { state: "signed_out", detail: "signed_out", account: "", plan: "", usage: [], models: [] });
  driver.whose = () => driver.look();
  driver.marks = () => account || "none";
}
/** `answer` is what the small model says, and `then` happens right after. */
function says(drivers, answer, then = () => {}) {
  const asked = [];
  for (const [plan, driver] of Object.entries(drivers)) driver.titles = async (text) => { asked.push({ plan, text }); then(); return typeof answer === "string" ? answer : JSON.stringify(answer); };
  return asked;
}
async function balanced(t, { make = computer, ...options } = {}) {
  const made = await make(t, { later, letters: { settles: 0, again: 30 }, balancing: { room: async () => true }, ...options });
  const { server, app, browser } = made;
  assert.equal((await (browser ? browser.send(server, "POST /balance", { on: true }) : server.ask("POST", "/balance", { on: true }))).status, 200);
  const turns = async (chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
  const say = (chat, text, more) => server.ask("POST", "/agent", question(chat, text, { model_id: AUTO, ...more }));
  return { ...made, turns, say, idle: () => until(() => app.runs.idle) };
}
const use = (...tools) => `use ${JSON.stringify(tools)}`;
const delegate = (task) => `delegate ${JSON.stringify([{ title: "Part", task: "hi", ...task }])}`;

for (const by of ["the agent", "the app"]) {
  test(`a task does not go to somebody who signed in after ${by} chose the plan`, async (t) => {
    const { server, app, browser, folder, drivers } = await balanced(t, { make: granted });
    const main = await newChat(server), say = (text, more) => browser.send(server, "POST /agent", question(main, text, { project: { id: folder, access: "folder" }, ...more }));
    await say("coordinate", { coordinates: true });
    if (by === "the app") uses(app, "claude", 1);
    const { model } = app.coordination;
    let chosen = null;
    app.coordination.model = function (...given) { chosen = model.apply(this, given); signIn(drivers.chatgpt, "b…b@o…r.com"); return chosen; };
    await say(use(["start_chat", { title: "Task", task: "hi", ...(by === "the agent" ? { model: GPT } : {}) }]));
    await until(() => app.runs.idle);
    assert.equal(chosen?.provider, "chatgpt");
    assert.deepEqual([drivers.chatgpt.log.length, [...app.store.chats.values()].filter((chat) => chat.started_by).length], [0, 0]);
  });
}

test("a helper does not go to somebody who signed in after the plan was chosen", async (t) => {
  const { server, app, say, drivers, idle } = await balanced(t);
  const { read } = app.runs.helpers;
  let wanted = null;
  app.runs.helpers.read = function (...given) { wanted = read.apply(this, given); signIn(drivers.chatgpt, "b…b@o…r.com"); return wanted; };
  await say(await newChat(server), delegate({ model: GPT }), { model_id: OPUS });
  await idle();
  assert.equal(wanted?.wanted?.[0].provider, "chatgpt");
  assert.equal(drivers.chatgpt.log.length, 0);
});

test("a message for plan:auto does not go to somebody who signed in after the plan was chosen, in a new chat or a later one", async (t) => {
  const { server, app, say, drivers, turns } = await balanced(t);
  uses(app, "claude", 0.5);
  uses(app, "chatgpt", 0.1);
  says(drivers, { model: GPT, effort: "low", reason: "" });
  const old = await newChat(server), fresh = await newChat(server);
  await say(old, "hi");
  const { start } = app.runs, before = drivers.chatgpt.log.length;
  app.runs.closeWarm();
  app.runs.start = function (...given) { signIn(drivers.chatgpt, "b…b@o…r.com"); return start.apply(this, given); };
  await say(fresh, "for the first account");
  assert.equal(drivers.chatgpt.log.length, before);
  signIn(drivers.chatgpt, "m…k@g…l.com");
  await app.providers.refresh("chatgpt");
  await say(old, "for the first account as well");
  assert.equal(drivers.chatgpt.log.length, before);
  for (const chat of [old, fresh]) assert.equal((await turns(chat)).at(-1).agent_failure.code, "account_changed");
});

test("a sign-in nobody has noticed yet when the message comes gets nothing either", async (t) => {
  const { server, app, say, drivers, turns } = await balanced(t);
  uses(app, "claude", 0.5);
  uses(app, "chatgpt", 0.1);
  says(drivers, { model: GPT, effort: "low", reason: "" });
  const old = await newChat(server), fresh = await newChat(server);
  await say(old, "hi");
  app.runs.closeWarm();
  const before = drivers.chatgpt.log.length;
  signIn(drivers.chatgpt, "b…b@o…r.com");
  for (const chat of [old, fresh]) {
    await say(chat, "for the first account");
    assert.equal(drivers.chatgpt.log.length, before);
    assert.equal(planOf((await turns(chat)).at(-1)), "claude");
  }
});

test("a conversation with an account the yes was not for stays there, or is refused", async (t) => {
  const { server, app, say, drivers, turns } = await balanced(t);
  const asked = says(drivers, { model: OPUS, effort: "low", reason: "" });
  signIn(drivers.chatgpt, "b…b@o…r.com");
  await app.providers.refresh("chatgpt");
  const chat = await newChat(server);
  await say(chat, "told to the other account", { model_id: GPT });
  for (const text of ["and more", "and again"]) {
    const { frames: said } = await say(chat, text);
    const { turn } = said.at(-1).data;
    assert.deepEqual([planOf(turn), turn.status, turn.agent_settings.balance.kind, turn.agent_settings.balance.by], ["chatgpt", "completed", "stays", "kept"]);
    // Used up as well: like any message, it is asked and its card says so.
    uses(app, "chatgpt", 1);
  }
  signIn(drivers.chatgpt, "c…c@o…r.com");
  await app.providers.refresh("chatgpt");
  const other = await say(chat, "who reads this");
  assert.deepEqual([other.status, other.json.code], [409, "account_changed"]);
  signIn(drivers.chatgpt, "");
  await app.providers.refresh("chatgpt");
  const nobody = await say(chat, "and this");
  assert.deepEqual([nobody.status, nobody.json.code], [409, "signed_out"]);
  // The one the yes was for is back, but these words were never said to them.
  signIn(drivers.chatgpt, "m…k@g…l.com");
  await app.providers.refresh("chatgpt");
  assert.deepEqual([(await say(chat, "or this")).json.code, asked.length, drivers.claude.log.length], ["account_changed", 0, 0]);
  assert.equal((await turns(chat)).length, 3);
});

test("the agent hands nothing to a plan that was left out, unless the person named it", async (t) => {
  const { server, app, say, drivers } = await balanced(t);
  signIn(drivers.chatgpt, "b…b@o…r.com");
  await app.providers.refresh("chatgpt");
  const chat = await newChat(server);
  assert.match(app.runs.helpers.models(), /plan:chatgpt:gpt-test \(GPT Test, left out/);
  assert.ok(!/Claude Opus, left out/.test(app.runs.helpers.models()));
  await say(chat, delegate({ model: GPT }), { model_id: OPUS });
  assert.equal(drivers.chatgpt.log.length, 0);
  await say(chat, `${delegate({ model: GPT })} for x@GPT Test and @GPT Testing`, { model_id: OPUS });
  assert.equal(drivers.chatgpt.log.length, 0, "an address and another name are no such word");
  const named = drivers.claude.log.length;
  const { read } = app.runs.helpers;
  app.runs.helpers.read = function (run, input) { return read.call(this, { ...run, turn: { ...run.turn, question: "Let @GPT Test do it" } }, input); };
  await say(chat, delegate({ model: GPT }), { model_id: OPUS });
  assert.ok(drivers.claude.log.length > named);
  assert.equal(drivers.chatgpt.log.length, 1);
});

test("a chat on a plan that was left out hands on nothing by itself, and its own plan stays open to it", async (t) => {
  const { server, app, say, drivers } = await balanced(t);
  signIn(drivers.chatgpt, "b…b@o…r.com");
  await app.providers.refresh("chatgpt");
  const chat = await newChat(server);
  await say(chat, delegate({ model: OPUS }), { model_id: GPT });
  assert.equal(drivers.claude.log.length, 0);
  const before = drivers.chatgpt.log.length;
  await say(chat, delegate({}), { model_id: GPT });
  await say(chat, delegate({ model: AUTO }), { model_id: GPT });
  assert.deepEqual([drivers.claude.log.length, drivers.chatgpt.log.length - before >= 4], [0, true]);
});

for (const state of ["signed_out", "error"]) {
  test(`an old "${state}" moves no chat and refuses none`, async (t) => {
    const { server, app, say, drivers } = await balanced(t);
    const chat = await newChat(server);
    await say(chat, "hi", { model_id: OPUS });
    const stale = () => { app.providers.set("claude", { state, detail: state === "error" ? "provider_error" : "signed_out" }); app.providers.looked.claude = 0; };
    stale();
    const { frames: said } = await say(chat, "go on");
    assert.equal(planOf(said.at(-1).data.turn), "claude");
    stale();
    uses(app, "chatgpt", 1);
    const fresh = await say(await newChat(server), "a new one");
    assert.equal(fresh.status, 200);
    assert.equal(planOf(fresh.frames.at(-1).data.turn), "claude");
    assert.equal(drivers.chatgpt.log.length, 0);
  });
}

test("nothing leaves for the small question before the message itself is allowed", async (t) => {
  const { server, app, browser, folder, say, drivers } = await balanced(t, { make: granted });
  const asked = says(drivers, { model: OPUS, effort: "low", reason: "" });
  const chat = await newChat(server);
  assert.equal((await say(chat, "a", { file_ids: ["f".repeat(32)] })).status, 422);
  assert.equal((await say(chat, "b", { project: { id: folder, access: "folder" } })).status, 403);
  assert.equal((await say(chat, "c", { project: { id: "0".repeat(12), access: "folder" } })).status >= 400, true);
  const running = say(chat, "steps hush", { model_id: OPUS });
  await until(() => app.runs.running.get(chat)?.begun);
  assert.deepEqual([(await say(chat, "d")).json.code, asked.length], ["busy", 0]);
  app.runs.stop(chat, app.runs.running.get(chat).request);
  await running;
  // A right that was taken away meanwhile counts, too.
  const other = await newChat(server);
  says(drivers, { model: OPUS, effort: "low", reason: "" }, () => app.access.grant("own"));
  const before = drivers.claude.log.length;
  const refused = await browser.send(server, "POST /agent", question(other, "e", { model_id: AUTO, project: { id: folder, access: "folder" } }));
  assert.deepEqual([refused.status >= 400, drivers.claude.log.length], [true, before]);
});

test("a message that comes while a chat is about to go on is not lost", async (t) => {
  const { server, app, say, drivers, turns, idle } = await balanced(t);
  const { ask } = app.runs;
  const spent = new Set();
  // The plan refuses the first question of each chat.
  app.runs.ask = async function (run, ...more) {
    if (run.provider === "claude" && !spent.has(run.chat)) { spent.add(run.chat); return { k: "failed", code: "limit_reached", resets_at: (Date.now() + HOUR) / 1000 }; }
    if (run.later?.order && hold) { held += 1; await Promise.race([hold, run.halted]); if (run.stopping) return { k: "failed", code: run.stopping }; }
    return ask.call(this, run, ...more);
  };
  let held = 0, open;
  const hold = new Promise((resolve) => { open = resolve; });
  // It has begun and nothing has gone out yet.
  const chat = await newChat(server);
  await say(chat, "first", { model_id: OPUS });
  await until(() => held);
  const { status, frames: said } = await say(chat, "what the person says now", { model_id: GPT });
  assert.equal(status, 200);
  assert.equal(said.at(-1).data.turn.status, "completed");
  open();
  await idle();
  assert.equal(drivers.chatgpt.log.length, 1);
  assert.equal((await turns(chat)).filter((turn) => turn.status === "completed").length, 1);
});

test("while the plan for a message is being chosen, the chat does not go on by itself", async (t) => {
  const { server, app, say, drivers, turns, idle } = await balanced(t);
  const chat = await newChat(server);
  await say(chat, "first", { model_id: OPUS });
  const { message } = app.balancer;
  let other = "";
  // An order comes due just now.
  app.balancer.message = async function (...given) {
    if (other) return null;
    other = "asked";
    other = await app.api.asLater(chat, question(chat, "by itself", { model_id: OPUS }), { device: "", signed: false, still: () => true, letters: [] });
    return message.apply(this, given);
  };
  assert.equal((await say(chat, "what the person says now")).status, 200);
  await idle();
  assert.equal(other, "busy");
  assert.deepEqual((await turns(chat)).map((turn) => turn.question), ["first", "what the person says now"]);
  assert.equal(drivers.chatgpt.log.length, 0);
});

/** Claude is used up in the middle of the work, and a chat goes on although the model it had is gone: then there is a choice. */
async function choosing(t, options) {
  const { now } = Date;
  let ahead = 0;
  t.mock.method(Date, "now", () => now() + ahead);
  const logged = [], made = await balanced(t, { log: (event, data) => logged.push({ event, ...data }), ...options });
  const { server, app, drivers, say, turns, idle } = made, chat = await newChat(server);
  const { ask } = app.runs;
  const refused = new Set();
  app.runs.ask = async function (run, ...more) {
    if (refused.has(run.provider)) return ask.call(this, run, ...more);
    refused.add(run.provider);
    if (run.provider === "claude") run.writer.text("Half of it.");
    return { k: "failed", code: "limit_reached", resets_at: (Date.now() + 9000) / 1000 };
  };
  await say(chat, "Tidy the garden plan", { model_id: OPUS });
  await until(async () => (await turns(chat)).length === 2 && app.later.of(chat)?.balance?.now === false);
  await idle();
  drivers.claude.first ||= drivers.claude.look;
  drivers.claude.look = async () => { const found = await drivers.claude.first.call(drivers.claude); return { ...found, models: found.models.filter(({ id }) => id !== "opus") }; };
  await app.providers.refresh("claude");
  return { ...made, chat, logged, due: () => { ahead += 11_000; app.clock.check(); } };
}

test("nobody waits for a chat that goes on by itself, so the small model has more time there, and the log says how it went", async (t) => {
  const { app, drivers, chat, logged, due, turns, idle, server, say } = await choosing(t, { balancing: { room: async () => true, longest: 60, patient: 5000 } });
  for (const driver of Object.values(drivers)) driver.titles = () => new Promise((resolve) => { setTimeout(resolve, 200, JSON.stringify({ model: GPT, effort: "low", reason: "Hier ist noch viel übrig." })); });
  due();
  await until(async () => (await turns(chat)).length === 3);
  await idle();
  assert.deepEqual([planOf((await turns(chat)).at(-1)), (await turns(chat)).at(-1).agent_settings.balance.by], ["chatgpt", "ai"]);
  // The person waits for this one. A timer can go off before the clock has come as far: here it stands still.
  const another = await newChat(server), stands = Date.now(), clock = t.mock.method(Date, "now", () => stands);
  assert.equal((await say(another, "hi")).frames.at(-1).data.turn.agent_settings.balance.by, "fallback");
  clock.mock.restore();
  for (const driver of Object.values(drivers)) driver.titles = async () => "no idea";
  app.balancer.longest = 3000;
  await say(await newChat(server), "hi");
  const log = logged.filter(({ event }) => event === "plan_chosen");
  assert.deepEqual(log.map(({ outcome }) => outcome), ["chosen", "late", "invalid"]);
  for (const one of log) {
    assert.ok(Number.isInteger(one.ms));
    assert.deepEqual(Object.keys(one).filter((key) => key !== "code").sort(), ["event", "longest", "ms", "outcome", "provider"], "nothing of the chat");
  }
});

test("an order that has to wait for its turn once more keeps its choice", async (t) => {
  const { app, drivers, chat, due, turns, idle } = await choosing(t);
  const asked = says(drivers, { model: GPT, effort: "low", reason: "Hier ist noch viel übrig." });
  const { go } = app.later;
  let busy = 2;
  app.later.go = async (...given) => (busy-- > 0 ? "busy" : go(...given));
  due();
  await until(() => busy === 1);
  for (let left = 200; left && (await turns(chat)).length < 3; left -= 1) { app.clock.check(); await new Promise((resolve) => { setTimeout(resolve, 25); }); }
  await idle();
  const { balance } = (await turns(chat)).at(-1).agent_settings;
  assert.deepEqual([(await turns(chat)).length, asked.length, balance.by, balance.reason], [3, 1, "ai", "Hier ist noch viel übrig."]);
});

test("a small question does not outlive its time while the memory is looked at", async (t) => {
  let free;
  const room = new Promise((resolve) => { free = resolve; });
  const { server, app, say, drivers, idle } = await balanced(t, { balancing: { room: () => room, longest: 50 } });
  const asked = says(drivers, { model: GPT, effort: "low", reason: "" });
  uses(app, "claude", 0.5);
  uses(app, "chatgpt", 0.4);
  await say(await newChat(server), "hi");
  free(true);
  await new Promise((resolve) => { setTimeout(resolve, 60); });
  await idle();
  assert.equal(asked.length, 0);
});

test("a level without a model is one that fits, and one for a named model has to be one of its own", async (t) => {
  const { server, app, say, drivers } = await balanced(t);
  uses(app, "claude", 1);
  const chat = await newChat(server);
  // The only plan left has no "high".
  await say(chat, use(["delegate", { tasks: [{ title: "Part", task: "hi", effort: "high" }] }]), { model_id: OPUS });
  assert.deepEqual(drivers.chatgpt.log.map(({ effort }) => effort), ["medium"]);
  await say(chat, delegate({ model: GPT, effort: "high" }), { model_id: OPUS });
  assert.equal(drivers.chatgpt.log.length, 1);
  await server.ask("POST", "/balance", { on: false });
  uses(app, "claude", 0.1);
  const before = drivers.claude.log.length;
  await say(chat, delegate({ effort: "medium" }), { model_id: OPUS });
  assert.ok(drivers.claude.log.slice(before).some(({ effort }) => effort === "low"), "Claude Opus has low and high");
});
