/** A provider's session belongs to the account it was begun with: nobody else goes on with it (connect/runs.mjs `foreign`). */
import assert from "node:assert/strict";
import test from "node:test";

import { computer, newChat, question, sleep, until } from "./helpers.mjs";

const OPUS = "plan:claude:opus";
const GPT = "plan:chatgpt:gpt-test";

/** Whoever is signed in on this computer, by the key the real programs give (text.mjs accountKey). */
async function signedIn({ app, drivers }, owner, provider = "claude") {
  const driver = drivers[provider];
  const { look } = Object.getPrototypeOf(driver);
  driver.look = async () => ({ ...await look.call(driver), owner });
  await app.providers.look(provider);
  assert.equal(app.providers.who[provider], owner);
}

async function setUp(t, model_id = OPUS) {
  const all = await computer(t);
  await signedIn(all, "a");
  await signedIn(all, "a", "chatgpt");
  const chat = await newChat(all.server);
  const { log } = all.drivers[model_id === OPUS ? "claude" : "chatgpt"];
  const say = async (text, more = {}) => {
    const { data } = (await all.server.ask("POST", "/agent", question(chat, text, { model_id, ...more }))).frames.at(-1);
    return { data, asked: log.at(-1) };
  };
  return { ...all, chat, log, say, record: () => all.app.store.get(chat).sessions[model_id === OPUS ? "claude" : "chatgpt"] };
}
/** Whether this question began a session of its own that is told the chat. */
const anew = ({ asked }, ...told) => {
  assert.equal(asked.session, "");
  for (const words of told) assert.ok(asked.text.includes(words), words);
};

for (const [name, model_id] of [["Claude", OPUS], ["ChatGPT", GPT]]) {
  test(`${name}: from one account to another and back, each begins anew with the chat`, async (t) => {
    const all = await setUp(t, model_id);
    const provider = name.toLowerCase();
    const { say, record } = all;
    const first = await say("first");
    assert.equal(record().who, "a");
    assert.equal((await say("second")).asked.id, first.asked.id);
    await signedIn(all, "b", provider);
    const other = await say("third");
    anew(other, "first", "second", "Hello from the fake plan.");
    assert.notEqual(other.asked.id, first.asked.id);
    assert.deepEqual([record().who, record().id, other.data.turn.status], ["b", other.asked.id, "completed"]);
    assert.equal((await say("fourth")).asked.id, other.asked.id, "it goes on with its own");
    await signedIn(all, "a", provider);
    anew(await say("fifth"), "first", "third", "fourth");
    // All of them go with the chat.
    assert.ok([first.asked.id, other.asked.id].every((id) => all.app.store.get(all.chat).past.some((known) => known.id === id)));
  });
}

test("a change nobody asked anything in between leaves the session as it is", async (t) => {
  const all = await setUp(t);
  const { asked } = await all.say("first");
  await signedIn(all, "b");
  await signedIn(all, "a");
  assert.equal((await all.say("second")).asked.id, asked.id);
});

test("a chat from before that was written down goes on, and from then on it is", async (t) => {
  const all = await setUp(t);
  const { app, chat, say, record } = all;
  const { asked } = await say("first");
  app.runs.closeWarm();
  const { who: _who, ...old } = record();
  app.store.save({ ...app.store.get(chat), sessions: { claude: old } });
  const next = await say("second");
  assert.deepEqual([next.asked.session, next.asked.text, record().who], [asked.id, "second", "a"]);
  await signedIn(all, "b");
  anew(await say("third"), "first", "second");
});

test("a program that is kept ready is not used by another account", async (t) => {
  const all = await setUp(t);
  await all.say("first");
  const { session } = all.app.runs.warm;
  assert.ok(session.alive);
  await signedIn(all, "b");
  anew(await all.say("second"), "first");
  assert.equal(session.alive, false);
});

test("somebody else signs in while the program opens: only a new question can use the new account", async (t) => {
  const all = await setUp(t);
  await all.say("first");
  all.app.runs.closeWarm();
  let open;
  all.drivers.claude.before = () => { all.drivers.claude.before = null; return new Promise((resolve) => { open = resolve; }); };
  const asking = all.say("second");
  await until(() => open);
  await signedIn(all, "b");
  open();
  const second = await asking;
  assert.equal(second.data.code, "interrupted");
  assert.equal(all.log.length, 1);
  const retry = await all.say("try again");
  anew(retry, "first");
  assert.deepEqual([all.log.length, retry.data.turn.status, all.record().who], [2, "completed", "b"]);
});

test("an answer that was cut off goes on in a new session, with what it had done", async (t) => {
  const all = await setUp(t);
  await all.say("command crash");
  assert.equal(all.record().who, "a");
  await signedIn(all, "b");
  const next = await all.say("Go on.", { resume: true, turn: all.app.store.turn(all.chat, 1).id });
  anew(next, "command crash", "python3 sum.py");
  assert.equal(next.data.turn.status, "completed");
});

test("of several answers the one that is taken keeps whose session it is", async (t) => {
  const all = await setUp(t);
  const { app, server, chat, log } = all;
  const models = [OPUS, GPT].map((model_id) => ({ model_id, reasoning_effort: "default" }));
  const { turn } = (await server.ask("POST", "/agent", question(chat, "first", { models }))).frames.at(-1).data;
  const taken = turn.agent_activity.find((item) => item.name === "ask_several").helpers.find(({ id }) => app.store.get(id).provider === "claude");
  await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer: taken.id });
  assert.equal(all.record().who, "a");
  assert.equal((await all.say("second")).asked.id, log[0].id);
  await signedIn(all, "b");
  anew(await all.say("third"), "first", "second");
});

test("a helper that is asked again begins anew for another account", async (t) => {
  const all = await setUp(t);
  const { app, chat, log, say } = all;
  await say(`delegate ${JSON.stringify([{ title: "Part", task: "helper one" }])}`);
  const [helper] = app.store.children(chat);
  assert.equal(helper.sessions.claude.who, "a");
  await signedIn(all, "b");
  await app.runs.start(helper.id, {
    request: "again", question: "helper two", provider: "claude", model: "opus", label: "Claude Opus", effort: "", files: [], modelId: OPUS, effortId: "default",
    parent: null, place: { id: "", name: "", access: "own", path: "" },
  });
  await until(() => app.runs.idle);
  await sleep(0);
  anew({ asked: log.at(-1) }, "helper one", "helper two");
  assert.equal(app.store.get(helper.id).sessions.claude.who, "b");
});

test("a note does not let an answer go on once somebody else is signed in", async (t) => {
  const all = await setUp(t);
  const { app, server, chat, say } = all;
  const answering = say("slow");
  const run = await until(() => app.runs.running.get(chat)?.begun && app.runs.running.get(chat));
  assert.equal(app.runs.hindered(run), null);
  await signedIn(all, "b");
  assert.equal(app.runs.hindered(run).code, "interrupted");
  assert.equal(run.who, "a");
  await server.ask("POST", `/agent/chats/${chat}/requests/${run.request}/stop`, {});
  await answering;
});

test("what a program still says of the account it began with does not count for the one signed in since", async (t) => {
  const all = await setUp(t);
  const { app, server, chat, say } = all;
  const answering = say("slow");
  const run = await until(() => app.runs.running.get(chat)?.begun && app.runs.running.get(chat));
  const limits = (used) => ({ k: "limits", windows: [{ window: "five_hour", used, resets_at: 1_900_000_000 }] });
  app.runs.ofPlan(run, limits(0.4));
  assert.equal(app.providers.states.claude.usage[0].used, 0.4);
  await signedIn(all, "b");
  app.runs.ofPlan(run, limits(1));
  app.runs.ofPlan(run, { k: "spent", resets_at: 1_900_000_000 });
  assert.ok(!app.providers.usedUp("claude") && app.providers.states.claude.usage[0].used < 0.4);
  assert.equal(app.providers.states.claude.state, "ready");
  // Nor while nobody can say who it is by now.
  app.providers.unsure.claude = true;
  app.runs.ofPlan(run, limits(1));
  assert.ok(!app.providers.usedUp("claude"));
  app.providers.unsure.claude = false;
  // And its program is not the one to ask for the new account's rest.
  assert.ok(run.session.alive);
  assert.deepEqual([app.runs.session("claude", "a"), app.runs.session("claude", "b")], [run.session, null]);
  await server.ask("POST", `/agent/chats/${chat}/requests/${run.request}/stop`, {});
  await answering;
  app.runs.ofPlan({ provider: "claude", who: "b" }, limits(1));
  assert.ok(app.providers.usedUp("claude"));
});

for (const [provider, model] of [["claude", OPUS], ["chatgpt", GPT]]) {
  test(`${provider}: a late start belongs to the old sign-in, even after a return to A`, async (t) => {
    const all = await setUp(t, model);
    const { drivers, say, log, app } = all;
    const held = Promise.withResolvers();
    drivers[provider].before = () => held.promise;
    const pending = say("old question");
    await until(() => app.runs.running.get(all.chat)?.entry);
    const before = app.providers.now();
    await signedIn(all, "b", provider);
    await signedIn(all, "a", provider);
    held.resolve();
    assert.equal((await pending).data.code, "interrupted");
    assert.equal(log.length, 0);
    assert.equal(app.providers.same(provider, before), "?");
    assert.equal((await say("new question")).data.turn.status, "completed");
    assert.equal(log.length, 1);
  });
}

test("a helper cannot deliver a pending task to a new sign-in of the parent account", async (t) => {
  const all = await setUp(t);
  const { drivers, say, log, app, chat } = all;
  const held = Promise.withResolvers();
  drivers.claude.before = () => log.length ? held.promise : null;
  const pending = say(`delegate ${JSON.stringify([{ title: "Part", task: "old task" }])}`);
  const helper = await until(() => [...app.runs.running.values()].find(run => run.parent && run.entry));
  await signedIn(all, "b");
  await signedIn(all, "a");
  held.resolve();
  await pending;
  assert.equal(app.store.turn(helper.chat, 1).agent_failure.code, "interrupted");
  assert.equal(log.length, 1);
  assert.equal(log[0].chat, chat);
});

test("after A to B to A, the active answer and idle program cannot report limits or free the plan", async (t) => {
  const all = await setUp(t, GPT);
  const { app, say, chat } = all;
  const { providers, runs } = app;
  const answering = say("slow");
  const run = await until(() => runs.running.get(chat)?.begun && runs.running.get(chat));
  await signedIn(all, "b", "chatgpt");
  await signedIn(all, "a", "chatgpt");
  const windows = [{ window: "five_hour", used: 1, resets_at: 1_900_000_000 }];
  assert.equal(runs.hindered(run).code, "interrupted");
  assert.equal(runs.session("chatgpt", "a"), null);
  runs.ofPlan(run, { k: "limits", windows });
  run.session.options.onIdleLimits(windows);
  runs.ofPlan(run, { k: "spent", resets_at: 1_900_000_000 });
  assert.deepEqual(providers.states.chatgpt.usage, []);
  assert.equal(providers.usedUp("chatgpt"), false);
  providers.outcome("chatgpt", { k: "failed", code: "limit_reached" });
  await answering;
  assert.equal(providers.states.chatgpt.state, "limited");
  assert.equal(runs.ready.has(chat), false);
});
