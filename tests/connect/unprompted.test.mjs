/** What begins by itself (a task at its time, a try at failed checks, an answer that goes on after a limit) is never the word of the person: it chooses nothing, takes nothing back and pushes nothing aside that is still open to them. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { FakeServer, newChat, question, until } from "./helpers.mjs";
import { HOUR, MORNING, daily, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";

const OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";
const DAY = 24 * HOUR;
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.invalid", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.invalid" };
const all = (...ids) => ({ models: ids.map((model_id) => ({ model_id, reasoning_effort: "default" })) });
const answersOf = (turn) => turn.agent_activity.find((item) => item.name === "ask_several").helpers;
const news = (server) => server.said.filter(({ t }) => t === "news").map(({ kind }) => kind);

/** A chat of the person's and a task that runs in it. `say` is a message of theirs. */
async function setup(t, { text = "hi", more = {}, task = {}, project = { id: "", access: "own" }, folder = false, ...options } = {}) {
  const made = await planner(t, { server: await FakeServer.open(t, { greeting: { news: true, planned_news: true } }), ...options });
  const { server, browser } = made;
  const chat = await newChat(server);
  const where = folder ? { id: made.folder, access: "all" } : project;
  const say = (words, given = {}) => browser.send(server, "POST /agent", question(chat, words, { project: where, ...given }));
  await say(text, more);
  const turns = async () => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
  const planned = await made.plan({ chat, project: where, ...task });
  assert.equal(planned.status, 201, planned.text);
  const copies = () => answersOf(made.app.store.turn(chat, 1)).map(({ id }) => fs.existsSync(path.join(made.app.store.get(id)?.folder || "/nowhere", "ergebnis.csv")));
  return { ...made, chat, where, say, turns, id: planned.json.task.id, copies, done: (count) => until(async () => { const { runs } = await made.only(); return runs.length === count && runs[0].state === "done"; }) };
}

test("a task waits while the person has not chosen between several answers, and runs once they have", async (t) => {
  const one = await setup(t, { text: "file", more: all(OPUS, GPT) });
  const [turn] = await one.turns();
  one.go(MORNING);
  await until(() => one.app.planned.tasks.get(one.id).waits?.code === "undecided");
  assert.equal((await one.turns()).length, 1);
  assert.equal(one.app.store.turn(one.chat, 1).agent_settings.picked, undefined);
  assert.deepEqual(one.copies(), [true, true], "what each of them made is there");
  const [, second] = answersOf(turn);
  assert.equal((await one.server.ask("POST", `/agent/chats/${one.chat}/turns/${turn.id}/pick`, { answer: second.id })).status, 200);
  one.go(MORNING + 60_000);
  await one.done(1);
  assert.equal(one.app.store.turn(one.chat, 1).agent_settings.picked, second.id);
});

test("two hours later it is missed and says why, on the page and in the news", async (t) => {
  const one = await setup(t, { text: "file", more: all(OPUS, GPT) });
  one.go(MORNING);
  await until(() => one.app.planned.tasks.get(one.id).waits?.code);
  one.go(MORNING + 2 * HOUR + 1000);
  const { runs: [run], enabled } = await one.settled("missed");
  assert.deepEqual([run.code, enabled], ["undecided", true]);
  await until(() => news(one.server).includes("undecided"));
  assert.equal((await one.turns()).length, 1);
  // The next day it is the same again, and one word a day is enough.
  assert.equal(news(one.server).filter((kind) => kind === "undecided").length, 1);
});

test("run now chooses nothing either", async (t) => {
  const one = await setup(t, { text: "file", more: all(OPUS, GPT) });
  const { status, json } = await one.browser.send(one.server, `POST /planned/${one.id}/run`, { request: "click" });
  assert.deepEqual([status, json.code], [409, "undecided"]);
  assert.deepEqual(one.copies(), [true, true]);
});

test("where none of several models answered there is nothing to choose, and the task runs", async (t) => {
  const one = await setup(t, { text: "crash", more: all(OPUS, GPT) });
  one.go(MORNING);
  await one.done(1);
});

test("a start by itself never chooses, whoever asks for it", async (t) => {
  const one = await setup(t, { text: "file", more: all(OPUS, GPT) });
  const { app, chat } = one;
  app.runs.open = () => "";
  one.go(MORNING);
  await one.done(1);
  assert.equal(app.store.turn(chat, 1).agent_settings.picked, undefined);
  assert.deepEqual(one.copies(), [true, true]);
});

test("a task does not take back what is to go on after a limit: it waits, and is missed with that reason", async (t) => {
  const one = await setup(t, { text: "limit", task: { model_id: GPT } });
  const [turn] = await one.turns();
  assert.equal(turn.agent_failure.code, "limit_reached");
  assert.equal((await one.browser.send(one.server, `POST /agent/chats/${one.chat}/later`, { turn: turn.id, question: "Go on.", timezone: "Europe/Berlin" })).status, 200);
  one.go(MORNING);
  await until(() => one.app.planned.tasks.get(one.id).waits?.code === "goes_on");
  one.go(MORNING + 2 * HOUR + 1000);
  assert.equal((await one.settled("missed")).runs[0].code, "goes_on");
  assert.equal(one.app.later.turnOf(one.chat), turn.id);
  await until(() => news(one.server).includes("goes_on"));
  // Taken back by the person the next one runs as ever.
  await one.server.ask("DELETE", `/agent/chats/${one.chat}/later`);
  one.go(MORNING + DAY);
  await until(async () => (await one.only()).runs[0].state === "done");
});

test("where nothing was ordered a task runs after an answer that was cut off", async (t) => {
  const one = await setup(t, { text: "limit", task: { model_id: GPT } });
  one.go(MORNING);
  await one.done(1);
});

test("a task with less access leaves the chat what the person gave it, and other tasks theirs", async (t) => {
  const one = await setup(t, { folder: true });
  const other = await one.plan({ chat: one.chat, project: { id: one.folder, access: "own" }, when: { ...daily, time: "09:00" }, text: "slow look" });
  assert.equal(other.status, 201, other.text);
  one.go(MORNING);
  await until(() => one.app.planned.tasks.get(one.id).runs[0]?.state === "done");
  one.go(MORNING + HOUR);
  const less = () => one.app.planned.tasks.get(other.json.task.id).runs[0];
  await until(() => less()?.state === "running" && one.app.runs.running.get(one.chat)?.folder);
  assert.equal(one.app.store.get(one.chat).project.access, "own", "while it runs nothing in the chat may more");
  one.app.enforce();
  assert.equal(one.app.planned.tasks.get(one.id).enabled, true);
  await until(() => less().state === "done");
  assert.equal(one.app.store.get(one.chat).project.access, "all");
});

test("what the person takes from the chat while a task runs stays taken", async (t) => {
  const one = await setup(t, { folder: true });
  const { json: { task } } = await one.plan({ chat: one.chat, project: { id: one.folder, access: "folder" }, when: { ...daily, time: "09:00" }, text: "slow look" });
  await one.change(one.id, { enabled: false });
  one.go(MORNING + HOUR);
  await until(() => one.app.runs.running.get(one.chat)?.folder);
  await one.server.ask("PATCH", `/chats/${one.chat}/access`, { access: "own" });
  await until(() => one.app.runs.idle);
  assert.equal(one.app.store.get(one.chat).project.access, "own");
  one.app.enforce();
  assert.equal(one.app.planned.tasks.get(task.id).off, "access_changed");
});

test("a run with nothing new leaves an answer the person has not read unread", async (t) => {
  const one = await setup(t);
  const quiet = `use ${JSON.stringify([["nothing_new", {}]])}`;
  assert.equal((await one.change(one.id, { only_news: true })).status, 200);
  one.go(MORNING);
  await one.done(1);
  const unread = () => one.app.store.get(one.chat).unseen;
  assert.equal(unread().state, "done");
  await one.change(one.id, { text: quiet });
  one.go(MORNING + DAY);
  await one.done(2);
  const { runs: [run] } = await one.only();
  assert.equal(run.quiet, true);
  assert.equal(unread()?.state, "done");
  assert.equal(news(one.server).filter((kind) => kind === "done").length, 1);
  // The page says which answer it shows last.
  await one.server.ask("POST", `/chats/${one.chat}/seen`, { turn: run.turn });
  assert.equal(unread(), null);
  one.go(MORNING + 2 * DAY);
  await one.done(3);
  assert.equal(unread(), null, "read is read");
});

test("a task does not cut off the reviewer of an answer that is still to be mended", async (t) => {
  const one = await setup(t);
  one.drivers.claude.mends = "pause";
  const answer = one.say("again", { check: { source: "other", model_id: GPT, findings_to_agent: true } });
  await answer;
  const mending = () => [...one.app.runs.running.values()].find((run) => run.chat === one.chat && run.mending);
  await until(mending);
  one.go(MORNING);
  await until(() => one.app.planned.tasks.get(one.id).waits?.code === "busy");
  assert.ok(mending());
  one.drivers.claude.mends = "";
  const { chat, request } = mending();
  one.app.runs.stop(chat, request);
  await until(() => !mending());
  one.go(MORNING + 60_000);
  await one.done(1);
});



test("a run with nothing new leaves a chat that was put away where it is, one with news brings it back", async (t) => {
  const one = await setup(t, { task: { only_news: true } });
  const put = () => one.server.ask("PATCH", `/bookmarks/${one.chat}/archive`, { archived: true });
  const away = async () => (await one.server.ask("GET", "/bookmarks/archived")).json.bookmarks.length === 1;
  one.go(MORNING);
  await one.done(1);
  await one.change(one.id, { text: `use ${JSON.stringify([["nothing_new", {}]])}` });
  await put();
  one.go(MORNING + DAY);
  await one.done(2);
  assert.equal(await away(), true);
  await one.change(one.id, { text: "hi" });
  one.go(MORNING + 2 * DAY);
  await one.done(3);
  assert.equal(await away(), false);
});

test("a branch that is being read over stays away with its chat", async (t) => {
  const one = await setup(t, { folder: true });
  const git = (...args) => execFileSync("git", args, { cwd: one.project, env: ENV });
  git("init", "-q", "-b", "main");
  git("commit", "-qm", "Anfang", "--allow-empty");
  git("switch", "-qc", "feat/x");
  fs.writeFileSync(path.join(one.project, "price.js"), "1;\n");
  await one.say("hi");
  one.go(MORNING - 1);
  let read = null;
  one.drivers.chatgpt.before = () => new Promise((resolve) => { read = resolve; });
  const asked = await one.browser.send(one.server, `POST /agent/chats/${one.chat}/git/review`, { model_id: GPT, client_request_id: "whole-1" });
  assert.equal(asked.json.status, "running", asked.text);
  await until(() => read);
  await one.server.ask("PATCH", `/bookmarks/${one.chat}/archive`, { archived: true });
  one.drivers.chatgpt.before = null;
  read();
  await until(() => one.app.runs.idle);
  assert.ok(one.app.store.get(one.chat).archived_at);
  assert.equal((await one.browser.send(one.server, `POST /agent/chats/${one.chat}/git`, {})).json.repositories[0].review.whole.chat, one.chat, "what was found is there");
});

test("a run that began by itself says which model the person asked last", async (t) => {
  const one = await setup(t, { more: { model_id: OPUS, reasoning_effort: "high" }, task: { model_id: GPT } });
  const chosen = async () => (await one.turns()).map(({ agent_settings: { selection, chosen: theirs } }) => [selection.model_id, theirs?.model_id, theirs?.reasoning_effort]);
  one.go(MORNING);
  await one.done(1);
  one.go(MORNING + DAY);
  await one.done(2);
  assert.deepEqual(await chosen(), [[OPUS, undefined, undefined], [GPT, OPUS, "high"], [GPT, OPUS, "high"]]);
  await one.say("hi", { model_id: GPT });
  assert.equal((await chosen()).at(-1)[1], undefined, "their own word is the newest");
});
