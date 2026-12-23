/** Search and archive for the chats on this computer (connect/search.mjs). */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { Search, plain } from "../../connect/search.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { computer, newChat, question, tempDir, until } from "./helpers.mjs";

const find = async (server, query, more = {}) => (await server.ask("POST", "/bookmarks/search", { query, ...more })).json;

/** Chats as they lie on the disk, without a program: `turns` are [question, answer]. */
function filled(t, chats) {
  const store = new ChatStore(tempDir(t));
  const ids = chats.map((turns, index) => {
    const chat = store.create({});
    turns.forEach(([asked, answer], at) => store.saveTurn({ id: `${index}-${at}`, chat_id: chat.id, position: at + 1, status: "completed", question: asked, assistant_response: answer }));
    store.save({ ...chat, turn_count: turns.length, updated_at: new Date(1_800_000_000_000 - index * 60_000).toISOString() });
    return chat.id;
  });
  return { store, ids };
}

test("words are found in questions and answers, with the place they stand at", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "Wie komme ich zur Hauptstraße am Bahnhof?"));
  const { results, bookmarks, next_cursor: next } = await find(server, "hauptstrasse");
  assert.equal(next, null);
  assert.deepEqual(bookmarks.map(({ id, query, provider }) => [id, query, provider]), [[chat, "Wie komme ich zur Hauptstraße am Bahnhof?", "claude"]], "its entry comes along");
  assert.deepEqual(results.map(({ bookmark_id: id, place, match, before }) => [id, place, match, before]), [[chat, "question", "Hauptstraße", "Wie komme ich zur "]]);
  const { turns } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
  assert.equal(results[0].turn_id, turns[0].id);
  assert.equal((await find(server, "fake plan")).results[0].place, "answer");
  assert.equal((await find(server, "bahnhof plan")).results.length, 1, "every word, wherever in the message it stands");
  assert.deepEqual((await find(server, "bahnhof flughafen")).results, []);
  assert.deepEqual((await find(server, "am")).results, [], "too short");
  assert.equal((await server.ask("POST", "/bookmarks/search", {})).status, 422);
  assert.equal((await server.ask("POST", "/bookmarks/search", { query: "bahnhof", cursor: "%" })).status, 400);
});

test("a new message is found, a deleted, temporary or helping chat is not", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "first words"));
  assert.equal((await find(server, "second")).results.length, 0);
  const running = server.request("POST", "/agent", question(chat, "second words slow"));
  await until(() => running.text().includes("delta"));
  assert.equal((await find(server, "second")).results.length, 0, "found once the answer stands");
  await running.finish();
  assert.equal((await find(server, "second")).results.length, 1);
  const hidden = await newChat(server, { temporary: true });
  await server.ask("POST", "/agent", question(hidden, "second secret"));
  await server.ask("POST", "/agent", question(chat, `delegate ${JSON.stringify([{ title: "A", task: "second helper words" }])}`));
  const helper = app.store.children(chat)[0].id;
  assert.ok((await find(server, "second")).results.every(({ chat_id: id }) => id !== hidden && id !== helper));
  await server.ask("DELETE", `/chats/${chat}`);
  assert.deepEqual((await find(server, "second")).results, []);
});

test("the last used chats come first, the words as typed before the words apart", async (t) => {
  const { store, ids } = filled(t, [
    [["alpha", "beta gamma"], ["x", "the red house"], ["y", "a house that is red"]],
    [["nothing", "red wine and a house"]],
  ]);
  const { results } = await new Search({ store }).find("red house");
  assert.deepEqual(results.map(({ chat_id: id, turn_id: turn, match }) => [id, turn, match]), [[ids[0], "0-1", "red house"], [ids[1], "1-0", "house"]]);
});

test("a search that takes long answers with what it has and says where to go on", async (t) => {
  const { store, ids } = filled(t, Array.from({ length: 6 }, (_, index) => [["needle", `number ${index}`]]));
  const search = new Search({ store, spent: -1 });
  const found = [];
  let cursor = "";
  for (let asked = 1; ; asked += 1) {
    const { results, next_cursor: next } = await search.find("needle", cursor);
    found.push(...results.map(({ chat_id: id }) => id));
    if (!next) { assert.equal(asked, 6); break; }
    cursor = next;
  }
  assert.deepEqual(found, ids);
});

test("each chat is read from the disk once, and memory has a limit", async (t) => {
  const { store } = filled(t, [[["needle one", "a".repeat(400)]], [["needle two", "b".repeat(400)]]]);
  let reads = 0;
  const { turn } = store;
  store.turn = (...at) => { reads += 1; return turn.apply(store, at); };
  const search = new Search({ store });
  await Promise.all([search.find("needle"), search.find("needle")]);
  assert.equal((await search.find("needle")).results.length, 2);
  assert.equal(reads, 2);
  const small = new Search({ store, kept: 500 });
  await small.find("needle");
  assert.ok(small.texts.size === 1 && small.size <= 500);
  assert.equal((await small.find("needle")).results.length, 2);
});

test("a chat that changes while it is read is read again", async (t) => {
  const { store, ids } = filled(t, [[["old", "text"]]]);
  const search = new Search({ store });
  const reading = search.find("needle");
  store.saveTurn({ ...store.turn(ids[0], 1), assistant_response: "needle" });
  await reading;
  assert.equal((await search.find("needle")).results.length, 1);
});

test("a disk that fails once is asked again by the next search", async (t) => {
  const { store } = filled(t, [[["needle", "text"]]]);
  const { turn } = store;
  store.turn = () => { store.turn = turn; throw Object.assign(new Error("slow"), { code: "EIO" }); };
  const search = new Search({ store });
  await search.find("needle").catch(() => {});
  assert.equal((await search.find("needle")).results.length, 1);
});

test("two thousand chats are searched in a moment", async () => {
  // Without a disk: writing them would take the test far longer than what it measures.
  const chats = Array.from({ length: 2000 }, (_, index) => ({ id: String(index), turn_count: 1, updated_at: String(9999 - index) }));
  const answer = "words and more words ".repeat(100);
  const store = { searched: () => chats, gone: () => false, shown: (read) => read(), turn: (id) => ({ id, status: "completed", question: `question ${id}`, assistant_response: `${answer}needle${id}` }) };
  const search = new Search({ store, spent: 60_000 });
  await search.find("needle1999");
  const begun = Date.now();
  assert.equal((await search.find("needle1999")).results.length, 1);
  assert.ok(Date.now() - begun < 1500, `${Date.now() - begun} ms`);
});

test("an answer is searched as it reads, whatever stands in it", () => {
  assert.equal(plain("## Title\n\n- **bold** and *soft* [link](https://a.example/x \"t\")\n\n| a | b |\n|---|:--:|\n| c | d |\n\n```js\nconst snake_case = 2 * 3;\n```"),
    "Title bold and soft link a b c d const snake_case = 2 * 3;");
  const begun = Date.now();
  for (const odd of ["-", "[", "*", " ", "|", "`", "\n", "- ", "[a]("]) plain(odd.repeat(40_000 / odd.length));
  assert.ok(Date.now() - begun < 1500, `${Date.now() - begun} ms`);
});

test("an answer whose chat was not written any more in a crash brings it back from the archive", async (t) => {
  const { server, app, home } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "needle"));
  const ended = app.store.get(chat);
  app.store.save({ ...ended, archived_at: "2026-12-01T00:00:00.000Z", running: 1, unseen: null, gist: "", answered: false, updated_at: "2026-12-01T00:00:00.000Z" });
  // A second program on the same folder, as after a crash.
  const later = await computer(t, { home, start: false });
  later.app.runs.recover();
  const found = later.app.store.get(chat);
  assert.deepEqual([found.archived_at, found.running, found.gist, found.answered, found.updated_at], [null, 0, ended.gist, true, app.store.turn(chat, 1).updated_at]);
  assert.equal(found.unseen.state, "done");
});

test("an archived chat is out of the list until something new is said in it", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "needle"));
  const archive = (archived) => server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived });
  const listed = async () => (await server.ask("GET", "/bookmarks")).json.bookmarks.map(({ id }) => id);
  const put = async () => (await server.ask("GET", "/bookmarks/archived")).json.bookmarks.map(({ id }) => id);
  await server.ask("PATCH", `/bookmarks/${chat}/pin`, { pinned: true });
  const { bookmark } = (await archive(true)).json;
  assert.deepEqual([bookmark.archived, typeof bookmark.archived_at], [true, "string"]);
  assert.deepEqual([await listed(), await put()], [[], [chat]]);
  assert.deepEqual((await server.ask("GET", "/bookmarks")).json.pinned, []);
  assert.equal((await find(server, "needle")).results.length, 1, "still found");
  assert.equal((await archive(false)).json.bookmark.pinned, true);
  assert.deepEqual([await listed(), await put()], [[chat], []]);
  await archive(true);
  const asked = server.request("POST", "/agent", question(chat, "more slow"));
  await until(async () => (await listed()).length);
  // Put away while it is answered: the answer brings it back.
  await archive(true);
  assert.deepEqual(await listed(), []);
  await asked.finish();
  assert.deepEqual([await listed(), await put()], [[chat], []]);
  assert.equal((await archive("yes")).status, 422);
  assert.ok(fs.existsSync(app.store.path(chat, "chat.json")));
});
