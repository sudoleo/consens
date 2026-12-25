/** A chat whose own file is damaged: it stays in the list, can be read and deleted, and stops nothing else. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { ChatStore } from "../../connect/store.mjs";
import { computer, newChat, question } from "./helpers.mjs";

const list = async (server) => (await server.ask("GET", "/bookmarks")).json;
const again = (store) => new ChatStore(path.dirname(store.dir));

test("a chat whose file is damaged stays in the list, is read and goes no further", async (t) => {
  const { server, app } = await computer(t);
  const whole = await newChat(server);
  await server.ask("POST", "/agent", question(whole, "the other one"));
  const chat = await newChat(server, { title: "" });
  await server.ask("POST", "/agent", question(chat, "what is left of me"));
  const file = app.store.path(chat, "chat.json");
  const kept = fs.readFileSync(file, "utf8");
  // Cut off in the middle, so its name still stands there; and nothing but zeros, as after a power failure.
  for (const damage of [kept.slice(0, 120), "\0".repeat(200), '{"id":"somebody else"}']) {
    app.store.chats.delete(chat);
    app.store.unread.add(chat);
    fs.writeFileSync(file, damage);
    const { bookmarks } = await list(server);
    const entry = bookmarks.find(({ id }) => id === chat);
    assert.deepEqual([bookmarks.length, entry.damaged, entry.title], [2, true, "what is left of me"], damage);
    assert.equal(bookmarks.find(({ id }) => id === whole).damaged, undefined);
    const { turns, running } = (await server.ask("GET", `/bookmarks/${chat}/conversation?order=newest`)).json;
    assert.deepEqual([turns.length, turns[0].consensus, running], [1, "Hello from the fake plan.", null]);
    for (const [method, address, body] of [["POST", "/agent", question(chat, "and now?")], ["PATCH", `/bookmarks/${chat}/title`, { title: "x" }]]) {
      const refused = await server.ask(method, address, body);
      assert.deepEqual([refused.status, refused.json.code], [409, "chat_damaged"], address);
    }
  }
  // The search finds the other one, and a conversation of consens does not go on in this one.
  assert.deepEqual((await server.ask("POST", "/bookmarks/search", { query: "one" })).json.bookmarks.map(({ id }) => id), [whole]);
  const more = { request: "carry-1", from: { chat: "9".repeat(32), entry: "b_agent_1" }, chat, after: "a".repeat(32), turns: [{ id: "b".repeat(32), question: "and?", answer: "This.", status: "completed" }] };
  const refused = await server.ask("POST", "/chats/carried", more);
  assert.deepEqual([refused.status, refused.json.code], [409, "chat_damaged"]);
  // Put back, it is a chat like any other.
  fs.writeFileSync(file, kept);
  assert.equal((await server.ask("PATCH", `/bookmarks/${chat}/title`, { title: "Back" })).status, 200);
  assert.deepEqual((await list(server)).bookmarks.map(({ damaged }) => damaged), [undefined, undefined]);
});

test("a damaged chat is deleted, and its files stay", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "file please"));
  const { folder } = app.store.get(chat);
  fs.writeFileSync(path.join(folder, "mine.txt"), "mine");
  const file = app.store.path(chat, "chat.json");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").slice(0, -2));
  app.store.chats.delete(chat);
  app.store.unread.add(chat);
  assert.equal((await list(server)).bookmarks[0].damaged, true);
  const gone = await server.ask("DELETE", `/chats/${chat}`);
  assert.deepEqual([gone.status, gone.json.folder_kept], [200, true]);
  assert.deepEqual([(await list(server)).bookmarks, fs.existsSync(app.store.path(chat)), fs.readFileSync(path.join(folder, "mine.txt"), "utf8")], [[], false, "mine"]);
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.code, "chat_not_found");
});

test("a question on the side of a damaged chat says why nothing goes on", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "the matter"));
  const beside = (await server.ask("POST", `/agent/chats/${chat}/side`, {})).json.chat_id;
  fs.writeFileSync(app.store.path(chat, "chat.json"), "{");
  app.store.chats.delete(chat);
  app.store.unread.add(chat);
  app.store.load();
  const refused = await server.ask("POST", "/agent", question(beside, "what was that?"));
  assert.deepEqual([refused.status, refused.json?.code], [409, "chat_damaged"]);
});

test("an answer that was running in a damaged chat is shown as broken off", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hello"));
  app.store.saveTurn({ ...app.store.turn(chat, 1), status: "pending" });
  fs.writeFileSync(app.store.path(chat, "chat.json"), "");
  app.store.chats.delete(chat);
  app.store.unread.add(chat);
  await list(server);
  const { turns, running } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
  assert.deepEqual([turns[0].status, turns[0].agent_failure.code, running], ["failed", "interrupted", null]);
});

test("one the disk does not hand out now is named and not counted as gone; a temporary one stays out of the list", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hello"));
  const brief = await newChat(server, { temporary: true });
  await server.ask("POST", "/agent", question(brief, "psst"));
  const file = app.store.path(brief, "chat.json");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").slice(0, -2));
  const store = again(app.store);
  assert.deepEqual([store.list({ limit: 10 }).page.map(({ id }) => id), store.damaged.has(brief)], [[chat], true]);
  assert.deepEqual(store.expired(Date.now() + 48 * 3600 * 1000).map(({ id }) => id), [brief]);

  const real = fs.readFileSync;
  t.after(() => { fs.readFileSync = real; });
  fs.readFileSync = (name, ...rest) => {
    if (String(name) === app.store.path(chat, "chat.json")) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return real(name, ...rest);
  };
  const { page, unread } = again(app.store).list({ limit: 10 });
  assert.deepEqual([page, unread], [[], [chat]]);
});
