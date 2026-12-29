/** A message into a running answer is taken back or read, never both and never lost. */
import assert from "node:assert/strict";
import test from "node:test";

import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";
import { ClaudeTurn, ClaudeSession } from "../../connect/providers/claude.mjs";
import { GeminiSession } from "../../connect/providers/gemini.mjs";
import { sumOf } from "../../connect/proof.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { computer, newChat, question, until } from "./helpers.mjs";

const NOTE = "ab12".repeat(3);
const at = (chat, body, note = "") => `/agent/chats/${chat}/requests/${body.client_request_id}/notes${note && `/${note}`}`;
const readIn = (turn) => turn.agent_activity.filter((item) => item.from_user).map(({ text }) => text);
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function running(t, words, options) {
  const setup = await computer(t, options);
  const chat = await newChat(setup.server);
  const body = question(chat, words);
  const asked = setup.server.request("POST", "/agent", body);
  await until(() => asked.text().includes("Hello"));
  return { ...setup, chat, body, asked, add: (text, note = NOTE) => setup.server.ask("POST", at(chat, body), { text, note_id: note }), back: (note = NOTE) => setup.server.ask("DELETE", at(chat, body, note)) };
}

test("a photo sent into a running reply is checked, read once and saved by reference", async (t) => {
  const { server, app, chat, body, asked } = await running(t, "slow");
  const name = "screen.png", key = "a".repeat(32), bytes = Buffer.from(PNG, "base64");
  const note = { image_text: "Look here", note_id: NOTE, file_ids: [key], attached: { [key]: { name, sum: sumOf(bytes) } } };
  const send = (change = {}) => server.ask("POST", at(chat, body), { ...note, ...change });
  assert.equal((await send()).status, 409);
  assert.equal((await server.ask("PUT", `/files/${chat}/${key}?name=${name}`, bytes)).status, 200);
  assert.equal((await send({ file_ids: [key, key] })).status, 422);
  assert.equal((await send({ attached: { [key]: { name, sum: "wrong" } } })).status, 409);
  assert.equal((await send({ attached: {} })).status, 409);
  const { session } = app.runs.running.get(chat);
  const sent = [], deliver = session.note.bind(session);
  session.note = (...args) => { sent.push(args); return deliver(...args); };
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 200);
  assert.equal(sent.length, 1);
  const file = { id: key, name, mime: "image/png", size: bytes.length };
  assert.deepEqual(sent[0][2].images, [{ ...file, data: PNG }]);
  const { turn } = (await asked.finish()).frames.at(-1).data;
  assert.deepEqual(readIn(turn), ["Look here"]);
  assert.deepEqual(turn.agent_activity.find(item => item.from_user).note_files, [file]);
  assert.equal(JSON.stringify(turn).includes(PNG), false);
  assert.equal((await send()).status, 200, "a lost answer is confirmed with the same files");
  const copy = await server.ask("POST", `/agent/chats/${chat}/branch`, { turn_id: turn.id });
  assert.equal(copy.status, 201);
  const files = (await server.ask("GET", `/files/${copy.json.chat_id}`)).json.files;
  assert.ok(files.some(one => one.id === key && one.name === name));
});

test("a message nobody has read is gone once it is taken back, also when asked twice", async (t) => {
  const { server, app, chat, body, asked, add, back } = await running(t, "deaf slow");
  await add("never mind");
  assert.equal((await back()).json.status, "withdrawn");
  assert.equal((await back()).json.status, "withdrawn");
  assert.equal((await add("never mind")).status, 409, "one that comes only now was taken back already");
  const { turn } = (await asked.finish()).frames.at(-1).data;
  assert.deepEqual([readIn(turn), turn.unread_notes], [[], undefined]);
  assert.equal(app.store.findTurn(chat, turn.id).unread_notes, undefined);
  assert.equal((await server.ask("DELETE", at(chat, body, "nothex"))).status, 422);
});

test("a message the model has read stays", async (t) => {
  const { asked, add, back } = await running(t, "slow");
  await add("and this");
  await until(() => asked.text().includes("[and this]"));
  const late = await back();
  assert.deepEqual([late.status, late.json.code], [409, "note_read"]);
  const { turn } = (await asked.finish()).frames.at(-1).data;
  assert.deepEqual([readIn(turn), turn.unread_notes], [["and this"], undefined]);
  assert.equal((await back()).status, 409, "also after the end");
});

test("after the end an unread message can still be taken back, and then no page gets it", async (t) => {
  const { server, chat, asked, add, back } = await running(t, "deaf slow");
  await add("left over");
  assert.equal((await asked.finish()).frames.at(-1).data.turn.unread_notes.length, 1);
  assert.equal((await back()).json.status, "withdrawn");
  assert.equal((await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns[0].unread_notes, undefined);
});

test("before the provider program is there it is taken back here", async (t) => {
  const { server, drivers } = await computer(t);
  let go;
  drivers.claude.before = () => new Promise((resolve) => { go = resolve; });
  const chat = await newChat(server);
  const body = question(chat, "slow");
  const asked = server.request("POST", "/agent", body);
  await until(() => go);
  await server.ask("POST", at(chat, body), { text: "early", note_id: NOTE });
  assert.equal((await server.ask("DELETE", at(chat, body, NOTE))).json.status, "withdrawn");
  go();
  assert.deepEqual(readIn((await asked.finish()).frames.at(-1).data.turn), []);
});

test("one sent now is read, not taken back", async (t) => {
  const { app, chat, asked, add, back } = await running(t, "deaf hush");
  await add("wait");
  app.runs.running.get(chat).notes.get(NOTE).hurried = true;
  assert.equal((await back()).json.code, "note_read");
  app.runs.running.get(chat).session.stopping = true;
  await asked.finish();
});

test("several models: taken back from all, or it stays with all", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "deaf slow", { models: [{ model_id: "plan:claude:opus" }, { model_id: "plan:chatgpt:gpt-test" }] });
  const asked = server.request("POST", "/agent", body);
  const children = await until(() => { const runs = app.store.children(chat).map(({ id }) => app.runs.running.get(id)); return runs.length === 2 && runs.every((run) => run?.session?.log && run.turn.assistant_response) && runs; });
  const notes = () => children.map((run) => run.session.notes.length);
  await server.ask("POST", at(chat, body), { text: "for both", note_id: NOTE });
  assert.deepEqual(notes(), [1, 1]);
  // One of them will not give it back.
  children[1].session.keeps = true;
  assert.equal((await server.ask("DELETE", at(chat, body, NOTE))).status, 409);
  assert.deepEqual(notes(), [1, 1]);
  assert.equal(app.runs.running.get(chat).turn.unread_notes.length, 1);
  children[1].session.keeps = false;
  assert.equal((await server.ask("DELETE", at(chat, body, NOTE))).json.status, "withdrawn");
  assert.deepEqual(notes(), [0, 0]);
  const { turn } = (await asked.finish()).frames.at(-1).data;
  assert.equal(turn.unread_notes, undefined);
});

/** A turn of Claude Code with one note under way that is just being taken back. */
function claude() {
  const events = [];
  const turn = new ClaudeTurn({ workspace: "/x", emit: (event) => events.push(event), finish: (event) => events.push(event) });
  turn.expect("n", { id: "n1", text: "more" });
  turn.answer.add("the answer");
  turn.withdrawing = 1;
  return { turn, events, result: () => turn.message({ type: "result", subtype: "success", usage: {} }) };
}

test("the answer ends while its note is taken back: it is over once the note is gone", () => {
  const { turn, events, result } = claude();
  result();
  assert.ok(!events.some(({ k }) => k === "done"), "not before Claude Code said so");
  turn.withdrawn("n", true);
  assert.deepEqual([events.at(-1).k, events.at(-1).text], ["done", "the answer"]);
  assert.ok(!events.some(({ k }) => k === "aside"));
});

test("the answer ends and the note was read after all: it goes on", () => {
  for (const replyFirst of [true, false]) {
    const { turn, events, result } = claude();
    result();
    const read = () => turn.message({ type: "user", uuid: "n", message: { content: "more" } });
    if (replyFirst) { turn.withdrawn("n", false); read(); } else { read(); turn.withdrawn("n", false); }
    assert.deepEqual(events.filter(({ k }) => ["aside", "note", "done"].includes(k)).map(({ k }) => k), ["aside", "note"]);
    turn.answer.add("both");
    result();
    assert.equal(events.at(-1).text, "both");
  }
});

function codex({ refuses = false } = {}) {
  const session = Object.create(ChatGPTSession.prototype);
  const events = [];
  const steered = [];
  const turn = new ChatGPTTurn({ workspace: "/x", emit: (event) => events.push(event), finish: (event) => events.push(event), goOn: () => { turn.wentOn = [...turn.notes.keys()]; } });
  turn.id = "u-1";
  Object.assign(session, { turn, steer: async (_turn, text) => { steered.push(text); if (refuses) throw new Error("no turn"); } });
  const step = (method, type = "commandExecution", id = "c1") => turn.notification(method, { item: { type, id, status: "inProgress" } });
  return { session, turn, events, steered, step };
}

test("a photo stays with its words in each provider's input, also on a hurried Codex turn", async () => {
  const images = [{ mime: "image/png", data: PNG }];
  const { session, turn } = codex();
  delete session.steer;
  let input;
  session.request = async (_method, params) => { input = params.input; };
  assert.equal(await session.note(NOTE, "Here", { images }), true);
  const expected = [{ type: "text", text: "Here" }, { type: "image", url: `data:image/png;base64,${PNG}` }];
  assert.deepEqual(input, expected);
  session.start = async (_turn, params) => { input = params.input; };
  input = null;
  await session.goOn(turn, async () => null);
  assert.deepEqual(input, expected);
  const claude = Object.create(ClaudeSession.prototype);
  claude.turn = { expect() {}, behind: { look() {} } };
  claude.lines = { send: ({ message }) => { input = message.content; return true; } };
  assert.equal(await claude.note(NOTE, "Here", { images }), true);
  assert.deepEqual(input, [{ type: "text", text: "Here" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }]);
  const gemini = Object.create(GeminiSession.prototype);
  gemini.turn = { open: true, take(_id, _text, photos) { assert.deepEqual(photos, images); } };
  gemini.prompt = (_turn, parts) => { input = parts; };
  assert.equal(await gemini.note(NOTE, "Here", { images }), true);
  assert.deepEqual(input, [{ type: "text", text: "Here" }, { type: "image", mimeType: "image/png", data: PNG }]);
});

test("ChatGPT gets a message at once, also while a step runs, and then it stays there", async () => {
  const { session, turn, steered, step } = codex();
  step("item/started");
  assert.deepEqual([await session.note("n1", "one"), await session.note("n2", "two")], [true, true]);
  assert.deepEqual(steered, ["one", "two"]);
  assert.equal(turn.atWork, true);
  step("item/completed");
  await session.note("n3", "three");
  assert.deepEqual(steered, ["one", "two", "three"], "each goes out once");
  assert.deepEqual([...turn.notes.keys()], ["n1", "n2", "n3"], "until the model shows that it read them");
});

test("what ChatGPT does not take stays with the page, also while a step runs", async () => {
  const { session, turn, events, step } = codex({ refuses: true });
  step("item/started");
  assert.equal(await session.note("n1", "one"), false);
  assert.equal(turn.notes.size, 0);
  turn.notification("turn/completed", { turn: { id: "u-1", status: "completed" } });
  assert.equal(turn.wentOn, undefined);
  assert.equal(events.at(-1).k, "done");
});

test("a message ChatGPT has cannot be taken back any more, and the page hears so", async (t) => {
  const { app, chat, asked, add, back } = await running(t, "deaf slow");
  const { session } = app.runs.running.get(chat);
  session.withdraw = undefined;
  await add("already there");
  const late = await back();
  assert.deepEqual([late.status, late.json.code], [409, "note_read"]);
  const { turn } = (await asked.finish()).frames.at(-1).data;
  assert.deepEqual(turn.unread_notes.map(({ text }) => text), ["already there"], "unread at the end, it is not lost either");
});
