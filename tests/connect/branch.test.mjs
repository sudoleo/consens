/** A new chat from an earlier answer: the same conversation up to there, never more rights. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { nextTitle } from "../../connect/branch.mjs";
import { computer, granted, newChat, question, tempDir, until } from "./helpers.mjs";

const branch = (server, chat, turn) => server.ask("POST", `/agent/chats/${chat}/branch`, turn ? { turn_id: turn } : {});
const turns = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;

test("the new chat has everything up to the answer, a record of its own and a copy of the files", async (t) => {
  const { server, app, drivers, paths } = await computer(t);
  const chat = await newChat(server, { title: "Trip" });
  const file = "cd".repeat(16);
  await server.ask("PUT", `/files/${chat}/${file}?name=plan.txt`, Buffer.from("the plan"));
  await server.ask("POST", "/agent", question(chat, "one file", { file_ids: [file] }));
  await server.ask("POST", "/agent", question(chat, "two"));
  await server.ask("POST", "/agent", question(chat, "three"));
  const before = await turns(server, chat);
  const { status, json } = await branch(server, chat, before[1].id);
  assert.deepEqual([status, json.bookmark_meta.title, json.bookmark_meta.query], [201, "Trip (2)", "two"]);
  const id = json.chat_id;
  assert.deepEqual((await turns(server, id)).map(({ id: turn, question: asked, consensus }) => [turn, asked, consensus]), before.slice(0, 2).map((turn) => [turn.id, turn.question, turn.consensus]));
  assert.deepEqual(app.store.get(id).sessions, {});
  const { folder } = app.store.get(id);
  assert.notEqual(folder, app.store.get(chat).folder);
  assert.deepEqual(fs.readdirSync(folder).sort(), fs.readdirSync(app.store.get(chat).folder).sort());
  const { files } = (await server.ask("GET", `/files/${id}`)).json;
  assert.deepEqual(files.map(({ name }) => name).sort(), ["ergebnis.csv", "plan.txt"]);
  assert.equal((await server.ask("GET", `/files/${id}/${file}`)).text, "the plan");

  await server.ask("POST", "/agent", question(id, "four"));
  const { text, session } = drivers.claude.log.at(-1);
  assert.equal(session, "");
  assert.match(text, /Person: one file\n\[attached: plan-cdcdcd.txt\][^]*Person: two[^]*\n\nfour$/);
  assert.doesNotMatch(text, /three/);
  assert.equal((await turns(server, chat)).length, 3, "the other one stays as it was");
  assert.equal(fs.readdirSync(folder).filter((name) => name.startsWith("plan")).length, 1);
  await server.ask("DELETE", `/chats/${chat}`);
  assert.equal((await server.ask("GET", `/files/${id}/${file}`)).text, "the plan");
  assert.equal(fs.readdirSync(paths.files).length, 2, "its files are the person's");
});

test("it works in the same folder, with the same limits and without what was allowed for good", async (t) => {
  const { server, app, browser, folder, project } = await granted(t);
  const chat = await newChat(server);
  const at = { project: { id: folder, access: "folder" } };
  await browser.send(server, "POST /agent", question(chat, "edit", at));
  app.store.save({ ...app.store.get(chat), allowed: { command: true, connection: app.access.device } });
  const { chat_id: id } = (await branch(server, chat)).json;
  const made = app.store.get(id);
  assert.deepEqual([made.project.id, made.project.access, made.keyed, made.signed, made.allowed], [folder, "folder", true, true, undefined]);
  assert.equal((await server.ask("POST", "/agent", question(id, "go on", at))).json.code, "proof_required");
  assert.equal((await browser.send(server, "POST /agent", question(id, "go on", at))).frames.at(-1).type, "final");
  assert.equal(fs.readFileSync(path.join(project, "notes.txt"), "utf8"), "from the answer\n", "nothing in the project is put back");
  const [turn] = await turns(server, id);
  assert.ok(turn.changes.files.length);
  assert.equal((await server.ask("GET", `/chats/${id}/turns/${turn.id}/changes/0`)).status, 200);
  // The first one is taken down, so a new one from it begins there.
  await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" });
  const lower = app.store.get((await branch(server, chat)).json.chat_id);
  assert.deepEqual([lower.project.access, lower.keyed], ["own", true]);
  // Somebody without a key wrote in it: neither may go up any more.
  app.store.save({ ...app.store.get(chat), signed: false });
  assert.equal(app.store.get((await branch(server, chat)).json.chat_id).signed, false);
});

test("what belongs to one turn of the old chat stays there", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "both", { models: [{ model_id: "plan:claude:opus" }, { model_id: "plan:chatgpt:gpt-test" }] }));
  const [several] = await turns(server, (await branch(server, chat)).json.chat_id);
  assert.deepEqual([several.agent_settings.several, several.agent_settings.label, several.agent_activity.some(({ name }) => name === "ask_several")], [undefined, "Claude Opus, GPT Test", false]);
  assert.match(several.consensus, /## Claude Opus[^]*## GPT Test/);

  await server.ask("POST", "/agent", question(chat, "crash"));
  const broken = await turns(server, chat);
  assert.equal(broken[1].agent_failure.resumable, true);
  const copy = (await branch(server, chat)).json.chat_id;
  assert.equal((await turns(server, copy))[1].agent_failure.resumable, undefined);
  assert.equal(app.api.goesOn(copy, broken[1].id), false);
});

test("while an answer runs the finished ones can be gone on from, not that one", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  assert.equal((await branch(server, chat)).json.code, "answer_unavailable");
  await server.ask("POST", "/agent", question(chat, "one"));
  const asked = server.request("POST", "/agent", question(chat, "slow"));
  await until(() => asked.text().includes("Hello"));
  const running = app.store.get(chat).turns.at(-1);
  assert.equal((await branch(server, chat, running)).json.code, "answer_unavailable");
  assert.equal((await turns(server, (await branch(server, chat)).json.chat_id)).length, 1);
  assert.equal((await branch(server, chat, "f".repeat(32))).status, 404);
  app.runs.stopAll();
});

test("a chat on the side becomes one of its own, a temporary one never", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server, { title: "Trip" });
  await server.ask("POST", "/agent", question(chat, "one"));
  const side = (await server.ask("POST", `/agent/chats/${chat}/side`, {})).json.chat_id;
  await server.ask("POST", "/agent", question(side, "aside"));
  await server.ask("POST", "/agent", question(chat, "two"));
  const reads = [];
  const read = app.store.turn.bind(app.store);
  app.store.turn = (id, position) => {
    if (id === chat) reads.push(position);
    return read(id, position);
  };
  const { json } = await branch(server, side);
  assert.deepEqual(reads, [1]);
  assert.equal(json.bookmark_meta.title, "Trip (2)");
  const kept = await turns(server, json.chat_id);
  assert.deepEqual(kept.map(({ question: asked, position }) => [asked, position]), [["one", 1], ["aside", 2]]);
  assert.deepEqual([kept[1].agent_settings.side, kept[1].agent_settings.temporary], [undefined, undefined]);
  assert.deepEqual((await server.ask("GET", "/bookmarks")).json.bookmarks.map(({ id }) => id).sort(), [chat, json.chat_id].sort());
  const gone = await newChat(server, { temporary: true });
  await server.ask("POST", "/agent", question(gone, "one"));
  assert.equal((await branch(server, gone)).json.code, "temporary_chat");
});

test("one unsigned question on the side keeps the new chat from going up", async (t) => {
  const { server, app, browser, folder } = await granted(t);
  const at = (access) => ({ project: { id: folder, access } });
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "one", at("own")));
  const aside = async (send) => {
    const side = (await server.ask("POST", `/agent/chats/${chat}/side`, {})).json.chat_id;
    assert.equal((await send(question(side, "aside", at("own")))).status, 200);
    return (await branch(server, side)).json.chat_id;
  };
  const up = async (id) => { const { status, json } = await browser.send(server, "POST /agent", question(id, "go on", at("all"))); return [status, json?.code]; };
  assert.deepEqual(await up(await aside((body) => browser.send(server, "POST /agent", body))), [200, undefined]);
  const plain = await aside((body) => server.ask("POST", "/agent", body));
  assert.equal(app.store.get(chat).signed, true, "the chat it belongs to still is");
  assert.deepEqual(await up(plain), [409, "chat_unsigned"]);
  app.runs.stopAll();
});

test("half a chat is none: a copy that fails or was cut off goes again", async (t) => {
  const home = tempDir();
  const { server, app, paths } = await computer(t, { home });
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "one file"));
  const { saveTurn } = app.store;
  app.store.saveTurn = () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
  assert.equal((await branch(server, chat)).json.code, "disk_full");
  app.store.saveTurn = saveTurn;
  assert.deepEqual([app.store.chats.size, fs.readdirSync(paths.files).length], [1, 1]);
  // The program died in the middle of it.
  const { id } = app.store.create({});
  await app.api.branches.folder(id, app.store.get(chat).folder, "x");
  assert.equal(fs.readdirSync(paths.files).length, 2);
  await app.stop();
  const again = await computer(t, { home, server });
  await until(() => again.app.store.gone(id) && fs.readdirSync(paths.files).length === 1);
  assert.ok(again.app.store.get(chat));
});

test("its name is that of a second copy", () => {
  assert.deepEqual(["Trip", "Trip (2)", "Trip (999)", "", " a "].map(nextTitle), ["Trip (2)", "Trip (3)", "Trip (1000)", "", "a (2)"]);
  assert.equal(nextTitle("x".repeat(120)).length, 120);
});
