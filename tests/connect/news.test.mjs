/** What the program tells for the notifications on the person's devices: which chat and one word, once, and only a server that asked for it. */
import assert from "node:assert/strict";
import test from "node:test";

import { News } from "../../connect/news.mjs";
import { computer, FakeServer, newChat, question, sleep, until } from "./helpers.mjs";

const wants = { news: true };
const news = (server) => server.said.filter(({ t }) => t === "news").map(({ t, ...rest }) => { assert.equal(t, "news"); return rest; });
const holdOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.running?.hold;

async function setup(t, greeting = wants, options = {}) {
  const server = await FakeServer.open(t, { greeting });
  const made = await computer(t, { server, ...options });
  made.app.runs.news.short = 0;
  return made;
}

test("the end of an answer and a failure are told with the chat's id and one word", async (t) => {
  const { server } = await setup(t);
  const chat = await newChat(server);
  const said = "hi zebra-4711";
  await server.ask("POST", "/agent", question(chat, said));
  await until(() => news(server).length === 1);
  await server.ask("POST", "/agent", question(chat, "crash"));
  await until(() => news(server).length === 2);
  assert.deepEqual(news(server), [{ chat, kind: "done" }, { chat, kind: "failed" }]);
});

test("of one that is done it is told as well that its changes wait for the person", async (t) => {
  const { server, app } = await setup(t);
  const chat = await newChat(server);
  let leaves = true;
  app.runs.news.leaves = (id) => id === chat && leaves;
  await server.ask("POST", "/agent", question(chat, "hi"));
  await until(() => news(server).length === 1);
  leaves = false;
  await server.ask("POST", "/agent", question(chat, "hi"));
  await until(() => news(server).length === 2);
  leaves = true;
  await server.ask("POST", "/agent", question(chat, "crash"));
  await until(() => news(server).length === 3);
  assert.deepEqual(news(server), [{ chat, kind: "done", left: true }, { chat, kind: "done" }, { chat, kind: "failed" }]);
});

test("a question is told once, and that it is answered; a Stop is no news", async (t) => {
  const { server } = await setup(t);
  const chat = await newChat(server);
  const body = question(chat, "choose");
  const answer = server.request("POST", "/agent", body);
  const hold = await until(() => holdOf(server, chat));
  await until(() => news(server).length === 1);
  const address = `/agent/chats/${chat}/requests/${body.client_request_id}`;
  await server.ask("POST", `${address}/hold`, { id: hold.id, action: "choose", choice: 0 });
  await answer.finish();
  await until(() => news(server).length === 3);
  assert.deepEqual(news(server), [{ chat, kind: "waiting" }, { chat, kind: "over" }, { chat, kind: "done" }]);

  const second = question(chat, "hush");
  const stopped = server.request("POST", "/agent", second);
  await until(() => stopped.text().includes("event: "));
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${second.client_request_id}/stop`, {})).status, 200);
  await stopped.finish();
  await sleep(50);
  assert.equal(news(server).length, 3);
});

test("helpers say nothing of their own, but a question of theirs is one of the chat's", async (t) => {
  const { server, app } = await setup(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, `delegate ${JSON.stringify([{ title: "A", task: "choose" }, { title: "B", task: "crash" }])}`));
  const [helper] = await until(() => { const found = app.store.children(chat); return found.length === 2 && found.filter(({ id }) => app.runs.running.get(id)?.holds.hold); });
  await until(() => news(server).length === 1);
  const run = app.runs.running.get(helper.id);
  const key = run.parent.one.helper.question_key;
  assert.match(key, /^[a-f0-9]{32}$/);
  assert.deepEqual(news(server), [{ chat, kind: "waiting", question: key }]);
  assert.equal((await server.ask("POST", `/agent/chats/${helper.id}/requests/${run.request}/hold`, { id: run.holds.hold.id, action: "choose", choice: 0 })).status, 200);
  await answer.finish();
  await until(() => news(server).length === 3);
  assert.deepEqual(news(server).slice(1), [{ chat, kind: "over", question: key }, { chat, kind: "done" }]);
});

test("a helper that crashes with a question open withdraws that question", async t => {
  const { server, app } = await setup(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, `delegate ${JSON.stringify([{ title: "A", task: "choose" }])}`));
  const first = await until(() => news(server)[0]);
  const [helper] = app.store.children(chat);
  app.runs.end(app.runs.running.get(helper.id), { k: "failed", code: "provider_error" });
  await answer.finish();
  assert.deepEqual(news(server)[1], { chat, kind: "over", question: first.question });
});

test("each missed appointment keeps its own channels on reconnect", () => {
  const sent = [];
  const box = new News({ store: { known: () => null }, send: message => sent.push(message) });
  const tasks = [true, false].map((mail, n) => ({ run: String(n).repeat(32), mail, telegram: !mail }));
  for (const task of [...tasks, tasks[0]]) box.tell("", "missed", task);
  box.linked(true, true);
  box.linked(true, true);
  assert.deepEqual(sent.map(message => message.task), tasks);
});

test("two helper questions survive a reconnect independently, and only while open", async t => {
  const { server, app } = await setup(t);
  const chat = await newChat(server);
  const { news: box, running, tasks } = app.runs;
  const { send } = box;
  box.send = () => false;
  const answer = server.request("POST", "/agent", question(chat, `delegate ${JSON.stringify(["A", "B"].map(title => ({ title, task: "choose" })))}`));
  const children = await until(() => {
    const found = app.store.children(chat).map(({ id }) => running.get(id));
    return found.length === 2 && found.every(run => run?.holds.hold) && found;
  });
  const keys = children.map(run => run.parent.one.helper.question_key);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(new Set(tasks.describe(chat).questions), new Set(keys));
  for (const run of children.reverse()) box.asks(run);
  assert.equal(box.waiting.size, 2);
  box.send = send;
  box.linked(true);
  box.linked(true);
  await until(() => news(server).length >= 2);
  assert.deepEqual(news(server).sort((a,b) => a.question.localeCompare(b.question)),
    [...keys].sort().map(question => ({ chat, kind: "waiting", question })));
  for (const run of children) {
    const address = `/agent/chats/${run.chat}/requests/${run.request}/hold`;
    assert.equal((await server.ask("POST", address, { id: run.holds.hold.id, action: "choose", choice: 1 })).status, 200);
    if (run === children[0]) assert.deepEqual(tasks.describe(chat).questions, [keys[0]]);
  }
  await answer.finish();
  await until(() => news(server).some(n => n.kind === "done"));
  assert.deepEqual(news(server).slice(2), [{ chat, kind: "answered", question: keys[1] }, { chat, kind: "over", question: keys[0] }, { chat, kind: "done" }]);
});

test("temporary chats and quick answers are not told", async (t) => {
  const { server, app } = await setup(t);
  const temporary = await newChat(server, { temporary: true });
  assert.equal(app.store.get(temporary).temporary, true);
  await server.ask("POST", "/agent", question(temporary, "hi"));
  app.runs.news.short = 60_000;
  await server.ask("POST", "/agent", question(await newChat(server), "hi"));
  await sleep(50);
  assert.deepEqual(news(server), []);
});

test("a question on the side is not told, however it ends, and what is made of it is a chat like any other", async (t) => {
  const { server, app } = await setup(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  await until(() => news(server).length === 1);
  const side = (await server.ask("POST", `/agent/chats/${chat}/side`, {})).json.chat_id;
  await server.ask("POST", "/agent", question(side, "hi"));
  await server.ask("POST", "/agent", question(side, "crash"));
  app.runs.news.tell(side, "waiting");
  await sleep(50);
  assert.deepEqual(news(server), [{ chat, kind: "done" }]);
  assert.equal(app.runs.news.waiting.size, 0);
  const { chat_id: kept } = (await server.ask("POST", `/agent/chats/${side}/branch`, {})).json;
  assert.equal(news(server).length, 1, "a copy is no answer");
  await server.ask("POST", "/agent", question(kept, "hi"));
  await until(() => news(server).length === 2);
  assert.deepEqual(news(server)[1], { chat: kept, kind: "done" });
});

test("a server that does not ask for it hears nothing", async (t) => {
  const { server } = await setup(t, {});
  await server.ask("POST", "/agent", question(await newChat(server), "hi"));
  await sleep(50);
  assert.deepEqual(news(server), []);
});

test("what happens while the line is down is told when it is back, if it still holds", async (t) => {
  const { server, app } = await setup(t);
  const [ended, seen] = [await newChat(server), await newChat(server)];
  server.greet = false;
  const lines = server.lines;
  const questions = [ended, seen].map((chat) => server.request("POST", "/agent", question(chat, "slow")));
  await until(() => questions.every((one) => one.text().includes("event: ")));
  const { send } = app.runs.news;
  app.runs.news.send = () => false;
  server.cut();
  await until(() => app.runs.running.size === 0, 30_000);
  assert.equal(app.runs.news.waiting.size, 2);
  // The person read one of them at the computer in the meantime.
  delete app.store.get(seen).unseen;
  app.runs.news.send = send;
  await until(() => server.lines > lines);
  server.greet = true;
  server.welcome();
  await until(() => news(server).length);
  await sleep(30);
  assert.deepEqual(news(server), [{ chat: ended, kind: "done" }]);
});

test("the main question can end before a helper question, also while offline", () => {
  for (const offlineAnswers of [0, 1, 2]) {
    const sent = [], key = "b".repeat(32);
    const one = { helper: { waiting: true, question_key: key } };
    const run = { chat: "c", helpers: [one], holds: {} };
    const child = { parent: { run, one }, holds: {} };
    let up = true;
    const box = new News({ store: { known: () => ({}) }, running: new Map([["c", run]]), send: message => up && sent.push(message) });
    box.linked(true);
    box.asks(child);
    Object.assign(run.holds, { open: true, hold: { id: "private" } });
    box.asks(run);
    up = offlineAnswers === 0;
    run.holds = {};
    box.asks(run);
    if (offlineAnswers === 2) {
      run.holds = { open: true, hold: { id: "another" } };
      box.asks(run);
      run.holds = {};
      box.asks(run);
    }
    up = true;
    box.linked(true);
    one.helper = {};
    box.asks(child);
    assert.deepEqual(sent, [
      { t: "news", chat: "c", kind: "waiting", question: key },
      { t: "news", chat: "c", kind: "waiting" },
      { t: "news", chat: "c", kind: "answered", question: "main" },
      { t: "news", chat: "c", kind: "over", question: key },
    ]);
  }
});

test("a withdrawal survives a reconnect while the next helper waits", () => {
  const sent = [];
  const first = "a".repeat(32), second = "b".repeat(32);
  const running = new Map([["c", { helpers: [{ helper: { waiting: true, question_key: second } }] }]]);
  const box = new News({ store: { known: () => ({}) }, running, send: message => sent.push(message) });
  box.tell("c", "over", null, first);
  box.tell("c", "waiting", null, second);
  box.linked(true);
  assert.deepEqual(sent, [{ t: "news", chat: "c", kind: "answered", question: first },
    { t: "news", chat: "c", kind: "waiting", question: second }]);
});

test("old news is not told later, and a question that was answered is none", () => {
  const said = [];
  const chats = new Map([["a", { unseen: { state: "done" } }], ["b", {}]]);
  const running = new Map();
  let up = false;
  const box = new News({ store: { known: (id) => chats.get(id) }, running, send: (message) => up && said.push(message) > 0 });
  box.linked(true);
  box.tell("a", "done");
  box.tell("b", "waiting");
  box.waiting.get("a").at -= 11 * 60_000;
  up = true;
  box.linked(true);
  assert.deepEqual(said, []);
  assert.equal(box.waiting.size, 0);
});

test("what happens before the server has said what it wants waits, each kind for its own word", () => {
  const task = { run: "f".repeat(32), mail: true, telegram: false };
  for (const [able, planned, expected] of [
    [true, true, [["a", "done"], ["b", "done", task], ["", "missed", task]]],
    [false, true, [["b", "done", task], ["", "missed", task]]],
    [true, false, [["a", "done"], ["b", "done"]]],
    [false, false, []],
  ]) {
    const said = [];
    const chats = new Map(["a", "b", "c"].map((id) => [id, { unseen: { state: "done" } }]));
    const box = new News({ store: { known: (id) => chats.get(id) }, running: new Map(), send: (message) => said.push(message) > 0 });
    box.tell("a", "done");
    box.tell("b", "done", task);
    box.tell("", "missed", task);
    assert.deepEqual(said, []);
    box.linked(able, planned);
    assert.deepEqual(said.map(({ chat, kind, task: of }) => [chat, kind, ...(of ? [of] : [])]), expected);
    said.length = 0;
    box.tell("c", "over");
    assert.deepEqual(said, able ? [{ t: "news", chat: "c", kind: "over" }] : []);
  }
});
