/** The person's plans are balanced (connect/balancer.mjs): who chooses, who is asked, what happens without an answer or after a limit, and what never happens without the switch. The models' answers are staged. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { Balancer, checkBy, ROUNDS } from "../../connect/balancer.mjs";
import { FAKE_MODELS } from "./fake_driver.mjs";
import { computer, frames, granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const AUTO = "plan:auto", OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";
/** A page gets no plan by name, only the model. */
const planOf = (turn) => turn.agent_settings.selection.model_id.split(":")[1];
const HOUR = 3600_000, DAY = 24 * HOUR;
const soon = { after: 0, waits: 60_000, again: 20, settles: 0, hop: 0 };
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const window = (name, used, ms) => ({ window: name, used, resets_at: (Date.now() + ms) / 1000 });
/** What the plans have used, as they told it a moment ago. */
const uses = (app, id, week, hours = 0) => app.providers.report(id, [window("five_hour", hours, 3 * HOUR), window("seven_day", week, 3 * DAY)]);

async function balanced(t, { on = true, make = computer, ...options } = {}) {
  const setup = await make(t, { later: soon, balancing: { room: async () => true }, ...options });
  const { server, app } = setup;
  const turn = (value) => server.ask("POST", "/balance", { on: value, lang: "de" });
  if (on) assert.equal((await turn(true)).status, 200);
  return { ...setup, turn, turns: (chat) => turnsOf(server, chat), idle: () => until(() => app.runs.idle) };
}
/** What the small model says when it is asked to choose, and every request it got. */
function says(drivers, answer) {
  const asked = [];
  for (const [plan, driver] of Object.entries(drivers)) {
    driver.titles = async (text) => {
      asked.push({ plan, text });
      return typeof answer === "function" ? answer(asked.length) : typeof answer === "string" ? answer : JSON.stringify(answer);
    };
  }
  return asked;
}
const WHY = "Bei ChatGPT verfällt sonst bald viel.";
/** The plan refuses the next questions, `times` of them, free again in `ms`. */
function refuses(driver, ms, { times = 1, begun = false } = {}) {
  const open = driver.open.bind(driver), state = { asked: 0, left: times, at: ms && Date.now() + ms };
  driver.open = async (options) => {
    const session = await open(options), ask = session.ask.bind(session);
    session.ask = async (text, emit, given) => {
      if (state.left <= 0 || options.search === false) return ask(text, emit, given);
      const refused = await given.begin();
      if (refused) return refused;
      state.left -= 1;
      state.asked += 1;
      if (begun) emit({ k: "text", text: "Half of it." });
      return { k: "failed", code: "limit_reached", session: session.id, ...(state.at ? { resets_at: state.at / 1000 } : {}) };
    };
    return session;
  };
  return state;
}

test("it is off until somebody turns it on, and then nothing is new", async (t) => {
  const { server, app, turns, drivers } = await balanced(t, { on: false });
  assert.deepEqual((await server.ask("GET", "/access")).json.balance, { on: false, plans: [], left_out: [] });
  assert.equal(fs.existsSync(path.join(app.device.dir, "balance.json")), false);
  const chat = await newChat(server);
  const refused = await server.ask("POST", "/agent", question(chat, "hi", { model_id: AUTO }));
  assert.deepEqual([refused.status, refused.json.code], [422, "model_unavailable"]);
  refuses(drivers.claude, HOUR);
  await server.ask("POST", "/agent", question(chat, "hi"));
  await sleep(100);
  const [turn, ...more] = await turns(chat);
  assert.deepEqual([turn.agent_failure.code, more.length, turn.agent_settings.balance, app.later.of(chat)], ["limit_reached", 0, undefined, null]);
  assert.equal((await server.ask("POST", "/balance", { on: "yes" })).status, 422);
});

test("the yes is for the accounts of that moment, is kept, and a no holds at once", async (t) => {
  const { server, app, drivers, turn } = await balanced(t);
  assert.deepEqual((await server.ask("GET", "/access")).json.balance, { on: true, plans: ["claude", "chatgpt"], left_out: [] });
  const file = path.join(app.device.dir, "balance.json");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8"))).sort(), ["lang", "on", "who"]);
  const again = new Balancer({ file, providers: app.providers, runs: app.runs });
  assert.deepEqual(again.shown().plans, ["claude", "chatgpt"]);
  // Somebody else signs in to ChatGPT.
  const { whose, look } = drivers.chatgpt;
  drivers.chatgpt.look = async () => ({ ...await look.call(drivers.chatgpt), account: "o…r@g…l.com" });
  drivers.chatgpt.whose = drivers.chatgpt.look;
  await app.providers.refresh("chatgpt");
  assert.deepEqual(app.balancer.shown(), { on: true, plans: ["claude"], left_out: ["chatgpt"] });
  uses(app, "claude", 0.9);
  const chat = await newChat(server);
  const { frames: said } = await server.ask("POST", "/agent", question(chat, "hi", { model_id: AUTO }));
  assert.deepEqual([planOf(said.at(-1).data.turn), said.at(-1).data.turn.agent_settings.balance.passed], ["claude", { chatgpt: "not_agreed" }]);
  Object.assign(drivers.chatgpt, { whose, look });
  await turn(false);
  assert.deepEqual([app.balancer.on, new Balancer({ file, providers: app.providers, runs: app.runs }).on], [false, false]);
  fs.writeFileSync(file, "{");
  assert.equal(new Balancer({ file, providers: app.providers, runs: app.runs }).on, false, "a damaged file is no yes");
});

test("a new chat goes where a small model says, with its reason, and stays there", async (t) => {
  const { server, app, drivers, turns, turn } = await balanced(t);
  uses(app, "claude", 0.1);
  uses(app, "chatgpt", 0.8);
  const asked = says(drivers, { model: GPT, effort: "medium", reason: WHY });
  const chat = await newChat(server), body = question(chat, "Plan my week", { model_id: AUTO, reasoning_effort: "high", timezone: "Europe/Berlin" });
  const { turn: first } = (await server.ask("POST", "/agent", body)).frames.at(-1).data;
  assert.deepEqual(first.agent_settings.balance, { kind: "started", by: "ai", provider: "chatgpt", model_id: GPT, label: "GPT Test", reason: WHY, passed: {}, asked: AUTO });
  assert.deepEqual([planOf(first), first.agent_settings.selection, first.status], ["chatgpt", { model_id: GPT, reasoning_effort: "medium" }, "completed"], "an older page reads the real model");
  assert.equal(asked.length, 1);
  for (const part of ["Plan my week", "- week: 90% left", "- week: 20% left", "The person set the thinking to high.", "German (informal, du)", "The person begins a new chat."]) assert.ok(asked[0].text.includes(part), part);
  assert.ok(!/@|m…k/.test(asked[0].text), "nobody is named");
  const [row] = (await server.ask("GET", "/bookmarks")).json.bookmarks;
  assert.equal(row.balance.reason, WHY);
  assert.equal((await server.ask("POST", "/agent", body)).json.turn_id, first.id, "the same message once more is no second one");
  await server.ask("POST", "/agent", question(chat, "and", { model_id: AUTO }));
  assert.deepEqual((await turns(chat)).map((one) => [planOf(one), one.agent_settings.balance.kind, one.agent_settings.balance.by]), [["chatgpt", "started", "ai"], ["chatgpt", "stays", "kept"]]);
  assert.equal(asked.length, 1, "nobody is asked while the chat can stay");
  // What the person names holds, and leaves nothing behind.
  await server.ask("POST", "/agent", question(chat, "you", { model_id: OPUS }));
  assert.deepEqual([planOf((await turns(chat)).at(-1)), (await turns(chat)).at(-1).agent_settings.balance, app.store.get(chat).balance], ["claude", undefined, undefined]);
  const several = await server.ask("POST", "/agent", question(chat, "both", { models: [{ model_id: AUTO }, { model_id: OPUS }] }));
  assert.equal(several.json.code, "model_unavailable");
  await turn(false);
  assert.equal((await server.ask("POST", "/agent", question(chat, "x", { model_id: AUTO }))).json.code, "model_unavailable");
});

test("without a usable answer in time the plain way out counts, and nobody waits", async (t) => {
  const never = () => new Promise(() => {});
  for (const [name, answer] of Object.entries({ never, nonsense: "Claude, I think.", gone: { model: "plan:claude:opus-99" }, closed: { model: "plan:gemini:gemini-pro" }, broken: () => { throw new Error("broken"); }, spent: () => ({ code: "provider_busy" }) })) {
    const { server, app, drivers, turns } = await balanced(t, { balancing: { room: async () => true, longest: 300 } });
    uses(app, "claude", 0.9);
    uses(app, "chatgpt", 0.2);
    const asked = says(drivers, answer), chat = await newChat(server), began = Date.now();
    await server.ask("POST", "/agent", question(chat, "hi", { model_id: AUTO }));
    const [turn] = await turns(chat), { balance } = turn.agent_settings;
    assert.deepEqual([planOf(turn), balance.by, balance.kind, balance.reason, turn.status, asked.length], ["chatgpt", "fallback", "started", "", "completed", 1], name);
    assert.ok(Date.now() - began < 2500, `${name}: ${Date.now() - began} ms`);
  }
});

test("the last plan used is the plain way out for a new chat, and without memory nobody is asked", async (t) => {
  const { server, app, drivers, turns } = await balanced(t, { balancing: { room: async () => false } });
  uses(app, "claude", 0.9);
  uses(app, "chatgpt", 0.2);
  const asked = says(drivers, { model: GPT }), before = await newChat(server), chat = await newChat(server);
  await server.ask("POST", "/agent", question(before, "hi"));
  await server.ask("POST", "/agent", question(chat, "hi", { model_id: AUTO }));
  assert.deepEqual([planOf((await turns(chat))[0]), asked.length], ["claude", 0]);
});

test("the one plan there is needs no question", async (t) => {
  const { server, app, drivers, turns } = await balanced(t);
  const asked = says(drivers, { model: OPUS });
  app.providers.outcome("claude", { k: "failed", code: "limit_reached", resets_at: (Date.now() + HOUR) / 1000 });
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi", { model_id: AUTO }));
  const { balance } = (await turns(chat))[0].agent_settings;
  assert.deepEqual([balance.provider, balance.by, balance.passed, asked.length], ["chatgpt", "only", { claude: "used_up" }, 0]);
});

test("an answer that meets a limit goes on with another plan by itself, once, and knows what was said", async (t) => {
  for (const begun of [false, true]) {
    const { server, app, drivers, turns, idle } = await balanced(t);
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "The word is plum."));
    // The program that is ready would not refuse.
    app.runs.closeWarm();
    const state = refuses(drivers.claude, HOUR, { begun, times: 9 });
    const { frames: said } = await server.ask("POST", "/agent", question(chat, "What was it?"));
    assert.equal(said.at(-1).data.saved_answer.turn.agent_failure.balance, "moves");
    await until(async () => (await turns(chat)).length === 3);
    await idle();
    await sleep(100);
    const all = await turns(chat), last = all.at(-1);
    assert.deepEqual([all.length, planOf(last), last.status, state.asked], [3, "chatgpt", "completed", 1]);
    const { balance } = last.agent_settings;
    assert.deepEqual([balance.kind, balance.by, balance.from.provider, balance.from.label, balance.asked], ["moved", "only", "claude", "Claude Opus", undefined]);
    assert.ok(Date.parse(balance.from.until) > Date.now());
    assert.equal(last.agent_settings.chosen, undefined, "the page goes on with the plan the chat is at now");
    assert.equal(last.question, begun ? "Das Abo davor ist aufgebraucht, du machst hier weiter. Mach dort weiter, wo die Arbeit steht." : "What was it?");
    const [heard] = drivers.chatgpt.log;
    assert.match(heard.text, /The word is plum\./, "the new one gets the conversation");
    assert.equal(drivers.chatgpt.log.length, 1);
    if (begun) assert.match(heard.text, /Half of it\./);
    assert.equal(app.later.of(chat), null);
  }
});

test("all used up: a temporary chat is promised nothing, because it does not go on by itself", async (t) => {
  const { server, app, drivers, turns, idle } = await balanced(t);
  refuses(drivers.claude, 5 * HOUR);
  refuses(drivers.chatgpt, 9000);
  const usual = await newChat(server);
  await server.ask("POST", "/agent", question(usual, "hi"));
  await until(async () => (await turns(usual)).length === 2 && app.later.of(usual)?.balance?.now === false);
  await idle();
  const chat = await newChat(server, { temporary: true });
  await server.ask("POST", "/agent", question(chat, "hi", { model_id: AUTO }));
  await idle();
  const all = await turns(chat);
  assert.deepEqual([all.length, all[0].agent_settings.balance.kind, all[0].agent_settings.balance.until], [1, "started", undefined]);
  assert.equal(app.later.of(chat), null);
});

test("all used up: it waits for the first that is free, and goes on there", async (t) => {
  const { now } = Date;
  let ahead = 0;
  t.mock.method(Date, "now", () => now() + ahead);
  const { server, app, drivers, turns, idle } = await balanced(t);
  refuses(drivers.claude, 5 * HOUR);
  const gpt = refuses(drivers.chatgpt, 9000);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  await until(async () => (await turns(chat)).length === 2 && app.later.of(chat)?.balance?.now === false);
  await idle();
  const order = app.later.of(chat);
  assert.ok(Math.abs(order.at - gpt.at) < 1500, "the earlier of the two");
  assert.deepEqual([order.shown.balance, app.runs.tasks.describe(chat).balance], ["waits", "waits"]);
  await sleep(80);
  assert.equal((await turns(chat)).length, 2, "not before");
  ahead += 11_000;
  app.clock.check();
  await until(async () => (await turns(chat)).length === 3);
  await idle();
  const last = (await turns(chat)).at(-1);
  assert.deepEqual([planOf(last), last.status, last.agent_settings.balance.kind], ["chatgpt", "completed", "refilled"]);
});

/** Claude is used up in the middle of the work and ChatGPT refuses at once. Then both are free again, `ahead` ms later. */
async function bothFree(t, before = () => {}) {
  const { now } = Date;
  let ahead = 0;
  t.mock.method(Date, "now", () => now() + ahead);
  const made = await balanced(t), { server, app, drivers, turns, idle } = made;
  refuses(drivers.claude, 9000, { begun: true });
  refuses(drivers.chatgpt, 9000);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "Tidy the garden plan", { reasoning_effort: "high" }));
  await until(async () => (await turns(chat)).length === 2 && app.later.of(chat)?.balance?.now === false);
  await idle();
  await before(made);
  ahead += 11_000;
  const asked = says(drivers, { model: GPT, effort: "low", reason: "Bei ChatGPT ist gerade am meisten übrig." });
  app.clock.check();
  await until(async () => (await turns(chat)).length === 3);
  await idle();
  assert.equal(app.later.of(chat), null);
  return { asked, last: (await turns(chat)).at(-1) };
}

test("free again together: it goes on where the work was, with the same model and level, and nobody is asked", async (t) => {
  const { asked, last } = await bothFree(t), { balance, selection } = last.agent_settings;
  assert.deepEqual([asked.length, selection, last.status], [0, { model_id: OPUS, reasoning_effort: "high" }, "completed"]);
  assert.deepEqual([balance.kind, balance.by, balance.reason, balance.from], ["refilled", "kept", "", undefined]);
});

test("where the model that had the work is gone, a small model says where it goes on, and hears what happened", async (t) => {
  const { asked, last } = await bothFree(t, async ({ app, drivers }) => {
    const { look } = drivers.claude;
    drivers.claude.look = async () => { const found = await look.call(drivers.claude); return { ...found, models: found.models.filter(({ id }) => id !== "opus") }; };
    await app.providers.refresh("claude");
  });
  const { balance, selection } = last.agent_settings;
  assert.deepEqual([selection, balance.kind, balance.by, balance.reason], [{ model_id: GPT, reasoning_effort: "low" }, "refilled", "ai", "Bei ChatGPT ist gerade am meisten übrig."]);
  assert.equal(asked.length, 1);
  assert.match(asked[0].text, /The plan of a chat was used up in the middle of its work, and it goes on now\.[^]*Tidy the garden plan/);
});

test("plans that refuse again and again end it: no circle", async (t) => {
  // Without a time it is waited for a while, with one that is over nobody knows more.
  for (const [ms, waits] of [[0, true], [-HOUR, false]]) {
    const { server, app, drivers, turns, idle } = await balanced(t);
    const claude = refuses(drivers.claude, ms, { times: 99 }), gpt = refuses(drivers.chatgpt, ms, { times: 99 });
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "hi"));
    await until(async () => (await turns(chat)).length === 2);
    await idle();
    await sleep(150);
    assert.deepEqual([claude.asked, gpt.asked, (await turns(chat)).length], [1, 1, 2], "each one was asked once");
    const order = app.later.of(chat);
    assert.equal(Boolean(order), waits);
    if (waits) assert.ok(order.at > Date.now() + 20 * 60_000);
  }
  assert.ok(ROUNDS <= 10);
});

test("the person's Stop, a new message, the archive and the switch take it back", async (t) => {
  const ways = {
    stop: ({ server }, chat, turn) => server.ask("POST", `/agent/chats/${chat}/requests/${turn.client_request_id}/stop`, {}),
    later: ({ server }, chat) => server.ask("DELETE", `/agent/chats/${chat}/later`),
    archive: ({ server }, chat) => server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived: true }),
    off: ({ turn }) => turn(false),
  };
  for (const [name, take] of Object.entries(ways)) {
    const one = await balanced(t, { later: { ...soon, hop: 400 } });
    refuses(one.drivers.claude, HOUR);
    const chat = await newChat(one.server);
    await one.server.ask("POST", "/agent", question(chat, "hi"));
    const [turn] = await one.turns(chat);
    assert.ok(one.app.later.of(chat), name);
    await take(one, chat, turn);
    await sleep(600);
    assert.deepEqual([(await one.turns(chat)).length, one.drivers.chatgpt.log.length], [1, 0], name);
  }
});

test("a conversation never goes to an account the yes was not for", async (t) => {
  const { server, app, drivers, turns } = await balanced(t, { later: { ...soon, hop: 300 } });
  refuses(drivers.claude, HOUR);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "secret plan"));
  assert.ok(app.later.of(chat).balance.now);
  const { look } = drivers.chatgpt;
  drivers.chatgpt.look = async () => ({ ...await look.call(drivers.chatgpt), account: "o…r@g…l.com" });
  drivers.chatgpt.whose = drivers.chatgpt.look;
  drivers.chatgpt.marks = () => "another";
  await sleep(700);
  assert.deepEqual([(await turns(chat)).length, drivers.chatgpt.log.length], [1, 0]);
  // And what somebody else said to Claude does not leave it.
  const other = await balanced(t);
  other.app.balancer.who = { claude: "somebody", chatgpt: other.app.providers.account("chatgpt") };
  refuses(other.drivers.claude, HOUR);
  const chat2 = await newChat(other.server);
  await other.server.ask("POST", "/agent", question(chat2, "hi"));
  await sleep(150);
  assert.deepEqual([(await other.turns(chat2)).length, other.drivers.chatgpt.log.length], [1, 0]);
});

test("where browsers are approved, one of them has to turn it on, and nobody needs one to turn it off", async (t) => {
  const { server, browser, app } = await granted(t);
  const refused = await server.ask("POST", "/balance", { on: true });
  assert.deepEqual([refused.status >= 400, app.balancer.on], [true, false]);
  assert.equal((await browser.send(server, "POST /balance", { on: true, lang: "en" })).status, 200);
  assert.equal(app.balancer.on, true);
  assert.equal((await server.ask("POST", "/balance", { on: false })).status, 200);
  assert.equal(app.balancer.on, false);
});

const hand = (...tasks) => `delegate ${JSON.stringify(tasks.map((task, index) => ({ title: `Part ${index + 1}`, ...task })))}`;
const helpersOf = (turn) => turn.agent_activity.find((item) => item.name === "delegate")?.helpers;

test("the agent chooses for its helpers: it gets the facts first, and its reason stands there", async (t) => {
  const { server, app, drivers, turns } = await balanced(t);
  uses(app, "claude", 0.4);
  const asked = says(drivers, { model: OPUS }), chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, hand({ task: "hi" })));
  const [turn] = await turns(chat);
  assert.match(turn.assistant_response, /REFUSED The person lets you choose the plan for each task\.[\s\S]*Claude\n[\s\S]*- week: 60% left[\s\S]*ChatGPT\n- 5 hours: unknown[\s\S]*Nothing was started\./);
  assert.equal(helpersOf(turn), undefined);
  // Those of the same moment hear it as well, and one that leaves it open later gets the plain way out.
  const run = { chat, provider: "claude", turn, place: { access: "own" }, helpers: [] };
  assert.match(app.balancer.handed(run, {}).ask, /Call again/);
  assert.equal(app.balancer.handed(run, { model: AUTO }).ask, "The plans were just listed.");
  run.toldPlans -= 5000;
  assert.deepEqual([app.balancer.handed(run, {}).provider, app.balancer.handed(run, {}).by], ["claude", "fallback"]);
  assert.equal(app.balancer.handed(run, { model: GPT }), null, "a named model holds");

  await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["plan_limits", {}], ["delegate", { tasks: [{ title: "A", task: "hi", model: GPT, effort: "low", reason: WHY }, { title: "B", task: "hi", model: OPUS, reason: "Siehe https://example.org" }] }]])}`));
  const helpers = helpersOf((await turns(chat))[1]);
  assert.deepEqual(helpers.map(({ provider, balance }) => [provider, balance.by, balance.kind, balance.reason]), [["chatgpt", "agent", "started", WHY], ["claude", "agent", "started", ""]]);
  assert.equal((await turns(helpers[0].id))[0].agent_settings.reasoning_effort, "low");
  assert.equal(asked.length, 0, "no model is asked beside the agent");
});

test("a helper can be told how much to think, and only what its model has", async (t) => {
  const { server, app, turns } = await balanced(t, { on: false });
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, hand({ task: "hi", model: GPT, effort: "medium" }, { task: "hi", model: GPT }, { task: "hi" }), { reasoning_effort: "high" }));
  const helpers = helpersOf((await turns(chat))[0]);
  const efforts = [];
  for (const { id, balance } of helpers) efforts.push([(await turns(id))[0].agent_settings.reasoning_effort, balance]);
  assert.deepEqual(efforts, [["medium", undefined], ["default", undefined], ["high", undefined]], "unsaid it is as before");
  await server.ask("POST", "/agent", question(chat, hand({ task: "hi", model: GPT, effort: "high" })));
  assert.match((await turns(chat))[1].assistant_response, /REFUSED|"high" is no `effort` of plan:chatgpt:gpt-test\. It has: low, medium\./);
  await server.ask("POST", "/agent", question(chat, hand({ task: "hi", model: AUTO })));
  assert.match((await turns(chat))[2].assistant_response, /"plan:auto" cannot be used/);
  const { description } = app.runs.toolbox.parts[0].tools({ chat, place: { access: "own" } })[0];
  assert.ok(description.length <= 4096, `${description.length}`);
});

test("tasks go where the agent that coordinates says, and one goes on after a limit without losing its order", async (t) => {
  const fast = { settles: 0, again: 30 };
  const { server, app, browser, folder, drivers } = await granted(t, { letters: fast, later: soon });
  assert.equal((await browser.send(server, "POST /balance", { on: true })).status, 200);
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project: { id: folder, access: "folder" }, ...more }));
  const main = await newChat(server);
  await say(main, "coordinate", { coordinates: true });
  const quiet = () => until(() => !app.runs.running.size && !app.letters.waking.size && !app.letters.timers.size && !app.coordination.bringing.size && !app.later.chats.length, 20_000);
  await say(main, `use ${JSON.stringify([["start_chat", { title: "Open", task: "hi" }], ["plan_limits", {}], ["start_chat", { title: "One", task: "hi", model: GPT, reason: WHY }], ["start_chat", { title: "Two", task: "hi", model: OPUS }]])}`);
  await quiet();
  const begun = () => [...app.store.chats.values()].filter((chat) => chat.started_by?.chat === main);
  assert.deepEqual(begun().map(({ title, balance }) => [title, balance.provider, balance.by, balance.reason]).sort(), [["One", "chatgpt", "agent", WHY], ["Two", "claude", "agent", ""]], "nothing began before it had chosen");
  const rows = (await server.ask("GET", "/bookmarks")).json.bookmarks.filter(({ task }) => task);
  assert.ok(rows.length === 2 && rows.every(({ balance }) => balance.kind === "started"));

  const state = refuses(drivers.chatgpt, HOUR, { times: 9 });
  await say(main, `use ${JSON.stringify([["start_chat", { title: "Moves", task: "hi", model: GPT, effort: "low" }]])}`);
  await until(() => state.asked);
  await quiet();
  const chat = begun().find(({ title }) => title === "Moves"), all = await turnsOf(server, chat.id);
  assert.deepEqual(all.map((one) => [planOf(one), one.status, one.agent_settings.balance?.kind]), [["chatgpt", "failed", "started"], ["claude", "completed", "moved"]]);
  assert.equal(all[0].agent_settings.reasoning_effort, "low");
  const reports = (await turnsOf(server, main)).filter(({ agent_settings: { from_chats: from } }) => from?.some(({ id }) => id === chat.id));
  assert.deepEqual(reports.map(({ agent_settings: { from_chats: [from] } }) => from.state), ["done"], "the one report is about the end");
});

test("the chat that coordinates hears of its tasks although its own plan is used up", async (t) => {
  const { server, app, browser, folder, turns } = await (async () => { const made = await granted(t, { letters: { settles: 0, again: 30 }, later: soon }); return { ...made, turns: (chat) => turnsOf(made.server, chat) }; })();
  await browser.send(server, "POST /balance", { on: true });
  const main = await newChat(server);
  const say = (text, more) => browser.send(server, "POST /agent", question(main, text, { project: { id: folder, access: "folder" }, ...more }));
  await say("coordinate", { coordinates: true });
  await say(`use ${JSON.stringify([["start_chat", { title: "Slow one", task: "slow", model: GPT }]])}`);
  app.providers.outcome("claude", { k: "failed", code: "limit_reached", resets_at: (Date.now() + HOUR) / 1000 });
  await until(async () => (await turns(main)).some(({ agent_settings: { from_chats: from } }) => from), 20_000);
  await until(() => app.runs.idle);
  const last = (await turns(main)).at(-1);
  assert.deepEqual([planOf(last), last.status, last.agent_settings.balance.kind], ["chatgpt", "completed", "moved"]);
});

test("the AI sees what the plans have left: unknown is unknown, and nobody is named", async (t) => {
  const { server, app, drivers, turns, turn } = await balanced(t, { on: false });
  const chat = await newChat(server), ask = async () => {
    await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["plan_limits", {}]])}`));
    return (await turns(chat)).at(-1).assistant_response;
  };
  const said = await ask();
  assert.match(said, /This chat works with plan:claude:opus\./);
  assert.match(said, /Claude\n- 5 hours: 90% left, refilled .* \(in \d+ days\)\n- week: 60% left/);
  assert.match(said, /- these values are \d+ min old\n- answers at work or in line: 1/);
  assert.match(said, /ChatGPT\n- 5 hours: unknown\n- week: unknown\n- the provider has not told what is left/);
  assert.match(said, /plan:chatgpt:gpt-test \(GPT Test; effort low, medium\)/);
  assert.match(said, /Moving work to another plan is for the person to want\./);
  assert.ok(!said.includes("@") && !said.includes("m…k"), "no address, not even a shortened one");
  app.providers.outcome("chatgpt", { k: "failed", code: "limit_reached", resets_at: (Date.now() + 2 * HOUR) / 1000 });
  await turn(true);
  const again = await ask();
  assert.match(again, /ChatGPT: used up until .* \(in 2 h\)[\s\S]*The person wants you to balance these plans/);
  app.balancer.who = { claude: app.balancer.who.claude };
  assert.match(await ask(), /the person left this account out when they turned balancing on/);
});

test("the reviewer the person chose stays the one that reads", () => {
  const check = { source: "other", model_id: GPT, findings_to_agent: true };
  assert.deepEqual(checkBy(check, "chatgpt"), { ...check, source: "same" });
  assert.deepEqual(checkBy(check, "claude"), check);
  assert.deepEqual(checkBy({ source: "consens" }, "claude"), { source: "consens" });
  assert.equal(checkBy(undefined, "claude"), undefined);
});

test("answers at work and those about to begin count once", () => {
  const states = { claude: { state: "ready", models: FAKE_MODELS.claude, usage: [] }, chatgpt: { state: "ready", models: FAKE_MODELS.chatgpt, usage: [] } };
  const providers = { ids: ["claude", "chatgpt"], allowed: ["claude", "chatgpt"], states, account: (id) => id, unready: () => null, spentUntil: () => 0, commands: () => "contained" };
  const runs = { running: new Map() };
  const balancer = new Balancer({ file: path.join(tempDir(), "balance.json"), providers, runs });
  Object.assign(balancer, { on: true, who: { claude: "claude", chatgpt: "chatgpt" } });
  const given = () => balancer.settled({ plan: { id: "claude" }, model: FAKE_MODELS.claude[0], effort: "low" }, balancer.bounds("own"), {});
  for (let i = 0; i < 5; i += 1) assert.equal(given().by, "ai");
  assert.deepEqual([balancer.work("claude"), balancer.work("chatgpt")], [5, 0]);
  for (let i = 0; i < 5; i += 1) runs.running.set(i, { provider: "claude", startedAt: Date.now() + 1 });
  assert.equal(balancer.work("claude"), 5);
  runs.running.clear();
  balancer.picks = balancer.picks.map((pick) => ({ ...pick, at: pick.at - 60_000 }));
  assert.equal(balancer.work("claude"), 0);
});
