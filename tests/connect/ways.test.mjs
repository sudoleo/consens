/**
 * Every way in that changes something, and what it needs: in a chat that has
 * worked in a folder of the person's, whatever uses the plan or begins work
 * needs an approved browser. A new route fails here until it is on one of the
 * two lists.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { granted, newChat, question, until } from "./helpers.mjs";

const ID = "a".repeat(32), PROJECT = "b".repeat(16);
const daily = { every: "daily", time: "08:00" };

/** What is sent unsigned, as the page would send it: `chat` has an answer, `cut` one that was cut off, `side` is beside `chat`. */
const SIGNED = {
  "POST /doctor/repair": () => ["/doctor/repair", { id: "service" }],
  "POST /recovery": () => ["/recovery", { wait: true }],
  "POST /usage/history": () => ["/usage/history", { plan: "claude", on: true }],
  "POST /agent": ({ chat, folder }) => ["/agent", question(chat, "go on", { project: { id: folder, access: "folder" } })],
  "POST /chats/warm": ({ chat, folder }) => ["/chats/warm", { chat_id: chat, model_id: "plan:claude:opus", project: { id: folder, access: "folder" } }],
  "POST /agent/chats/:id/resume": ({ cut, broken }) => [`/agent/chats/${cut}/resume`, { client_request_id: "go-1", question: "Go on", turn: broken }],
  "POST /agent/chats/:id/later": ({ cut, broken }) => [`/agent/chats/${cut}/later`, { turn: broken, question: "Go on" }],
  "POST /later": () => ["/later", { auto: true, lang: "en" }],
  "POST /load/easy": () => ["/load/easy", { on: true }], // Off needs none: easy.test.mjs
  "POST /fast": () => ["/fast", { on: true }], // Off needs none: fast.test.mjs
  "POST /computer": () => ["/computer", { on: true }], // Off needs none: computer.test.mjs
  "POST /balance": () => ["/balance", { on: true, lang: "en" }], // Conversations can go to another provider from then on. Off needs none: balancer.test.mjs
  "POST /schedules": () => ["/schedules", {}],
  "POST /schedules/open": () => ["/schedules/open", { task: PROJECT, run: PROJECT }],
  "POST /planned": () => ["/planned", { id: ID, text: "hi", when: daily, project: { id: "", access: "own" }, model_id: "plan:claude:opus", reasoning_effort: "default" }],
  "PATCH /planned/:id": ({ task }) => [`/planned/${task}`, { text: "something else" }],
  "POST /planned/:id/run": ({ task }) => [`/planned/${task}/run`, { request: "run-1" }],
  "POST /providers/:id/install": () => ["/providers/gemini/install", {}],
  "POST /providers/gemini/login": () => ["/providers/gemini/login", {}],
  "POST /providers/claude/login": () => ["/providers/claude/login", {}],
  "POST /agent/chats/:id/shorten": ({ chat }) => [`/agent/chats/${chat}/shorten`, { client_request_id: "short-1" }],
  "POST /agent/chats/:id/turns/:id/undo": ({ chat, turn }) => [`/agent/chats/${chat}/turns/${turn}/undo`, { back: false }],
  "POST /agent/chats/:id/copy/take": ({ chat }) => [`/agent/chats/${chat}/copy/take`, {}],
  "POST /agent/chats/:id/copy/back": ({ chat }) => [`/agent/chats/${chat}/copy/back`, { take: ID }],
  "POST /agent/chats/:id/copy/drop": ({ chat }) => [`/agent/chats/${chat}/copy/drop`, {}],
  "POST /agent/chats/:id/copy/merge": ({ chat }) => [`/agent/chats/${chat}/copy/merge`, { shown: { branch: "consens/a", commit: "a".repeat(40), open: 0, into: "main", head: "b".repeat(40), seen: "c".repeat(64) } }],
  "POST /agent/chats/:id/copy/replace": ({ chat }) => [`/agent/chats/${chat}/copy/replace`, {}],
  "POST /agent/chats/:id/folder/open": ({ chat }) => [`/agent/chats/${chat}/folder/open`, {}],
  "POST /agent/chats/:id/git": ({ chat }) => [`/agent/chats/${chat}/git`, {}],
  "POST /agent/chats/:id/git/lines": ({ chat }) => [`/agent/chats/${chat}/git/lines`, { path: "a.txt" }],
  "POST /agent/chats/:id/git/pull": ({ chat }) => [`/agent/chats/${chat}/git/pull`, {}],
  "POST /agent/chats/:id/git/job": ({ chat }) => [`/agent/chats/${chat}/git/job`, { basis: "base", number: 7, job: "a".repeat(64), rerun: "b".repeat(40) }],
  "POST /agent/chats/:id/git/review": ({ chat }) => [`/agent/chats/${chat}/git/review`, { client_request_id: "whole-1", model_id: "plan:claude:opus" }],
  "POST /agent/chats/:id/git/checks": ({ chat }) => [`/agent/chats/${chat}/git/checks`, { on: true, number: 7, words: "Fix it" }],
  "POST /agent/chats/:id/file": ({ chat }) => [`/agent/chats/${chat}/file`, { path: "a.txt" }],
  "POST /agent/chats/:id/projects/:id/open": ({ chat }) => [`/agent/chats/${chat}/projects/${PROJECT}/open`, {}],
  "POST /agent/chats/:id/browser/open": ({ chat }) => [`/agent/chats/${chat}/browser/open`, {}],
  "POST /agent/chats/:id/simulator/open": ({ chat }) => [`/agent/chats/${chat}/simulator/open`, {}],
  "POST /agent/chats/:id/projects/:id/again": ({ chat }) => [`/agent/chats/${chat}/projects/${PROJECT}/again`, {}],
  "POST /access/folders/:id/original": ({ folder }) => [`/access/folders/${folder}/original`, { on: true, consent: 2 }],
  "POST /access/folders/:id/setups": ({ folder }) => [`/access/folders/${folder}/setups`, {}],
  "POST /access/folders/:id/branches": ({ folder }) => [`/access/folders/${folder}/branches`, {}],
  "POST /access/folders/:id/find": ({ folder }) => [`/access/folders/${folder}/find`, { words: "a" }],
  "POST /access/folders/:id/icon": ({ folder }) => [`/access/folders/${folder}/icon`, {}],
  "POST /access/auto": () => ["/access/auto", { on: true }],
  "POST /access/devices": null, // access.test.mjs: signed with the key it asks for.
  "POST /access/tools/:id/login": () => ["/access/tools/abcdef012345/login", { provider: "claude" }],
  "PATCH /chats/:id/auto": ({ chat }) => [`/chats/${chat}/auto`, { on: true }], // Off needs none: full_auto.test.mjs
  "POST /chats/carried": null, // carried.test.mjs: goes on in a chat like this one only signed, and begins no work.
  "POST /agent/chats/:id/requests/:id/notes": null, // together.test.mjs, access.test.mjs
  "POST /agent/chats/:id/turns/:id/pick": null, // together.test.mjs
  "POST /agent/chats/:id/requests/:id/hold": null, // holds.test.mjs, together.test.mjs
};
/** Unsigned, and why that does no harm. */
const OPEN = {
  "POST /bookmarks/search": "reads what the page shows anyway",
  "PATCH /bookmarks/:id/title": "a name",
  "PATCH /bookmarks/:id/pin": "its place in the list",
  "PATCH /bookmarks/:id/archive": "its place in the list",
  "POST /chats": "an empty chat with nothing but its own folder",
  "DELETE /chats/:id": "takes away",
  "POST /chats/:id/seen": "no news any more",
  "DELETE /agent/chats/:id/later": "takes back",
  "POST /usage": "how full the plan is",
  "POST /providers/claude/check": "the same local status as a refresh, without starting a sign-in",
  "POST /providers/chatgpt/login": "the same OpenAI page as the login order on the line, or cancel that attempt",
  "DELETE /planned/:id": "takes away",
  "POST /agent/chats/:id/requests/:id/stop": "ends",
  "POST /agent/chats/:id/requests/:id/start": "lets a question that was asked already begin without waiting for memory",
  "POST /chats/stop": "ends",
  "POST /load": "the size of what the page lists anyway; the names of other programs need a signature (relief.test.mjs)",
  "POST /load/free": "ends what is there again as soon as it is needed",
  "POST /agent/chats/:id/requests/:id/notes/:id/now": "knows only notes that had a signature",
  "DELETE /agent/chats/:id/requests/:id/notes/:id": "takes back",
  "POST /agent/chats/:id/questions": "puts a question out of sight or back; begins no work and answers nothing",
  "POST /agent/chats/:id/branch": "begins no work and may do no more than its chat",
  "POST /agent/chats/:id/side": "begins no work, and its questions need what the chat needs",
  "POST /agent/chats/:id/turns/:id/review": "reads the text and nothing of the computer; what it finds goes on only signed (access.test.mjs)",
  "PATCH /agent/chats/:id/turns/:id/review": "the same with the models of consens",
  "POST /agent/chats/:id/changes/look": "what an answer changed, as the page shows it",
  "POST /agent/chats/:id/find": "names of files where the chat works",
  "POST /agent/chats/:id/projects/:id/close": "ends",
  "POST /agent/chats/:id/projects/:id/stop": "ends",
  "PUT /files/:id/:id": "read only once a message names it, and that says which bytes it means; in a chat the browser vouches for this goes for files of carried messages, too (carried.test.mjs)",
  "POST /access/ask": "a question on the computer's own screen",
  "DELETE /access/devices/:id": "takes away",
  "DELETE /access/folders/:id": "takes away",
  "DELETE /access/tools/:id": "takes away",
  "PATCH /chats/:id/access": "down only",
};
const nameOf = ({ method, pattern }) => `${method} ${pattern.replace(/\((?:\?<\w+>)?\[[^)]*\)/g, ":id")}`;

test("every way that changes something is known, and says whether it needs a signature", async (t) => {
  const { app } = await granted(t);
  const writing = app.api.routes.filter(({ method }) => method !== "GET").map(nameOf);
  assert.deepEqual(writing.sort(), [...Object.keys(SIGNED), ...Object.keys(OPEN)].sort());
});

test("whatever uses the plan or begins work in a chat with the person's files is refused unsigned, and nothing begins", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  const project = { id: folder, access: "folder" };
  const chat = await newChat(server), cut = await newChat(server);
  const { turn } = (await browser.send(server, "POST /agent", question(chat, "full", { project }))).frames.at(-1).data;
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", question(cut, "hush", { project })));
  await until(() => app.runs.running.get(cut)?.begun);
  app.runs.stop(cut, app.runs.running.get(cut).request, "provider_error");
  await answer.finish();
  const { json: { chat_id: side } } = await server.ask("POST", `/agent/chats/${chat}/side`, {});
  const task = "c".repeat(32);
  assert.equal((await browser.send(server, "POST /planned", { id: task, text: "hi", when: daily, project: { id: "", access: "own" }, model_id: "plan:claude:opus", reasoning_effort: "default" })).status, 201);
  const place = { chat, cut, side, folder, task, turn: turn.id, broken: app.store.turn(cut, 1).id };
  const count = () => Object.values(drivers).reduce((sum, { log }) => sum + log.length, 0);
  const before = count();
  for (const [name, asks] of Object.entries({ ...SIGNED, "a question on the side": () => ["/agent", question(side, "why?")] })) {
    if (!asks) continue;
    const { status, json } = await server.ask(name.startsWith("PATCH") ? "PATCH" : "POST", ...asks(place));
    assert.deepEqual([status, json?.code], [403, "proof_required"], name);
  }
  assert.ok(app.runs.idle);
  assert.equal(count(), before);
});
