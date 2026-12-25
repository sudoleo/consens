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
  assert.deepEqual(news(server), [{ chat, kind: "waiting" }]);
  const run = app.runs.running.get(helper.id);
  assert.equal((await server.ask("POST", `/agent/chats/${helper.id}/requests/${run.request}/hold`, { id: run.holds.hold.id, action: "choose", choice: 0 })).status, 200);
  await answer.finish();
  await until(() => news(server).length === 3);
  assert.deepEqual(news(server).slice(1), [{ chat, kind: "over" }, { chat, kind: "done" }]);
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
