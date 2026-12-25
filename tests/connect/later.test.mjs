/** "Go on at 14:00": one click, one time, once the used-up plan is free again, and only while all of what the click was allowed still holds. */
import assert from "node:assert/strict";
import test from "node:test";

import { Browser } from "./browser.mjs";
import { FakeServer, computer, frames, granted, newChat, question, sleep, until } from "./helpers.mjs";

const OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";
const last = (result) => result.frames.at(-1);
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const news = (server) => server.said.filter(({ t }) => t === "news").map(({ kind }) => kind);
/** In real time all of it lies within a second. */
const soon = { after: 0, waits: 60_000, again: 20 };

/** The plan refuses the first question, free again in `ms`; `begun`: after it had begun to work. */
function refuses(driver, ms, { begun = false, times = 1, windows = null } = {}) {
  const open = driver.open.bind(driver);
  let left = times;
  const state = { at: Date.now() + ms };
  driver.open = async (options) => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = async (text, emit, given) => {
      if (left <= 0) return ask(text, emit, given);
      left -= 1;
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
  const state = refuses(setup.drivers.claude, ms, given);
  const chat = await newChat(setup.server);
  await setup.server.ask("POST", "/agent", question(chat, text, more));
  const [turn] = await turnsOf(setup.server, chat);
  const click = (body = {}) => setup.server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on.", timezone: "Europe/Berlin", ...body });
  return { ...setup, chat, turn, state, click, tasks: tasksOf(setup.server), turns: () => turnsOf(setup.server, chat) };
}
const ended = (one, count = 2) => until(async () => { const turns = await one.turns(); return one.app.runs.idle && turns.length === count && turns; });

test("a message that got no answer is sent once the plan is free again, by itself and once", async (t) => {
  const one = await stopped(t, 700);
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
  const [, turn] = await ended(one);
  assert.deepEqual([turn.question, turn.status, turn.agent_settings.selection.model_id], ["hi", "completed", OPUS]);
  await until(() => news(one.server).includes("done"));
  await sleep(150);
  assert.equal(one.drivers.claude.log.length, 1);
  assert.equal(one.app.later.of(one.chat), null);
});

test("an answer that was cut off goes on in the provider's own record", async (t) => {
  const one = await stopped(t, 400, { begun: true });
  assert.equal(one.turn.agent_failure.resumable, true);
  await one.click();
  const [first, turn] = await ended(one);
  assert.deepEqual([first.assistant_response, turn.question, turn.status], ["Half of it.", "Go on.", "completed"]);
  assert.match(one.drivers.claude.log[0].text, /^<answer_cut_off>\n/);
});

test("without the click nothing goes on, and taken back neither", async (t) => {
  const one = await stopped(t, 300);
  await sleep(500);
  assert.equal((await one.turns()).length, 1);
  const two = await stopped(t, 300);
  await two.click();
  assert.equal((await two.server.ask("DELETE", `/agent/chats/${two.chat}/later`)).status, 200);
  await sleep(500);
  assert.equal((await two.turns()).length, 1);
  await until(() => !two.tasks().get(two.chat)?.later);
});

test("used up again it is not tried a second time: the card is back", async (t) => {
  const one = await stopped(t, 300, { times: 2 });
  one.state.at = Date.now() + 300;
  await one.click();
  const [, turn] = await ended(one);
  assert.deepEqual([turn.status, turn.agent_failure.code], ["failed", "limit_reached"]);
  await sleep(400);
  assert.equal((await one.turns()).length, 2);
  assert.ok(news(one.server).includes("failed"));
});

test("the week is full by then as well: nothing is asked in vain, and the card says when", async (t) => {
  const one = await stopped(t, 300);
  await one.click();
  one.app.providers.report("claude", [{ window: "seven_day", used: 1, resets_at: 1_900_300_000 }]);
  const [turn] = await until(async () => { const turns = await one.turns(); return turns[0].agent_failure.lapsed && turns; });
  assert.deepEqual([turn.agent_failure.lapsed, turn.agent_failure.resets_at], ["limit", new Date(1_900_300_000_000).toISOString()]);
  assert.equal(one.drivers.claude.log.length, 0);
});

test("a time nobody knows, one that is over and an answer that went on already are refused", async (t) => {
  const over = await stopped(t, -5000);
  assert.equal((await over.click()).json.code, "free_again");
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
  const one = await stopped(t, 500);
  await one.click();
  await one.server.ask("POST", "/agent", question(one.chat, "something else"));
  assert.equal(one.app.later.of(one.chat), null);
  const two = await stopped(t, 500);
  await two.click();
  await two.server.ask("PATCH", `/bookmarks/${two.chat}/archive`, { archived: true });
  assert.equal(two.app.later.of(two.chat), null);
  const three = await stopped(t, 500);
  await three.click();
  await three.server.ask("DELETE", `/chats/${three.chat}`);
  assert.deepEqual(three.app.later.chats, []);
  await sleep(700);
  assert.deepEqual([one, two, three].map(({ drivers }) => drivers.claude.log.length), [1, 0, 0]);
});

test("it outlives the program, and goes on when that comes back in time", async (t) => {
  const one = await stopped(t, 600);
  await one.click();
  await one.app.stop();
  await sleep(700);
  const next = await computer(t, { server: one.server, home: one.home, later: soon });
  const turns = await until(async () => { const found = await turnsOf(one.server, one.chat); return found.length === 2 && next.app.runs.idle && found; });
  assert.equal(turns[1].status, "completed");
  assert.equal(next.drivers.claude.log.length, 1);
});

test("too late it lapses, and the chat says so", async (t) => {
  const one = await stopped(t, 300, {}, { later: { ...soon, waits: 100 } });
  await one.click();
  await one.app.stop();
  // A reset is told in full seconds.
  await sleep(1600);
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
  const one = await stopped(t, 300);
  await one.click();
  one.app.later.linked = () => false;
  await sleep(600);
  assert.equal((await one.turns()).length, 1);
  assert.ok(one.app.later.of(one.chat));
  one.app.later.linked = () => true;
  await ended(one);
});

test("somebody else signed in meanwhile: their plan is not used", async (t) => {
  const one = await stopped(t, 300);
  await one.click();
  const { look } = one.drivers.claude;
  one.drivers.claude.look = async () => ({ ...await look.call(one.drivers.claude), account: "o…r@g…l.com" });
  one.drivers.claude.marks = () => "another";
  const [turn] = await until(async () => { const turns = await one.turns(); return turns[0].agent_failure.lapsed && turns; });
  assert.deepEqual([turn.agent_failure.lapsed, one.drivers.claude.log.length], ["account", 0]);
});

test("a taken-back right ends it, one that stands carries it", async (t) => {
  for (const removed of [false, true]) {
    const line = await FakeServer.open(t);
    const { server, app, drivers, browser, folder } = await granted(t, { server: line, later: soon });
    refuses(drivers.claude, 500);
    const chat = await newChat(server);
    const project = { id: folder, access: "folder" };
    await browser.send(server, "POST /agent", question(chat, "hi", { project }));
    const [turn] = await turnsOf(server, chat);
    assert.equal(turn.agent_failure?.code, "limit_reached");
    const body = { turn: turn.id, question: "Go on." };
    assert.equal((await server.ask("POST", `/agent/chats/${chat}/later`, body)).status, 403, "a browser nobody approved cannot order it");
    assert.equal((await browser.send(server, `POST /agent/chats/${chat}/later`, body)).status, 200);
    if (removed) app.access.removeDevice(browser.id);
    const turns = await until(async () => { const found = await turnsOf(server, chat); return (found[0].agent_failure.lapsed || (found.length === 2 && app.runs.idle)) && found; });
    assert.deepEqual([turns[0].agent_failure.lapsed, turns.length, drivers.claude.log.length], removed ? ["access", 1, 0] : [undefined, 2, 1]);
  }
});

test("a question to several models waits for all of their plans", async (t) => {
  const line = await FakeServer.open(t);
  const { server, app, drivers } = await computer(t, { server: line, later: soon });
  refuses(drivers.claude, 300);
  const late = refuses(drivers.chatgpt, 700);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi", { models: [OPUS, GPT].map((model_id) => ({ model_id, reasoning_effort: "default" })) }));
  const [turn] = await turnsOf(server, chat);
  app.providers.report("chatgpt", [{ window: "five_hour", used: 1, resets_at: late.at / 1000 }]);
  const { json } = await server.ask("POST", `/agent/chats/${chat}/later`, { turn: turn.id, question: "Go on." });
  assert.ok(Math.abs(Date.parse(json.later.at) - late.at) < 1100, json.later.at);
  const turns = await until(async () => { const found = await turnsOf(server, chat); return found.length === 2 && app.runs.idle && found; });
  assert.equal(turns[1].status, "completed");
  assert.equal(turns[1].agent_settings.several.length, 2);
});

test("the program says that it can", async (t) => {
  const { server } = await computer(t);
  assert.equal(server.hellos[0].later, 1);
});
