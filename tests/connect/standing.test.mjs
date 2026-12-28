/** What the program tells for the one display on the person's iPhone: every chat at work, waiting or ended unread, each time all of them, and only a server that asked for it. */
import assert from "node:assert/strict";
import test from "node:test";

import { computer, FakeServer, newChat, question, sleep, until } from "./helpers.mjs";

const live = (server) => server.said.filter(({ t }) => t === "live").map(({ runs }) => runs);
const last = (server) => live(server).at(-1);
const words = (runs) => runs?.map(({ age: _, ...rest }) => rest);
const says = (server, expected) => until(() => JSON.stringify(words(last(server))) === JSON.stringify(expected));
const holdOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.running?.hold;

async function setup(t, greeting = { live: true }) {
  const server = await FakeServer.open(t, { greeting });
  const made = await computer(t, { server });
  made.app.runs.standing.settle = 5;
  return made;
}

test("a chat is told of from its beginning until its answer was read, by its id, its name and one word", async (t) => {
  const { server } = await setup(t);
  await until(() => live(server).length === 1);
  assert.deepEqual(last(server), []);
  const [first, second] = [await newChat(server), await newChat(server)];
  await server.ask("PATCH", `/bookmarks/${first}/title`, { title: "First" });
  await server.ask("PATCH", `/bookmarks/${second}/title`, { title: "Second" });
  const [one, two] = [{ chat: first, name: "First" }, { chat: second, name: "Second" }];
  const body = question(first, "choose");
  const answer = server.request("POST", "/agent", body);
  const hold = await until(() => holdOf(server, first));
  await says(server, [{ ...one, state: "waiting" }]);
  assert.ok(Number.isInteger(last(server)[0].age));
  const other = question(second, "hush zebra-4711");
  const stopped = server.request("POST", "/agent", other);
  await says(server, [{ ...one, state: "waiting" }, { ...two, state: "working" }]);
  await server.ask("PATCH", `/bookmarks/${second}/title`, { title: "Renamed" });
  two.name = "Renamed";
  await says(server, [{ ...one, state: "waiting" }, { ...two, state: "working" }]);
  await server.ask("POST", `/agent/chats/${first}/requests/${body.client_request_id}/hold`, { id: hold.id, action: "choose", choice: 0 });
  await answer.finish();
  await says(server, [{ ...two, state: "working" }, { ...one, state: "done" }]);
  // A Stop is no news to whoever pressed it.
  await server.ask("POST", `/agent/chats/${second}/requests/${other.client_request_id}/stop`, {});
  await stopped.finish();
  await says(server, [{ ...one, state: "done" }]);
  await server.ask("POST", "/agent", question(second, "crash"));
  await says(server, [{ ...one, state: "done" }, { ...two, state: "failed" }]);
  const { turns } = (await server.ask("GET", `/bookmarks/${first}/conversation`)).json;
  await server.ask("POST", `/chats/${first}/seen`, { turn: turns.at(-1).id });
  await says(server, [{ ...two, state: "failed" }]);
  assert.doesNotMatch(JSON.stringify(live(server)), /zebra/);
});

test("the name is the one in the list of chats, its beginning and nothing that cannot be seen", async (t) => {
  const { server, app } = await setup(t);
  const chat = await newChat(server);
  server.request("POST", "/agent", question(chat, "choose"));
  await until(() => app.runs.running.get(chat)?.holds.hold);
  assert.equal(app.runs.standing.of(chat).name, "choose");
  app.store.save({ ...app.store.get(chat), title: `Zebra\u202e\n${"\u{1f600}".repeat(60)}` });
  const { name } = app.runs.standing.of(chat);
  assert.equal(name, `Zebra ${"\u{1f600}".repeat(54)}`);
  app.store.save({ ...app.store.get(chat), title: "", query: "" });
  assert.equal("name" in app.runs.standing.of(chat), false);
});

test("temporary chats and helpers have no entry, and one that began by itself says so", async (t) => {
  const { server, app } = await setup(t);
  const chat = await newChat(server);
  server.request("POST", "/agent", question(chat, `delegate ${JSON.stringify([{ title: "A", task: "choose" }])}`));
  await until(() => last(server)?.[0]?.state === "waiting");
  const run = app.runs.running.get(chat);
  run.planned = {};
  const [{ name: _, ...rest }, ...others] = words(app.runs.standing.all());
  assert.deepEqual([rest, others], [{ chat, state: "waiting", quiet: true }, []]);
  run.planned = null;
  app.store.known(chat).temporary = true;
  assert.deepEqual(app.runs.standing.all(), []);
  app.store.known(chat).temporary = false;
});

test("nothing goes to a server that did not ask, and all of it again over a new line", async (t) => {
  const { server, app } = await setup(t, {});
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  await until(() => app.store.known(chat).unseen);
  await sleep(50);
  assert.deepEqual(live(server), []);
  server.greeting = { live: true };
  server.socket.close();
  await until(() => server.lines === 2);
  await says(server, [{ chat, name: "hi", state: "done" }]);
  await sleep(50);
  assert.equal(live(server).length, 1);
});
