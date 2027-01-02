/** "Go on at 14:00": one click, one time, once the used-up plan is free again, and only while all of what the click was allowed still holds. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { WAITS_LONG } from "../../connect/later.mjs";
import { writeJson } from "../../connect/paths.mjs";

import { Browser } from "./browser.mjs";
import { FakeServer, computer, frames, fullDisk, granted, held, newChat, question, sleep, until } from "./helpers.mjs";

const OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";
const HOUR = 3_600_000;
const last = (result) => result.frames.at(-1);
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const news = (server) => server.said.filter(({ t }) => t === "news").map(({ kind }) => kind);
const soon = { after: 0, waits: 60_000, again: 20, settles: 0 };

/** The plan refuses the first question, free again in `ms`; `begun`: after it had begun to work. */
function refuses(driver, ms, { begun = false, times = 1, windows = null } = {}) {
  const open = driver.open.bind(driver);
  let left = times;
  // A short time begins with the refusal, however long a busy computer needs to get there.
  const state = { at: ms > 10_000 ? Date.now() + ms : undefined };
  driver.open = async (options) => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = async (text, emit, given) => {
      if (left <= 0) return ask(text, emit, given);
      const refused = await given.begin();
      if (refused) return refused;
      left -= 1;
      if (state.at === undefined) state.at = Date.now() + ms;
      if (begun) emit({ k: "text", text: "Half of it." });
      if (windows) emit({ k: "limits", windows });
      const resets_at = state.at === null ? undefined : state.at / 1000;
      return { k: "failed", code: "limit_reached", session: session.id, ...(resets_at ? { resets_at } : {}) };
    };
    return session;
  };
  return state;
}
const tasksOf = (server) => {
  const page = server.request("GET", "/tasks");
  return () => {
    const tasks = new Map();
    for (const { data } of frames(page.text()).filter(({ type }) => type === "tasks")) {
      if (data.all) tasks.clear();
      for (const task of data.tasks) tasks.set(task.id, task);
      for (const id of data.gone) tasks.delete(id);
    }
    return tasks;
  };
};
async function stopped(t, ms, { more = {}, text = "hi", server, ...given } = {}, options = {}) {
  const line = server || await FakeServer.open(t, { greeting: { news: true } });
  const setup = await computer(t, { server: line, later: soon, ...options });
  const state = refuses(more.model_id === GPT ? setup.drivers.chatgpt : setup.drivers.claude, ms, given);
  const chat = await newChat(setup.server);
  await setup.server.ask("POST", "/agent", question(chat, text, more));
  const [turn] = await turnsOf(setup.server, chat);
  const click = (body = {}) => setup.server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on.", timezone: "Europe/Berlin", ...body });
  return { ...setup, chat, turn, state, click, tasks: tasksOf(setup.server), turns: () => turnsOf(setup.server, chat) };
}
const ended = (one, count = 2) => until(async () => { const turns = await one.turns(); return one.app.runs.idle && turns.length === count && turns; });

/**
 * The time of the test: `advance(app)` lets 10 s pass at once. A refill in 9 s
 * (`REFILL`) comes only when the test says so, however long a busy computer
 * takes for the click before it. Call it before the app is made.
 */
const REFILL = 9000;
function alarm(t) {
  const { now } = Date;
  let ahead = 0;
  t.mock.method(Date, "now", () => now() + ahead);
  return (app) => {
    ahead += 10_000;
    app.clock.check();
  };
}
/** Long enough for something that must not happen. */
const A_WHILE = 200;

test("a message that got no answer is sent once the plan is free again, by itself and once", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  assert.equal(one.turn.agent_failure.code, "limit_reached");
  const { status, json } = await one.click();
  assert.deepEqual([status, json.later.at], [200, one.turn.agent_failure.resets_at]);
  await until(() => one.tasks().get(one.chat)?.later);
  assert.deepEqual([one.tasks().get(one.chat).state, one.tasks().get(one.chat).later], ["failed", one.turn.agent_failure.resets_at]);
  // It stays in the overview once the person has seen how it ended.
  await one.server.ask("POST", `/chats/${one.chat}/seen`, { turn: one.turn.id });
  await sleep(100);
  assert.ok(one.tasks().get(one.chat)?.later);
  assert.equal(one.drivers.claude.log.length, 0, "not before");
  advance(one.app);
  const [, turn] = await ended(one);
  assert.deepEqual([turn.question, turn.status, turn.agent_settings.selection.model_id], ["hi", "completed", OPUS]);
  await until(() => news(one.server).includes("done"));
  await sleep(150);
  assert.equal(one.drivers.claude.log.length, 1);
  assert.equal(one.app.later.of(one.chat), null);
});

test("an answer that was cut off goes on in the provider's own record", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL, { begun: true });
  assert.equal(one.turn.agent_failure.resumable, true);
  await one.click();
  advance(one.app);
  const [first, turn] = await ended(one);
  assert.deepEqual([first.assistant_response, turn.question, turn.status], ["Half of it.", "Go on.", "completed"]);
  assert.match(one.drivers.claude.log[0].text, /^<answer_cut_off>\n/);
});

test("without the click nothing goes on, and taken back neither", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  advance(one.app);
  await sleep(A_WHILE);
  assert.equal((await one.turns()).length, 1);
  const two = await stopped(t, REFILL);
  await two.click();
  assert.equal((await two.server.ask("DELETE", `/agent/chats/${two.chat}/later`)).status, 200);
  advance(two.app);
  await sleep(A_WHILE);
  assert.equal((await two.turns()).length, 1);
  await until(() => !two.tasks().get(two.chat)?.later);
});

test("used up again it is not tried a second time: the card is back", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL, { times: 2 });
  one.state.at = Date.now() + 2 * REFILL + 1000;
  await one.click();
  advance(one.app);
  const [, turn] = await ended(one);
  assert.deepEqual([turn.status, turn.agent_failure.code], ["failed", "limit_reached"]);
  advance(one.app);
  await sleep(A_WHILE);
  assert.equal((await one.turns()).length, 2);
  assert.ok(news(one.server).includes("failed"));
});

test("the week is full by then as well: nothing is asked in vain, and the card says when", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  await one.click();
  one.app.providers.report("claude", [{ window: "seven_day", used: 1, resets_at: 1_900_300_000 }]);
  advance(one.app);
  const [turn] = await until(async () => { const turns = await one.turns(); return turns[0].agent_failure.lapsed && turns; });
  assert.deepEqual([turn.agent_failure.lapsed, turn.agent_failure.resets_at], ["limit", new Date(1_900_300_000_000).toISOString()]);
  assert.equal(one.drivers.claude.log.length, 0);
});

test("a time nobody knows, one that is over and an answer that went on already are refused", async (t) => {
  const over = await stopped(t, -5000);
  assert.equal(over.turn.agent_failure.resets_at, undefined);
  assert.equal((await over.click()).json.code, "reset_unknown");
  const line = await FakeServer.open(t);
  const { server, drivers } = await computer(t, { server: line, later: soon });
  refuses(drivers.claude, 0).at = null;
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  const [turn] = await turnsOf(server, chat);
  const click = (body) => server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on.", ...body });
  assert.equal(turn.agent_failure.resets_at, undefined);
  assert.equal((await click()).json.code, "reset_unknown");
  assert.equal((await click({ turn: "f".repeat(32) })).json.code, "not_resumable");
  assert.equal((await click({ question: "" })).status, 422);
});

test("the next message, the archive and the bin end it", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  await one.click();
  await one.server.ask("POST", "/agent", question(one.chat, "something else"));
  assert.equal(one.app.later.of(one.chat), null);
  const two = await stopped(t, REFILL);
  await two.click();
  await two.server.ask("PATCH", `/bookmarks/${two.chat}/archive`, { archived: true });
  assert.equal(two.app.later.of(two.chat), null);
  const three = await stopped(t, REFILL);
  await three.click();
  await three.server.ask("DELETE", `/chats/${three.chat}`);
  assert.deepEqual(three.app.later.chats, []);
  for (const { app } of [one, two, three]) advance(app);
  await sleep(A_WHILE);
  assert.deepEqual([one, two, three].map(({ drivers }) => drivers.claude.log.length), [1, 0, 0]);
});

test("it outlives the program, and goes on when that comes back in time", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  await one.click();
  await one.app.stop();
  advance(one.app);
  const next = await computer(t, { server: one.server, home: one.home, later: soon });
  const turns = await until(async () => { const found = await turnsOf(one.server, one.chat); return found.length === 2 && next.app.runs.idle && found; });
  assert.equal(turns[1].status, "completed");
  assert.equal(next.drivers.claude.log.length, 1);
});

test("a program that ends while it asks whether the plan is free goes on after its restart, once", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  let asked;
  const looking = new Promise((resolve) => { asked = resolve; });
  assert.equal((await one.click()).status, 200);
  one.app.providers.fresh = () => { asked(); return new Promise(() => {}); };
  advance(one.app);
  await looking;
  assert.equal(one.app.idle, false, "an update waits for it");
  await one.app.stop();
  const next = await computer(t, { server: one.server, home: one.home, later: soon });
  const turns = await until(async () => { const found = await turnsOf(one.server, one.chat); return found.length === 2 && next.app.runs.idle && found; });
  assert.equal(turns[1].status, "completed");
  await until(() => next.app.later.of(one.chat) === null && next.app.idle);
  await sleep(150);
  assert.equal(next.drivers.claude.log.length, 1);
});

test("a program that ends while it asks and stays away too long says so on the card", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL, {}, { later: { ...soon, waits: 5000 } });
  let asked;
  const looking = new Promise((resolve) => { asked = resolve; });
  assert.equal((await one.click()).status, 200);
  one.app.providers.fresh = () => { asked(); return new Promise(() => {}); };
  advance(one.app);
  await looking;
  await one.app.stop();
  advance(one.app);
  const next = await computer(t, { server: one.server, home: one.home, later: soon });
  const [turn] = await until(async () => { const found = await turnsOf(one.server, one.chat); return found[0].agent_failure.lapsed && found; });
  assert.deepEqual([turn.agent_failure.lapsed, next.app.later.of(one.chat)], ["late", null]);
});

test("too late it lapses, and the chat says so", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL, {}, { later: { ...soon, waits: 100 } });
  await one.click();
  await one.app.stop();
  // A reset is told in full seconds, so the first may bring it by a hair.
  advance(one.app);
  advance(one.app);
  const next = await computer(t, { server: one.server, home: one.home, later: soon });
  const task = tasksOf(one.server);
  await until(() => task().get(one.chat)?.lapsed);
  const [turn] = await turnsOf(one.server, one.chat);
  assert.deepEqual([task().get(one.chat).lapsed, turn.agent_failure.lapsed, next.drivers.claude.log.length], ["late", "late", 0]);
  await until(() => news(one.server).includes("failed"));
  await sleep(150);
  assert.equal((await turnsOf(one.server, one.chat)).length, 1);
});

test("while consens cannot be reached it waits, for nobody could press Stop", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  one.app.later.linked = () => false;
  await one.click();
  advance(one.app);
  await sleep(A_WHILE);
  assert.equal((await one.turns()).length, 1);
  assert.ok(one.app.later.of(one.chat));
  // A page gets a moment to take back what it could not while the computer was away.
  one.app.later.settles = 5000;
  const back = Date.now();
  one.app.later.linked = () => back;
  await sleep(A_WHILE);
  assert.equal((await one.turns()).length, 1);
  advance(one.app);
  await ended(one);
});

test("somebody else signed in meanwhile: their plan is not used", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  await one.click();
  const { look } = one.drivers.claude;
  one.drivers.claude.look = async () => ({ ...await look.call(one.drivers.claude), account: "o…r@g…l.com" });
  one.drivers.claude.marks = () => "another";
  advance(one.app);
  const [turn] = await until(async () => { const turns = await one.turns(); return turns[0].agent_failure.lapsed && turns; });
  assert.deepEqual([turn.agent_failure.lapsed, one.drivers.claude.log.length], ["account", 0]);
});

test("a taken-back right ends it, one that stands carries it", async (t) => {
  const advance = alarm(t);
  for (const removed of [false, true]) {
    const line = await FakeServer.open(t);
    const { server, app, drivers, browser, folder } = await granted(t, { server: line, later: soon });
    refuses(drivers.claude, REFILL);
    const chat = await newChat(server);
    const project = { id: folder, access: "folder" };
    await browser.send(server, "POST /agent", question(chat, "hi", { project }));
    const [turn] = await turnsOf(server, chat);
    assert.equal(turn.agent_failure?.code, "limit_reached");
    const body = { turn: turn.id, question: "Go on." };
    assert.equal((await server.ask("POST", `/agent/chats/${chat}/later`, body)).status, 403, "a browser nobody approved cannot order it");
    assert.equal((await browser.send(server, `POST /agent/chats/${chat}/later`, body)).status, 200);
    if (removed) app.access.removeDevice(browser.id);
    advance(app);
    const turns = await until(async () => { const found = await turnsOf(server, chat); return (found[0].agent_failure.lapsed || (found.length === 2 && app.runs.idle)) && found; });
    assert.deepEqual([turns[0].agent_failure.lapsed, turns.length, drivers.claude.log.length], removed ? ["access", 1, 0] : [undefined, 2, 1]);
  }
});

test("while Claude Code has not confirmed its models it waits, and goes on by itself once it has", async (t) => {
  const advance = alarm(t), one = await stopped(t, REFILL);
  const look = one.drivers.claude.look.bind(one.drivers.claude);
  let confirmed = false;
  one.drivers.claude.look = async () => ({ ...await look(), ...(confirmed ? {} : { models: [], detail: "claude_models_unconfirmed" }) });
  await one.app.providers.refresh("claude");
  const seen = one.app.providers.seen.bind(one.app.providers);
  one.app.providers.seen = (id) => { one.app.providers.looked = {}; return seen(id); };
  assert.equal((await one.click()).status, 200);
  advance(one.app);
  // The refill is there, and now the models are what is missing.
  await until(() => one.app.providers.states.claude.detail === "claude_models_unconfirmed");
  await sleep(200);
  const waiting = await one.turns();
  assert.deepEqual([waiting.length, waiting[0].agent_failure.lapsed, one.drivers.claude.log.length], [1, undefined, 0]);
  confirmed = true;
  const turns = await ended(one);
  assert.equal(turns[1].status, "completed");
});

test("a question to several models waits for all of their plans", async (t) => {
  const line = await FakeServer.open(t);
  const { server, app, drivers } = await computer(t, { server: line, later: soon });
  // Hours away: how long this computer takes for the click has no say in it.
  refuses(drivers.claude, HOUR);
  const late = refuses(drivers.chatgpt, 2 * HOUR);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi", { models: [OPUS, GPT].map((model_id) => ({ model_id, reasoning_effort: "default" })) }));
  const [turn] = await turnsOf(server, chat);
  const chatgpt = (used) => app.providers.report("chatgpt", [{ window: "five_hour", used, resets_at: late.at / 1000 }]);
  chatgpt(1);
  const { json } = await server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." });
  assert.ok(Math.abs(Date.parse(json.later.at) - late.at) < 1100, json.later.at);
  // Both plans are full again, and the time has come.
  chatgpt(0);
  Object.assign(app.providers.freeAt, { claude: 0, chatgpt: 0 });
  app.later.keep(chat, app.later.of(chat), Date.now());
  const turns = await until(async () => { const found = await turnsOf(server, chat); return found.length === 2 && app.runs.idle && found; });
  assert.equal(turns[1].status, "completed");
  assert.equal(turns[1].agent_settings.several.length, 2);
});

// Ordered ahead for the computer ------------------------------------------------

const always = (server, body = {}) => server.ask("POST", "/later", { auto: true, lang: "de", ...body });
const shownAuto = async (server) => (await server.ask("GET", "/access")).json.later;
/** A computer that goes on by itself, and a chat whose first message meets the limit. */
async function ahead(t, ms, given = {}, options = {}) {
  const line = await FakeServer.open(t, { greeting: { news: true } });
  const setup = await computer(t, { server: line, later: soon, ...options });
  assert.equal((await always(setup.server)).status, 200);
  const state = refuses(given.more?.model_id === GPT ? setup.drivers.chatgpt : setup.drivers.claude, ms, given);
  const chat = await newChat(setup.server);
  await setup.server.ask("POST", "/agent", question(chat, "hi", given.more));
  return { ...setup, chat, state, tasks: tasksOf(setup.server), turns: () => turnsOf(setup.server, chat) };
}

test("ordered ahead, a cut-off answer goes on without a click, and only its end is news", async (t) => {
  const advance = alarm(t);
  const one = await ahead(t, REFILL, { begun: true });
  const [first] = await one.turns();
  await until(() => one.tasks().get(one.chat)?.later);
  const { auto, later, state } = one.tasks().get(one.chat);
  assert.deepEqual([auto, later, state], [true, first.agent_failure.resets_at, "failed"]);
  advance(one.app);
  const [, turn] = await ended(one);
  assert.deepEqual([turn.question, turn.status], ["Das Limit ist wieder frei. Mach weiter.", "completed"]);
  await until(() => news(one.server).includes("done"));
  assert.deepEqual(news(one.server), ["done"]);
});

test("the page hears with the end of the answer that it goes on", async (t) => {
  const { server, drivers } = await computer(t, { later: soon });
  await always(server);
  const { at } = refuses(drivers.claude, 60_000);
  const sent = await server.ask("POST", "/agent", question(await newChat(server), "hi"));
  assert.ok(Math.abs(Date.parse(last(sent).data.saved_answer.turn.agent_failure.later) - at) < 1100);
});

test("it is off until somebody turns it on, and stays as it was left", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  assert.deepEqual(await shownAuto(one.server), { auto: false });
  await always(one.server);
  advance(one.app);
  await sleep(A_WHILE);
  assert.equal((await one.turns()).length, 1, "what stopped before is not made up for");
  await one.app.stop();
  await computer(t, { server: one.server, home: one.home, later: soon });
  assert.deepEqual(await shownAuto(one.server), { auto: true });
  assert.equal((await always(one.server, { auto: "yes" })).status, 422);
});

test("turned off, what it would have done by itself is not done, what was clicked is", async (t) => {
  const one = await ahead(t, 60_000);
  const two = await newChat(one.server);
  await always(one.server, { auto: false });
  assert.equal(one.app.later.of(one.chat), null);
  refuses(one.drivers.claude, 60_000);
  await one.server.ask("POST", "/agent", question(two, "two"));
  const [turn] = await turnsOf(one.server, two);
  await one.server.ask("POST", `/agent/chats/${two}/later`, { turn: turn.id, question: "Go on." });
  await always(one.server);
  await always(one.server, { auto: false });
  assert.ok(one.app.later.of(two));
});

test("taken back, stopped or asked anew it does not go on by itself", async (t) => {
  const advance = alarm(t);
  const one = await ahead(t, REFILL);
  await one.server.ask("DELETE", `/agent/chats/${one.chat}/later`);
  advance(one.app);
  await sleep(A_WHILE);
  assert.equal((await one.turns()).length, 1);
  const two = await ahead(t, REFILL);
  await two.server.ask("POST", "/agent", question(two.chat, "something else"));
  advance(two.app);
  await sleep(A_WHILE);
  assert.deepEqual((await two.turns()).map((turn) => turn.question), ["hi", "something else"]);
});

test("a conversation that went on elsewhere is taken back for the answer it left, and for no later one", async (t) => {
  const one = await ahead(t, 60_000);
  const [first] = await one.turns();
  await one.server.ask("DELETE", `/agent/chats/${one.chat}/later?turn=${"f".repeat(32)}`);
  assert.ok(one.app.later.of(one.chat));
  await one.server.ask("DELETE", `/agent/chats/${one.chat}/later?turn=${first.id}`);
  assert.equal(one.app.later.of(one.chat), null);
});

test("a task at its set time that meets the limit does not go on by itself and offers nothing", async (t) => {
  const advance = alarm(t);
  const line = await FakeServer.open(t, { greeting: { news: true } });
  const { server, app, drivers, browser } = await granted(t, { server: line, later: soon });
  const switched = await browser.send(server, "POST /later", { auto: true, lang: "de" });
  assert.equal(switched.status, 200, switched.text);
  refuses(drivers.claude, REFILL, { begun: true });
  const id = "a".repeat(32);
  const made = await browser.send(server, "POST /planned", { id, text: "hi there", when: { every: "daily", time: "08:00" }, project: { id: "", access: "own" }, model_id: OPUS, reasoning_effort: "default" });
  assert.equal(made.status, 201, made.text);
  assert.equal((await browser.send(server, `POST /planned/${id}/run`, { request: "run-1" })).status, 202);
  const task = await until(async () => { const [one] = (await server.ask("GET", "/planned")).json.tasks; return one.runs[0]?.state === "failed" && one; });
  const tasks = tasksOf(server);
  await until(() => tasks().get(task.chat));
  assert.deepEqual([tasks().get(task.chat).planned, tasks().get(task.chat).later], [true, undefined]);
  const [turn] = await turnsOf(server, task.chat);
  assert.equal(turn.agent_failure.planned, true);
  assert.equal((await browser.send(server, `POST /agent/chats/${task.chat}/later`, { turn: turn.id, question: "Go on." })).status, 409);
  advance(app);
  await sleep(A_WHILE);
  assert.equal(app.later.of(task.chat), null);
  assert.equal((await turnsOf(server, task.chat)).length, 1);
});

test("a try that got nothing done is the last one", async (t) => {
  const advance = alarm(t);
  const one = await ahead(t, REFILL, { times: 5 });
  one.state.at = Date.now() + 60_000;
  advance(one.app);
  await until(() => one.tasks().get(one.chat)?.lapsed);
  const turns = await one.turns();
  assert.deepEqual([turns.length, turns[1].agent_failure.lapsed], [2, "idle"]);
  await until(() => news(one.server).includes("failed"));
  assert.equal(one.app.later.of(one.chat), null);
});

test("it goes on three times in a row, then it is up to the person again", async (t) => {
  const advance = alarm(t);
  const one = await ahead(t, REFILL, { begun: true, times: 9 });
  // Each refill is a new time.
  Object.defineProperty(one.state, "at", { get: () => Date.now() + REFILL });
  const turns = await until(async () => { const found = await one.turns(); if (one.app.later.of(one.chat)?.at > Date.now()) advance(one.app); return found.at(-1).agent_failure?.lapsed && found; }, 120_000);
  assert.deepEqual([turns.length, turns.at(-1).agent_failure.lapsed, one.app.later.of(one.chat)], [4, "often", null]);
  assert.deepEqual(news(one.server), ["failed"]);
  // Their own click counts anew.
  assert.equal((await one.server.ask("POST", `/agent/chats/${one.chat}/later`, { turn: turns.at(-1).id, question: "Go on." })).status, 200);
  assert.equal(one.app.later.of(one.chat).round, 1);
});

test("full again before it was asked, it waits for the next refill", async (t) => {
  const advance = alarm(t);
  const one = await ahead(t, REFILL);
  const at = Math.ceil(Date.now() / 1000) + 3600;
  one.app.providers.report("claude", [{ window: "seven_day", used: 1, resets_at: at }]);
  advance(one.app);
  const order = await until(() => { const now = one.app.later.of(one.chat); return now?.round === 2 && now; });
  assert.deepEqual([order.at, one.drivers.claude.log.length, one.tasks().get(one.chat)?.lapsed], [at * 1000, 0, undefined]);
});

test("a refill that is days away is left to a click", async (t) => {
  const one = await ahead(t, 3 * 86_400_000);
  const [turn] = await one.turns();
  assert.deepEqual([one.app.later.of(one.chat), turn.agent_failure.lapsed], [null, undefined]);
  await one.server.ask("POST", `/agent/chats/${one.chat}/later`, { turn: turn.id, question: "Go on." });
  const { at, until: end } = one.app.later.of(one.chat);
  assert.equal(end - at, WAITS_LONG);
});

test("a computer that is off over the weekend still goes on on Monday", async (t) => {
  const one = await stopped(t, 3 * 86_400_000, {}, { later: { ...soon, waits: 100 } });
  await one.click();
  await one.app.stop();
  // The refill was two days ago when it is switched on.
  const clock = one.app.clock;
  const alarm = clock.of("limit")[0];
  const past = Date.now() - 2 * 86_400_000;
  writeJson(clock.file, { zone: clock.known, alarms: [{ ...alarm, at: past, data: { ...alarm.data, at: past, until: past + WAITS_LONG } }] });
  const next = await computer(t, { server: one.server, home: one.home, later: soon });
  const turns = await until(async () => { const found = await turnsOf(one.server, one.chat); return found.length === 2 && next.app.runs.idle && found; });
  assert.equal(turns[1].status, "completed");
});

test("ordered ahead it goes on with what the message was allowed and no more", async (t) => {
  const advance = alarm(t);
  for (const removed of [false, true]) {
    const { server, app, drivers, browser, folder } = await granted(t, { later: soon });
    assert.equal((await always(server)).status, 403, "a browser nobody approved cannot turn it on");
    assert.equal((await browser.send(server, "POST /later", { auto: true, lang: "en" })).status, 200);
    refuses(drivers.claude, REFILL);
    const chat = await newChat(server);
    await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
    assert.equal(app.later.of(chat).device, browser.id);
    if (removed) app.access.removeDevice(browser.id);
    advance(app);
    const turns = await until(async () => { const found = await turnsOf(server, chat); return (found[0].agent_failure.lapsed || (found.length === 2 && app.runs.idle)) && found; });
    assert.deepEqual([turns[0].agent_failure.lapsed, drivers.claude.log.length], removed ? ["access", 0] : [undefined, 1]);
    // Off needs nobody's word.
    assert.equal((await always(server, { auto: false })).status, 200);
  }
});

test("temporary chats, chats on the side and what runs at set times have none of it", async (t) => {
  const one = await ahead(t, 60_000);
  one.server.said.length = 0;
  const chat = await newChat(one.server, { temporary: true });
  refuses(one.drivers.claude, 60_000);
  await one.server.ask("POST", "/agent", question(chat, "hi"));
  assert.equal(one.app.later.of(chat), null);

  const task = await newChat(one.server);
  refuses(one.drivers.claude, 60_000);
  await one.server.ask("POST", "/agent", question(task, "hi"));
  one.app.later.drop(task);
  const { store, runs } = one.app;
  const turn = store.turn(task, 1);
  // As planned.mjs marks what it begins.
  turn.agent_settings.planned = { task: "a".repeat(32), due: turn.created_at };
  store.keep(runs.close(store.get(task), turn, { code: "limit_reached", resets_at: Date.now() / 1000 + 60 }), turn);
  runs.tasks.changed(task);
  assert.equal((await one.server.ask("POST", `/agent/chats/${task}/later`, { turn: turn.id, question: "Go on." })).status, 409);
  await until(() => one.tasks().get(task)?.planned);
  assert.equal((await turnsOf(one.server, task))[0].agent_failure.planned, true);
  assert.equal(one.app.later.ahead({ chat: task, later: { round: 0 }, signedIn: one.app.providers.now() }, turn), null);
});

test("the program says that it can", async (t) => {
  const { server } = await computer(t);
  assert.equal(server.hellos[0].later, 2);
});

// All of it holds until the question goes out -------------------------------------

/** Somebody signs in or out in a terminal: `person.id` is who it is now, "" nobody, null somebody nobody can name. */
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
/** Holds the next question where the provider program has it and nothing went out yet. */
function holding(driver) {
  const gate = { there: false };
  gate.go = new Promise((resolve) => { gate.free = resolve; });
  driver.before = async () => {
    gate.there = true;
    await gate.go;
  };
  return gate;
}

test("who signs in while the question waits is not asked, and the chat says why", async (t) => {
  const advance = alarm(t);
  for (const [who, code] of [["b", "account_changed"], ["", "signed_out"], [null, "account_changed"]]) {
    for (const where of ["in line", "right before it goes out"]) {
      const line = await FakeServer.open(t, { greeting: { news: true } });
      const setup = await computer(t, { server: line, later: soon });
      const person = await signing(setup);
      refuses(setup.drivers.claude, REFILL);
      const chat = await newChat(line);
      await line.ask("POST", "/agent", question(chat, "hi"));
      const [turn] = await turnsOf(line, chat);
      const gate = holding(setup.drivers.claude);
      const { slots } = setup.app.runs;
      const { takes } = slots;
      if (where === "in line") slots.takes = () => false;
      assert.equal((await line.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." })).status, 200);
      advance(setup.app);
      await until(() => (where === "in line" ? setup.app.runs.running.has(chat) : gate.there));
      person.id = who;
      slots.takes = takes;
      gate.free();
      setup.app.runs.next();
      const turns = await until(async () => { const found = await turnsOf(line, chat); return setup.app.runs.idle && found.length === 2 && found; }, 30_000);
      assert.deepEqual([turns[1].agent_failure.code, setup.drivers.claude.log.length], [code, 0], `${who} ${where}`);
    }
  }
});

test("of several models only the one whose account changed is left out", async (t) => {
  const advance = alarm(t);
  const line = await FakeServer.open(t);
  const setup = await computer(t, { server: line, later: soon });
  await signing(setup);
  const person = await signing(setup, "chatgpt");
  const { claude, chatgpt } = setup.drivers;
  refuses(claude, REFILL);
  refuses(chatgpt, REFILL);
  const chat = await newChat(line);
  await line.ask("POST", "/agent", question(chat, "hi", { models: [OPUS, GPT].map((model_id) => ({ model_id, reasoning_effort: "default" })) }));
  const [turn] = await turnsOf(line, chat);
  chatgpt.before = async () => { person.id = "b"; };
  await line.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." });
  advance(setup.app);
  const [, second] = await until(async () => { const found = await turnsOf(line, chat); return found.length === 2 && setup.app.runs.idle && found; });
  assert.deepEqual([second.status, claude.log.length, chatgpt.log.length], ["completed", 1, 0]);
});

test("another folder under the same name is not the one it was ordered for", async (t) => {
  const advance = alarm(t);
  for (const [auto, when] of [[false, "waiting"], [true, "waiting"], [false, "in line"]]) {
    const { server, app, drivers, browser, folder, project } = await granted(t, { later: soon });
    if (auto) await browser.send(server, "POST /later", { auto: true, lang: "en" });
    refuses(drivers.claude, REFILL);
    const chat = await newChat(server);
    await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
    const [turn] = await turnsOf(server, chat);
    const replace = () => { fs.renameSync(project, `${project}-before`); fs.mkdirSync(project); };
    if (when === "in line") app.runs.slots.takes = () => false;
    if (!auto) assert.equal((await browser.send(server, `POST /agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." })).status, 200);
    if (when === "waiting") {
      replace();
      advance(app);
    } else {
      advance(app);
      await until(() => app.runs.running.has(chat));
      replace();
      delete app.runs.slots.takes;
      app.runs.next();
    }
    const turns = await until(async () => { const found = await turnsOf(server, chat); return app.runs.idle && (found[0].agent_failure.lapsed || found.length === 2) && found; });
    assert.deepEqual([turns[0].agent_failure.lapsed, turns[1]?.agent_failure.code, drivers.claude.log.length], when === "waiting" ? ["folder", undefined, 0] : [undefined, "folder_gone", 0], `${auto} ${when}`);
  }
});

test("signed in a chat without a folder it belongs to that browser too", async (t) => {
  const advance = alarm(t);
  for (const [auto, removed] of [[false, true], [false, false], [true, true], [true, false]]) {
    const { server, app, drivers, browser } = await granted(t, { later: soon });
    if (auto) await browser.send(server, "POST /later", { auto: true, lang: "en" });
    refuses(drivers.claude, REFILL);
    const chat = await newChat(server);
    await browser.send(server, "POST /agent", question(chat, "hi"));
    const [turn] = await turnsOf(server, chat);
    if (!auto) await browser.send(server, `POST /agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." });
    assert.equal(app.later.of(chat).device, browser.id);
    if (removed) app.access.removeDevice(browser.id);
    advance(app);
    const turns = await until(async () => { const found = await turnsOf(server, chat); return (found[0].agent_failure.lapsed || (found.length === 2 && app.runs.idle)) && found; });
    assert.deepEqual([turns[0].agent_failure.lapsed, drivers.claude.log.length], removed ? ["access", 0] : [undefined, 1], `${auto} ${removed}`);
  }
});

test("without a signature it belongs to the account, and no browser takes it along", async (t) => {
  const advance = alarm(t);
  const { server, app, drivers, browser } = await granted(t, { later: soon });
  refuses(drivers.claude, REFILL);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  const [turn] = await turnsOf(server, chat);
  await server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." });
  assert.equal(app.later.of(chat).device, "");
  app.access.removeDevice(browser.id);
  advance(app);
  await until(async () => (await turnsOf(server, chat)).length === 2 && app.runs.idle);
  assert.equal(drivers.claude.log.length, 1);
});

test("archived, deleted or taken back at any moment before the question goes out, it does not go out", async (t) => {
  const advance = alarm(t);
  const takeBack = {
    archive: (server, chat) => server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived: true }),
    remove: (server, chat) => server.ask("DELETE", `/chats/${chat}`),
    later: (server, chat) => server.ask("DELETE", `/agent/chats/${chat}/later`),
    stop: async (server, chat) => server.ask("POST", `/agent/chats/${chat}/requests/later-${(await turnsOf(server, chat))[0].id}/stop`, {}),
    // The conversation goes on elsewhere (plan-later.js leave).
    leave: async (server, chat) => server.ask("DELETE", `/agent/chats/${chat}/later?turn=${(await turnsOf(server, chat))[0].id}`),
  };
  for (const [what, act] of Object.entries(takeBack)) {
    for (const when of ["while the click is looked at", "while the time is looked at", "while it asks who is there"]) {
      const one = await stopped(t, REFILL);
      const { providers } = one.app;
      const held = {};
      const hold = (name, over = () => true) => {
        const real = providers[name].bind(providers);
        held.go = new Promise((resolve) => { held.free = resolve; });
        providers[name] = async (...given) => { if (over()) { held.there = true; await held.go; } return real(...given); };
      };
      let clicked;
      if (when === "while the click is looked at") {
        hold("chosen");
        clicked = one.click();
      } else {
        assert.equal((await one.click()).status, 200, `${what} ${when}`);
        if (when === "while the time is looked at") hold("fresh");
        else {
          // Said to be signed out for a moment, so the question itself looks once more.
          const { refusal } = providers;
          let first = true;
          providers.refusal = (...given) => { if (first) { first = false; return "signed_out"; } return refusal.apply(providers, given); };
          let looks = 0;
          hold("seen", () => (looks += 1) > 1);
        }
        advance(one.app);
      }
      await until(() => held.there);
      assert.equal((await act(one.server, one.chat)).status, 200);
      held.free();
      if (clicked) {
        assert.notEqual((await clicked).status, 200, `${what} ${when}`);
        advance(one.app);
      }
      await until(() => !one.app.clock.busy && one.app.runs.idle);
      assert.equal(one.drivers.claude.log.length, 0, `${what} ${when}`);
      assert.equal(one.app.later.of(one.chat), null);
      if (what === "archive") assert.ok(one.app.store.get(one.chat).archived_at, when);
      if (what !== "remove") assert.deepEqual((await one.turns()).map((turn) => turn.agent_failure.lapsed), [undefined]);
    }
  }
});

test("a Stop that overtakes its question takes the order back without a word, and a new click counts again", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  const stop = () => one.server.ask("POST", `/agent/chats/${one.chat}/requests/later-${one.turn.id}/stop`, {});
  await one.click();
  const said = news(one.server).length;
  assert.deepEqual([(await stop()).json.status, one.app.later.of(one.chat)], ["not_running", null]);
  assert.equal((await stop()).status, 200, "also with nothing left to take back");
  assert.equal((await one.click()).status, 200);
  advance(one.app);
  const turns = await ended(one);
  assert.deepEqual([turns[1].status, turns[0].agent_failure.lapsed], ["completed", undefined]);
  assert.equal(news(one.server).slice(0, said).length, said);
  assert.ok(!news(one.server).slice(said).includes("failed"));
});

for (const [source, action, sent] of [
  ["automatic", "off", false], ["automatic", "stop", false], ["automatic", "delete", false],
  ["click", "off", true], ["click", "stop", true], ["click", "delete", false],
  ["click", "moved", false], ["automatic", "moved", false], ["automatic", "other turn", true],
]) {
  test(`an order already in line still belongs to its answer (${source}, ${action})`, async t => {
    const one = source === "click" ? await stopped(t, HOUR) : await ahead(t, HOUR);
    const { app, server, chat, drivers } = one;
    if (one.click) assert.equal((await one.click()).status, 200);
    const gate = t.mock.method(app.runs.slots, "takes", () => false);
    const order = app.later.of(chat);
    app.providers.freeAt.claude = 0;
    await app.later.ring(chat, order);
    assert.ok(app.runs.running.get(chat)?.queued);
    assert.equal(app.later.of(chat), null);
    const base = `/agent/chats/${chat}`;
    const turn = action === "other turn" ? "f".repeat(32) : order.turn;
    if (action === "off") {
      assert.equal((await always(server, { auto: false })).status, 200);
      await always(server);
    } else if (action === "stop") {
      assert.equal((await server.ask("POST", `${base}/requests/${order.shown.request}/stop`, {})).status, 200);
    } else {
      const query = action === "delete" ? "" : `?turn=${turn}&moved=1`;
      assert.equal((await server.ask("DELETE", `${base}/later${query}`)).status, 200);
    }
    gate.mock.restore();
    app.runs.next();
    const [, last] = await ended(one);
    assert.equal(last.status, sent ? "completed" : "failed");
    if (!sent) assert.equal(last.agent_failure.code, "cancelled");
    assert.equal(drivers.claude.log.length, Number(sent));
    assert.equal(app.later.of(chat), null);
  });
}

function interruptedCommand({ app, chat }) {
  const first = app.store.turn(chat, 1);
  first.agent_activity.push({ kind: "tool", name: "vm_exec", command: "deploy-thing", status: "cancelled" });
  app.store.saveTurn(first);
}

async function warned({ app, server, chat, drivers }, provider, model_id, sent = false) {
  app.runs.closeWarm();
  app.providers.freeAt[provider] = 0;
  await server.ask("POST", "/agent", question(chat, "next", { model_id }));
  assert.equal(drivers[provider].log.length, 1);
  const [{ text }] = drivers[provider].log;
  assert.match(text, /<answer_cut_off>[^]*deploy-thing \(cut off, may have taken effect\)[^]*<\/answer_cut_off>/);
  assert.equal(text.match(/deploy-thing/g).length, 1);
  if (!sent) assert.doesNotMatch(text, /Go on\./);
}

/** Hold either the first attempt before it fails, or the replacement before it sends. */
function retrying(t, driver, code, during = false) {
  const gate = holding(driver);
  t.after(gate.free);
  const open = driver.open.bind(driver);
  driver.open = async options => {
    driver.open = open;
    const session = await open(options);
    session.ask = async (text, emit, { begin }) => {
      if (code !== "session_lost") {
        const end = await begin();
        if (end) return end;
        if (code === "too_large") emit({ k: "compact", state: "compacting" });
      }
      if (during) await driver.before();
      return { k: "failed", code, session: session.id };
    };
    return session;
  };
  return gate;
}

for (const [provider, model_id] of [["claude", OPUS], ["chatgpt", GPT]]) {
  for (const code of ["session_lost", "too_large"]) {
    test(`moving before the replacement session sends withdraws the continuation (${provider}, ${code})`, async t => {
      const one = await stopped(t, HOUR, { begun: true, more: { model_id } });
      const { app, server, chat, drivers, turn } = one;
      assert.equal((await one.click()).status, 200);
      app.runs.closeWarm();
      const gate = retrying(t, drivers[provider], code);
      app.providers.freeAt[provider] = 0;
      await app.later.ring(chat, app.later.of(chat));
      await until(() => gate.there || app.runs.idle);
      assert.ok(gate.there);
      assert.equal((await server.ask("DELETE", `/agent/chats/${chat}/later?turn=${turn.id}&moved=1`)).status, 200);
      gate.free();
      const [, last] = await ended(one);
      assert.equal(drivers[provider].log.length, 0);
      assert.equal(last.agent_failure.code, "cancelled");
    });

    for (const action of ["move", "off", "archive", "other turn", "stop"]) {
      test(`withdrawal during the first attempt before ${code} (${provider}, ${action})`, async t => {
        const setup = action === "off" ? ahead : stopped;
        const one = await setup(t, HOUR, { begun: true, more: { model_id } });
        const { app, server, chat, drivers } = one;
        interruptedCommand(one);
        if (one.click) assert.equal((await one.click()).status, 200);
        const order = app.later.of(chat);
        app.runs.closeWarm();
        const gate = retrying(t, drivers[provider], code, true);
        app.providers.freeAt[provider] = 0;
        await app.later.ring(chat, order);
        await until(() => gate.there);
        if (action === "stop") {
          const { request } = app.runs.running.get(chat);
          assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${request}/stop`, {})).status, 200);
        } else if (action === "off") {
          assert.equal((await always(server, { auto: false })).status, 200);
          assert.equal((await always(server)).status, 200);
        } else if (action === "archive") {
          assert.equal((await server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived: true })).status, 200);
        } else {
          const turn = action === "move" ? order.turn : "f".repeat(32);
          assert.equal((await server.ask("DELETE", `/agent/chats/${chat}/later?turn=${turn}&moved=1`)).status, 200);
        }
        if (action !== "stop") {
          const withdrawn = code === "session_lost" && action !== "other turn";
          assert.equal(Boolean(app.runs.running.get(chat).stopping), withdrawn, "only an unsent continuation can be withdrawn");
        }
        gate.free();
        const [, last] = await ended(one);
        if (action === "other turn") {
          assert.equal(last.status, "completed");
          assert.equal(drivers[provider].log.length, 1);
          return;
        }
        assert.equal(drivers[provider].log.length, 0);
        assert.equal(last.agent_failure.code, "cancelled");
        if (action === "archive") assert.ok(app.store.get(chat).archived_at);
        await warned(one, provider, model_id, action === "stop" && code !== "session_lost");
      });
    }
  }

  test(`a provider confirming Stop before the first word cannot advance past the warning (${provider})`, async t => {
    const one = await stopped(t, HOUR, { begun: true, more: { model_id } });
    const { app, server, chat, drivers } = one;
    interruptedCommand(one);
    assert.equal((await one.click()).status, 200);
    app.runs.closeWarm();
    const gate = retrying(t, drivers[provider], "cancelled", true);
    app.providers.freeAt[provider] = 0;
    await app.later.ring(chat, app.later.of(chat));
    await until(() => gate.there);
    const { request } = app.runs.running.get(chat);
    assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${request}/stop`, {})).status, 200);
    gate.free();
    await ended(one);
    assert.equal(app.store.get(chat).sessions[provider].seen, 0);
    await warned(one, provider, model_id, true);
  });

  for (const sent of [false, true]) {
    test(`a question and its file stay out of the next prompt after ${sent ? "a confirmed stop in the same session" : "a limit before dispatch and a switch"} (${provider})`, async t => {
      const { app, server, drivers } = await computer(t);
      const chat = await newChat(server);
      await server.ask("POST", "/agent", question(chat, "hi", { model_id }));
      app.runs.closeWarm();
      const file = "cd".repeat(16);
      await server.ask("PUT", `/files/${chat}/${file}?name=private.txt`, Buffer.from("secret"), { type: "application/octet-stream" });
      const gate = sent ? retrying(t, drivers[provider], "cancelled", true) : holding(drivers[provider]);
      if (!sent) t.after(gate.free);
      const body = question(chat, "private question", { model_id, file_ids: [file] });
      const pending = server.ask("POST", "/agent", body);
      await until(() => gate.there);
      if (sent) await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
      else app.runs.giveUp(provider, { code: "limit_reached", resets_at: Date.now() / 1000 + 3600 });
      gate.free();
      await pending;
      const turn = app.store.turn(chat, 2);
      assert.equal(turn.error_code, sent ? "cancelled" : "limit_reached");
      assert.equal(drivers[provider].log.length, 1);
      const [other, model] = provider === "claude" ? ["chatgpt", GPT] : ["claude", OPUS];
      await server.ask("POST", "/agent", question(chat, "next", { model_id: sent ? model_id : model }));
      const asked = drivers[sent ? provider : other].log.at(-1);
      if (sent) assert.equal(asked.session, drivers[provider].log[0].id);
      assert.match(asked.text, /next/);
      assert.doesNotMatch(asked.text, /private/);
      assert.deepEqual(asked.attachments, []);
      assert.equal(Boolean(turn.withheld), !sent);
    });
  }

  for (const code of ["limit_reached", "cancelled"]) {
    test(`an ordinary question that did no work leaves the warning open (${provider}, ${code})`, async t => {
      const one = await stopped(t, HOUR, { begun: true, more: { model_id } });
      const { app, server, chat, drivers } = one;
      interruptedCommand(one);
      app.runs.closeWarm();
      app.providers.freeAt[provider] = 0;
      const gate = retrying(t, drivers[provider], code, true);
      const body = question(chat, "ordinary question", { model_id });
      const pending = server.ask("POST", "/agent", body);
      await until(() => gate.there);
      if (code === "cancelled") assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {})).status, 200);
      gate.free();
      await pending;
      const [, last] = await ended(one);
      assert.equal(last.agent_failure.code, code);
      assert.equal(app.store.get(chat).sessions[provider].seen, 0);
      const [other, model] = provider === "claude" ? ["chatgpt", GPT] : ["claude", OPUS];
      await warned(one, other, model);
      assert.match(drivers[other].log[0].text, /Person: ordinary question/);
    });
  }

  for (const [code, event] of [
    ["limit_reached"], ["provider_error"], ["too_large"], ["session_lost"],
    ["limit_reached", { k: "unstarted", names: ["jira"] }],
    ["limit_reached", { k: "reasoning", id: "thought", text: "I will look into what happened.\n\n" }],
    ["limit_reached", { k: "note", id: "extra", text: "Check first." }],
  ]) {
    test(`a sent continuation without work preserves the interrupted command across a switch (${provider}, ${code}, ${event?.k || "no event"})`, async t => {
      const setup = code === "limit_reached" ? ahead : stopped;
      const one = await setup(t, HOUR, { begun: true, more: { model_id } });
      const { app, server, chat, drivers } = one;
      interruptedCommand(one);
      if (one.click) assert.equal((await one.click()).status, 200);
      app.runs.closeWarm();
      const open = drivers[provider].open.bind(drivers[provider]);
      const attempts = [];
      const hold = t.mock.method(drivers[provider], "open", async options => {
        const session = await open(options);
        session.ask = async (text, emit, { begin }) => {
          const end = await begin();
          if (end) return end;
          attempts.push(text);
          if (event) emit(event);
          if (code === "too_large") emit({ k: "compact", state: "compacting" });
          return { k: "failed", code, session: session.id, ...(code === "limit_reached" ? { resets_at: Date.now() / 1000 + 3600 } : {}) };
        };
        return session;
      });
      app.providers.freeAt[provider] = 0;
      await app.later.ring(chat, app.later.of(chat));
      const [, last] = await ended(one);
      hold.mock.restore();
      assert.equal(last.agent_failure.code, code === "session_lost" ? "session_uncertain" : code);
      assert.equal(attempts.length, code === "too_large" ? 2 : 1);
      assert.equal(app.later.of(chat), null);
      if (code === "limit_reached") assert.equal(last.agent_failure.lapsed, "idle");
      const [other, model] = provider === "claude" ? ["chatgpt", GPT] : ["claude", OPUS];
      await warned(one, other, model, true);
      if (code === "session_lost") assert.match(drivers[other].log[0].text, /Check the current state before repeating/);
      if (event?.k === "note") assert.match(drivers[other].log[0].text, /Person, while it was being answered: Check first\./);
      app.providers.freeAt[provider] = 0;
      await server.ask("POST", "/agent", question(chat, "another", { model_id }));
      assert.doesNotMatch(drivers[provider].log.at(-1).text, /answer_cut_off|deploy-thing/);
    });
  }

  test(`a plain question stopped in line shares neither its words nor its file (${provider})`, async t => {
    const one = await stopped(t, HOUR, { begun: true, more: { model_id } });
    const { app, server, chat, drivers } = one;
    interruptedCommand(one);
    const file = "cd".repeat(16);
    await server.ask("PUT", `/files/${chat}/${file}?name=private.txt`, Buffer.from("secret"), { type: "application/octet-stream" });
    app.providers.freeAt[provider] = 0;
    const gate = t.mock.method(app.runs.slots, "takes", () => false);
    const body = question(chat, "private question", { model_id, file_ids: [file] });
    const pending = server.ask("POST", "/agent", body);
    await until(() => app.runs.running.get(chat)?.queued);
    assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {})).status, 200);
    await pending;
    gate.mock.restore();
    const [, last] = await ended(one);
    assert.equal(last.agent_failure.code, "cancelled");
    assert.equal(last.question, "private question");
    const [other, model] = provider === "claude" ? ["chatgpt", GPT] : ["claude", OPUS];
    await warned(one, other, model);
    assert.doesNotMatch(drivers[other].log[0].text, /private/);
    assert.deepEqual(drivers[other].log[0].attachments, []);
  });

  for (const action of ["restart", "another limit", "manual stop"]) {
    test(`a queued continuation keeps the interrupted command after ${action} (${provider})`, async t => {
      const one = await stopped(t, HOUR, { begun: true, more: { model_id } });
      const { app, chat, server, turn } = one;
      interruptedCommand(one);
      const gate = t.mock.method(app.runs.slots, "takes", () => false);
      if (action === "manual stop") {
        app.providers.freeAt[provider] = 0;
        const body = question(chat, "Go on.", { model_id, resume: true, turn: turn.id });
        const pending = server.ask("POST", "/agent", body);
        await until(() => app.runs.running.get(chat)?.queued);
        assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {})).status, 200);
        await pending;
      } else {
        assert.equal((await one.click()).status, 200);
        app.providers.freeAt[provider] = 0;
        await app.later.ring(chat, app.later.of(chat));
        assert.ok(app.runs.running.get(chat)?.queued);
        if (action === "restart") {
          await app.stop();
          const next = await computer(t, { home: one.home, later: soon });
          assert.equal(next.app.store.turn(chat, 2).error_code, "interrupted");
          await warned({ ...next, chat }, provider, model_id);
          return;
        }
        app.runs.giveUp(provider, { code: "limit_reached", resets_at: Date.now() / 1000 + 3600 });
      }
      gate.mock.restore();
      const [, last] = await ended(one);
      assert.equal(last.agent_failure.code, action === "manual stop" ? "cancelled" : "limit_reached");
      await warned(one, provider, model_id);
    });
  }

  for (const stage of ["in line", "while opening"]) {
    test(`withdrawing ${stage} preserves the warning about an interrupted command (${provider})`, async t => {
      const one = await stopped(t, HOUR, { begun: true, more: { model_id } });
      const { app, server, drivers, chat } = one;
      interruptedCommand(one);
      assert.equal((await one.click()).status, 200);
      app.providers.freeAt[provider] = 0;
      const known = app.store.get(chat).sessions[provider];
      let release;
      if (stage === "in line") {
        const gate = t.mock.method(app.runs.slots, "takes", () => false);
        await app.later.ring(chat, app.later.of(chat));
        assert.ok(app.runs.running.get(chat)?.queued);
        release = () => { gate.mock.restore(); app.runs.next(); };
      } else {
        // The provider can report a session even if stopped before the first send.
        app.runs.closeWarm();
        const driver = drivers[provider];
        const open = driver.open.bind(driver);
        driver.open = async options => {
          driver.open = open;
          const session = await open(options);
          session.ask = async () => {
            await until(() => session.stopping);
            return { k: "failed", code: "cancelled", session: session.id };
          };
          return session;
        };
        await app.later.ring(chat, app.later.of(chat));
        await until(() => app.runs.running.get(chat)?.session);
      }
      assert.equal((await server.ask("DELETE", `/agent/chats/${chat}/later`)).status, 200);
      release?.();
      const [, last] = await ended(one);
      assert.equal(last.agent_failure.code, "cancelled");
      assert.deepEqual(app.store.get(chat).sessions[provider], known);
      await warned(one, provider, model_id);
    });
  }
}

test("moving lets the answer finish at a new limit and only a fresh order continues it", async t => {
  const one = await ahead(t, HOUR, { begun: true });
  const { app, server, chat, drivers } = one;
  app.runs.closeWarm();
  const open = drivers.claude.open.bind(drivers.claude);
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  drivers.claude.open = async options => {
    drivers.claude.open = open;
    const session = await open(options);
    session.ask = async (text, emit, { begin }) => {
      const end = await begin();
      if (end) return end;
      emit({ k: "text", text: "Still working." });
      await gate.promise;
      return { k: "failed", code: "limit_reached", resets_at: Date.now() / 1000 + 3600 };
    };
    return session;
  };
  const order = app.later.of(chat);
  const base = `/agent/chats/${chat}/later`;
  app.providers.freeAt.claude = 0;
  await app.later.ring(chat, order);
  await until(() => app.runs.running.get(chat)?.begun);
  const move = () => server.ask("DELETE", `${base}?turn=${order.turn}&moved=1`);
  assert.equal((await move()).status, 200);
  gate.resolve();
  const [, last] = await ended(one);
  assert.equal(last.agent_failure.code, "limit_reached");
  assert.equal(last.assistant_response, "Still working.");
  assert.equal(app.later.of(chat), null);
  assert.equal((await server.ask("POST", base, { turn: last.id, question: "More." })).status, 200);
  assert.equal((await move()).status, 200);
  app.runs.closeWarm();
  app.providers.freeAt.claude = 0;
  await app.later.ring(chat, app.later.of(chat));
  assert.equal((await ended(one, 3))[2].status, "completed");
  assert.equal(drivers.claude.log.length, 1);
});

test("a move after the provider opens but before dispatch cancels the continuation", async t => {
  const one = await ahead(t, HOUR, { begun: true });
  const { app, server, chat, drivers } = one;
  const gate = holding(drivers.claude);
  const order = app.later.of(chat);
  app.providers.freeAt.claude = 0;
  await app.later.ring(chat, order);
  await until(() => gate.there);
  assert.equal((await server.ask("DELETE", `/agent/chats/${chat}/later?turn=${order.turn}&moved=1`)).status, 200);
  gate.free();
  const [, last] = await ended(one);
  assert.equal(last.agent_failure.code, "cancelled");
  assert.equal(drivers.claude.log.length, 0);
});

for (const auto of [false, true]) {
  test(`a discarded copy cannot redirect a pending continuation to the original (auto: ${auto})`, async t => {
    const { app, server, browser, drivers, folder } = await granted(t, { later: soon });
    if (auto) await browser.send(server, "POST /later", { auto: true, lang: "en" });
    const chat = await newChat(server);
    const gate = t.mock.method(app.runs.slots, "takes", () => false);
    const sent = browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" }, own_copy: true }));
    await until(() => app.runs.running.get(chat)?.queued);
    app.runs.giveUp("claude", { code: "limit_reached", resets_at: Date.now() / 1000 + 3600 });
    await sent;
    gate.mock.restore();
    const [turn] = await turnsOf(server, chat);
    const base = `POST /agent/chats/${chat}`;
    if (!auto) assert.equal((await browser.send(server, `${base}/later`, { turn: turn.id, question: "Go on." })).status, 200);
    const order = app.later.of(chat);
    assert.ok(order);
    assert.equal((await browser.send(server, `${base}/copy/drop`, {})).status, 200);
    app.providers.freeAt.claude = 0;
    await app.later.ring(chat, order);
    await until(() => app.runs.idle);
    assert.equal((await turnsOf(server, chat))[0].agent_failure.lapsed, "folder");
    assert.equal(drivers.claude.log.length, 0);
  });
}

async function waitingComparison(t) {
  const { app, server, drivers } = await computer(t, { later: soon });
  for (const driver of Object.values(drivers)) refuses(driver, HOUR);
  const chat = await newChat(server);
  const models = [OPUS, GPT].map(model_id => ({ model_id, reasoning_effort: "default" }));
  await server.ask("POST", "/agent", question(chat, "hi", { models }));
  const [turn] = await turnsOf(server, chat);
  const base = `/agent/chats/${chat}/later`;
  assert.equal((await server.ask("POST", base, { turn: turn.id, question: "Go on." })).status, 200);
  app.runs.closeWarm();
  Object.assign(app.providers.freeAt, { claude: 0, chatgpt: 0 });
  return { app, server, drivers, chat, turn, base };
}

for (const during of [false, true]) {
  test(`moving a comparison withdraws both pending sessions (during first attempt: ${during})`, async t => {
    const { app, server, drivers, chat, turn, base } = await waitingComparison(t);
    const gates = Object.values(drivers).map(driver => retrying(t, driver, "session_lost", during));
    await app.later.ring(chat, app.later.of(chat));
    await until(() => gates.every(gate => gate.there));
    assert.equal((await server.ask("DELETE", `${base}?turn=${turn.id}&moved=1`)).status, 200);
    for (const gate of gates) gate.free();
    await until(() => app.runs.idle);
    assert.deepEqual([drivers.claude.log.length, drivers.chatgpt.log.length], [0, 0]);
  });
}

test("moving a comparison leaves a sent answer alone and takes back the one still opening", async t => {
  const { app, server, drivers, chat, turn, base } = await waitingComparison(t);
  const gate = holding(drivers.chatgpt);
  await app.later.ring(chat, app.later.of(chat));
  await until(() => drivers.claude.log.length && gate.there);
  assert.equal((await server.ask("DELETE", `${base}?turn=${turn.id}&moved=1`)).status, 200);
  gate.free();
  await until(() => app.runs.idle);
  assert.deepEqual([drivers.claude.log.length, drivers.chatgpt.log.length], [1, 0]);
  assert.equal((await turnsOf(server, chat))[1].status, "completed");
});

test("archiving a comparison keeps the answer already sent and withdraws the other one", async t => {
  const { app, server, drivers, chat } = await waitingComparison(t);
  const gate = holding(drivers.chatgpt);
  await app.later.ring(chat, app.later.of(chat));
  await until(() => drivers.claude.log.length && gate.there);
  assert.equal((await server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived: true })).status, 200);
  gate.free();
  await until(() => app.runs.idle);
  assert.deepEqual([drivers.claude.log.length, drivers.chatgpt.log.length], [1, 0]);
  assert.equal((await turnsOf(server, chat))[1].status, "completed");
  assert.equal(app.store.get(chat).archived_at, null);
});

test("archived while its question waits in line it is not asked", async (t) => {
  const advance = alarm(t);
  for (const plans of [[OPUS], [OPUS, GPT]]) {
    const line = await FakeServer.open(t);
    const { app, drivers } = await computer(t, { server: line, later: soon });
    for (const driver of Object.values(drivers)) refuses(driver, REFILL);
    const chat = await newChat(line);
    await line.ask("POST", "/agent", question(chat, "hi", plans.length > 1 ? { models: plans.map((model_id) => ({ model_id, reasoning_effort: "default" })) } : {}));
    const [{ id }] = await turnsOf(line, chat);
    app.runs.slots.takes = () => false;
    await line.ask("POST", `/agent/chats/${chat}/later`, { turn: id, question: "Go on." });
    advance(app);
    await until(() => app.runs.running.has(chat));
    const reply = await line.ask("PATCH", `/bookmarks/${chat}/archive`, { archived: true });
    assert.equal(reply.status, 200);
    assert.equal(reply.json.bookmark.archived, true);
    delete app.runs.slots.takes;
    app.runs.next();
    const [, turn] = await until(async () => { const found = await turnsOf(line, chat); return found.length === 2 && app.runs.idle && found; });
    assert.ok(app.store.get(chat).archived_at);
    assert.equal(app.store.get(chat).archived_at, reply.json.bookmark.archived_at);
    assert.deepEqual([turn.status, turn.agent_failure.code, drivers.claude.log.length, drivers.chatgpt.log.length], ["failed", "cancelled", 0, 0]);
  }
});

test("taken back while a file still goes back in its chat, nothing goes on", async (t) => {
  const advance = alarm(t);
  for (const body of [["DELETE", "later"], ["archive"]]) {
    const one = await stopped(t, REFILL);
    const waits = held(one.app);
    await one.click();
    advance(one.app);
    await waits.reached;
    assert.equal((await (body[0] === "archive" ? one.server.ask("PATCH", `/bookmarks/${one.chat}/archive`, { archived: true }) : one.server.ask("DELETE", `/agent/chats/${one.chat}/later`))).status, 200);
    waits.go();
    await sleep(A_WHILE);
    assert.deepEqual([(await one.turns()).length, one.drivers.claude.log.length], [1, 0], body[0]);
  }
});

test("what was taken back stays so where only the clock still has it", async (t) => {
  const one = await ahead(t, 60_000, { begun: true });
  const order = one.app.later.of(one.chat);
  for (const body of [["PATCH", `/bookmarks/${one.chat}/archive`, { archived: true }], ["POST", "/later", { auto: false, lang: "de" }]]) {
    await one.server.ask(...body);
    assert.equal(one.app.later.of(one.chat), null);
    // As after a restart.
    await one.app.later.ring(one.chat, { ...order, at: 0 });
    assert.deepEqual([one.app.later.of(one.chat), (await one.turns()).length, (await one.turns())[0].agent_failure.lapsed], [null, 1, undefined]);
    await one.server.ask("PATCH", `/bookmarks/${one.chat}/archive`, { archived: false });
  }
});

test("ordered in an archived chat it brings that back, as a message does", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  await one.server.ask("PATCH", `/bookmarks/${one.chat}/archive`, { archived: true });
  assert.equal((await one.click()).status, 200);
  assert.equal(one.app.store.get(one.chat).archived_at, null);
  advance(one.app);
  await ended(one);
  assert.equal(one.drivers.claude.log.length, 1);
});

test("on a full disk it is off all the same, says that this is not written down yet, and makes up for it", async (t) => {
  const advance = alarm(t);
  const one = await stopped(t, REFILL);
  await one.click();
  const file = path.join(path.dirname(one.app.later.file), "clock.json");
  const there = () => JSON.parse(fs.readFileSync(file, "utf8")).alarms.length;
  assert.equal(there(), 1);
  const { save } = one.app.clock;
  one.app.clock.save = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  const take = () => one.server.ask("DELETE", `/agent/chats/${one.chat}/later`);
  for (let time = 0; time < 2; time += 1) {
    const { status, json } = await take();
    assert.deepEqual([status, json.code], [500, "disk_full"]);
  }
  advance(one.app);
  await sleep(A_WHILE);
  assert.deepEqual([one.drivers.claude.log.length, there()], [0, 1]);
  one.app.clock.save = save;
  assert.equal((await take()).status, 200);
  assert.equal(there(), 0);
});

test("turned off, what was ordered ahead is off also where that cannot be written down", async (t) => {
  const advance = alarm(t);
  const one = await ahead(t, REFILL, { begun: true });
  assert.ok(one.app.later.of(one.chat));
  const free = fullDisk(t);
  const { writeSync } = fs;
  fs.writeSync = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  const { status, json } = await always(one.server, { auto: false });
  assert.deepEqual([status, json.code, one.app.later.auto, one.app.later.of(one.chat)], [500, "disk_full", false, null]);
  free();
  fs.writeSync = writeSync;
  assert.equal((await always(one.server, { auto: false })).status, 200);
  advance(one.app);
  await sleep(A_WHILE);
  assert.equal(one.drivers.claude.log.length, 0);
});

for (const mode of ["click", "automatic", "discarded"]) {
  test(`a queued message that hits the limit before making its own copy stays out of the original (${mode})`, async t => {
    const { server, app, drivers, browser, folder, project } = await granted(t, { later: soon });
    if (mode === "automatic") await browser.send(server, "POST /later", { auto: true, lang: "en" });
    const chat = await newChat(server);
    const blocked = t.mock.method(app.runs.slots, "takes", () => false);
    const sent = browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" }, own_copy: true }));
    await until(() => app.runs.running.get(chat)?.queued);
    app.runs.giveUp("claude", { code: "limit_reached", resets_at: Date.now() / 1000 + 3600 });
    await sent;
    blocked.mock.restore();
    const [turn] = await turnsOf(server, chat);
    assert.equal(turn.agent_settings.project.copy, true);
    assert.equal(app.store.get(chat).twin, undefined);
    if (mode !== "automatic") assert.equal((await browser.send(server, `POST /agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." })).status, 200);
    const order = app.later.of(chat);
    assert.ok(order);
    if (mode === "discarded") assert.equal((await browser.send(server, `POST /agent/chats/${chat}/copy/drop`, {})).status, 200);
    await app.later.ring(chat, order);
    await until(() => app.runs.idle);
    assert.ok(!drivers.claude.log.some(call => call.workspace === project));
    if (mode === "discarded") {
      assert.equal(drivers.claude.log.length, 0);
      assert.ok(!app.store.get(chat).twin);
      return;
    }
    const turns = await turnsOf(server, chat);
    assert.equal(turns[1]?.status, "completed");
    assert.equal(drivers.claude.log.length, 1);
    assert.equal(drivers.claude.log[0].workspace, app.store.get(chat).twin.folder);
  });
}

for (const begun of [false, true]) {
  test(`a new click after discarding the copy confirms the original (begun: ${begun})`, async t => {
    const { server, app, drivers, browser, folder, project } = await granted(t, { later: soon });
    refuses(drivers.claude, HOUR, { begun });
    const chat = await newChat(server);
    await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" }, own_copy: true }));
    const [turn] = await turnsOf(server, chat);
    assert.ok(app.store.get(chat).twin);
    const drop = `POST /agent/chats/${chat}/copy/drop`;
    const { json: { copy, seen } } = await browser.send(server, drop, {});
    assert.equal((await browser.send(server, drop, { sure: true, copy, seen })).status, 200);
    assert.equal((await browser.send(server, `POST /agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." })).status, 200);
    const order = app.later.of(chat);
    t.mock.method(Date, "now", () => order.at + 1);
    await app.later.ring(chat, order);
    Date.now.mock.restore();
    await until(() => app.runs.idle);
    assert.deepEqual(drivers.claude.log.map(call => call.workspace), [project]);
    assert.equal((await turnsOf(server, chat))[1]?.status, "completed");
  });
}

test("replacing a missing copy fences off the previous turn even if its old alarm survives on disk", async t => {
  const { server, app, drivers, browser, folder, user, home } = await granted(t, { later: soon });
  refuses(drivers.claude, HOUR, { begun: true });
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" }, own_copy: true }));
  const [turn] = await turnsOf(server, chat);
  const later = `POST /agent/chats/${chat}/later`;
  const order = { turn: turn.id, question: "Go on." };
  assert.equal((await browser.send(server, later, order)).status, 200);
  const alarm = app.later.of(chat);
  fs.rmSync(app.store.get(chat).twin.folder, { recursive: true });
  const replace = `POST /agent/chats/${chat}/copy/replace`;
  const { json: { copy, seen } } = await browser.send(server, replace);
  assert.equal((await browser.send(server, replace, { sure: true, copy, seen })).status, 200);
  assert.equal(app.later.of(chat), null);
  app.later.keep(chat, alarm);
  await app.stop();
  const next = await computer(t, { server, home, userHome: user, later: soon });
  await next.app.later.ring(chat, next.app.later.of(chat));
  assert.equal(next.app.later.of(chat), null);
  assert.equal((await browser.send(server, later, order)).json.code, "not_resumable");
  assert.equal((await browser.send(server, `POST /agent/chats/${chat}/resume`, { ...order, client_request_id: "old" })).json.code, "not_resumable");
  assert.equal(next.drivers.claude.log.length, 0);
  const turns = await turnsOf(server, chat);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].agent_failure.resumable, false);
});

test("a continuation already opening for A stops after B and a return to A", async (t) => {
  const setup = await computer(t, { later: soon });
  const { server, app, drivers } = setup;
  const person = await signing(setup);
  refuses(drivers.claude, 500);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  const [turn] = await turnsOf(server, chat);
  const gate = holding(drivers.claude);
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." })).status, 200);
  await until(() => gate.there);
  for (const id of ["b", "a"]) {
    person.id = id;
    await app.providers.look("claude");
  }
  gate.free();
  await until(() => app.runs.idle);
  assert.equal((await turnsOf(server, chat))[1].agent_failure.code, "account_changed");
  assert.equal(drivers.claude.log.length, 0);
});

test("a Stop just after the answer ends withdraws only its automatic continuation, also after restart", async (t) => {
  const { server, app, home, chat, turns, drivers } = await ahead(t, 60_000, { begun: true });
  const [turn] = await turns();
  const stop = (request) => server.ask("POST", `/agent/chats/${chat}/requests/${request}/stop`, {});
  await stop("other");
  assert.ok(app.later.of(chat)?.auto);
  await stop(turn.client_request_id);
  await app.stop();
  const next = await computer(t, { server, home });
  assert.equal(next.app.later.of(chat), null);
  assert.equal(drivers.claude.log.length + next.drivers.claude.log.length, 0);
  assert.equal((await turns())[0].error_code, "limit_reached");
  await server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." });
  await stop(turn.client_request_id);
  assert.equal(next.app.later.of(chat)?.turn, turn.id, "a later click is independent");
});

for (const automatic of [false, true]) {
  test("helpers after a limit keep the accounts from the decision, automatic: " + automatic, async t => {
    const advance = alarm(t);
    const setup = await computer(t, { later: soon });
    const { app, server, drivers } = setup;
    const person = await signing(setup, "chatgpt");
    if (automatic) assert.equal((await always(server)).status, 200);
    refuses(drivers.claude, REFILL);
    const chat = await newChat(server);
    const text = "delegate " + JSON.stringify([{ title: "Colour", model: GPT, task: "blue" }]);
    await server.ask("POST", "/agent", question(chat, text));
    const [turn] = await turnsOf(server, chat);
    if (!automatic) assert.equal((await server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." })).status, 200);
    await until(() => app.later.of(chat));
    person.id = "b";
    await app.providers.refresh("chatgpt");
    advance(app);
    const [, result] = await ended({ app, turns: () => turnsOf(server, chat) });
    assert.equal(drivers.chatgpt.log.length, 0);
    assert.match(result.assistant_response, /another account|somebody else/i);
  });
}
