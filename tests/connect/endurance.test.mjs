/** Disks that do not answer, providers that fall silent, lines that change, and what all of it may cost. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Awake } from "../../connect/awake.mjs";
import { LiveRuns } from "../../connect/live.mjs";
import { readJson, writeJson } from "../../connect/paths.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { startFailure } from "../../connect/providers/claude.mjs";
import { FakeServer, computer, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const REAL = fs.readFileSync;

/** Files whose path matches cannot be read for now. */
function stuck(t, pattern, code = "EBUSY") {
  const free = () => { fs.readFileSync = REAL; };
  t.after(free);
  fs.readFileSync = (file, ...rest) => {
    if (pattern.test(String(file))) throw Object.assign(new Error("stuck"), { code });
    return REAL(file, ...rest);
  };
  return free;
}

const last = (answer) => answer.frames.at(-1);
const conversation = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;

test("only a file that is not there counts as missing", (t) => {
  const file = path.join(tempDir(t), "a.json");
  assert.equal(readJson(file, "none"), "none");
  fs.writeFileSync(file, "{half");
  assert.throws(() => readJson(file, "none"), { code: "damaged" });
  assert.equal(readJson(file, "none", { damaged: "new" }), "new");
  const free = stuck(t, /a\.json/);
  assert.throws(() => readJson(file, "none", { damaged: "new" }), { code: "EBUSY" });
  free();
});

test("a question whose record cannot be read right now is not asked again", async (t) => {
  const { app, server, drivers, home } = await computer(t);
  const chat = await newChat(server);
  const asked = question(chat, "hi");
  assert.equal(last(await server.ask("POST", "/agent", asked)).type, "final");
  for (const code of ["EBUSY", "EIO"]) {
    const free = stuck(t, /turns/, code);
    assert.equal((await server.ask("POST", "/agent", asked)).status, 500);
    free();
  }
  const file = app.store.turnFile(chat, 1);
  const whole = fs.readFileSync(file);
  fs.writeFileSync(file, whole.subarray(0, 50));
  assert.equal((await server.ask("POST", "/agent", asked)).status, 500);
  const { turns, damaged } = await conversation(server, chat);
  assert.deepEqual([turns, damaged], [[], 1]);
  fs.writeFileSync(file, whole);
  assert.equal((await server.ask("POST", "/agent", asked)).status, 200);
  assert.equal(drivers.claude.log.length, 1);

  // The whole chat while the program starts: an error first, then it is there again.
  await app.stop();
  const free = stuck(t, /chat\.json/);
  const again = await computer(t, { server, home });
  assert.equal((await server.ask("GET", `/bookmarks/${chat}/conversation`)).status, 500);
  assert.equal((await server.ask("POST", "/agent", asked)).status, 500);
  free();
  assert.equal((await server.ask("GET", "/bookmarks")).json.bookmarks.length, 1);
  assert.equal((await server.ask("POST", "/agent", asked)).status, 200);
  assert.equal(again.drivers.claude.log.length, 0);
});

test("a repeated question reads one turn, however long the chat is", async (t) => {
  const { app, server } = await computer(t);
  const chat = await newChat(server);
  const first = question(chat, "hi");
  await server.ask("POST", "/agent", first);
  const turn = app.store.turn(chat, 1);
  const turns = [turn.id];
  for (let position = 2; position <= 300; position += 1) {
    turns.push(position.toString(16).padStart(32, "0"));
    app.store.saveTurn({ ...turn, id: turns.at(-1), position });
  }
  app.store.save({ ...app.store.get(chat), turn_count: 300, turns });
  let read = 0;
  t.after(() => { fs.readFileSync = REAL; });
  fs.readFileSync = (file, ...rest) => {
    if (/turns/.test(String(file))) read += 1;
    return REAL(file, ...rest);
  };
  assert.equal((await server.ask("POST", "/agent", first)).json.turn_id, turn.id);
  assert.equal(read, 1);
  await server.ask("POST", `/agent/chats/${chat}/requests/unknown/stop`, {});
  assert.equal(read, 1);
});

test("a provider that falls silent is stopped, one that shows any sign of life is not", async (t) => {
  const { app, server, drivers } = await computer(t);
  app.runs.silence = 150;
  const chat = await newChat(server);
  const open = drivers.claude.open.bind(drivers.claude);
  let session;
  drivers.claude.open = async (options) => { session = await open(options); return session; };
  const alive = server.request("POST", "/agent", question(chat, "slow hush"));
  await until(() => alive.text().includes("59"));
  // Codex and Claude Code say much that shows nowhere on the page.
  const beat = setInterval(() => { session.heard = Date.now(); }, 20);
  await sleep(500);
  assert.ok(!app.runs.idle);
  clearInterval(beat);
  assert.equal(last(await alive.finish()).data.code, "provider_error");
  assert.ok(app.runs.idle && !app.runs.warm);
});

test("a command that says nothing for long is no silence while it has time", async (t) => {
  const { app, server, drivers } = await computer(t);
  app.runs.silence = 150;
  const chat = await newChat(server);
  const open = drivers.claude.open.bind(drivers.claude);
  let session;
  drivers.claude.open = async (options) => { session = Object.assign(await open(options), { atWork: true }); return session; };
  const alive = server.request("POST", "/agent", question(chat, "slow hush"));
  await until(() => alive.text().includes("59"));
  await sleep(500);
  assert.ok(!app.runs.idle);
  session.atWork = false;
  assert.equal(last(await alive.finish()).data.code, "provider_error");
});

test("a stop frees the chat even when the provider program ignores it", { timeout: 25_000 }, async (t) => {
  const { app, server, drivers } = await computer(t);
  const chat = await newChat(server);
  let closed = 0;
  drivers.claude.open = async () => ({ alive: true, ask: () => new Promise(() => {}), stop() {}, close() { closed += 1; }, note: async () => false });
  const asked = question(chat, "hi");
  const answer = server.request("POST", "/agent", asked);
  await until(() => answer.text().includes("started"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await app.runs.stop(chat, asked.client_request_id);
  await new Promise((resolve) => { setImmediate(resolve); });
  t.mock.timers.tick(15_000);
  t.mock.timers.reset();
  assert.equal(last(await answer.finish()).data.code, "cancelled");
  assert.equal(closed, 1);
});

test("an answer never goes out over a line its question did not come on", async (t) => {
  const { app, server } = await computer(t);
  const chat = await newChat(server);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  app.api.routes.find((route) => route.pattern.startsWith("/files/") && route.method === "GET").handler = async () => { await held; return { status: 404, type: "application/json", body: "\"old\"" }; };
  const old = server.request("GET", `/files/${chat}`);
  await until(() => app.link.exchanges.has(old.id));
  const { lines } = server;
  server.cut();
  await until(() => server.lines > lines && app.link.up);
  // The new line counts from the start again, so its request gets the very same number.
  server.next = old.id - 1;
  const fresh = server.request("GET", `/bookmarks/${chat}/conversation`, undefined, { window: 0 });
  assert.equal(fresh.id, old.id);
  await until(() => fresh.status === 200);
  release();
  await sleep(30);
  assert.deepEqual([fresh.status, fresh.text()], [200, ""]);
  assert.ok(app.link.exchanges.has(fresh.id));
  server.tell({ t: "pull", id: fresh.id, bytes: 100_000 });
  assert.equal((await fresh.finish()).json.chat_id, chat);
});

test("a note the answer ended without reading comes back with the turn", async (t) => {
  const { app, server } = await computer(t);
  const chat = await newChat(server);
  const send = (asked, id, text) => server.ask("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/notes`, { text, note_id: id });
  const [one, two] = ["a".repeat(12), "b".repeat(12)];
  const read = question(chat, "slow");
  let answer = server.request("POST", "/agent", read);
  await until(() => answer.text().includes("Hello"));
  assert.deepEqual((await send(read, one, "also this")).json, { status: "added", id: one });
  assert.equal(last(await answer.finish()).data.turn.unread_notes, undefined);

  const deaf = question(chat, "slow deaf");
  answer = server.request("POST", "/agent", deaf);
  await until(() => answer.text().includes("Hello"));
  assert.equal((await send(deaf, one, "first")).status, 200);
  assert.equal((await send(deaf, two, "second")).status, 200);
  // On the disk before the page is told that it arrived: a crash must not take it along.
  assert.equal(readJson(app.store.turnFile(chat, 2)).unread_notes.length, 2);
  const wanted = [{ id: one, text: "first" }, { id: two, text: "second" }];
  assert.deepEqual(last(await answer.finish()).data.turn.unread_notes, wanted);
  assert.deepEqual((await conversation(server, chat)).turns[1].unread_notes, wanted);
  assert.equal((await send(deaf, two, "second")).json.code, "not_running");

  const stopped = question(chat, "slow deaf");
  answer = server.request("POST", "/agent", stopped);
  await until(() => answer.text().includes("Hello"));
  await send(stopped, one, "third");
  await server.ask("POST", `/agent/chats/${chat}/requests/${stopped.client_request_id}/stop`, {});
  assert.equal(last(await answer.finish()).data.saved_answer.turn.unread_notes[0].text, "third");
});

test("a note counts as read when the provider says so, and one confirmed after the end does not count", async (t) => {
  const { app, server, drivers } = await computer(t);
  const chat = await newChat(server);
  let finish;
  let confirm;
  drivers.claude.open = async () => ({
    alive: true, stop() {}, close() {},
    async ask(_words, _emit, { begin }) {
      // Only a dispatched question lets the provider accept a note directly.
      const refused = await begin();
      return refused || new Promise((resolve) => { finish = resolve; });
    },
    note: () => new Promise((resolve) => { confirm = resolve; }),
  });
  const asked = question(chat, "hi");
  const answer = server.request("POST", "/agent", asked);
  await until(() => finish);
  const note = server.request("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/notes`, { text: "x", note_id: "c".repeat(12) });
  await until(() => confirm);
  finish({ k: "done", text: "done" });
  assert.equal(last(await answer.finish()).data.turn.unread_notes, undefined);
  confirm(true);
  assert.equal((await note.finish()).status, 409);
  assert.ok(app.runs.idle);
});

function codex(t, more = {}) {
  const dir = tempDir(t);
  const command = path.join(dir, "codex");
  fs.copyFileSync("tests/connect/fake_codex.mjs", path.join(dir, "codex.mjs"));
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, "codex.mjs")}" "$@"\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(dir, "work"));
  const session = new ChatGPTSession({ command, workspace: path.join(dir, "work"), tmp: path.join(dir, "tmp"), codexHome: path.join(dir, "ch"), model: "gpt-test", commands: false, tokenCommand: ["x"], ...more });
  t.after(() => session.close());
  return session;
}

test("ChatGPT's note is read when Codex repeats it, not when it takes it", posix, async (t) => {
  const session = codex(t);
  for (const [text, read] of [["and this", 1], ["too late", 0]]) {
    const events = [];
    const answer = session.ask("hang", (event) => events.push(event));
    await until(() => events.some((event) => event.k === "text"));
    assert.equal(await session.note("n1", text), true);
    await answer;
    assert.equal(events.filter((event) => event.k === "note").length, read, text);
  }
});

test("only a session that is really gone is rebuilt, and its program goes", posix, async (t) => {
  for (const [session, code] of [["gone", "session_lost"], ["slow", "provider_error"]]) assert.equal((await codex(t, { session }).ask("hi", () => {})).code, code);
  assert.equal(startFailure("No conversation found with session ID: 5", "5"), "session_lost");
  const warnings = "Warning: using defaults\r\nNo conversation found with session ID: 5\r\nClosing.\n";
  assert.equal(startFailure(warnings, "5"), "session_lost");
  assert.equal(startFailure(warnings, "6"), "provider_error");
  assert.equal(startFailure("Warning: No conversation found with session ID: 5\n", "5"), "provider_error");
  assert.equal(startFailure("No conversation found with session ID: 5", "6"), "provider_error");
  assert.equal(startFailure("No conversation found with session ID: 5"), "provider_error");
  assert.equal(startFailure("The session file could not be read: resource not found"), "provider_error");

  const { app, server, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  app.runs.closeWarm();
  const opened = [];
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async (options) => { opened.push(await open(options)); return opened.at(-1); };
  assert.equal(last(await server.ask("POST", "/agent", question(chat, "lost"))).type, "final");
  assert.deepEqual(opened.map((one) => one.alive), [false, true]);
});

test("Windows gets a number it can read, and only for answers that take a while", async () => {
  const started = [];
  const child = () => ({ on() {}, kill() { this.killed = true; }, stdin: { on() {}, end() {} } });
  const awake = new Awake({ platform: "win32", start: (_program, args) => { started.push(args.at(-1)); return child(); }, later: 30 });
  awake.hold()();
  await sleep(60);
  assert.equal(started.length, 0);
  const release = awake.hold();
  await until(() => started.length === 1);
  release();
  assert.match(started[0], /SetThreadExecutionState\(2147483649\) -eq 0/);
  assert.ok(!/0x8/.test(started[0]));
});

test("the list stays small, whatever people ask", async (t) => {
  const { app, server } = await computer(t);
  const long = "ä".repeat(150_000);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, long));
  assert.equal(last(await server.ask("POST", "/agent", question(chat, `${long}!`))).data.bookmark_meta.query.length, 500);
  const [turn] = (await conversation(server, chat)).turns;
  assert.equal(turn.question.length, 150_000);
  const model = app.store.get(chat);
  for (let i = 0; i < 900; i += 1) {
    const id = i.toString(16).padStart(32, "0");
    app.store.chats.set(id, { ...model, id, updated_at: new Date(i * 1000).toISOString(), pinned_at: new Date(i * 1000).toISOString() });
  }
  const seen = new Set();
  let cursor = "";
  do {
    const { bytes, json } = await server.ask("GET", `/bookmarks?limit=100${cursor && `&cursor=${cursor}`}`);
    assert.ok(bytes.length < 1024 * 1024, bytes.length);
    if (!cursor) assert.ok(json.pinned.length > 100 && json.pinned.length < 901);
    json.bookmarks.forEach((row) => seen.add(row.id));
    cursor = json.next_cursor;
  } while (cursor);
  assert.equal(seen.size, 901);
});

test("the profile is there before the first question and never holds up a later one", async (t) => {
  let asked = 0;
  let answer = () => ({ language: "de" });
  const pages = { "/connect/profile": () => { asked += 1; return [200, answer()]; } };
  const server = await FakeServer.open(t, { pages });
  const { app } = await computer(t, { server, start: false });
  app.runs.known = { at: 0, value: {} };
  await app.start();
  await until(() => app.runs.known.at);
  assert.equal(asked, 1);
  await Promise.all([app.runs.readProfile(), app.runs.readProfile()]);
  assert.equal(asked, 1);
  app.runs.known.at = 1;
  answer = () => ({ language: "en" });
  const profile = app.runs.profile;
  let go;
  app.runs.profile = async () => { await new Promise((resolve) => { go = resolve; }); return profile(); };
  assert.deepEqual(await Promise.all([app.runs.readProfile(), app.runs.readProfile()]), [{ language: "de" }, { language: "de" }],
    "whoever asks has the old one at once, and the new one is fetched behind it");
  await until(() => go);
  go();
  await until(() => app.runs.known.value.language === "en");
  assert.equal(asked, 2);
});

test("a short message costs no way there and back, a long one asks for the rest", async (t) => {
  const { server } = await computer(t);
  const pulls = () => server.said.filter((message) => message.t === "pull");
  const chat = await newChat(server);
  await server.ask("PATCH", `/bookmarks/${chat}/title`, { title: "x" });
  assert.deepEqual(pulls(), []);
  const id = "ab".repeat(16);
  const put = (file, size) => server.ask("PUT", `/files/${chat}/${file}?name=a.txt`, Buffer.alloc(size, "x"));
  assert.equal((await put(id, 65_536)).json.file.size, 65_536);
  assert.deepEqual(pulls(), []);
  assert.equal((await put(id.replace("a", "c"), 200_000)).json.file.size, 200_000);
  assert.deepEqual(pulls().map((message) => message.bytes), [200_000 - 65_536]);
  assert.equal((await put(id.replace("a", "d"), 5 * 1024 * 1024 + 1)).status, 413);
  assert.equal(pulls().length, 1);
});

test("ended answers take little memory and go with their chat", () => {
  const live = new LiveRuns();
  for (let i = 0; i < 20; i += 1) {
    const run = live.open("chat", `r${i}`);
    for (let n = 0; n < 50; n += 1) run.record("delta", { type: "delta", text: "x".repeat(3000) });
    run.record("final", { response: "x".repeat(150_000), turn: { filler: "y".repeat(300_000) } });
    live.finish("chat", `r${i}`);
  }
  const held = [...live.runs.values()].reduce((sum, run) => sum + run.held, 0);
  assert.ok(held <= 2 * 1024 * 1024 && live.runs.size >= 2, `${live.runs.size} take ${held}`);
  assert.equal(live.read("chat", "r0", 0).known, false);
  const read = live.read("chat", "r19", 10);
  assert.deepEqual([read.done, read.reset.text.length, read.events.map((event) => event.type)], [true, 150_000, ["final"]]);
  live.forget("chat");
  assert.deepEqual([live.runs.size, live.ended.size], [0, 0]);
});

test("settings that cannot be read are not taken for the standard ones", async (t) => {
  const { app, paths } = await computer(t);
  writeJson(paths.settings, { commands: { claude: false } });
  app.providers.sandbox = true;
  assert.equal(app.providers.commands("claude"), "");
  const free = stuck(t, /settings\.json/);
  assert.throws(() => app.providers.commands("claude"), { code: "EBUSY" });
  free();
});
