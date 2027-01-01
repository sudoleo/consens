/** The program of a plan opens while the message is still being written (connect/runs.mjs warmUp). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { Browser } from "./browser.mjs";
import { callTool } from "./fake_driver.mjs";
import { computer, granted, newChat, question, sleep, until } from "./helpers.mjs";

const MODEL = { model_id: "plan:claude:opus" };
const said = (answer) => JSON.parse(answer.text);
const last = ({ frames }) => frames.at(-1);
/** How often a program was opened, and what each was asked. */
const watched = (driver) => {
  const open = driver.open.bind(driver), sessions = [];
  driver.open = async (options) => {
    const session = await open(options);
    sessions.push({ options, session });
    return session;
  };
  return sessions;
};

test("a new chat is asked in the program that opened while its message was written", async (t) => {
  const { server, app, drivers } = await computer(t);
  const opened = watched(drivers.claude);
  const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", MODEL));
  await until(() => app.runs.ready.has(chat));
  assert.equal(drivers.claude.log.length, 0, "no model was asked");
  assert.equal(said(await server.ask("GET", "/bookmarks")).bookmarks.length, 0, "nobody sees a chat without a message");

  const { type, data } = last(await server.ask("POST", "/agent", question(chat, "hello there")));
  assert.deepEqual([type, data.turn.position, opened.length], ["final", 1, 1]);
  const [{ title }] = said(await server.ask("GET", "/bookmarks")).bookmarks;
  assert.equal(title, "hello there");
  assert.match(path.basename(app.store.get(chat).folder), /^Chat \d{4}-\d\d-\d\d-[0-9a-f]{8}$/);
  assert.equal(app.runs.spares.size, 0);
});

test("a program that opened across an account change is not kept for the message", async (t) => {
  const { server, app, drivers } = await computer(t);
  const driver = drivers.claude;
  const look = driver.look.bind(driver);
  let owner = "a";
  driver.marks = () => owner;
  driver.look = driver.whose = async () => ({ ...await look(), owner });
  await app.providers.look("claude");
  const opened = watched(driver);
  const open = driver.open;
  driver.open = async (options) => {
    const session = await open(options);
    if (opened.length === 1) {
      owner = "b";
      await app.providers.look("claude");
    }
    return session;
  };
  const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", MODEL));
  await until(() => opened.length === 1 && !app.runs.early.has(chat));
  assert.equal(app.runs.ready.has(chat), false);
  assert.equal(driver.log.length, 0);
  const { type } = last(await server.ask("POST", "/agent", question(chat, "hello there")));
  assert.deepEqual([type, opened.length], ["final", 2]);
});

test("a message that comes while its program still opens waits for that one", async (t) => {
  const { server, app, drivers } = await computer(t);
  const opened = watched(drivers.claude);
  const { open } = drivers.claude;
  let go;
  const hold = new Promise((resolve) => { go = resolve; });
  drivers.claude.open = async (options) => { await hold; return open(options); };
  const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", MODEL));
  await until(() => app.runs.early.has(chat));
  const answer = server.request("POST", "/agent", question(chat, "hello"));
  await until(() => !app.runs.idle);
  await sleep(20);
  go();
  assert.equal(last(await answer.finish()).type, "final");
  assert.equal(opened.length, 1);
});

test("a message with another model or effort gets a program of its own", async (t) => {
  const { server, app, drivers } = await computer(t);
  const opened = watched(drivers.claude);
  for (const more of [{ model_id: "plan:claude:sonnet" }, { reasoning_effort: "high" }]) {
    const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", MODEL));
    await until(() => app.runs.ready.has(chat));
    const { session } = opened.at(-1), before = opened.length;
    assert.equal(last(await server.ask("POST", "/agent", question(chat, "hello", more))).type, "final");
    assert.deepEqual([opened.length, session.alive], [before + 1, false], JSON.stringify(more));
  }
});

test("what is chosen while writing opens the one chat anew, and the same again does nothing", async (t) => {
  const { server, app, drivers } = await computer(t);
  const opened = watched(drivers.claude);
  const warm = async (body) => {
    const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", body));
    await until(() => !app.runs.early.size && app.runs.ready.has(chat));
    return chat;
  };
  const chat = await warm(MODEL);
  assert.equal(await warm({ ...MODEL, chat_id: chat }), chat);
  assert.equal(opened.length, 1);
  assert.equal(await warm({ ...MODEL, chat_id: chat, reasoning_effort: "high" }), chat);
  assert.deepEqual(opened.map(({ session }) => session.alive), [false, true]);
});

test("a chat whose program has gone goes on in its record", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "first"));
  app.runs.closeWarm();
  const opened = watched(drivers.claude);
  await server.ask("POST", "/chats/warm", { ...MODEL, chat_id: chat });
  await until(() => app.runs.ready.has(chat));
  assert.equal(last(await server.ask("POST", "/agent", question(chat, "second"))).data.turn.position, 2);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].options.session, app.store.get(chat).sessions.claude.id);
  assert.ok(!drivers.claude.log.at(-1).text.includes("earlier_in_this_chat"));
  assert.equal(app.runs.spares.size, 0, "a chat with messages is never taken away");
});

test("a chat nobody wrote in goes, with its folder and its program", async (t) => {
  const { server, app, drivers } = await computer(t);
  const opened = watched(drivers.claude);
  const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", MODEL));
  await until(() => app.runs.ready.has(chat));
  const { folder } = app.store.get(chat);
  assert.ok(fs.existsSync(folder));
  app.runs.earlyFor = 20;
  await server.ask("POST", "/chats/warm", { ...MODEL, chat_id: chat });
  await until(() => !app.store.get(chat));
  assert.deepEqual([fs.existsSync(folder), opened[0].session.alive], [false, false]);
});

test("a computer that is short of memory or to be spared opens nothing ahead", async (t) => {
  const { server, app, drivers } = await computer(t);
  const opened = watched(drivers.claude);
  const ways = [() => { app.runs.mayWarm = async () => false; }, () => { app.runs.mayWarm = async () => true; app.runs.easy.on = true; }];
  for (const way of ways) {
    way();
    const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", MODEL));
    await sleep(30);
    assert.deepEqual([opened.length, app.runs.ready.size], [0, 0]);
    assert.ok(app.store.get(chat));
  }
});

test("in the person's folder a program opens only for an approved browser", async (t) => {
  const { server, app, drivers, browser, folder } = await granted(t);
  const opened = watched(drivers.claude);
  const project = { id: folder, access: "folder" };
  assert.equal(said(await server.ask("POST", "/chats/warm", { ...MODEL, project })).code, "proof_required");
  const stranger = await Browser.make();
  assert.equal(said(await stranger.send(server, "POST /chats/warm", { ...MODEL, project })).code, "device_unknown");
  assert.deepEqual([opened.length, app.store.chats.size], [0, 0]);

  const { chat_id: chat } = said(await browser.send(server, "POST /chats/warm", { ...MODEL, project }));
  await until(() => app.runs.ready.has(chat));
  assert.equal(last(await browser.send(server, "POST /agent", question(chat, "hi", { project }))).type, "final");
  assert.equal(opened.length, 1);
});

test("a program opened ahead can ask for more access, as one the message opens", async (t) => {
  const { server, app, drivers, browser, folder } = await granted(t);
  const opened = watched(drivers.claude);
  const body = { project: { id: folder, access: "folder" }, raises: true };
  const offered = async ({ options }) => (await callTool(options.tools, "tools/list")).message.result.tools.map(({ name }) => name);
  const { chat_id: chat } = said(await browser.send(server, "POST /chats/warm", { ...MODEL, ...body }));
  await until(() => app.runs.ready.has(chat));
  const ahead = await offered(opened[0]);
  assert.ok(ahead.includes("ask_for_access"));
  assert.equal(last(await browser.send(server, "POST /agent", question(chat, "hi", body))).type, "final");
  assert.equal(opened.length, 1);

  const plain = await newChat(server);
  await browser.send(server, "POST /agent", question(plain, "hi", body));
  assert.deepEqual([opened.length, await offered(opened[1])], [2, ahead]);
  // The folder for pictures has a name of its own.
  const words = ({ options }) => options.instructions.replaceAll(options.pictures, "");
  assert.match(words(opened[0]), /ask_for_access/);
  assert.equal(words(opened[0]), words(opened[1]));
});

test("less than what was opened ahead is what counts", async (t) => {
  const { server, app, drivers, browser, folder } = await granted(t);
  const opened = watched(drivers.claude);
  const { chat_id: chat } = said(await browser.send(server, "POST /chats/warm", { ...MODEL, project: { id: folder, access: "folder", auto: true, consent: 2 } }));
  await until(() => app.runs.ready.has(chat));
  assert.equal(app.runs.auto(chat), false, "Full auto begins with the message");
  assert.equal(last(await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: "", access: "own" } }))).type, "final");
  assert.deepEqual([opened.length, opened[0].session.alive, opened[1].options.access], [2, false, "own"]);
  assert.equal(app.runs.auto(chat), false);
});

test("what is taken away while a program opens ends it", async (t) => {
  const { server, app, drivers } = await computer(t);
  const opened = watched(drivers.claude);
  const { open } = drivers.claude;
  let go;
  const hold = new Promise((resolve) => { go = resolve; });
  drivers.claude.open = async (options) => { await hold; return open(options); };
  const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", MODEL));
  await until(() => app.runs.early.has(chat));
  await server.ask("DELETE", `/chats/${chat}`);
  go();
  await until(() => opened.length && !opened[0].session.alive);
  assert.deepEqual([app.runs.ready.size, app.runs.early.size], [0, 0]);
});

test("a chat that is answering, or that is not there, is left alone", async (t) => {
  const { server, app, drivers } = await computer(t);
  const opened = watched(drivers.claude);
  const chat = await newChat(server);
  const asked = question(chat, "slow");
  const answer = server.request("POST", "/agent", asked);
  await until(() => answer.text().includes("event: delta"));
  await server.ask("POST", "/chats/warm", { ...MODEL, chat_id: chat });
  await sleep(20);
  assert.equal(opened.length, 1);
  await server.ask("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/stop`, {});
  await answer.finish();
  assert.equal(said(await server.ask("POST", "/chats/warm", { ...MODEL, chat_id: "f".repeat(32) })).code, "chat_not_found");
});

test("a program opened ahead knows of the other chats, as one the message opens", async (t) => {
  const { server, app, drivers, browser, folder } = await granted(t, { letters: { settles: 0, again: 30 } });
  const opened = watched(drivers.claude);
  const project = { id: folder, access: "all" };
  const other = await newChat(server);
  await browser.send(server, "POST /agent", question(other, "tests", { project }));
  const { chat_id: chat } = said(await browser.send(server, "POST /chats/warm", { ...MODEL, project }));
  await until(() => app.runs.ready.has(chat));
  const others = () => app.store.searched().map(({ id }) => id);
  assert.deepEqual(others(), [other], "no chat can write to one that has no message yet");

  const { data } = last(await browser.send(server, "POST /agent", question(chat, `use ${JSON.stringify([["message_chat", { chat_id: other, message: "Are they green?" }]])}`, { project })));
  assert.match(data.turn.assistant_response, /Sent to "tests"/);
  assert.equal(drivers.claude.log.find(({ text }) => text.includes("message_chat")).id, app.store.get(chat).sessions.claude.id);
  assert.equal(opened[1].session.alive, true, "it was asked in the one that waited");
  await until(() => app.store.get(other).turn_count === 2 && !app.runs.running.size);
  assert.match(drivers.claude.log.at(-1).text, /Are they green\?$/);
  const [first, ahead] = opened.map(({ options }) => options);
  const names = async ({ tools }) => (await callTool(tools, "tools/list")).message.result.tools.map(({ name }) => name);
  assert.deepEqual(["list_chats", "search_chats", "read_chat", "message_chat"].filter((name) => !ahead.instructions.includes(name)), []);
  assert.ok((await names(ahead)).includes("message_chat"));
  const words = ({ instructions, pictures }) => instructions.replaceAll(pictures, "");
  assert.equal(words(ahead), words(first));
});

test("a letter that comes while the person writes is answered in the program that waits, and theirs after it", async (t) => {
  const { server, app, drivers, browser, folder } = await granted(t, { letters: { settles: 0, again: 30 } });
  const project = { id: folder, access: "all" };
  const [one, two] = [await newChat(server), await newChat(server)];
  for (const chat of [one, two]) await browser.send(server, "POST /agent", question(chat, "hello", { project }));
  app.runs.closeWarm();
  const opened = watched(drivers.claude);
  const { open } = drivers.claude;
  let go;
  const hold = new Promise((resolve) => { go = resolve; });
  let held = false;
  drivers.claude.open = async (options) => { if (!held) { held = true; await hold; } return open(options); };
  await browser.send(server, "POST /chats/warm", { ...MODEL, chat_id: one, project });
  await until(() => app.runs.early.has(one));
  await browser.send(server, "POST /agent", question(two, `use ${JSON.stringify([["message_chat", { chat_id: one, message: "a word" }]])}`, { project }));
  go();
  await until(() => app.store.get(one).turn_count === 2 && !app.runs.running.size);
  const { type, data } = last(await browser.send(server, "POST /agent", question(one, "mine", { project })));
  assert.deepEqual([type, data.turn.position], ["final", 3]);
  assert.equal(drivers.claude.log.filter(({ text }) => text.endsWith("a word")).length, 1);
  assert.equal(opened.filter(({ session }) => session.alive).length, app.runs.ready.size, "none is left behind");
});
