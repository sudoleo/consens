/** Questions an answer leaves to the person (connect/questions.mjs): they belong to the chat, stay until they are settled, and are never answered twice. */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { asText, closing, kept, leave, openIn, questionsNote, readAnswers, shownOpen, spoken } from "../../connect/questions.mjs";
import { FakeServer, granted, newChat, question, until } from "./helpers.mjs";

const MAC = { question: "Schutz auch für Mac live?", options: ["Nein", "Ja"], recommended: "Ja" };
const ICON = { question: "Welches Symbol?", options: ["Stern", "Nadel"] };
const none = { add: [], withdraw: [] };
const news = (server) => server.said.filter(({ t }) => t === "news").map(({ chat, kind }) => [chat, kind]);

async function setup(t, { letters = { settles: 0, again: 30 }, ...options } = {}) {
  const server = await FakeServer.open(t, { greeting: { news: true } });
  const made = await granted(t, { server, letters, ...options });
  const { app, browser, folder, drivers } = made;
  app.runs.news.short = 0;
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project: { id: folder, access: "folder" }, ...more }));
  const use = (chat, tools, more) => say(chat, `use ${JSON.stringify(tools)}`, more);
  const ask = (chat, questions, more) => use(chat, [["leave_questions", { questions }]], more);
  const turns = async (chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
  const row = async (chat) => (await server.ask("GET", "/bookmarks")).json.bookmarks.find(({ id }) => id === chat);
  const open = async (chat) => (await row(chat)).questions || [];
  const quiet = () => until(() => !app.runs.running.size && !app.letters.waking.size && !app.letters.timers.size && !app.coordination.bringing.size);
  const heard = () => drivers.claude.log.map(({ text }) => text);
  return { ...made, server, say, use, ask, turns, row, open, quiet, heard };
}

test("what a model may leave: few, short, at most one recommended, which comes first", () => {
  const { add } = leave({}, none, { questions: [MAC, ICON] });
  assert.deepEqual(add.map(({ id: _id, ...one }) => one), [{ question: MAC.question, options: ["Ja", "Nein"], recommended: true }, ICON]);
  const wrong = [
    [{ questions: [{ question: "", options: ["a", "b"] }] }, /1 to 240 characters/],
    [{ questions: [{ question: "Q", options: ["a"] }] }, /2 to 4 options/],
    [{ questions: [{ question: "Q", options: ["a", "b", "c", "d", "e"] }] }, /2 to 4 options/],
    [{ questions: [{ question: "Q", options: ["x".repeat(81), "b"] }] }, /at most 80/],
    [{ questions: [{ question: "Q", options: ["Ja", "ja "] }] }, /have to differ/],
    [{ questions: [{ ...MAC, recommended: "Vielleicht" }] }, /one of the options/],
    [{ questions: [MAC, MAC] }, /once/],
    [{ questions: [1, 2, 3, 4].map((n) => ({ question: `Q${n}`, options: ["a", "b"] })) }, /At most 3 questions/],
    [{}, /Give `questions`/], [{ withdraw: ["00000000"] }, /No question with the id/], [{ questions: "x" }, /a list/],
  ];
  for (const [input, reason] of wrong) assert.match(leave({}, none, input), reason);
});

test("new ones join those that are open, the same wording replaces, and a fourth has to make room", () => {
  const turn = { id: "t1" };
  const chat = kept({ id: "c" }, turn, leave({}, none, { questions: [MAC, ICON] }));
  const [mac, icon] = openIn(chat);
  const again = kept(chat, { id: "t2" }, leave(chat, none, { questions: [{ ...MAC, options: ["Später", "Ja"], recommended: undefined }] }));
  assert.deepEqual(openIn(again).map(({ question: text, options, turn: from }) => [text, options, from]), [[ICON.question, ICON.options, "t1"], [MAC.question, ["Später", "Ja"], "t2"]]);
  const more = ["Q1", "Q2"].map((text) => ({ question: text, options: ["a", "b"] }));
  assert.match(leave(chat, none, { questions: more }), new RegExp(`this would make 4.*${mac.id}.*${icon.id}`));
  const swapped = kept(chat, { id: "t2" }, leave(chat, none, { questions: more, withdraw: [mac.id] }));
  assert.deepEqual(openIn(swapped).map(({ question: text }) => text), [ICON.question, "Q1", "Q2"]);
  // Two calls in one answer count together.
  const first = leave({}, none, { questions: [MAC] }), second = leave({}, first, { questions: [ICON] });
  assert.equal(second.add.length, 2);
  assert.equal(leave({}, second, { withdraw: [second.add[0].id] }).add.length, 1);
});

test("a tap settles its own question, and whatever else is written none", () => {
  const chat = kept({ id: "c" }, { id: "t" }, leave({}, none, { questions: [MAC, ICON] }));
  const [mac, icon] = openIn(chat);
  assert.deepEqual(openIn(spoken(chat).chat), [mac, icon]);
  assert.deepEqual(openIn(spoken(chat, [mac.id]).chat), [icon]);
  assert.match(questionsNote(spoken(chat).told), new RegExp(`Still open.*${mac.id}.*${icon.id}.*withdraw it with`));
  assert.match(questionsNote(spoken(chat, [mac.id]).told), new RegExp(`Still open to the person from before: ${icon.id} "Welches Symbol\\?"`));
  assert.equal(questionsNote(spoken({}).told), "");
  const shut = closing(chat, [mac.id], true);
  assert.deepEqual(shownOpen(shut).map(({ id }) => id), [icon.id]);
  assert.deepEqual(shownOpen(closing(shut, [mac.id], false)).map(({ id }) => id), [mac.id, icon.id]);
  assert.match(questionsNote(spoken(shut, [icon.id]).told), /closed without an answer: "Schutz/);
  assert.equal(closing(chat, ["00000000"], true), null);
  for (const nothing of [{ ...chat, temporary: true }, { ...chat, parent: {} }]) assert.deepEqual(shownOpen(nothing), []);
});

test("answers are ids and nothing else", () => {
  assert.equal(readAnswers(undefined), null);
  assert.deepEqual(readAnswers(["0123abcd"]), ["0123abcd"]);
  for (const wrong of [null, [], "0123abcd", ["../x"], ["0123abcd", "0123abcd"], Array(4).fill("0123abcd")]) assert.equal(readAnswers(wrong), false);
});

test("the answer keeps its questions as text, for whoever cannot show them", () => {
  // app/services/agent_questions.py writes the same (tests/test_agent_questions.py).
  const { questions, ...texts } = JSON.parse(fs.readFileSync(new URL("../fixtures/open_questions.json", import.meta.url), "utf8"));
  for (const [language, text] of Object.entries(texts)) assert.equal(asText(questions, language), text);
});

test("they stand in the answer, the list and a message, and go once one is tapped", async (t) => {
  const { server, app, ask, say, use, turns, open, heard } = await setup(t);
  const chat = await newChat(server);
  await ask(chat, [MAC, ICON]);
  const [turn] = await turns(chat), [mac, icon] = await open(chat);
  assert.match(turn.assistant_response, /these stand under it: [0-9a-f]{8} "Schutz auch für Mac live\?"/, "what the model heard");
  assert.ok(turn.assistant_response.endsWith(turn.open_questions.text));
  assert.deepEqual(turn.open_questions.ids, [mac.id, icon.id]);
  assert.deepEqual([mac.options, mac.recommended, icon.recommended], [["Ja", "Nein"], true, undefined]);
  assert.equal(app.store.get(chat).unseen.state, "done", "an open question is no state of the answer");
  await until(() => news(server).length);
  assert.deepEqual(news(server), [[chat, "waiting"]]);

  await server.ask("POST", `/chats/${chat}/seen`, { turn: turn.id });
  assert.equal((await open(chat)).length, 2, "reading it settles nothing");

  await say(chat, "Ja, Mac.", { answers: [mac.id] });
  assert.deepEqual((await open(chat)).map(({ id }) => id), [icon.id]);
  assert.match(heard().at(-1), new RegExp(`Ja, Mac\\.[^]*Still open to the person from before: ${icon.id}`));
  assert.deepEqual((await turns(chat))[1].agent_settings.answers, [mac.id]);
  assert.deepEqual(news(server).filter(([, kind]) => kind === "over"), []);

  // Something else altogether: nobody loses the question by it, and the model hears that it is open.
  await say(chat, "Mach mal das Logo größer");
  assert.deepEqual((await open(chat)).map(({ id }) => id), [icon.id]);
  assert.match(heard().at(-1), new RegExp(`Logo größer[^]*Still open to the person from before: ${icon.id}[^]*withdraw it`));
  // Answered in passing: the model takes it back, and the sign goes with the end of that answer.
  await use(chat, [["leave_questions", { withdraw: [icon.id] }]]);
  assert.deepEqual(await open(chat), []);
  await until(() => news(server).some(([, kind]) => kind === "over"));
});

test("an answer never goes out twice, and a failed one can be sent again", async (t) => {
  const { server, ask, say, turns, open } = await setup(t);
  const chat = await newChat(server);
  await ask(chat, [MAC]);
  const [mac] = await open(chat);
  await say(chat, "crash", { answers: [mac.id] });
  assert.equal((await turns(chat)).at(-1).status, "failed");
  assert.deepEqual(await open(chat), []);
  await say(chat, "Ja", { answers: [mac.id] });
  assert.equal((await turns(chat)).at(-1).status, "completed");
  const twice = await say(chat, "Ja", { answers: [mac.id] });
  assert.deepEqual([twice.status, twice.json.code], [409, "questions_changed"]);
  assert.equal((await turns(chat)).length, 3);
  assert.equal((await say(chat, "Ja", { answers: ["nope"] })).status, 422);
});

test("closing one and taking that back, until the next message tells the model", async (t) => {
  const { server, app, ask, say, open, heard } = await setup(t);
  const chat = await newChat(server);
  await ask(chat, [MAC, ICON]);
  const [mac, icon] = await open(chat);
  const close = (ids, closed) => server.ask("POST", `/agent/chats/${chat}/questions`, { ids, closed });
  const shut = await close([mac.id], true);
  assert.deepEqual(shut.json.bookmark.questions.map(({ id }) => id), [icon.id]);
  assert.equal((await close([mac.id], false)).json.bookmark.questions.length, 2);
  await close([mac.id], true);
  await say(chat, "Nadel", { answers: [icon.id] });
  assert.match(heard().at(-1), /closed without an answer: "Schutz auch/);
  assert.equal(app.store.get(chat).questions, undefined);
  assert.equal((await close([mac.id], false)).status, 409);
  assert.equal((await close(["x"], true)).status, 422);
});

test("said into a running answer it is settled at once, for good once read, and open again where nobody read it", async (t) => {
  const { server, app, ask, browser, folder, open } = await setup(t);
  const chat = await newChat(server);
  await ask(chat, [MAC, ICON]);
  const [mac, icon] = await open(chat);
  const body = question(chat, "hush", { project: { id: folder, access: "folder" }, answers: [icon.id] });
  const answer = browser.send(server, "POST /agent", body);
  await until(() => app.runs.running.get(chat)?.session);
  const notes = `/agent/chats/${chat}/requests/${body.client_request_id}/notes`, id = "ab".repeat(6);
  const note = { text: "Ja", note_id: id, answers: [mac.id] };
  assert.equal((await browser.send(server, `POST ${notes}`, note)).status, 200);
  assert.deepEqual(await open(chat), []);
  const other = await browser.send(server, `POST ${notes}`, { ...note, note_id: "cd".repeat(6) });
  assert.deepEqual([other.status, other.json.code], [409, "questions_changed"]);
  assert.equal((await browser.send(server, `POST ${notes}`, note)).status, 200, "the same message once more is no second answer");
  const run = app.runs.running.get(chat);
  assert.equal((await server.ask("DELETE", `${notes}/${id}`)).status, 200);
  assert.deepEqual((await open(chat)).map((one) => one.id), [mac.id], "taken back before the model read it");
  // Other words leave it open, also once they are read.
  assert.equal((await browser.send(server, `POST ${notes}`, { text: "Mach mal das Logo größer", note_id: "12".repeat(6) })).status, 200);
  app.runs.delivered(run, "12".repeat(6));
  assert.deepEqual((await open(chat)).map((one) => one.id), [mac.id]);
  assert.equal((await browser.send(server, `POST ${notes}`, { ...note, note_id: "ef".repeat(6) })).status, 200);
  assert.deepEqual(await open(chat), []);
  app.runs.delivered(run, "ef".repeat(6));
  assert.equal(app.store.get(chat).questions, undefined);
  app.runs.stop(chat, body.client_request_id);
  await answer;

  await ask(chat, [MAC]);
  const next = question(chat, "hush", { project: { id: folder, access: "folder" }, resume: false, answers: (await open(chat)).map((one) => one.id) });
  app.store.keep({ ...app.store.get(chat), questions: [...app.store.get(chat).questions, { id: "0123abcd", ...ICON }] });
  const running = browser.send(server, "POST /agent", next);
  await until(() => app.runs.running.get(chat)?.session);
  await browser.send(server, `POST /agent/chats/${chat}/requests/${next.client_request_id}/notes`, { text: "Nadel", note_id: id, answers: ["0123abcd"] });
  assert.deepEqual(await open(chat), []);
  app.runs.stop(chat, next.client_request_id);
  await running;
  assert.deepEqual((await open(chat)).map((one) => one.id), ["0123abcd"], "nobody read it");
});

test("a Stop leaves no questions, and a chat that began by itself keeps those from before", async (t) => {
  const { server, app, ask, browser, folder, open, turns } = await setup(t);
  const chat = await newChat(server);
  await ask(chat, [MAC]);
  const body = question(chat, "hush", { project: { id: folder, access: "folder" }, answers: [(await open(chat))[0].id] });
  const answer = browser.send(server, "POST /agent", body);
  const run = await until(() => { const found = app.runs.running.get(chat); return found?.entry && found.begun !== undefined && found; });
  const said = app.runs.questions.call(run.entry, "leave_questions", { questions: [ICON] }, { aborted: false });
  assert.match(said.parts[0], /When your answer ends/);
  app.runs.stop(chat, body.client_request_id);
  await answer;
  assert.deepEqual(await open(chat), []);
  assert.equal((await turns(chat)).at(-1).open_questions, undefined);
});

test("a task brings its question to the project chat, which asks the person; its tasks' reports leave it open", async (t) => {
  const { server, app, say, use, ask, open, quiet, heard, turns } = await setup(t);
  const main = await newChat(server);
  await say(main, "coordinate", { coordinates: true });
  await use(main, [["start_chat", { title: "Mac", task: `use ${JSON.stringify([["leave_questions", { questions: [MAC] }]])}` }], ["leave_questions", { questions: [ICON] }]]);
  await quiet();
  const task = [...app.store.chats.values()].find((chat) => chat.started_by);
  assert.equal(app.runs.questions.able(task), false);
  assert.deepEqual(await open(task.id), []);
  assert.equal((await open(main)).length, 1, "the report woke it and left the question open");
  assert.equal((await turns(main)).length, 3);
  assert.match(heard().find((text) => text.startsWith("[Written by the app")), /Still open to the person from before[^]*withdraw it with/);
  assert.deepEqual(news(server).filter(([chat]) => chat === task.id), []);
  // Once the person talks to the task themselves it asks them itself.
  await ask(task.id, [MAC]);
  assert.equal((await open(task.id)).length, 1);
});

test("a page that was away hears who needs the person and who no longer does", async (t) => {
  const { server, app, ask, say, open } = await setup(t);
  const chat = await newChat(server);
  await ask(chat, [MAC]);
  await server.ask("POST", `/chats/${chat}/seen`, { turn: app.store.get(chat).turns.at(-1) });
  const first = async () => {
    const stream = app.tasks?.stream || app.runs.tasks.stream;
    const follower = { dirty: new Set(), projects: new Set(), rows: new Set(), suggested: new Set(), left: false };
    const frames = stream.call(app.runs.tasks, follower);
    const { value } = await frames.next();
    follower.left = true;
    await frames.return();
    return JSON.parse(value.split("data: ")[1]);
  };
  const shown = await first();
  assert.deepEqual([shown.asking, shown.rows.map(({ id, questions }) => [id, questions.length])], [[chat], [[chat, 1]]]);
  await say(chat, "Ja", { answers: [(await open(chat))[0].id] });
  assert.deepEqual((await first()).asking, []);
});
