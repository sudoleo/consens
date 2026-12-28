/** The messages and files a new provider session gets, through the real chat store and fake providers. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Beside } from "../../connect/beside.mjs";
import { hashOf } from "../../connect/frames.mjs";
import { history, withHistory } from "../../connect/instructions.mjs";
import { Runs } from "../../connect/runs.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { computer, newChat, question, tempDir } from "./helpers.mjs";

const key = (n) => n.toString(16).padStart(32, "0");

// Fingerprints of the full text and the ordered pairs of filename and bytes
// from the forward reader. The fake provider shows exactly what it received.
const reference = {
  switch: "215b562d14b0be0c7147503c44423db36ee7deed479bd7ea98b1cdb3dca8ed78",
  lost: "6388590febf7e0836c25fe3f6f863a5c9f354dfeade6a4cb57d12c7fcbf72699",
};

test("a switch and a lost session give the same history and files as reading all 6000 answers", async (t) => {
  const { app, server, drivers } = await computer(t);
  const id = await newChat(server);
  await server.ask("POST", "/agent", question(id, "initial"));
  app.runs.closeWarm();
  const { store } = app, chat = store.get(id), base = store.turn(id, 1);
  // Only the turn files are virtual, to avoid writing half a gigabyte per test.
  const realTurn = store.turn.bind(store), realWrite = store.write.bind(store);
  const make = (position) => {
    const k = position === 5999 ? 2 : position, name = `file-${k}.txt`;
    const turn = { ...base, id: key(position), position, question: `q${position}`, assistant_response: `${"a".repeat(1024)}#${position}!`,
      agent_settings: { ...base.agent_settings, label: position === 6000 ? "Actual" : "Other" },
      agent_activity: [{ kind: "tool", name: "vm_exec", status: "succeeded", output: "w".repeat(position % 100 ? 65536 : 1048576) }] };
    if (position === 1 || position === 6000) turn.brought = [{ id: key(k), name }];
    else if (position <= 12 || position === 5999) turn.attachments = [{ id: key(k), name, placed: name }];
    if (position === 5998) turn.carried = true;
    if (position === 6000) {
      turn.agent_activity.push({ kind: "progress", from_user: true, text: "letzte Anweisung ✅" });
      turn.changes = { files: [{ path: "undo", back: true }] };
    }
    return turn;
  };
  store.write = () => {};
  const turns = [];
  for (let at = 1; at <= 6000; at += 1) {
    const turn = make(at);
    for (const file of turn.attachments || turn.brought || []) store.saveFile(id, file, Buffer.from(`proof-${parseInt(file.id, 16)}`));
    store.saveTurn(turn);
    turns.push(turn.id);
  }
  store.write = realWrite;
  let reads = 0;
  store.turn = (which, at) => {
    if (which !== id || at > 6000) return realTurn(which, at);
    reads += 1;
    return make(at);
  };
  for (const mode of ["switch", "lost"]) {
    store.save({ ...chat, turns, turn_count: 6000, sessions: { claude: { ...chat.sessions.claude, seen: 6000 } } });
    store.read(id);
    reads = 0;
    const provider = mode === "lost" ? drivers.claude : drivers.chatgpt;
    const from = provider.log.length;
    const result = await server.ask("POST", "/agent", question(id, mode, mode === "lost" ? {} : { model_id: "plan:chatgpt:gpt-test" }));
    assert.equal(result.frames.at(-1).type, "final");
    assert.equal(provider.log.length - from, mode === "lost" ? 2 : 1);
    const { text, attachments } = provider.log.at(-1);
    assert.ok(reads < 250, `${mode}: ${reads} reads`);
    assert.match(text, /too long to stand here[^]*letzte Anweisung ✅[^]*Answer \(Actual\)[^]*took back/);
    const selected = attachments.map(({ name, source }) => [name, fs.readFileSync(source, "utf8")]);
    assert.deepEqual(selected.map(([, bytes]) => bytes), [4, 5, 6, 7, 8, 9, 10, 11, 12, 6000].map((n) => `proof-${n}`));
    assert.equal(hashOf(JSON.stringify([text, selected])), reference[mode]);
    app.runs.closeWarm();
  }
});

for (const side of [false, true]) {
  test(`an old stopped repair stays out of a ${side ? "side chat" : "provider switch"} after restart`, async (t) => {
    const { app, server, home, user } = await computer(t);
    const id = await newChat(server);
    await server.ask("POST", "/agent", question(id, "original question"));
    await server.ask("POST", "/agent", question(id, "repair never sent"));
    const stopped = { ...app.store.turn(id, 2), status: "failed", error_code: "checkout_changed",
      agent_failure: { code: "checkout_changed" }, assistant_response: "" };
    delete stopped.withheld;
    app.store.saveTurn(stopped);
    if (!side) await server.ask("POST", "/agent", question(id, "later question"));
    await app.stop();
    const file = path.join(app.store.dir, id, "chat.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    delete saved.history;
    fs.writeFileSync(file, JSON.stringify(saved));

    const again = await computer(t, { server, home, userHome: user });
    const target = side ? (await server.ask("POST", `/agent/chats/${id}/side`, {})).json.chat_id : id;
    const reply = await server.ask("POST", "/agent", question(target, "now", { model_id: "plan:chatgpt:gpt-test" }));
    assert.equal(reply.status, 200);
    const { text } = again.drivers.chatgpt.log.at(-1);
    assert.match(text, /original question/);
    if (!side) assert.match(text, /later question/);
    assert.doesNotMatch(text, /repair never sent/);
    assert.equal(again.app.store.get(id).history[1], "withheld");
    assert.equal(again.app.store.turn(id, 2).question, "repair never sent");
  });
}

test("old chats without marks discover files once, keep changes outside the text and isolate accounts", () => {
  const root = tempDir(), store = new ChatStore(root), chat = store.create({}), { id } = chat;
  const side = store.create({ temporary: true });
  store.save({ ...side, side_of: id });
  const turns = Array.from({ length: 10 }, (_, index) => ({
    id: key(index + 1), chat_id: id, position: index + 1, status: "completed", question: "q", assistant_response: "a".repeat(80000),
  }));
  turns[0].brings = true;
  turns[3].withheld = true;
  turns[3].attachments = [{ id: key(4), name: "private.txt", placed: "private.txt" }];
  turns[8].withheld = true;
  turns[8].question = "withheld question";
  turns[1].attachments = [{ id: key(2), name: "old.txt" }];
  turns[9].agent_settings = { several: [{ label: "a" }, { label: "b" }] };
  for (const turn of turns) store.saveTurn(turn);
  const old = { ...chat, turn_count: turns.length, turns: turns.map(({ id: turn }) => turn) };
  delete old.history;
  store.save(old);
  const read = (owner) => history(owner, id, 0, 11);
  const again = new ChatStore(root);
  const first = read(again);
  assert.equal(withHistory(first, "now"), withHistory(turns.filter((turn) => !turn.withheld), "now"));
  assert.deepEqual(first.files, turns[1].attachments);
  again.save(again.get(id));
  // A carried answer can receive its file even after chat.json has been written.
  const late = [{ id: key(1), name: "late.txt", open: true }];
  again.saveTurn({ ...turns[0], brought: late });
  const loaded = new ChatStore(root);
  const open = loaded.turn.bind(loaded);
  const seen = [];
  loaded.turn = (which, at) => { seen.push(at); return open(which, at); };
  assert.deepEqual(read(loaded).files, [...late, ...turns[1].attachments]);
  assert.deepEqual(seen, [10, 8, 7, 2, 1]);
  const beside = new Beside({ store: loaded });
  seen.length = 0;
  const before = beside.read(side.id);
  assert.deepEqual(seen, [10]);
  assert.doesNotMatch(before.conversation(), /withheld question/);
  assert.deepEqual(seen, [10, 8, 7]);
  loaded.saveTurn({ ...turns[2], changes: { files: [{ path: "old", back: true }] } });
  const after = beside.read(side.id);
  assert.notEqual(after.mark, before.mark);
  assert.equal(after.conversation(), before.conversation());
  const other = new ChatStore(tempDir());
  other.save({ ...other.create({}), id, turns: [key(1)], turn_count: 1 });
  other.saveTurn({ ...turns[0], assistant_response: "other account" });
  assert.deepEqual(read(other).files, []);
  assert.doesNotMatch(withHistory(read(loaded), "now"), /other account/);
});

test("fresh schedules stop after five readable turns; a held interruption needs only its own steps", () => {
  const store = new ChatStore(tempDir()), chat = store.create({}), { id } = chat;
  const turns = [];
  for (let position = 1; position <= 12; position += 1) {
    turns.push(key(position));
    store.saveTurn({ chat_id: id, id: key(position), position, status: "completed", question: `q${position}`, assistant_response: "a",
      agent_activity: position === 10 ? [{ name: "update_plan", items: ["open"] }] : [] });
  }
  store.save({ ...chat, turns, turn_count: 12 });
  fs.writeFileSync(store.turnFile(id, 11), "{");
  const runs = Object.assign(Object.create(Runs.prototype), { store, helpers: { recall: () => [] } });
  const run = { chat: id, turn: { position: 13 } };
  const expected = store.turnsAfter(id, 0).slice(-5);
  const open = store.turn.bind(store), seen = [];
  store.turn = (which, at) => { seen.push(at); return open(which, at); };
  assert.equal(withHistory(runs.missed({ ...run, planned: { fresh: true } }, null).missed, "now"), withHistory(expected, "now"));
  assert.deepEqual(seen, [12, 11, 10, 9, 8, 7]);
  assert.deepEqual(runs.planned(id, 13), ["open"]);
  store.saveTurn({ ...open(id, 12), status: "failed", begun: true, agent_failure: { code: "interrupted" },
    agent_activity: [{ kind: "tool", name: "vm_exec", status: "cancelled", command: "unfinished" }] });
  seen.length = 0;
  const { missed, cut } = runs.missed(run, { begun: 12 });
  assert.equal(withHistory(missed, "now"), "now");
  assert.match(cut, /unfinished/);
  assert.deepEqual(seen, [12]);

  // Position 11 is damaged. It might already have continued the answer at 10.
  store.saveTurn({ ...open(id, 10), status: "failed", begun: true, agent_failure: { code: "interrupted" } });
  assert.equal(runs.missed({ chat: id, turn: { position: 12 } }, { begun: 10 }).cut, "");
});

test("a failed attempt without work leaves an earlier interruption open until success or real work", () => {
  const store = new ChatStore(tempDir()), chat = store.create({}), { id } = chat;
  const runs = Object.assign(Object.create(Runs.prototype), { store, helpers: { recall: () => [] } });
  const put = (position, given) => store.saveTurn({
    chat_id: id, id: key(position), position, status: "failed", resumed: true, question: `sent ${position}`,
    assistant_response: "", agent_activity: [], agent_failure: { code: "interrupted" }, ...given,
  });
  const read = () => runs.missed({ chat: id, turn: { position: 5 } }, { begun: 1 });
  store.save({ ...chat, turns: [1, 2, 3, 4].map(key), turn_count: 4 });
  put(1, { resumed: false, begun: true, agent_activity: [{ kind: "tool", name: "vm_exec", status: "cancelled", command: "unfinished" }] });
  put(2, { agent_failure: { code: "limit_reached" } });
  put(3, { withheld: true, question: "private" });
  put(4, { begun: true, agent_failure: { code: "too_large" }, agent_activity: [{ kind: "status", status: "compacting" }] });
  const { cut, missed } = read();
  assert.match(cut, /unfinished \(cut off, may have taken effect\)/);
  assert.match(withHistory(missed, "now"), /Person: sent 2[^]*Person: sent 4/);
  assert.doesNotMatch(withHistory(missed, "now"), /private|sent 1/);

  put(2, { status: "completed" });
  assert.equal(read().cut, "");
  put(2, { begun: true, agent_activity: [{ kind: "tool", name: "vm_exec", status: "cancelled", command: "second" }] });
  assert.match(read().cut, /second/);
  assert.doesNotMatch(read().cut, /unfinished/);
  fs.writeFileSync(store.turnFile(id, 2), "{");
  assert.equal(read().cut, "");
});

test("failed questions beyond the text budget need no extra reads to reach the unfinished command", () => {
  const root = tempDir(), store = new ChatStore(root), chat = store.create({}), { id } = chat;
  const turns = Array.from({ length: 20 }, (_, i) => key(i + 1));
  store.save({ ...chat, turns, turn_count: turns.length });
  for (const [i, turn] of turns.entries()) {
    store.saveTurn({ chat_id: id, id: turn, position: i + 1, status: "failed", question: "x".repeat(90000), assistant_response: "",
      begun: true, agent_failure: { code: "interrupted" }, agent_activity: i ? [] : [{ kind: "tool", name: "vm_exec", status: "cancelled", command: "unfinished" }],
      ...(i === 4 ? { attachments: [{ id: key(42), name: "earlier.txt" }] } : {}) });
  }
  store.save(store.get(id));
  const loaded = new ChatStore(root), open = loaded.turn.bind(loaded), reads = [];
  loaded.turn = (which, at) => { reads.push(at); return open(which, at); };
  const runs = Object.assign(Object.create(Runs.prototype), { store: loaded, helpers: { recall: () => [] } });
  const { cut, missed } = runs.missed({ chat: id, turn: { position: 21 } }, null);
  assert.match(cut, /unfinished/);
  assert.equal(missed.count, 20);
  assert.deepEqual(missed.files.map(file => file.name), ["earlier.txt"]);
  assert.deepEqual(reads, [20, 19, 18, 5, 1]);
});
