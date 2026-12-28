/** A question on the side of a chat: knows it, changes nothing and has no way to anything on this computer. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { instructions } from "../../connect/instructions.mjs";
import { claudeReviewArgs } from "../../connect/policy.mjs";
import { computer, granted, newChat, question, until } from "./helpers.mjs";

const side = async (server, chat, body = {}) => (await server.ask("POST", `/agent/chats/${chat}/side`, body)).json.chat_id;
const shown = async (server, chat) => (await server.ask("GET", `/agent/chats/${chat}/side`)).json.side;
const last = (result) => result.frames.at(-1).data;

test("it knows the chat as it stands and leaves it as it is", async (t) => {
  const { server, app, drivers, paths } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "the first matter"));
  const before = fs.readFileSync(app.store.path(chat, "chat.json"), "utf8");
  assert.equal(await shown(server, chat), null);
  const url = `/agent/chats/${chat}/side`;
  const { chat_id: beside, created } = (await server.ask("POST", url, {})).json;
  assert.equal(created, true);
  const again = (await server.ask("POST", url, {})).json;
  assert.equal(again.chat_id, beside, "one per chat");
  assert.equal(again.created, false);
  const { turn, bookmark_meta: entry } = last(await server.ask("POST", "/agent", question(beside, "what was that?")));
  assert.deepEqual([turn.status, turn.agent_settings.side, entry], ["completed", { chat_id: chat, position: 1 }, null]);
  const [, asked] = drivers.claude.log;
  assert.match(asked.text, /^<the_chat_beside>\nPerson: the first matter\n\nAnswer \(Claude Opus\): Hello from the fake plan\.\n<\/the_chat_beside>\n\nwhat was that\?$/);
  assert.deepEqual([asked.review, asked.side, asked.commands, asked.tools, asked.session, asked.access], [true, true, "", null, "", "own"]);
  assert.match(asked.instructions, /This is a side question/);
  assert.doesNotMatch(asked.instructions, /working folder belongs|create it there|You cannot run commands/);

  assert.equal(fs.readFileSync(app.store.path(chat, "chat.json"), "utf8"), before);
  assert.deepEqual((await server.ask("GET", "/bookmarks")).json.bookmarks.map(({ id }) => id), [chat]);
  assert.equal(fs.readdirSync(paths.files).length, 1, "it has no folder among the person's");
  const { chat_id: id, turns } = await shown(server, chat);
  assert.deepEqual([id, turns.map((one) => one.question)], [beside, ["what was that?"]]);
});

test("the next question goes into the same program, until the chat has changed", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "one"));
  const beside = await side(server, chat);
  await server.ask("POST", "/agent", question(beside, "aside one"));
  await server.ask("POST", "/agent", question(beside, "aside two"));
  assert.equal(drivers.claude.log.at(-1).text, "aside two");
  await server.ask("POST", "/agent", question(chat, "two"));
  await server.ask("POST", "/agent", question(beside, "aside three"));
  const whole = drivers.claude.log.at(-1).text;
  assert.match(whole, /<the_chat_beside>[^]*Person: one[^]*Person: two[^]*<\/the_chat_beside>[^]*<earlier_in_this_chat>[^]*aside one[^]*aside two[^]*<\/earlier_in_this_chat>\n\naside three$/);
  // The program is gone, and nothing it could go on from was written down.
  app.runs.closeWarm(beside);
  await server.ask("POST", "/agent", question(beside, "aside four"));
  const { text, session } = drivers.claude.log.at(-1);
  assert.ok(session === "" && /Person: two[^]*aside three[^]*\n\naside four$/.test(text));
});

test("the side chat sees the main question only after dispatch", async t => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "earlier"));
  const beside = await side(server, chat);
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  drivers.claude.before = () => { drivers.claude.before = null; return gate.promise; };
  const pending = server.ask("POST", "/agent", question(chat, "still opening"));
  await until(() => !drivers.claude.before);
  await server.ask("POST", "/agent", question(beside, "what is there?"));
  assert.match(drivers.claude.log.at(-1).text, /Person: earlier/);
  assert.doesNotMatch(drivers.claude.log.at(-1).text, /still opening/);
  gate.resolve();
  await pending;
  await server.ask("POST", "/agent", question(beside, "and now?"));
  assert.match(drivers.claude.log.at(-1).text, /Person: still opening/);
});

test("it is asked while the chat's answer is at work, on a computer that takes only one", async (t) => {
  const { server, app, drivers } = await computer(t, { slots: 1 });
  const chat = await newChat(server);
  const asked = server.request("POST", "/agent", question(chat, "hush and long"));
  await until(() => asked.text().includes("Hello"));
  const waiting = [];
  for (let i = 0; i < app.runs.slots.most; i += 1) waiting.push(server.request("POST", "/agent", question(await newChat(server), "hush")));
  await until(() => waiting.at(-1).text().includes("queued"));
  // What is written is saved every two seconds.
  app.runs.keep(app.runs.running.get(chat));
  const beside = await side(server, chat);
  const answer = last(await server.ask("POST", "/agent", question(beside, "how far is it?")));
  assert.equal(answer.turn.status, "completed");
  assert.match(drivers.claude.log.find((one) => one.text.includes("how far")).text, /^<the_chat_beside>\nIn that chat the agent is still working on this message: hush and long\n\nWhat it has written so far:\nHello[^<]*<\/the_chat_beside>/);
  assert.ok(app.runs.running.has(chat), "the chat goes on");
  app.runs.stopAll();
});

test("beside a chat in the person's folder it needs the same key and gets nothing of the folder", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  const chat = await newChat(server);
  const at = { project: { id: folder, access: "folder" } };
  await browser.send(server, "POST /agent", question(chat, "in the project", at));
  const beside = await side(server, chat);
  const refused = await server.ask("POST", "/agent", question(beside, "tell me"));
  assert.deepEqual([refused.status, refused.json.code], [403, "proof_required"]);
  app.runs.known.value = { memory: "the person's secret" };
  assert.equal(last(await browser.send(server, "POST /agent", question(beside, "tell me", at))).turn.status, "completed");
  const { workspace, access, reads, instructions: told } = drivers.claude.log.at(-1);
  assert.deepEqual([access, reads, fs.readdirSync(workspace)], ["own", [], []]);
  assert.ok(workspace.startsWith(app.store.path(beside)) && !told.includes("secret"));
  // A chat that gets a folder only later passes that on.
  const plain = await newChat(server);
  const early = await side(server, plain);
  await browser.send(server, "POST /agent", question(plain, "in the project", at));
  assert.equal((await server.ask("POST", "/agent", question(early, "tell me"))).status, 403);
});

test("what a chat on the side cannot do", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "one"));
  const beside = await side(server, chat);
  for (const [method, address, body] of [
    ["PATCH", `/bookmarks/${beside}/archive`, { archived: true }], ["PATCH", `/bookmarks/${beside}/pin`, { pinned: true }], ["POST", `/agent/chats/${beside}/side`, {}],
    ["PATCH", `/chats/${beside}/access`, { access: "own" }], ["PUT", `/files/${beside}/${"a".repeat(32)}?name=a.txt`, Buffer.from("x")], ["POST", `/agent/chats/${beside}/folder/open`, {}],
  ]) assert.equal((await server.ask(method, address, body)).status, 409, address);
  assert.equal((await server.ask("POST", "/agent", question(beside, "x", { models: [{ model_id: "plan:claude:opus" }, { model_id: "plan:chatgpt:gpt-test" }] }))).status, 422);
  assert.equal((await server.ask("POST", "/agent", question(beside, "x", { check: { source: "same", model_id: "plan:claude:opus" } }))).frames.at(-1).data.turn.agent_review, undefined);
});

test("it goes with its chat, with a fresh start and after a day", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "one"));
  const first = await side(server, chat);
  await server.ask("POST", "/agent", question(first, "x"));
  const second = await side(server, chat, { fresh: true });
  await until(() => app.store.gone(first));
  assert.deepEqual((await shown(server, chat)).turns, []);
  assert.deepEqual(app.store.expired(Date.now() + 25 * 3600 * 1000).map(({ id }) => id), [second]);
  const asked = server.request("POST", "/agent", question(second, "slow"));
  await until(() => asked.text().includes("Hello"));
  await server.ask("DELETE", `/chats/${chat}`);
  assert.ok(app.store.gone(second) && !app.runs.running.size);
  assert.ok(!fs.existsSync(path.join(app.store.dir, second)));
});

test("Claude Code is started for it with the web search and nothing else", () => {
  const args = claudeReviewArgs({ settingsFile: "s", promptFile: "p", model: "m", side: true });
  assert.equal(args[args.indexOf("--tools") + 1], "WebSearch");
  assert.ok(args.includes("--no-session-persistence") && args.includes("--include-partial-messages") && !args.includes("--resume"));
  assert.ok(!claudeReviewArgs({ settingsFile: "s", promptFile: "p", model: "m" }).includes("--include-partial-messages"));
  assert.doesNotMatch(instructions({ side: true, commands: "" }), /off limits/);
});

test("the history budget stops disk reads and a warm program needs only the latest turn", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const { store } = app;
  const count = 6000;
  let reads = 0;
  const turn = store.turn.bind(store);
  const answer = "x".repeat(1000);
  store.turn = (id, position) => {
    if (id !== chat) return turn(id, position);
    reads += 1;
    return { question: "number " + position, assistant_response: answer, status: "completed", position };
  };
  store.save({ ...store.get(chat), turn_count: count });
  const beside = await side(server, chat);
  assert.equal(reads, 0);
  await server.ask("POST", "/agent", question(beside, "first"));
  assert.match(drivers.claude.log.at(-1).text, /first \d+ messages[^]*Person: number 6000/);
  assert.ok(reads < 202, String(reads));
  t.diagnostic("main turns read from 6000 (cold): " + reads);
  reads = 0;
  await server.ask("POST", "/agent", question(beside, "second"));
  assert.equal(drivers.claude.log.at(-1).text, "second");
  assert.equal(reads, 1);
});

test("a replacement survives a restart before its predecessor was removed", async (t) => {
  const { server, app, home } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "main"));
  const old = await side(server, chat);
  const fresh = { fresh: true, replaces: old };
  app.api.deleteChat = async () => { throw new Error("interrupted"); };
  const id = await side(server, chat, fresh);
  const request = question(id, "only once");
  await server.ask("POST", "/agent", request);
  assert.equal(app.store.sides(chat).length, 2);
  assert.equal((await server.ask("POST", "/agent", question(old, "obsolete"))).status, 422);
  // Wall clock order cannot identify the replacement.
  app.store.save({ ...app.store.get(old), created_at: "2099-01-01T00:00:00.000Z" });
  await app.stop();
  const next = await computer(t, { server, home });
  const current = await shown(server, chat);
  assert.equal(current.chat_id, id);
  assert.equal(current.replaces, old);
  assert.equal(await side(server, chat, fresh), id);
  await server.ask("POST", "/agent", request);
  assert.equal(next.drivers.claude.log.length, 0);
  assert.deepEqual((await shown(server, chat)).turns.map(turn => turn.question), ["only once"]);
  await until(() => next.app.store.gone(old));
  assert.deepEqual(next.app.store.sides(chat).map(one => one.id), [id]);
});
