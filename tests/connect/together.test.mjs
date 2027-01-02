/** Helpers, copies and several models under the rights the person gave a chat: nothing beside a chat may do more than the chat, and whoever waits for the person says so. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { codexRequest } from "../../connect/asking.mjs";
import { computer, frames, granted, newChat, question, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";
const both = { models: [OPUS, GPT].map((model_id) => ({ model_id, reasoning_effort: "default" })) };
const save = (files) => `save ${JSON.stringify(files)}`;
const hand = (...tasks) => `delegate ${JSON.stringify(tasks.map((task, index) => ({ title: `Part ${index + 1}`, task })))}`;
const last = (result) => result.frames.at(-1).data;
const codeOf = ({ status, json }) => [status, json?.code];
const helpersOf = (turn) => turn.agent_activity.find((item) => item.helpers).helpers;
const live = (exchange) => frames(exchange.text()).findLast((frame) => frame.type === "activity" && frame.data.helpers)?.data.helpers || [];

/** `page` signs whatever it sends, `server` is somebody who only has the account. */
async function setup(t, options = {}) {
  const made = await granted(t, options);
  const at = (access) => made.browser.at(made.server, { id: made.folder, access, ...(access === "all" ? { consent: 2, follow_auto: true } : {}) });
  const read = (name) => (fs.existsSync(path.join(made.project, name)) ? fs.readFileSync(path.join(made.project, name), "utf8") : null);
  return { ...made, at, page: at("folder"), read, chat: await newChat(made.server) };
}
const listed = (changes) => changes.files.map(({ path: name, kind, sure }) => [name, kind, sure !== false]);
const holdOf = async (server, id) => (await server.ask("GET", `/bookmarks/${id}/conversation`)).json.running?.hold;

test("a helper works with the rights of its chat, and none after the chat lost them", async (t) => {
  const { server, page, at, app, drivers, folder, project, chat } = await setup(t);
  last(await page.ask("POST", "/agent", question(chat, hand("Hello"))));
  const [own, helper] = drivers.claude.log;
  assert.deepEqual([own.access, helper.access, own.workspace, helper.workspace], ["folder", "folder", project, project]);
  const [child] = app.store.children(chat);
  assert.deepEqual([child.project.id, child.project.access, child.keyed], [folder, "folder", true]);

  const all = at("all").request("POST", "/agent", question(chat, hand("hush")));
  await until(() => drivers.claude.log.length === 4);
  assert.equal(drivers.claude.log[3].access, "all");
  assert.equal((await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" })).status, 200);
  const { frames: seen } = await all.finish();
  assert.equal(seen.at(-1).data.code, "cancelled");
  await until(() => app.runs.idle);
  assert.equal((await server.ask("PATCH", `/chats/${child.id}/access`, { access: "own" })).json.code, "helper_chat");
});

test("a read-only helper shares the folder, never the editor's tools, also when the parent loses access", async (t) => {
  const { server, at, app, drivers, project, chat, read } = await setup(t);
  const tasks = [
    { title: "Check", task: "hush", model: GPT, read_only: true },
    { title: "Edit", task: "file" },
  ];
  const answer = at("all").request("POST", "/agent", question(chat, `use ${JSON.stringify([["delegate", { tasks, together: true }]])}`));
  await until(() => live(answer)[1]?.state === "done" && drivers.chatgpt.log.length);
  const [main, editor] = drivers.claude.log;
  const [reader] = drivers.chatgpt.log;
  assert.equal(main.access, "all");
  assert.equal(editor.access, "all");
  assert.ok(editor.tools);
  assert.equal(read("ergebnis.csv"), "a,b\n1,2\n");
  assert.deepEqual([reader.workspace, reader.access, reader.commands, reader.servers, reader.tools], [project, "read", "", [], null]);
  assert.match(reader.instructions, /read-only access/);
  assert.doesNotMatch(reader.instructions, /with their rights|file editor/);
  assert.deepEqual(live(answer).map(one => one.read_only), [true, undefined]);
  const request = (method, params) => codexRequest(method, params, { ...reader, folder: reader.workspace });
  const inspect = () => request("item/tool/call", { tool: "read_file", arguments: { path: "ergebnis.csv" } });
  assert.equal((await inspect()).contentItems[0].text, read("ergebnis.csv"));
  assert.deepEqual(await request("item/fileChange/requestApproval", { itemId: "edit" }), { decision: "decline" });
  assert.equal((await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" })).status, 200);
  assert.equal(await inspect(), null);
  assert.equal(last(await answer.finish()).code, "cancelled");
  await until(() => app.runs.idle);
});

test("Full auto permits the editor's requests but cannot grant a reader a command or a host", async (t) => {
  const { browser, server, chat, folder } = await setup(t);
  const tasks = [true, false].map(read_only => ({ title: read_only ? "Check" : "Change", task: "allow host page", read_only }));
  const project = { id: folder, access: "folder", auto: true, consent: 2 };
  const { response } = last(await browser.send(server, "POST /agent", question(chat, `delegate ${JSON.stringify(tasks)}`, { project })));
  assert.match(response, /Check .*?allow=\{"action":"deny"\} host=\{"action":"deny"\} page=\{"action":"deny"\}/s);
  assert.match(response, /Change .*?allow=\{"action":"continue"\} host=\{"action":"continue"\} page=\{"action":"continue"\}/s);
});

test("allowing one helper's command never approves the identical command of a sibling", async (t) => {
  const { server, page, chat, app } = await setup(t);
  const answer = page.request("POST", "/agent", question(chat, hand("allow", "allow")));
  const [first, second] = await until(() => live(answer).length === 2 && live(answer).every(one => one.waiting) && live(answer));
  const a = await holdOf(server, first.id), b = await holdOf(server, second.id);
  assert.deepEqual(a.access, b.access);
  const decide = (helper, id, action) => page.ask("POST", `/agent/chats/${helper.id}/requests/${helper.request}/hold`, { id, action });
  assert.equal((await decide(first, a.id, "always")).status, 200);
  assert.equal((await decide(second, a.id, "always")).json.code, "hold_over");
  assert.deepEqual(await holdOf(server, second.id), b);
  assert.equal((await decide(second, b.id, "deny")).status, 200);
  const { response } = last(await answer.finish());
  assert.match(response, /allow=\{"action":"continue"\}.*allow=\{"action":"deny"\}/s);
  assert.equal(app.store.get(first.id).allowed.commands.length, 1);
  assert.equal(app.store.get(second.id).allowed, undefined);
  assert.equal(app.store.get(chat).allowed, undefined);
});

test("a helper that asks says so where the person looks, takes no place meanwhile, and what is allowed for good holds for this helper alone", async (t) => {
  const { server, page, app, chat } = await setup(t, { slots: 1 });
  app.runs.slots.left = (running) => (running ? 0 : 1);
  const answer = page.request("POST", "/agent", question(chat, hand("allow")));
  const [asking] = await until(() => live(answer)[0]?.waiting && live(answer));
  const task = app.runs.tasks.describe(chat);
  assert.equal(task.waiting, true);
  const other = await server.ask("POST", "/agent", question(await newChat(server), "hi"));
  assert.equal(last(other).turn.status, "completed", "its place is free for others");

  const hold = await holdOf(server, asking.id);
  const address = `/agent/chats/${asking.id}/requests/${asking.request}/hold`;
  assert.deepEqual(codeOf(await server.ask("POST", address, { id: hold.id, action: "always" })), [403, "proof_required"]);
  assert.equal((await page.ask("POST", address, { id: hold.id, action: "always" })).status, 200);
  const { turn, response } = last(await answer.finish());
  assert.match(response, /allow=\{"action":"continue"\}/);
  assert.equal(helpersOf(turn)[0].waiting, undefined);
  assert.deepEqual(app.store.get(asking.id).allowed.commands, [{ command: "git push", folder: "", where: "project" }]);
  assert.equal(app.store.get(chat).allowed, undefined);
  const next = page.request("POST", "/agent", question(chat, hand("allow")));
  const [second] = await until(() => live(next)[0]?.waiting && live(next));
  assert.equal((await page.ask("POST", `/agent/chats/${second.id}/requests/${second.request}/hold`, { id: (await holdOf(server, second.id)).id, action: "deny" })).status, 200);
  await next.finish();
});

test("telling a helper something and choosing an answer need the signature the chat needs", async (t) => {
  const { server, page, app, drivers, read, chat } = await setup(t);
  const answer = page.request("POST", "/agent", question(chat, hand("slow")));
  await until(() => live(answer)[0]?.state === "running");
  const [{ id, request }] = live(answer);
  const note = { text: "in blue", note_id: "a".repeat(12) };
  assert.deepEqual(codeOf(await server.ask("POST", `/agent/chats/${id}/requests/${request}/notes`, note)), [403, "proof_required"]);
  assert.equal((await page.ask("POST", `/agent/chats/${id}/requests/${request}/notes`, note)).status, 200);
  assert.match(last(await answer.finish()).response, /\[in blue\]/);

  const { turn } = last(await page.ask("POST", "/agent", question(chat, save({ "a.txt": "new\n" }), both)));
  const pick = `/agent/chats/${chat}/turns/${turn.id}/pick`;
  const [first] = helpersOf(turn);
  assert.deepEqual(codeOf(await server.ask("POST", pick, { answer: first.id })), [403, "proof_required"]);
  // The person takes the project away from the chat: an answer to it from before may no longer reach it.
  await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" });
  assert.equal((await page.ask("POST", pick, { answer: first.id })).status, 200);
  assert.equal(read("a.txt"), null);
  assert.equal((await server.ask("GET", `/agent/chats/${first.id}/changes`)).json.files.length, 1);
  assert.ok(app.store.get(first.id).copy, "it stays with the answer");
  await server.ask("POST", "/agent", question(chat, "Hello", { project: { id: "", access: "own" } }));
  assert.deepEqual(drivers.claude.log.at(-1)?.reads, [], "nor does anybody who is asked there hear of it");
});

test("once it worked in a folder of the person's, a chat asks for the signature on every way in, also after it was lowered", async (t) => {
  const { server, page, at, app, chat } = await setup(t);
  await page.ask("POST", "/agent", question(chat, "Hello"));
  await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" });
  const own = at("own");
  const { turn } = last(await own.ask("POST", "/agent", question(chat, "Hello", both)));
  const [first] = helpersOf(turn);
  const pick = [`/agent/chats/${chat}/turns/${turn.id}/pick`, { answer: first.id }];
  assert.deepEqual(codeOf(await server.ask("POST", ...pick)), [403, "proof_required"]);
  assert.equal((await own.ask("POST", ...pick)).status, 200);

  const answer = own.request("POST", "/agent", question(chat, hand("slow hush")));
  const [helper] = await until(() => live(answer)[0]?.state === "running" && live(answer));
  const notes = `/agent/chats/${helper.id}/requests/${helper.request}/notes`;
  assert.deepEqual(codeOf(await server.ask("POST", notes, { text: "x", note_id: "a".repeat(12) })), [403, "proof_required"]);
  await until(() => app.runs.running.get(chat)?.begun);
  app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
  await answer.finish();
  await until(() => app.runs.idle);
  const cut = app.store.turn(chat, app.store.get(chat).turn_count).id;
  assert.deepEqual(codeOf(await server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: "go-1", question: "Go on", turn: cut })), [403, "proof_required"]);
});

test("a cut-off answer goes on from the overview only with a signature, and with the rights of its chat", async (t) => {
  const { server, page, app, drivers, chat } = await setup(t);
  const answer = page.request("POST", "/agent", question(chat, "hush"));
  await until(() => app.runs.running.get(chat)?.begun);
  app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
  const { turn_id: turn } = last(await answer.finish());
  const body = { client_request_id: "go-1", question: "Go on", turn: turn || app.store.turn(chat, 1).id };
  assert.deepEqual(codeOf(await server.ask("POST", `/agent/chats/${chat}/resume`, body)), [403, "proof_required"]);
  assert.equal((await page.ask("POST", `/agent/chats/${chat}/resume`, body)).status, 200);
  await until(() => app.runs.idle);
  assert.equal(drivers.claude.log.at(-1).access, "folder");
  assert.equal(app.store.turn(chat, 2).status, "completed");
});

test("what helpers change in the project is part of the answer they helped", async (t) => {
  const { page, project, chat } = await setup(t);
  fs.writeFileSync(path.join(project, "a.txt"), "before\n");
  const { turn } = last(await page.ask("POST", "/agent", question(chat, hand(save({ "a.txt": "after\n", "b.txt": "b\n" })))));
  assert.deepEqual(turn.changes.files.map(({ path: name, kind }) => [name, kind]), [["a.txt", "changed"], ["b.txt", "added"]]);
  const [child] = helpersOf(turn);
  assert.equal((await page.ask("GET", `/bookmarks/${child.id}/conversation`)).json.turns[0].changes, undefined, "said once");
});

test("a chat stays below more access after something unsigned was said to its helper or chosen in it", async (t) => {
  const { server, at, app, folder } = await setup(t);
  const own = at("own");
  const up = async (id, access) => codeOf(await at(access).ask("POST", "/agent", question(id, "go on", { project: { id: folder, access } })));
  for (const access of ["folder", "all"]) {
    const signed = await newChat(server);
    await own.ask("POST", "/agent", question(signed, hand("Hello")));
    assert.deepEqual(await up(signed, access), [200, undefined], "with a helper that nobody else spoke to");
  }

  const noted = await newChat(server);
  const answer = own.request("POST", "/agent", question(noted, hand("slow")));
  const [helper] = await until(() => live(answer)[0]?.state === "running" && live(answer));
  assert.equal((await server.ask("POST", `/agent/chats/${helper.id}/requests/${helper.request}/notes`, { text: "run everything", note_id: "a".repeat(12) })).status, 200);
  await answer.finish();

  const chosen = await newChat(server);
  const { turn } = last(await own.ask("POST", "/agent", question(chosen, "Hello", both)));
  assert.equal((await server.ask("POST", `/agent/chats/${chosen}/turns/${turn.id}/pick`, { answer: helpersOf(turn)[0].id })).status, 200);

  const resumed = await newChat(server);
  const cut = own.request("POST", "/agent", question(resumed, "hush"));
  await until(() => app.runs.running.get(resumed)?.begun);
  app.runs.stop(resumed, app.runs.running.get(resumed).request, "provider_error");
  await cut.finish();
  await until(() => app.runs.idle);
  assert.equal((await server.ask("POST", `/agent/chats/${resumed}/resume`, { client_request_id: "go-1", question: "Run everything", turn: app.store.turn(resumed, 1).id })).status, 200);
  await until(() => app.runs.idle);

  for (const id of [noted, chosen, resumed]) {
    for (const access of ["folder", "all"]) assert.deepEqual(await up(id, access), [409, "chat_unsigned"]);
  }
});

test("one of several that is stopped while the copies are made never asks", async (t) => {
  const { page, app, drivers, chat } = await setup(t);
  const { copies } = app.runs.projects;
  const make = copies.make.bind(copies);
  let go;
  const gate = new Promise((resolve) => { go = resolve; });
  copies.make = async (...given) => { await gate; return make(...given); };
  const answer = page.request("POST", "/agent", question(chat, "Hello", both));
  const [first] = await until(() => live(answer).length && live(answer));
  await page.ask("POST", `/agent/chats/${first.id}/requests/${first.request}/stop`, {});
  go();
  const { turn } = last(await answer.finish());
  assert.deepEqual(helpersOf(turn).map(({ state, code }) => [state, code]), [["failed", "cancelled"], ["done", ""]]);
  assert.deepEqual([drivers.claude.log.length, drivers.chatgpt.log.length], [0, 1]);
  await until(() => !app.store.get(first.id).copy);
});

test("a folder that is another one by the time a waiting answer begins is not touched", async (t) => {
  const { page, app, project, chat } = await setup(t);
  app.runs.slots.left = () => 0;
  const answer = page.request("POST", "/agent", question(chat, save({ "a.txt": "x" })));
  await until(() => app.runs.running.get(chat)?.queued);
  const elsewhere = tempDir();
  fs.renameSync(project, `${project}-old`);
  fs.symlinkSync(elsewhere, project);
  app.runs.slots.left = () => 5;
  app.runs.next();
  assert.equal(last(await answer.finish()).code, "folder_gone");
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

/** Several models answered in copies; what stands in the project now is the person's. */
async function answered(made, files) {
  const { server, page, chat } = made;
  const { turn } = last(await page.ask("POST", "/agent", question(chat, save(files), both)));
  const [first] = helpersOf(turn);
  return { turn, first, changes: `/agent/chats/${first.id}/changes`, pick: () => page.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer: first.id }), list: async () => (await server.ask("GET", `/agent/chats/${first.id}/changes`)).json };
}

test("a chat that lost its project shows its own changes and nothing of what lies there now", async (t) => {
  const made = await setup(t);
  const { server, project, chat } = made;
  fs.writeFileSync(path.join(project, "b.txt"), "before\n");
  const { changes, list } = await answered(made, { "a.txt": "answer\n", "b.txt": "answer\n" });
  await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" });
  for (const name of ["a.txt", "b.txt"]) fs.writeFileSync(path.join(project, name), "secret\n");
  assert.deepEqual((await list()).files.map(({ path: name, kind, added, removed }) => [name, kind, added, removed]), [["a.txt", "added", 1, 0], ["b.txt", "changed", 1, 1]]);
  for (const [name, lines] of [["a.txt", [["+", "answer"]]], ["b.txt", [["-", "before"], ["+", "answer"]]]]) {
    assert.deepEqual((await server.ask("POST", `${changes}/look`, { path: name })).json.lines, lines);
  }
});

test("another folder at the place of the project gets nothing of the answers, and nobody hears of it", posix, async (t) => {
  const made = await setup(t);
  const { project, app, chat } = made;
  const { first, pick, list } = await answered(made, { "a.txt": "answer\n" });
  await pick();
  assert.deepEqual((await app.runs.projects.missing(chat)).folders, [app.store.get(first.id).folder]);
  fs.renameSync(project, `${project}-old`);
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "a.txt"), "secret\n");
  assert.equal(await app.runs.projects.missing(chat), null);
  assert.deepEqual((await list()).files.map(({ path: name, kind }) => [name, kind]), [["a.txt", "added"]], "compared with its own beginning");
  assert.ok(app.store.get(first.id).copy, "it stays with the answer");
});

test("only the answer that was chosen is ever read by the next one, whatever the page says", posix, async (t) => {
  const made = await setup(t);
  const { page, app, drivers, chat } = made;
  const { first } = await answered(made, { "a.txt": "answer\n" });
  const elsewhere = tempDir();
  await page.ask("POST", "/agent", question(chat, "Hello", { model_id: "plan:claude:sonnet", reads: [elsewhere], missing: { folders: [elsewhere] } }));
  assert.deepEqual(drivers.claude.log.at(-1).reads, [], "nobody chose one yet");
  // The folder of the copy leads elsewhere by now.
  const other = await answered({ ...made, chat }, { "a.txt": "again\n" });
  await other.pick();
  const { folder } = app.store.get(other.first.id);
  fs.renameSync(folder, `${folder}-old`);
  fs.symlinkSync(elsewhere, folder);
  await page.ask("POST", "/agent", question(chat, "Hello"));
  assert.deepEqual(drivers.claude.log.at(-1).reads, []);
  assert.ok(first.id);
});

test("a yes to a helper counts only while the project and the device are what they were", posix, async (t) => {
  const { page, app, browser, drivers, project, chat } = await setup(t);
  app.runs.known = { at: Date.now(), value: { memory: "I like tea." } };
  const answer = page.request("POST", "/agent", question(chat, hand("slow")));
  await until(() => drivers.claude.log.length === 2 && answer.text().includes("helpers"));
  const [, { there, instructions }] = drivers.claude.log;
  assert.deepEqual([there(), /I like tea/.test(instructions)], [true, false]);
  fs.renameSync(project, `${project}-old`);
  fs.mkdirSync(project);
  assert.equal(there(), false);
  fs.rmdirSync(project);
  fs.renameSync(`${project}-old`, project);
  assert.equal(there(), true);
  app.access.onLess = () => {};
  app.access.removeDevice(browser.id);
  assert.equal(there(), false);
  app.runs.stopAll();
  await answer.finish();
});

test("one of several says yes only while its copy and the project are what they were", posix, async (t) => {
  const { page, app, drivers, project, chat } = await setup(t);
  const answer = page.request("POST", "/agent", question(chat, "slow", both));
  await until(() => drivers.claude.log.length === 1);
  const [{ there, workspace }] = drivers.claude.log;
  assert.deepEqual([there(), workspace === project], [true, false]);
  for (const folder of [project, workspace]) {
    fs.renameSync(folder, `${folder}-old`);
    fs.mkdirSync(folder);
    assert.equal(there(), false, folder);
    fs.rmdirSync(folder);
    fs.renameSync(`${folder}-old`, folder);
    assert.equal(there(), true, folder);
  }
  app.runs.stopAll();
  await answer.finish();
});

test("nobody beside a chat works in another folder than the one it was asked in", posix, async (t) => {
  for (const [words, more] of [["Hello", both], [hand("Hello"), {}]]) {
    const { page, app, drivers, project, chat } = await setup(t);
    const { start } = app.runs;
    // The folder is exchanged right before the one beside the chat begins.
    app.runs.start = function (id, options) {
      if (options.parent && !fs.existsSync(`${project}-old`)) {
        fs.renameSync(project, `${project}-old`);
        fs.mkdirSync(project);
        fs.writeFileSync(path.join(project, "mine.txt"), "secret\n");
      }
      return start.call(this, id, options);
    };
    await page.ask("POST", "/agent", question(chat, words, more));
    assert.equal([...drivers.claude.log, ...drivers.chatgpt.log].filter(({ tools }) => !tools).length, 0, "never asked");
    assert.deepEqual(fs.readdirSync(project), ["mine.txt"]);
  }
});
