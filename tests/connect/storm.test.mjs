/** The short part of storm.mjs: a hard end after every single change on the disk, and a few seeds of its weather. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { ChatStore } from "../../connect/store.mjs";
import { afterEachChange } from "./each_change.mjs";
import { computer, frames, fullDisk, newChat, question, sleep, tempDir, until } from "./helpers.mjs";
import { Storm, weather } from "./storm.mjs";

test("a cut inside an event keeps complete frames and never reports half a final answer", () => {
  const first = 'id: 1\nevent: accepted\ndata: {"ok":true}\n\n';
  const last = 'id: 2\nevent: final\ndata: ' + JSON.stringify({ text: "a".repeat(70_000) }) + "\n\n";
  const stream = first + last;
  assert.deepEqual(frames(stream.slice(0, 64 * 1024)), frames(first));
  assert.deepEqual(frames(stream.slice(0, -1)), frames(first));
  assert.deepEqual(frames(stream).map(event => event.type), ["accepted", "final"]);
  assert.deepEqual(frames(stream.slice(0, -2), { complete: true }), frames(stream));
  assert.throws(() => frames(stream.slice(0, 64 * 1024), { complete: true }), SyntaxError);
  assert.throws(() => frames(first + "id: 2\nevent: final\ndata: {bad}\n\n"), SyntaxError);
});

const posix = { skip: process.platform === "win32" };
const KEY = "a".repeat(24);
/** Every change copies the whole home here, which takes its time on a busy computer. */
const PATIENCE = 60_000;
/** The program takes a long standstill for sleep and calls again. Here nobody follows an answer onto the new line. */
const AWAKE = { tick: 3_600_000 };

const everything = (dir) => fs.readdirSync(dir, { recursive: true }).map(String);

test("wherever the program dies, nothing confirmed is lost, nothing runs on and nothing is left lying about", { ...posix, timeout: 300_000 }, async (t) => {
  const home = tempDir();
  const { app, server } = await computer(t, { home, pace: 1, times: AWAKE });
  const chats = new Map();
  const turns = new Map();
  const { copies, back } = afterEachChange(t, home, () => structuredClone({ chats, turns }));
  const make = async (body) => { const id = await newChat(server, body); chats.set(id, { there: true }); return id; };
  const ask = async (chat, words, more) => {
    const body = question(chat, words, more);
    const answer = server.request("POST", "/agent", body);
    await until(() => answer.text().includes("event: accepted"), PATIENCE).catch(() => assert.fail(`${words}: ${answer.text().slice(0, 500) || "no word"}`));
    turns.set(body.client_request_id, { chat, words });
    return { body, answer };
  };
  const end = async ({ answer }) => (await answer.finish(PATIENCE)).frames.at(-1).data;

  const one = await make({ title: "one" });
  await server.ask("PUT", `/files/${one}/${"ab".repeat(16)}?name=a.txt`, Buffer.from("hello"));
  await end(await ask(one, "think file", { file_ids: ["ab".repeat(16)] }));
  const slow = await ask(one, "slow", { model_id: "plan:chatgpt:gpt-test" });
  await until(() => slow.answer.text().includes("Hello"), PATIENCE);
  await server.ask("POST", `/agent/chats/${one}/requests/${slow.body.client_request_id}/notes`, { text: "a note", note_id: "c".repeat(12) });
  await end(slow);
  const stopped = await ask(one, "slow hush");
  await until(() => stopped.answer.text().includes("Hello"), PATIENCE);
  await server.ask("POST", `/agent/chats/${one}/requests/${stopped.body.client_request_id}/stop`, {});
  await end(stopped);
  const two = await make({ title: "two" });
  await end(await ask(two, `delegate ${JSON.stringify([{ title: "a", task: "think" }, { title: "b", task: "hi" }])}`));
  await server.ask("PATCH", `/bookmarks/${two}/title`, { title: "three" });
  chats.set(two, { there: true, title: "three" });
  chats.set(one, { there: "maybe" });
  await server.ask("DELETE", `/chats/${one}`);
  chats.set(one, { there: false });
  await server.ask("PATCH", `/bookmarks/${two}/pin`, { pinned: true });
  back();
  await app.stop();
  assert.ok(copies.length > 80, `only ${copies.length}`);
  t.diagnostic(`${copies.length} moments`);

  const wrong = [];
  const look = async ({ dir, after, known }) => {
    const at = `after ${after}`;
    const say = (words) => wrong.push(`${words} (${at})`);
    const { app: next, server: line } = await computer(t, { home: dir, pace: 1, times: AWAKE });
    try {
      for (const [id, { there, title }] of known.chats) {
        const { status, json } = await line.ask("GET", `/bookmarks/${id}/conversation`);
        if (there === false && status !== 404) say("a deleted chat came back");
        if (there === true && status !== 200) say(`a chat is gone: ${status}`);
        if (status !== 200) continue;
        if (json.running) say("a turn runs on");
        for (const [request, { chat }] of known.turns) {
          const found = json.turns.filter((turn) => turn.client_request_id === request);
          if (chat === id && found.length !== 1) say(`a message is there ${found.length} times`);
        }
        if (title && next.store.get(id).title !== title) say("a name is lost");
      }
      if (!next.runs.idle) say("something runs");
      for (const chat of next.store.chats.values()) if (chat.running) say("a chat counts as running");
    } finally {
      await next.stop();
      line.close();
    }
    for (const name of everything(dir)) if (/\.\d+\.[0-9a-f]{8}$/.test(name)) say(`left: ${name.replace(/[0-9a-f]{32}/g, "*")}`);
    const kept = path.join(dir, "accounts", KEY, "chats");
    for (const id of fs.existsSync(kept) ? fs.readdirSync(kept) : []) {
      if (!next.store.chats.has(id)) say(`a folder of no chat: ${everything(path.join(kept, id)).join(", ")}`);
    }
  };
  await Promise.all(Array.from({ length: 16 }, async () => { for (let copy = copies.pop(); copy; copy = copies.pop()) await look(copy); }));
  const kinds = new Map();
  for (const line of wrong) { const kind = line.replace(/\d+\.[0-9a-f]{8}/g, "#").replace(/[0-9a-f]{8,}/g, "*"); kinds.set(kind, (kinds.get(kind) || 0) + 1); }
  assert.deepEqual([...kinds].map(([kind, times]) => `${times} × ${kind}`), []);
});

const saved = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const storeWith = (...titles) => {
  const store = new ChatStore(path.join(tempDir(), "account"));
  const chats = titles.map((title) => store.create({ title }));
  return { store, chats };
};
const turnOf = (chat, status) => ({ turn_id: `t-${chat.id}`, chat_id: chat.id, position: 1, question: "q", created_at: new Date().toISOString(), status });

test("one chat the disk refuses holds up no other", () => {
  const { store, chats: [stuck, other] } = storeWith("stuck", "other");
  for (const chat of [stuck, other]) store.saveTurn(turnOf(chat, "pending"));
  const file = store.turnFile(stuck.id, 1);
  fs.rmSync(file);
  fs.mkdirSync(path.join(file, "in the way"), { recursive: true });
  assert.ok(store.keep(stuck, turnOf(stuck, "completed")), "said of the chat it is about");
  assert.equal(store.keep(other, turnOf(other, "completed")), null);
  assert.equal(saved(store.turnFile(other.id, 1)).status, "completed");
  fs.rmSync(file, { recursive: true });
  assert.equal(store.flush(), null);
  assert.equal(saved(file).status, "completed");
});

test("a chat is never written ahead of its turn that has ended", (t) => {
  const { store, chats: [chat] } = storeWith("one");
  store.saveTurn(turnOf(chat, "pending"));
  const free = fullDisk(t);
  assert.equal(store.keep({ ...chat, running: null }, turnOf(chat, "completed"))?.code, "ENOSPC");
  free();
  store.save({ ...store.get(chat.id), running: { turn_id: "next", client_request_id: "next" } });
  assert.equal(saved(store.turnFile(chat.id, 1)).status, "completed", "a program that dies now finds no open turn of before");
});

test("a chat whose deletion was cut off is gone after the next start", (t) => {
  const { store, chats: [chat, other] } = storeWith("one", "two");
  store.saveTurn(turnOf(chat, "completed"));
  const { rmSync } = fs;
  t.after(() => { fs.rmSync = rmSync; });
  fs.rmSync = (dir) => {
    const first = path.join(dir, "chat.json");
    if (fs.existsSync(first)) rmSync(first);
    throw new Error("dead");
  };
  assert.throws(() => store.delete(chat.id), /dead/);
  fs.rmSync = rmSync;
  const next = new ChatStore(path.dirname(store.dir));
  assert.deepEqual([...next.chats.keys()], [other.id]);
  assert.deepEqual(fs.readdirSync(next.dir), [other.id]);
});

test("cutting a late frame from the old line leaves the new one ready", async (t) => {
  const storm = new Storm(276240);
  await storm.begin();
  t.after(() => storm.end());
  const { server } = storm;
  await until(() => server.up, 10_000);
  const old = server.socket;
  old.terminate();
  await until(() => server.socket !== old && server.up, 10_000);
  server.cutAfter(1);
  server.receive(old, { t: "end", id: "previous" });
  assert.equal(server.up, true);
  assert.ok(await storm.newChat());
});

test("what a provider program still does after a hard end is over before the next start answers anything", { ...posix, timeout: 60_000 }, async (t) => {
  const storm = new Storm(1);
  await storm.begin();
  t.after(() => storm.end());
  const chat = await until(() => storm.newChat());
  void storm.send(storm.message(chat, "a busy hush"));
  await until(() => storm.orphans().length === 1);
  const { child: before, server: { lines } } = storm;
  before.kill("SIGKILL");
  await before.gone;
  assert.equal(storm.orphans().length, 1, "it outlives the program");
  // The line of the one that was ended can still count as open here.
  await until(() => storm.server.lines > lines && storm.server.up, 20_000);
  assert.deepEqual(storm.orphans(), []);
});

test("whichever file is cut in half, the program starts and answers in every other chat", async (t) => {
  const { app, server, home } = await computer(t);
  const [half, whole, busy] = [await newChat(server, { title: "one" }), await newChat(server, { title: "two" }), await newChat(server, { title: "three" })];
  for (const chat of [half, whole]) await server.ask("POST", "/agent", question(chat, "think"));
  const running = server.request("POST", "/agent", question(busy, "hush"));
  await until(() => running.text().includes("event: delta"));
  app.runs.keep(app.runs.running.get(busy));
  const at = tempDir();
  fs.cpSync(home, path.join(at, "0"), { recursive: true, filter: (file) => path.basename(file) !== "tmp" });
  await app.stop();
  const files = everything(path.join(at, "0")).filter((name) => name.endsWith(".json") && name !== "device.json" && !name.includes(whole));
  assert.ok(files.length > 5, files.join(" "));
  for (const [index, name] of files.entries()) {
    const dir = path.join(at, String(index + 1));
    fs.cpSync(path.join(at, "0"), dir, { recursive: true });
    fs.truncateSync(path.join(dir, name), fs.statSync(path.join(dir, name)).size >> 1);
    const { app: next, server: line } = await computer(t, { home: dir });
    const { status, json } = await line.ask("GET", `/bookmarks/${whole}/conversation`);
    assert.deepEqual([status, json?.turns.length], [200, 1], name);
    assert.equal((await line.ask("POST", "/agent", question(whole, "hi"))).frames.at(-1).type, "final", name);
    const list = await line.ask("GET", "/bookmarks");
    assert.equal(list.status, 200, name);
    if (!name.includes(busy)) assert.equal((await line.ask("GET", `/bookmarks/${busy}/conversation`)).json.turns[0].status, "failed", name);
    // Its one answer cannot be read any more. That locks the chat no longer than a chat that cannot be read is locked itself.
    else if (!name.endsWith("chat.json")) assert.equal((await line.ask("POST", "/agent", question(busy, "think"))).frames.at(-1)?.type, "final", name);
    await next.stop();
    line.close();
  }
});

test("an hour asleep is no hour without a line", { timeout: 30_000 }, async (t) => {
  const { app, server } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "hush"));
  await until(() => answer.text().includes("event: delta"));
  server.greet = false;
  server.cut();
  await until(() => app.downSince);
  let ahead = 0;
  const { now } = Date;
  t.mock.method(Date, "now", () => now() + ahead);
  const after = (ms) => { ahead += ms; app.checkLink(); };
  after(10 * 3600_000);
  after(-20 * 3600_000);
  await sleep(100);
  assert.equal(app.runs.idle, false, "it slept as well");
  for (let i = 0; i < 110; i += 1) after(30_000);
  await sleep(100);
  assert.equal(app.runs.idle, false);
  for (let i = 0; i < 10; i += 1) after(30_000);
  await until(() => app.runs.idle);
});

test("a scripted plan still runs when the previous answer carries review findings", async (t) => {
  const { server, drivers } = await computer(t, { pace: 1 });
  for (const first of ["hi", "verdict"]) {
    const chat = await newChat(server);
    const ask = async (text) => (await server.ask("POST", "/agent", question(chat, text))).frames.at(-1).data.turn;
    const turn = await ask(first);
    await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/review`, {
      model_id: "plan:chatgpt:gpt-test", client_request_id: `check-${first}`, tell_agent: true,
    });
    const text = `use ${JSON.stringify([0, 1].map((done) => ["todo", { steps: ["Part 1"], done }]))}`;
    const next = await ask(text);
    const prompt = drivers.claude.log.at(-1).text;
    assert.ok(prompt.includes("There is no such plan.") && prompt.endsWith(text), prompt);
    const plans = next.agent_activity.filter(({ name }) => name === "update_plan");
    assert.deepEqual(plans.map(({ items }) => items[0].status), ["in_progress", "completed"]);
  }
});

for (const seed of [1, 2, 3]) {
  test(`weather ${seed}`, { ...posix, timeout: 90_000 }, async () => {
    const { error, row, leftovers } = await weather(seed, { steps: 20 });
    assert.equal(error, null, `${error?.message}\n${row.join(" ")}`);
    assert.deepEqual(leftovers, []);
  });
}
