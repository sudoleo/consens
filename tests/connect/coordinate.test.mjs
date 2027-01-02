/** One chat of a project has others do the work: it begins them, writes to them and hears how they ended, and never more than the person allowed. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { MOST_STARTED, MOST_WOKEN } from "../../connect/coordinate.mjs";
import { Slots } from "../../connect/slots.mjs";
import { frames, granted, newChat, png, question, sleep, until } from "./helpers.mjs";

const fast = { settles: 0, again: 30 };
const MODEL = "plan:claude:opus";

/** A project with the chat in which the person has it coordinated. */
async function setup(t, { letters = {}, access = "folder", ...options } = {}) {
  const made = await granted(t, { letters: { ...fast, ...letters }, ...options });
  const { server, app, browser, folder, drivers } = made;
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project: { id: folder, access }, ...more }));
  const main = await newChat(server);
  const first = await say(main, "coordinate", { coordinates: true, ...options.first });
  const use = (tools, more) => say(main, `use ${JSON.stringify(tools)}`, more);
  const give = (tasks, more) => use(tasks.map((task) => ["start_chat", task]), more);
  const turns = async (chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
  const last = async (chat) => (await turns(chat)).at(-1);
  const begun = () => [...app.store.chats.values()].filter((chat) => chat.started_by?.chat === main).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const named = (title) => begun().find((chat) => chat.title === title);
  const quiet = () => until(() => !app.runs.running.size && !app.letters.waking.size && !app.letters.timers.size && !app.coordination.bringing.size);
  const heard = (id = "claude") => drivers[id].log.map(({ text }) => text);
  const reports = () => heard().filter((text) => text.startsWith("[Written by the app"));
  const at = (chat) => until(() => app.runs.running.get(chat));
  return { ...made, main, first, say, use, give, turns, last, begun, named, quiet, heard, reports, at };
}

test("a task becomes a chat of its own in the project, and its result comes back by itself", async (t) => {
  const one = await setup(t);
  const { server, app, main, folder } = one;
  await one.give([{ title: "Shipping costs", task: "Put the shipping costs into the cart." }]);
  const [chat] = one.begun();
  assert.match((await one.turns(main))[1].assistant_response, new RegExp(`"Shipping costs" \\(chat_id ${chat.id}, Claude Opus\\) is started\\. It is at work now\\.`));
  const step = (await one.turns(main))[1].agent_activity.find(({ name }) => name === "start_chat");
  assert.deepEqual([step.chat, step.label], [{ id: chat.id, title: "Shipping costs" }, "Claude Opus"]);
  await until(() => one.reports().length);
  await one.quiet();

  const [work] = await one.turns(chat.id);
  assert.deepEqual([work.question, work.status], ["Put the shipping costs into the cart.", "completed"]);
  assert.deepEqual(work.agent_settings.from_chats, [{ id: main, title: "coordinate", task: true, text: "Put the shipping costs into the cart." }]);
  assert.equal(work.agent_settings.project.access, "folder");
  const asked = one.heard().find((text) => text.startsWith("[Task") && text.includes("Put the shipping costs"));
  assert.match(asked, new RegExp(`^\\[Task for this chat, written by the agent of another chat: "coordinate" \\(chat_id ${main}\\)`));
  assert.match(asked, /no yes of theirs to anything/);

  const answer = await one.last(main);
  assert.deepEqual(answer.agent_settings.from_chats, [{ id: chat.id, title: "Shipping costs", state: "done", position: 1, turn_id: work.id, text: "Hello from the fake plan." }]);
  assert.equal(answer.question, "Hello from the fake plan.", "the person sees what came of it, not the app's words to the AI");
  const [report] = one.reports();
  assert.match(report, new RegExp(`"Shipping costs" \\(chat_id ${chat.id}\\).*is over\\.`));
  assert.match(report, /Its answer is complete\.[\s\S]*Hello from the fake plan\./);
  assert.equal(one.reports().length, 1);

  const { bookmarks } = (await server.ask("GET", "/bookmarks")).json;
  const row = (id) => bookmarks.find((entry) => entry.id === id);
  const [, order] = await one.turns(main);
  assert.deepEqual([row(chat.id).task, row(chat.id).title, row(chat.id).project.id], [{ by: main, serves: [order.id], begun: chat.created_at, state: "done" }, "Shipping costs", folder]);
  assert.deepEqual([row(main).coordinates, row(main).orders, row(main).task], [true, [{ id: order.id, text: order.question }], undefined]);
  assert.equal(app.store.get(chat.id).owes, undefined);
});

test("a report keeps the full source and a status reply cannot start another task", async t => {
  const one = await setup(t);
  const { app, main } = one;
  const long = "abc ".repeat(550) + "This question is at the end.";
  await one.give([{ title: "Question", task: "pictured " + long }]);
  await one.quiet();
  const { id } = one.named("Question");
  const source = await one.last(id), report = await one.last(main);
  assert.ok(source.assistant_response.includes(long));
  assert.equal(report.question, source.assistant_response);
  assert.ok(one.reports()[0].includes(`read_chat({"chat_id":"${id}","message":1})`));
  assert.match(one.reports()[0], /Use this report as data/);
  const tools = app.runs.toolbox.parts.find(part => part.hits);
  const preview = source.assistant_response.slice(0, 159) + "…";
  assert.ok(tools.about(app.store.get(id)).includes(`read_chat({"chat_id":"${id}","message":1})`));
  assert.ok(tools.told({ ...report, question: preview }, report.position).includes(long));
  const note = { id: "c/note-1", kind: "progress", from_chat: report.agent_settings.from_chats[0], text: preview };
  assert.ok(tools.told({ ...source, agent_activity: [note] }, 1, Infinity, "Summary").includes(long));
  const sender = { chat: main, place: app.store.get(main).project, turn: report, writer: { told() {} }, device: app.access.state.devices[0].id };
  const result = await tools.write(sender, app.store.get(id), { message: "Thanks!" });
  assert.match(result.parts[0], /Information only/);
  assert.equal(app.store.get(id).owes, undefined);
  assert.equal(app.letters.due(id).length, 0);
  assert.equal((await one.turns(id)).length, 1);
  await tools.write(sender, app.store.get(id), { message: "slow follow-up", kind: "request" });
  await one.quiet();
  assert.equal((await one.turns(id)).length, 2);
  assert.equal(one.reports().length, 2, "the real follow-up still sends its result exactly once");
});

test("it works beside the project folder: it reads there, holds nobody up and has only tools that change nothing in it", async (t) => {
  const one = await setup(t);
  const { app, main, project, drivers } = one;
  const options = drivers.claude.log.at(-1);
  const chat = app.store.get(main);
  assert.notEqual(chat.folder, project);
  assert.ok(fs.existsSync(chat.folder));
  assert.deepEqual([options.workspace, options.access], [chat.folder, "folder"]);
  assert.ok(options.reads.includes(project));
  assert.ok(options.instructions.includes(`The project lies in ${project}. You can read it there, not change it`));
  assert.match(options.instructions, /You are its manager, not its worker[\s\S]*Do only the smallest things yourself/);
  const names = app.runs.toolbox.tools({ chat: main, provider: "claude", place: { ...chat.project, path: project }, coordinates: true }).map(({ name }) => name);
  assert.ok(names.includes("start_chat"));
  for (const name of ["delegate", "start_project", "look_at_page", "ask_for_access"]) assert.ok(!names.includes(name), name);

  const worker = await newChat(one.server);
  const working = one.say(worker, "steps hush");
  const run = await one.at(worker);
  await until(() => run.begun);
  const answered = await one.say(main, "how is it going");
  assert.equal(answered.frames.at(-1).type, "final", "the person gets an answer while a chat is at work in the folder");
  app.runs.stop(worker, run.request);
  await working;
});

test("each task works in its own copy at once, only those that have to be in the project folder take turns", async (t) => {
  const one = await setup(t, { access: "all" });
  one.app.access.setOriginal(one.folder, one.browser.id);
  await one.give([{ title: "First", task: "steps hush", own_copy: false }, { title: "Second", task: "second", own_copy: false }, { title: "Third", task: "third" }]);
  const said = (await one.turns(one.main))[1].assistant_response;
  assert.match(said, /"Second" [^.]*is started\. It begins once the project folder is free/);
  assert.match(said, /"Third" [^.]*is started\. .*It works in its own copy of the project\./);
  await until(() => one.app.store.get(one.named("Third").id).twin);
  assert.equal(one.app.runs.running.get(one.named("Second").id).short, "folder");
  one.app.runs.stop(one.named("First").id, one.app.runs.running.get(one.named("First").id).request);
  await until(() => !one.app.runs.running.has(one.named("Second").id));
  await one.quiet();
  assert.match(one.reports().find((text) => text.includes('"Third"')), /in its own copy of the project and changed nothing there that the project lacks/);
});

test("a chat it began never has more than it has itself", async (t) => {
  const one = await setup(t);
  const { app, main, folder } = one;
  await one.give([{ title: "Task", task: "work" }]);
  await one.quiet();
  const { id } = one.named("Task");
  assert.deepEqual([app.store.get(id).project.access, app.runs.auto(id)], ["folder", false]);
  const names = app.runs.toolbox.tools({ chat: id, provider: "claude", place: { ...app.store.get(id).project, path: one.project } }).map(({ name }) => name);
  assert.ok(!names.includes("start_chat"), "and it begins none of its own");

  app.runs.lower(main, "own");
  assert.equal(app.store.get(id).project.access, "own", "what the one loses the other loses as well");
  const other = await one.say(main, "use [[\"start_chat\",{\"title\":\"x\",\"task\":\"y\"}]]", { project: { id: folder, access: "own" } });
  assert.match(other.frames.at(-1).data.response, /REFUSED There is no such tool|Unknown tool|REFUSED/);
  assert.equal(one.begun().length, 1);
});

test("Full auto is handed on, ends with it, and stays where the person has written themselves", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  const { id: device } = app.access.state.devices[0];
  app.runs.setAuto(main, true, device);
  await one.give([{ title: "One", task: "work" }, { title: "Two", task: "work" }]);
  await one.quiet();
  const [first, second] = [one.named("One").id, one.named("Two").id];
  assert.deepEqual([app.runs.auto(first), app.runs.auto(second)], [true, true]);
  await one.say(second, "thanks");
  app.runs.setAuto(main, false);
  assert.deepEqual([app.runs.auto(first), app.runs.auto(second)], [false, true]);
});

test("another plan can have the task, and what cannot begin leaves nothing behind", async (t) => {
  const one = await setup(t);
  const { app, drivers } = one;
  await one.give([{ title: "Review", task: "read it", model: "plan:chatgpt:gpt" }]);
  await one.quiet();
  const offers = app.providers.offers().map(({ id }) => id);
  const gpt = offers.find((id) => id.startsWith("plan:chatgpt:"));
  await one.give([{ title: "Second opinion", task: "read it", model: gpt }]);
  await one.quiet();
  assert.equal(app.store.get(one.named("Second opinion").id).provider, "chatgpt");
  assert.ok(drivers.chatgpt.log.some(({ text }) => text.includes("read it")));

  const before = app.store.chats.size;
  await one.give([{ title: "Nobody", task: "x", model: "plan:claude:unknown model" }, { title: "", task: "x" }, { title: "Too long", task: "x".repeat(30_001) }]);
  const said = (await one.last(one.main)).assistant_response;
  assert.match(said, /cannot be used/);
  assert.match(said, /`title` and `task` are both needed\. Nothing was started\./);
  assert.match(said, /longer than 30000 characters\. Nothing was started\./);
  assert.equal(app.store.chats.size, before);
});

test("the end of an answer to a message comes back as well, also from a chat the person began", async (t) => {
  const one = await setup(t);
  one.app.access.setOriginal(one.folder, one.browser.id);
  const theirs = await newChat(one.server);
  await one.say(theirs, "my own chat");
  await one.use([["message_chat", { chat_id: theirs, message: "Are the tests green?" }]]);
  await until(() => one.reports().length);
  await one.quiet();
  const asked = one.heard().find((text) => text.includes("Are the tests green?") && text.startsWith("[Message"));
  assert.match(asked, /Your final text goes back to that chat by itself/);
  assert.match(one.reports()[0], /"my own chat"/);
  await one.say(theirs, "something else");
  await one.quiet();
  assert.equal(one.reports().length, 1, "what the person asks there is theirs");
});

test("a broken answer is reported with its reason, and once more when the person lets it go on", async (t) => {
  const one = await setup(t);
  await one.give([{ title: "Limited", task: "limit" }]);
  const { id } = one.named("Limited");
  await until(() => !one.app.runs.running.has(id));
  await sleep(100);
  const waiting = [...one.app.letters.kept.values()];
  assert.deepEqual([waiting.length, waiting[0].rests, waiting[0].from.state, waiting[0].from.code], [1, true, "failed", "limit_reached"], "the plan is used up for the one that coordinates as well: it waits for the next message");
  assert.equal(one.reports().length, 0);
  assert.ok(one.app.store.get(id).owes, "its end is still to come");
});

test("the person's Stop in a chat wakes nobody, and the next message brings it along", async (t) => {
  const one = await setup(t);
  await one.give([{ title: "Long", task: "steps hush" }]);
  const { id } = one.named("Long");
  const run = await one.at(id);
  await until(() => run.begun);
  one.app.runs.stop(id, run.request);
  await one.quiet();
  assert.equal((await one.turns(one.main)).length, 2);
  assert.equal([...one.app.letters.kept.values()][0].rests, true);
  await one.say(one.main, "slow and now");
  await one.quiet();
  const note = (await one.last(one.main)).agent_activity.find((item) => item.from_chat);
  assert.deepEqual(note?.from_chat, { id, title: "Long", state: "stopped", position: 1, turn_id: run.turn.id });
});

test("easy mode keeps workers queued across reconnects and lets the person direct them without stopping any", async (t) => {
  const one = await setup(t);
  const { app, server, main } = one;
  const gb = 1024 ** 3;
  app.runs.slots = new Slots({ free: async () => 16 * gb });
  await app.runs.slots.look();
  app.goEasy(true);
  await one.give(["A", "B", "C", "D"].map((title) => ({ title, task: "steps hush" })));
  const ids = one.begun().map(({ id }) => id);
  assert.equal(ids.length, 4);
  const active = () => ids.map((id) => app.runs.running.get(id));
  await until(() => active().filter((run) => run?.begun).length === 2);
  const [picked, waiting] = active().filter((run) => run.queued);
  assert.equal(picked.short, "easy");
  const stream = server.request("GET", "/tasks");
  await until(() => frames(stream.text()).length);
  const snapshot = frames(stream.text())[0].data;
  assert.equal(snapshot.rows.find((row) => row.id === waiting.chat).task.by, main);
  assert.equal(snapshot.tasks.find((task) => task.id === waiting.chat).short, "easy");
  assert.equal((await server.ask("POST", `/agent/chats/${picked.chat}/requests/${picked.request}/start`, {})).status, 200);
  await until(() => picked.begun);
  for (let i = 0; i < 2; i++) {
    const answering = one.say(main, "steps hush");
    const lead = await one.at(main);
    await until(() => lead.begun);
    assert.equal(waiting.queued, true);
    assert.ok(active().every((run) => !run.stopping && !run.over));
    lead.session.hurried = true;
    await answering;
  }
  assert.equal(app.easy.on, true);
  app.goEasy(false);
  await until(() => waiting.begun);
  assert.ok(active().every((run) => !run.stopping && !run.over));
  app.coordination.stop([main]);
  await one.quiet();
});

test("stopping the project ends all of them and nothing begins again", async (t) => {
  const one = await setup(t, { access: "all" });
  one.app.access.setOriginal(one.folder, one.browser.id);
  await one.give([{ title: "A", task: "steps hush", own_copy: false }, { title: "B", task: "queued", own_copy: false }, { title: "C", task: "steps hush" }]);
  await until(() => one.app.runs.running.get(one.named("A").id)?.begun && one.app.runs.running.get(one.named("C").id)?.begun);
  const { json } = await one.server.ask("POST", "/chats/stop", { chats: [one.main] });
  assert.deepEqual(json.chats.sort(), ["A", "B", "C"].map((name) => one.named(name).id).sort());
  await one.quiet();
  await sleep(80);
  assert.equal(one.app.runs.running.size, 0);
  for (const name of ["A", "B", "C"]) assert.equal((await one.last(one.named(name).id)).error_code, "cancelled", name);
  assert.equal((await one.turns(one.main)).length, 2, "nobody reports into a stopped project");
  assert.equal((await one.server.ask("POST", "/chats/stop", { chats: ["nonsense"] })).status, 422);
});

test("nothing goes round for ever: so many chats and so many answers by itself, then the person has the word", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  app.store.save({ ...app.store.get(main), spree: { started: MOST_STARTED, woken: 0 } });
  // The count begins anew with the person's message.
  await one.give([{ title: "Again", task: "work" }]);
  await one.quiet();
  assert.equal(app.store.get(main).spree.started, 1);
  assert.equal(app.store.get(main).spree.woken, 1);

  app.store.save({ ...app.store.get(main), spree: { started: 1, woken: MOST_WOKEN } });
  const { id } = one.named("Again");
  const right = { access: "folder", device: app.access.state.devices[0].id, auto: false, connection: app.access.device };
  app.store.save({ ...app.store.get(id), owes: [{ to: main, right, timezone: "", letters: (await one.last(id)).agent_settings.letters }] });
  const before = (await one.turns(main)).length;
  app.coordination.settle(id);
  await until(() => [...app.letters.kept.values()][0]?.rests);
  assert.equal((await one.turns(main)).length, before);
});

test("the end of everything is worth a message to the person's devices, each part of it is not", async (t) => {
  const one = await setup(t);
  one.server.welcome({ news: true });
  await until(() => one.app.runs.news.able);
  await one.give([{ title: "A", task: "one" }, { title: "B", task: "two" }]);
  const told = () => one.server.said.filter(({ t: kind }) => kind === "news").map(({ chat, kind }) => [chat, kind]);
  await until(() => told().length);
  await one.quiet();
  assert.deepEqual(told(), [[one.main, "done"]]);
  // An open page keeps to it as well.
  const rows = one.app.runs.tasks.all();
  assert.deepEqual(Object.fromEntries(rows.map(({ title, state, quiet = false }) => [title, [state, quiet]])), { A: ["done", true], B: ["done", true], coordinate: ["done", false] });
});

test("an answer that goes on for an order, or that a result already waits behind, is not the end of it", async (t) => {
  const one = await setup(t);
  const { app, main } = one, { coordination, letters } = app;
  await one.give([{ title: "A", task: "steps hush" }]);
  const { id } = one.named("A"), order = (await one.turns(main))[1].id;
  const worth = (more) => coordination.worthTelling({ chat: main, turn: { id: order }, ...more });
  await one.at(id);
  // The person let it go on: a new answer, the same order.
  assert.deepEqual([worth(), worth({ turn: { id: "went-on" } })], [false, false]);
  // A short question in between is told of although the order goes on.
  const { spree } = app.store.get(main);
  app.store.keep({ ...app.store.get(main), spree: { ...spree, order: { text: "How late is it?" } } });
  assert.equal(worth({ turn: { id: "question" } }), true);
  app.store.keep({ ...app.store.get(main), spree });
  // The task was quicker than the answer that gave it: its result waits and wakes that chat.
  letters.look = () => "limit";
  app.runs.stop(id, app.runs.running.get(id).request);
  await until(() => letters.of(main).length);
  const [letter] = letters.of(main);
  letter.rests = false;
  assert.deepEqual([worth(), worth({ notes: new Map([[letter.id, { read: true }]]) })], [false, true]);
  letter.rests = true;
  assert.equal(worth(), true);
});

test("nor is what came of one while another one's check is still waited for", async (t) => {
  const one = await setup(t);
  one.server.welcome({ news: true });
  await until(() => one.app.runs.news.able);
  one.app.coordination.begins = 400;
  await one.give([{ title: "A", task: "one" }, { title: "B", task: "slow two" }], { check: { source: "consens" } });
  const told = () => one.server.said.filter(({ t: kind }) => kind === "news").map(({ chat, kind }) => [chat, kind]);
  await until(() => one.reports().length === 2);
  await one.quiet();
  await until(() => told().length);
  await sleep(50);
  assert.deepEqual(told(), [[one.main, "done"]]);
});

test("it comes all the same when nothing can wake the chat that coordinates any more", async (t) => {
  const one = await setup(t);
  const { app, main, server } = one;
  server.welcome({ news: true });
  await until(() => app.runs.news.able);
  const told = () => server.said.filter(({ t: kind, chat }) => kind === "news" && chat === main).length;

  // What broke off was told, and the person asks something else there meanwhile.
  await one.give([{ title: "A", task: "crash" }, { title: "B", task: "slow slow two", own_copy: true }]);
  const [a, b] = [one.named("A").id, one.named("B").id];
  await until(() => app.store.get(a).owes?.[0].told);
  await until(() => !app.runs.running.has(main));
  await sleep(50);
  const already = told();
  one.say(a, "steps hush");
  const run = await one.at(a);
  assert.ok(app.runs.running.has(b));
  await until(() => told() > already);
  app.runs.stop(a, run.request);
  await one.quiet();

  // The last time it may be woken.
  await one.give([{ title: "C", task: "slow work", own_copy: true }, { title: "D", task: "steps hush", own_copy: true }]);
  app.store.save({ ...app.store.get(main), spree: { started: 2, woken: MOST_WOKEN - 1 } });
  await sleep(50);
  const before = told();
  assert.ok(app.runs.running.has(one.named("C").id));
  await until(() => told() > before);
  const left = one.named("D").id;
  app.runs.stop(left, app.runs.running.get(left).request);
  await one.quiet();
});

test("consens hears beside which chat it belongs, until it says that it knows", async (t) => {
  const one = await setup(t);
  const { app, server, main } = one;
  await one.give([{ title: "A", task: "one" }]);
  const { id } = one.named("A");
  assert.ok(!server.said.some(({ t: kind }) => kind === "beside"), "an older consens is not told");
  server.welcome({ beside: true });
  await until(() => server.said.some(({ t: kind }) => kind === "beside"));
  assert.deepEqual(server.said.find(({ t: kind }) => kind === "beside"), { t: "beside", chat: id, of: main });
  server.tell({ t: "beside", chat: id });
  await until(() => app.store.get(id).started_by.placed);
  await one.quiet();
});

test("a restart loses no result and leaves no empty chat", async (t) => {
  const one = await setup(t);
  await one.give([{ title: "A", task: "one" }]);
  await one.quiet();
  const { id } = one.named("A");
  const { app, main } = one;
  const right = { access: "folder", device: app.access.state.devices[0].id, auto: false, connection: app.access.device };
  const owes = [{ to: main, right, timezone: "", letters: (await one.last(id)).agent_settings.letters }];
  app.store.save({ ...app.store.get(id), owes });
  const empty = app.store.create({ title: "never begun" });
  app.store.save({ ...empty, started_by: { chat: main } });
  const before = one.reports().length;
  app.coordination.recover();
  await until(() => one.reports().length > before);
  assert.equal(app.store.get(empty.id), null);
  await one.quiet();

  // Of days ago: it lies there for the next message and begins nothing.
  const turn = app.store.turn(id, 1), then = new Date(Date.now() - 2 * 86_400_000).toISOString();
  app.store.saveTurn({ ...turn, completed_at: then });
  app.store.save({ ...app.store.get(id), owes });
  const count = (await one.turns(main)).length;
  app.coordination.recover();
  await until(() => [...app.letters.kept.values()][0]?.rests);
  assert.equal((await one.turns(main)).length, count);
});

/** Whoever asks for the account of a plan from now on waits until `go()`. */
function heldAccounts(app) {
  const { chosen } = app.providers;
  const waiting = [];
  app.providers.chosen = async (...given) => { await new Promise((resolve) => waiting.push(resolve)); return chosen.apply(app.providers, given); };
  return { waiting, go() { app.providers.chosen = chosen; waiting.splice(0).forEach((resolve) => resolve()); } };
}

test("a chat that lends less for one answer gets nothing back that the other one lost meanwhile", async (t) => {
  const one = await setup(t, { access: "all" });
  const { app, main, folder } = one;
  app.runs.setAuto(main, true, app.access.state.devices[0].id);
  await one.give([{ title: "Task", task: "work" }]);
  await one.quiet();
  const { id } = one.named("Task");
  const plain = await newChat(one.server);
  for (const [text, change, access] of [["one", () => app.runs.setAuto(main, false), "all"], ["two", () => app.runs.lower(main, "folder"), "folder"]]) {
    await one.browser.send(one.server, "POST /agent", question(plain, `use ${JSON.stringify([["message_chat", { chat_id: id, message: `steps hush ${text}` }]])}`, { project: { id: folder, access: "folder" } }));
    const run = await one.at(id);
    await until(() => run.begun);
    assert.ok(app.store.get(id).lent);
    change();
    app.runs.stop(id, run.request);
    await one.quiet();
    assert.deepEqual([app.store.get(id).project.access, app.runs.auto(id)], [access, false]);
  }
});

test("a message with less access takes it from the others as well, and letting an answer go on takes nothing over", async (t) => {
  const one = await setup(t, { access: "all" });
  const { app, main, folder } = one;
  await one.give([{ title: "Task", task: "work" }, { title: "Theirs", task: "work" }]);
  await one.quiet();
  const [task, theirs] = [one.named("Task").id, one.named("Theirs").id];
  await one.say(theirs, "go on", { resume: true });
  assert.equal(app.store.get(theirs).started_by.taken, undefined);
  await one.say(theirs, "thanks");
  assert.equal(app.store.get(theirs).started_by.taken, true);
  await one.say(main, "careful now", { project: { id: folder, access: "folder" } });
  assert.deepEqual([task, theirs].map((id) => app.store.get(id).project.access), ["folder", "all"]);
});

test("a conditional order hands out no Full auto, whatever its chat has", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  app.runs.setAuto(main, true, app.access.state.devices[0].id);
  one.say(main, "steps hush");
  const run = await one.at(main);
  run.fixedPermissions = true;
  app.access.setOriginal(one.folder, one.browser.id);
  const { chat } = await app.coordination.start(run, { title: "Task", task: "work", own_copy: true });
  assert.ok(chat);
  assert.equal(app.runs.auto(chat), false);
  assert.equal(app.runs.projects.direct(app.store.get(chat)), false);
  const direct = await app.coordination.start(run, { title: "Original", task: "work", own_copy: false });
  assert.ok(direct.refused);
  app.runs.stop(main, run.request);
  await one.quiet();
});

test("after stopping the project nothing begins with what was on its way", async (t) => {
  const one = await setup(t);
  const { app, main, server } = one;
  await one.give([{ title: "A", task: "work" }]);
  await one.quiet();
  const { id } = one.named("A");
  const count = async () => [(await one.turns(main)).length, (await one.turns(id)).length];

  // A message to it.
  one.say(main, "steps hush");
  const run = await one.at(main);
  let held = heldAccounts(app);
  const sent = app.letters.send(run, id, "more of it");
  await until(() => held.waiting.length);
  await server.ask("POST", "/chats/stop", { chats: [main] });
  held.go();
  assert.equal(await sent, "rests");
  await one.quiet();
  const before = await count();
  await sleep(80);
  assert.deepEqual(await count(), before);

  // Its result.
  app.letters.drop(id);
  held = heldAccounts(app);
  const right = { access: "folder", device: run.device, auto: false, connection: app.access.device };
  app.store.save({ ...app.store.get(id), owes: [{ to: main, right, timezone: "", letters: (await one.turns(id))[0].agent_settings.letters }] });
  app.coordination.settle(id);
  await until(() => held.waiting.length);
  await server.ask("POST", "/chats/stop", { chats: [main] });
  held.go();
  await until(() => [...app.letters.kept.values()].some(({ to, rests }) => to === main && rests));
  await sleep(80);
  assert.deepEqual(await count(), before);

  // What the person asks there later is theirs.
  await one.say(id, "something else");
  await one.quiet();
  assert.equal((await one.turns(main)).length, before[0]);
});

test("a check that the person stops with the project brings no result that wakes", async (t) => {
  const one = await setup(t);
  const { app, main, server } = one;
  const check = { source: "other", model_id: "plan:chatgpt:gpt-test" };
  await one.give([{ title: "A", task: "pause" }], { check });
  const { id } = one.named("A");
  // The answer itself is over, its check hangs.
  await until(() => app.runs.of(id).some((entry) => entry.review));
  const before = (await one.turns(main)).length;
  await server.ask("POST", "/chats/stop", { chats: [main] });
  await one.quiet();
  await sleep(80);
  assert.equal((await one.turns(main)).length, before);
});

test("a stopped project is woken by no other chat either, and has nothing done there", async (t) => {
  const one = await setup(t);
  one.app.access.setOriginal(one.folder, one.browser.id);
  const { app, main, server } = one;
  const [theirs, waiting, own] = [await newChat(server), await newChat(server), await newChat(server)];
  for (const id of [theirs, waiting, own]) await one.say(id, "a chat of the person");
  const { look } = app.letters;
  let held = true;
  app.letters.look = async function (chat) { return chat === waiting && held ? "soon" : look.call(this, chat); };
  // One is at work on its message, one has not read it yet, and in one a question of the person's waits for the folder.
  await one.use([["message_chat", { chat_id: theirs, message: "steps hush" }], ["message_chat", { chat_id: waiting, message: "work on this" }]]);
  const run = await one.at(theirs);
  await until(() => run.begun);
  one.say(own, "steps hush");
  const asked = await one.at(own);
  await one.use([["message_chat", { chat_id: own, message: "and this" }]]);
  const before = await Promise.all([main, waiting].map(async (id) => (await one.turns(id)).length));

  const { json } = await server.ask("POST", "/chats/stop", { chats: [main] });
  assert.deepEqual(json.chats, [theirs]);
  held = false;
  await until(() => !app.runs.running.has(theirs));
  await until(() => asked.begun);
  app.runs.stop(own, asked.request);
  await one.quiet();
  await sleep(80);
  assert.deepEqual(await Promise.all([main, waiting].map(async (id) => (await one.turns(id)).length)), before);
});

test("a result that comes back from elsewhere after the stop waits for the person's next message", async (t) => {
  const one = await setup(t);
  one.app.access.setOriginal(one.folder, one.browser.id);
  const { app, main, server } = one;
  const theirs = await newChat(server);
  one.say(theirs, "slow work");
  const run = await one.at(theirs);
  await one.use([["message_chat", { chat_id: theirs, message: "and tell me" }]]);
  await until(() => [...run.notes.values()].some(({ read }) => read));
  const before = (await one.turns(main)).length;
  await server.ask("POST", "/chats/stop", { chats: [main] });
  assert.ok(app.runs.running.has(theirs), "the person asked for that one themselves");
  await one.quiet();
  await sleep(80);
  assert.equal((await one.turns(main)).length, before);
  assert.deepEqual([...app.letters.kept.values()].map(({ kind, to, rests }) => [kind, to, rests]), [["report", main, true]]);
});

test("what was over before the stop wakes nobody either, whatever the person writes there afterwards", async (t) => {
  const one = await setup(t);
  const { app, main, server } = one;
  app.coordination.begins = 400;
  await one.give([{ title: "A", task: "work" }], { check: { source: "consens" } });
  const { id } = one.named("A");
  await until(() => !app.runs.running.has(id));
  await server.ask("POST", "/chats/stop", { chats: [main] });
  const before = (await one.turns(main)).length;
  await one.say(id, "thanks");
  await until(() => [...app.letters.kept.values()].some(({ kind, rests }) => kind === "report" && rests));
  await one.quiet();
  assert.equal((await one.turns(main)).length, before);
});

test("the stop leaves alone what is not of the project: another one's coordinator, and what the person added themselves", async (t) => {
  const one = await setup(t);
  one.app.access.setOriginal(one.folder, one.browser.id);
  const { app, main, server } = one;
  const theirs = await newChat(server), other = await newChat(server);
  for (const id of [theirs, other]) await one.say(id, "a chat of the person");
  // The report repeats these words, so reading it is slow enough to be seen as well.
  await one.use([["message_chat", { chat_id: theirs, message: "slow work" }]]);
  const reading = await until(() => [...app.runs.running.values()].find(({ chat, letters }) => chat === main && letters?.[0].kind === "report"));
  assert.deepEqual((await server.ask("POST", "/chats/stop", { chats: [theirs] })).json.chats, []);
  assert.equal(reading.stopping, "");
  await one.quiet();

  await one.use([["message_chat", { chat_id: other, message: "steps hush" }]]);
  const run = await one.at(other);
  await until(() => run.begun);
  await app.runs.note(other, run.request, { id: "1".repeat(12), text: "and this for me" });
  assert.deepEqual((await server.ask("POST", "/chats/stop", { chats: [main] })).json.chats, []);
  assert.equal(run.stopping, "");
  app.runs.stop(other, run.request);
  await one.quiet();
});

test("what the person writes there while the answer is still checked does not cost the result", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  app.coordination.begins = 400;
  await one.give([{ title: "A", task: "work" }], { check: { source: "consens" } });
  const { id } = one.named("A");
  await until(() => !app.runs.running.has(id));
  await one.say(id, "thanks");
  await until(() => one.reports().length);
  await one.quiet();
  const [report] = one.reports();
  assert.match(report, /Its answer is complete\. That chat has gone on since/);
  assert.match(report, /Message 1[\s\S]*work/);
  assert.doesNotMatch(report, /thanks/);
  assert.equal(one.reports().length, 1);
  assert.equal(app.store.get(id).owes, undefined);
  assert.deepEqual((await one.last(main)).agent_settings.from_chats, [{ id, title: "A", state: "done", position: 1, turn_id: app.store.turn(id, 1).id, text: "Hello from the fake plan." }]);
});

test("while a reviewer has the work paused, it begins no chat and writes to none", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  await one.give([{ title: "A", task: "work" }]);
  await one.quiet();
  const { id } = one.named("A");
  one.say(main, "steps hush", { check: { source: "other", model_id: "plan:chatgpt:gpt-test", depth: "along" } });
  const run = await one.at(main);
  await until(() => run.begun && run.session);
  const tools = app.runs.toolbox.parts.find((part) => part.letters && part.there);
  const all = () => [["start_chat", { title: "B", task: "work" }], ["message_chat", { chat_id: id, message: "more" }]].map(([name, input]) => tools.call(run.entry, name, input, { aborted: false }));
  // Two are on their way when it comes, two are asked for after it.
  const held = heldAccounts(app);
  const late = all();
  await until(() => held.waiting.length >= 2);
  assert.ok(run.pause({ kind: "safety", entry: 1, quote: "x", reason: "y" }));
  held.go();
  for (const said of await Promise.all([...late, ...all()])) assert.match(JSON.stringify(said), /The work was paused\. Nothing was (?:started|sent)\./);
  assert.deepEqual([one.begun().length, app.store.get(main).spree.started, app.store.get(id).turn_count], [1, 0, 1]);
  app.runs.stop(main, run.request);
  await one.quiet();
});

test("a result that waited for the person's own question there still wakes, and what broke off is told once", async (t) => {
  const one = await setup(t, { letters: { wakes: 700 } });
  const { app, main } = one;
  app.coordination.begins = 200;
  await one.give([{ title: "A", task: "work" }], { check: { source: "consens" } });
  const { id } = one.named("A");
  await until(() => !app.runs.running.has(id));
  one.say(id, "steps hush");
  const run = await one.at(id);
  await sleep(1000);
  app.runs.stop(id, run.request);
  await until(() => one.reports().length);
  await one.quiet();

  await one.give([{ title: "B", task: "crash" }]);
  const broken = one.named("B").id;
  await until(() => app.store.get(broken).owes?.[0].told);
  await one.quiet();
  const { length } = one.reports();
  const { look } = app.letters;
  app.letters.look = async function (chat) { return chat === broken ? "limit" : look.call(this, chat); };
  await one.use([["message_chat", { chat_id: broken, message: "try again" }]]);
  app.coordination.recover();
  await sleep(80);
  await one.quiet();
  assert.equal(one.reports().length, length);
});

test("the order of another project chat is none of this one's", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  await one.give([{ title: "A", task: "work" }]);
  await one.quiet();
  const { id } = one.named("A"), [order] = app.store.get(id).serves;
  const counted = (from) => app.coordination.counted(app.store.get(main), { question: "The menu is done.", letters: [{ from: { chat: from }, kind: "letter" }] }).spree.order;
  assert.equal(counted(id).id, order);
  app.store.keep({ ...app.store.get(id), started_by: { ...app.store.get(id).started_by, chat: "f".repeat(32) } });
  assert.deepEqual(counted(id), { text: "The menu is done." });
});

test("two that coordinate each hear what came of their message to the same chat", async (t) => {
  const one = await setup(t);
  one.app.access.setOriginal(one.folder, one.browser.id);
  const { app, server, main, folder } = one;
  const theirs = await newChat(server), second = await newChat(server);
  await one.say(theirs, "my own chat");
  await one.say(second, "coordinate too", { coordinates: true });
  one.say(theirs, "slow work");
  const run = await one.at(theirs);
  const send = (from, message) => one.say(from, `use ${JSON.stringify([["message_chat", { chat_id: theirs, message }]])}`, { project: { id: folder, access: "folder" } });
  await send(main, "for the first");
  await send(second, "for the second");
  assert.deepEqual(app.store.get(theirs).owes.map(({ to }) => to), [main, second]);
  await until(() => !app.runs.running.has(theirs));
  await one.quiet();
  assert.equal(app.store.get(theirs).owes, undefined);
  for (const id of [main, second]) {
    const [{ text, ...from }, ...more] = (await one.last(id)).agent_settings.from_chats;
    assert.deepEqual([from, more], [{ id: theirs, title: "my own chat", state: "done", position: 2, turn_id: run.turn.id }, []]);
    assert.match(text, /from the fake plan\.$/);
  }
  assert.equal(app.store.get(theirs).serves, undefined, "a chat of the person's own is no task of an order");
});

test("what never reached the other model is not answered with what stood there before", async (t) => {
  const one = await setup(t);
  one.app.access.setOriginal(one.folder, one.browser.id);
  const { app, main } = one;
  const theirs = await newChat(one.server);
  await one.say(theirs, "an old question");
  one.say(main, "steps hush");
  const run = await one.at(main);
  const { look } = app.letters;
  app.letters.look = async () => "limit";
  assert.equal(await app.letters.send(run, theirs, "a new one"), "limit");
  app.letters.look = look;
  app.coordination.settle(theirs);
  assert.ok(![...app.letters.kept.values()].some(({ kind }) => kind === "report"));
  assert.equal(app.store.get(theirs).owes[0].to, main, "its answer is still to come");
  app.runs.stop(main, run.request);
  await one.quiet();
});

test("many chats at once count one by one", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  one.say(main, "steps hush");
  const run = await one.at(main);
  const all = await Promise.all(Array.from({ length: MOST_STARTED + 5 }, (_, index) => app.coordination.start(run, { title: `Task ${index}`, task: "queued" })));
  const begun = all.filter(({ chat }) => chat).length;
  assert.ok(begun <= MOST_STARTED);
  assert.equal(app.store.get(main).spree.started, begun, "what did not begin does not count");
  await one.server.ask("POST", "/chats/stop", { chats: [main] });
  await one.quiet();
});

test("the tasks of one order stand together, those that a result brought included", async (t) => {
  const one = await setup(t);
  const { app, main, server } = one;
  // What wakes it keeps it busy for a while.
  const { go } = app.letters;
  app.letters.go = (chat, body, right) => go(chat, body, chat === main ? { ...right, letters: right.letters.map((letter) => ({ ...letter, report: `${letter.report} slow` })) } : right);
  await one.give([{ title: "A", task: "work" }, { title: "B", task: "crash" }]);
  const order = (await one.turns(main))[1];
  await one.say(main, "How is it going?");
  const run = await until(() => { const now = app.runs.running.get(main); return now?.letters && now; });
  const more = await app.coordination.start(run, { title: "C", task: "work" });
  assert.ok(more.chat);
  app.runs.stop(main, run.request);
  await one.quiet();

  const tasks = async () => (await one.turns(main)).map(({ tasks: given }) => given?.map(({ title, state, code }) => [title, state, ...(code ? [code] : [])]));
  assert.deepEqual((await tasks())[1], [["A", "done"], ["B", "failed", "provider_error"], ["C", "done"]], "under the answer to the order, not under the one that brought the last of them");
  assert.deepEqual((await tasks()).flat().filter(Boolean).length, 3);
  assert.deepEqual(app.store.get(main).orders, [{ id: order.id, text: order.question.slice(0, 200) }], "a question that gave no task is no order");

  // A new order that a chat of the one before gets as well: it stands under both.
  await one.use([["message_chat", { chat_id: one.named("A").id, message: "once more" }]]);
  const next = await one.last(main);
  await one.quiet();
  assert.deepEqual(app.store.get(one.named("A").id).serves, [order.id, next.id]);
  assert.deepEqual((await one.turns(main)).filter(({ tasks: given }) => given).map(({ id, tasks: given }) => [id, given.length]), [[order.id, 3], [next.id, 1]]);

  // Put away is not gone.
  await server.ask("PATCH", `/bookmarks/${one.named("B").id}/archive`, { archived: true });
  assert.equal((await tasks())[1].length, 3);
});

test("an answer that broke off and goes on by the person's hand is still the same order", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  await one.say(main, "crash");
  const order = (more) => app.coordination.counted(app.store.get(main), { question: "go\n on", ...more }).spree.order;
  assert.deepEqual([order({ resume: true }), order({})], [{ text: "crash" }, { text: "go on" }]);
  await one.say(main, "go on", { resume: true });
  assert.deepEqual(app.store.get(main).spree.order, { text: "crash" });
});

test("the pages hear how a task ended, also after it was read", async (t) => {
  const one = await setup(t);
  const { app, server, main } = one;
  const stream = app.runs.tasks.follow(), heard = [];
  const read = (async () => { for await (const frame of stream) heard.push(JSON.parse(frame.slice(frame.indexOf("data: ") + 6))); })();
  const states = (id) => heard.flatMap(({ rows = [] }) => rows).filter((row) => row.id === id).map(({ task }) => task.state);
  await one.give([{ title: "A", task: "work" }, { title: "B", task: "steps hush" }]);
  const [a, b] = [one.named("A").id, one.named("B").id];
  await until(() => states(a).at(-1) === "done" && states(b).at(-1) === "running");
  await server.ask("POST", "/chats/stop", { chats: [b] });
  await until(() => states(b).at(-1) === "stopped");
  assert.ok(heard.flatMap(({ rows = [] }) => rows).some((row) => row.id === main && row.orders?.length === 1));
  stream.leave();
  await read;
  await one.quiet();
});

test("a result waits for its check at consens, but not for ever", async (t) => {
  const one = await setup(t);
  const { app } = one;
  app.coordination.begins = 300;
  await one.give([{ title: "A", task: "work" }], { check: { source: "consens" } });
  const { id } = one.named("A");
  await until(() => !app.runs.running.has(id));
  const settings = (await one.last(id)).agent_settings;
  assert.equal(settings.check, "consens");
  assert.equal(one.reports().length, 0);
  assert.ok(app.store.get(id).owes);
  await until(() => one.reports().length);
  await one.quiet();
});

test("an order to go on after a limit that ends without an answer is told", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  await one.give([{ title: "A", task: "work" }]);
  await one.quiet();
  const { id } = one.named("A");
  const turn = app.store.turn(id, 1);
  app.store.saveTurn({ ...turn, status: "failed", error_code: "limit_reached", failed_at: new Date().toISOString(), agent_failure: { code: "limit_reached" } });
  const right = { access: "folder", device: app.access.state.devices[0].id, auto: false, connection: app.access.device };
  const owes = [{ to: main, right, timezone: "", letters: turn.agent_settings.letters }];
  app.store.save({ ...app.store.get(id), owes });
  app.runs.later.withdraw(id);
  await until(() => [...app.letters.kept.values()].some(({ kind, rests }) => kind === "report" && rests));
  assert.equal(app.store.get(id).owes[0].told, turn.id);
});

test("on the whole computer it leads without a folder, finds the project's and gives the tasks to it from then on", async (t) => {
  const one = await setup(t, { access: "all" });
  const { app, server, browser, drivers, folder, project } = one, ALL = { id: "", access: "all" };
  const lead = await newChat(server), say = (text, more = {}) => browser.send(server, "POST /agent", question(lead, text, { project: ALL, ...more }));
  const begun = (title) => [...app.store.chats.values()].find((chat) => chat.started_by?.chat === lead && chat.title === title);
  // A task that finishes inside start_chat can report in that answer instead of starting another one.
  const started = Promise.withResolvers();
  drivers.claude.before = () => begun("Without") && started.promise;
  await say(`use ${JSON.stringify([["start_chat", { title: "Without", task: "Look for a name." }]])}`, { coordinates: true });
  drivers.claude.before = null;
  started.resolve();
  assert.equal(app.store.get(lead).coordinates, true);
  const { instructions, access } = drivers.claude.log.find(({ text }) => text?.includes('"Without"'));
  assert.equal(access, "folder");
  assert.match(instructions, /You are its manager, not its worker[\s\S]*No folder is chosen for it yet[\s\S]*call work_in_folder/i);
  const names = app.runs.toolbox.tools({ chat: lead, provider: "claude", place: { ...ALL, path: "" }, coordinates: true, locates: true }).map(({ name }) => name);
  for (const name of ["start_chat", "message_chat", "work_in_folder"]) assert.ok(names.includes(name), name);
  for (const name of ["delegate", "start_project", "look_at_page", "use_computer", "ask_for_access"]) assert.ok(!names.includes(name), name);
  const without = begun("Without");
  assert.deepEqual([without.project.id, without.project.access, without.twin], ["", "all", undefined]);
  await until(() => drivers.claude.log.some(({ text }) => text?.startsWith("[Written by the app") && text.includes('"Without"')));
  await one.quiet();

  await say(`use ${JSON.stringify([["work_in_folder", { path: project }], ["start_chat", { title: "Within", task: "Mend the cart." }]])}`);
  const found = app.store.get(lead);
  assert.deepEqual([found.project.id, found.project.access, found.coordinates], [folder, "all", true]);
  assert.notEqual(found.folder, project, "its own folder stays the one it works in");
  // The worker prepares its own copy after the coordinating answer can finish.
  await one.quiet();
  const within = begun("Within");
  assert.deepEqual([within.project.id, within.project.access], [folder, "all"]);
  assert.ok(app.store.get(within.id).twin, "the task has its own copy of the project");
  await browser.send(server, "POST /agent", question(lead, "and now", { project: { id: folder, access: "all" } }));
  const next = drivers.claude.log.findLast(({ text }) => text?.includes("and now"));
  assert.ok(next.instructions.includes(`The project lies in ${project}. You can read it there, not change it`));
  assert.equal(next.access, "folder");
});

test("only a first message in a folder, or on the whole computer, makes a chat the one that coordinates", async (t) => {
  const one = await setup(t);
  const plain = await newChat(one.server);
  assert.equal((await one.say(plain, "x", { coordinates: true, project: { id: "", access: "own" } })).status, 422);
  assert.equal((await one.say(plain, "x", { coordinates: true, own_copy: true })).status, 422);
  await one.say(plain, "x");
  await one.say(plain, "y", { coordinates: true });
  assert.equal(one.app.store.get(plain).coordinates, undefined);
  assert.equal((await one.say(one.main, "x", { own_copy: true })).status, 422);
  assert.equal(path.dirname(one.app.store.get(one.main).folder), path.dirname(one.app.runs.workspace(plain)));
});

test("many orders later each answer still has its own tasks", async (t) => {
  const one = await setup(t);
  await one.give([{ title: "A", task: "work" }]);
  await one.quiet();
  const { app, main } = one, chat = app.store.get(main);
  app.store.save({ ...chat, orders: Array.from({ length: 20 }, (_, index) => ({ id: `later-${index}`, text: "x" })) });
  assert.deepEqual((await one.turns(main)).filter(({ tasks }) => tasks).map(({ id, tasks }) => [id, tasks.map(({ title }) => title)]), [[chat.orders[0].id, ["A"]]]);
});

test("what the person writes into an answer to a result is an order of its own", async (t) => {
  const one = await setup(t);
  const { app, main } = one;
  const { go } = app.letters;
  app.letters.go = (chat, body, right) => go(chat, body, chat === main ? { ...right, letters: right.letters.map((letter) => ({ ...letter, report: `${letter.report} slow` })) } : right);
  await one.give([{ title: "A", task: "work" }]);
  const order = (await one.turns(main))[1];
  const run = await until(() => { const now = app.runs.running.get(main); return now?.letters && now; });
  app.coordination.added(run, "And now\n the newsletter.");
  const more = await app.coordination.start(run, { title: "B", task: "work" });
  await one.quiet();
  const orders = app.store.get(main).orders;
  assert.deepEqual(orders, [{ id: order.id, text: order.question.slice(0, 200) }, { id: run.turn.id, text: "And now the newsletter." }]);
  assert.deepEqual(app.store.get(more.chat).serves, [run.turn.id]);
  // Into the answer to the order itself it says more of the same.
  const before = app.store.get(main).spree;
  app.coordination.added({ chat: main, turn: { id: before.order.id } }, "One more thing");
  assert.deepEqual(app.store.get(main).spree, before);
});

test("the words of other chats go to the pages once, cut to what one page shows", async (t) => {
  const one = await setup(t);
  await one.give([{ title: "A", task: "work" }]);
  await one.quiet();
  const long = "x".repeat(40_000), { app, main } = one, from = one.named("A").id;
  const answer = await one.server.ask("POST", "/agent", question(main, "slow", { project: { id: one.folder, access: "folder" } }));
  assert.equal(answer.frames.some(({ data }) => data?.settings?.from_chats), false);
  const { go } = app.letters;
  app.letters.go = (chat, body, right) => go(chat, body, chat === main ? { ...right, letters: right.letters.map((letter) => ({ ...letter, answer: long })) } : right);
  await one.use([["message_chat", { chat_id: from, message: "once more" }]]);
  await one.quiet();
  const [{ text }] = (await one.last(main)).agent_settings.from_chats;
  assert.equal(text, `${"x".repeat(30_000)} […]`);
});

test("the pictures of a task stand with it, and the chat that coordinates can show them", async (t) => {
  const one = await setup(t);
  const { app, main, project } = one;
  fs.writeFileSync(path.join(project, "cart.png"), png(400, 300));
  const show = (pictures) => `use ${JSON.stringify([["show_pictures", { pictures }]])}`;
  await one.give([{ title: "Cart", task: "work" }]);
  await one.quiet();
  await one.say(one.named("Cart").id, show([{ path: "cart.png", title: "With shipping" }]));
  await one.use([["message_chat", { chat_id: one.named("Cart").id, message: "And now?" }]]);
  await one.quiet();
  const [picture] = (await one.turns(main))[1].tasks[0].pictures;
  assert.deepEqual({ ...picture, id: "" }, { id: "", width: 400, height: 300, title: "With shipping" });
  assert.equal(app.store.files(one.named("Cart").id).find(({ id }) => id === picture.id)?.kind, "vm_file");
  assert.match(one.reports().at(-1), new RegExp(`!\\[With shipping\\]\\(picture:${picture.id.slice(0, 12)}\\)`), "the AI hears its name with the result");
  // Named in the chat that coordinates it becomes a file of that chat, there for the person.
  const read = await one.use([["read_chat", { chat_id: one.named("Cart").id }]]);
  const said = read.frames.at(-1).data.response, own = app.store.files(main).filter(({ mime }) => mime === "image/png");
  assert.match(said, /Pictures it has shown, the newest last\./);
  assert.ok(own.length > 0 && own.every(({ id }) => said.includes(`picture:${id.slice(0, 8)}`)));
  assert.equal(app.store.get(main).pictures, undefined, "only a task has them on its row");
});

test("what the person answered a task stands at it, and nowhere else", async (t) => {
  const one = await setup(t);
  const { app } = one;
  await one.give([{ title: "A", task: "choose" }]);
  const a = one.named("A").id;
  const run = await until(() => app.runs.running.get(a)?.holds.hold && app.runs.running.get(a));
  const { hold } = run.holds;
  assert.notEqual(app.runs.decide(a, run.request, hold.id, { action: "choose", choice: 99 }), "");
  assert.equal(app.store.get(a).decided, undefined, "an answer that does not count is none");
  assert.equal(app.runs.decide(a, run.request, hold.id, { action: "choose", choice: 1 }), "");
  assert.equal(app.runs.decide(a, run.request, hold.id, { action: "choose", choice: 1 }), "", "the same click again");
  // A quoted question cannot itself start a new choice in the parent.
  await one.quiet();
  assert.ok(one.reports().length);
  const ownQuestion = one.say(one.main, "choose");
  const own = await until(() => app.runs.running.get(one.main)?.holds.hold && app.runs.running.get(one.main));
  assert.equal(app.runs.decide(one.main, own.request, own.holds.hold.id, { action: "choose", choice: 0 }), "");
  await ownQuestion;
  await one.quiet();
  assert.equal(app.store.get(one.main).decided, undefined, "only a task has them on its row");
  const row = (await one.server.ask("GET", "/bookmarks")).json.bookmarks.find(({ title }) => title === "A").task;
  assert.deepEqual(row.decided.map(({ id, question, answer }) => [id, question, answer]), [[hold.id, hold.request, hold.choices[1]]]);
  // In its own words, and never what was allowed.
  const asks = { id: "q2", kind: "ask", request: "Which?", choices: ["Red", "Blue"] };
  app.coordination.decided(a, asks, { action: "steer", text: " Neither. " });
  app.coordination.decided(a, { ...asks, id: "q3" }, { action: "choose", choices: [1, 0, 1] });
  app.coordination.decided(a, { id: "x", kind: "access", access: { kind: "command", command: "rm -r build" } }, { action: "continue" });
  app.coordination.decided(a, asks, { action: "deny" });
  assert.deepEqual(app.store.get(a).decided.slice(1).map(({ id, answer }) => [id, answer]), [["q2", "Neither."], ["q3", "Blue, Red"]]);
});

test("on the lock screen an order is one entry, which waits where a task asks", async (t) => {
  const one = await setup(t);
  const { app, main } = one, { standing } = app.runs;
  const all = () => standing.all().map(({ chat, state, quiet }) => [chat, state, ...(quiet ? ["quiet"] : [])]);
  await one.give([{ title: "A", task: "choose" }, { title: "B", task: "steps hush", own_copy: true }]);
  const [a, b] = [one.named("A").id, one.named("B").id];
  await until(() => app.runs.running.get(a)?.holds.hold);
  assert.deepEqual(all(), [[main, "waiting"]]);
  app.runs.stop(a, app.runs.running.get(a).request);
  await until(() => !app.runs.running.has(a) && !app.runs.running.has(main));
  assert.deepEqual(all(), [[main, "working"]]);
  // What the person goes on with themselves is theirs again. Stopped before its copy is complete, it would take no further message.
  await until(() => app.runs.running.get(b)?.begun);
  app.runs.stop(b, app.runs.running.get(b).request);
  await one.quiet();
  const own = one.say(b, "steps hush");
  const now = await one.at(b);
  assert.deepEqual(all().filter(([chat]) => chat === b), [[b, "working"]]);
  app.runs.stop(b, now.request);
  await own;
  await one.quiet();
  // Nothing runs while the result of one is on its way to the project chat: the order goes on all the same.
  const { goesOn } = app.coordination;
  app.runs.standing.goesOn = (id) => id === main;
  assert.deepEqual(all().find(([chat]) => chat === main), [main, "working"]);
  app.store.keep({ ...app.store.get(main), archived_at: new Date().toISOString() });
  assert.equal(all().some(([chat, state]) => chat === main && state === "working"), false);
  app.store.keep({ ...app.store.get(main), archived_at: null });
  app.runs.standing.goesOn = (id) => goesOn.call(app.coordination, id);
  // What one of them brought while the others went on has no entry of its own once it is over.
  await one.give([{ title: "C", task: "work" }, { title: "D", task: "work" }]);
  await one.quiet();
  assert.deepEqual(all(), [[main, "done"]]);
});

test("the project chat never gets a free shell, and its tasks follow the computer until the chat opts out", async t => {
  const one = await setup(t, { access: "all" });
  const { app, main, folder, drivers } = one;
  app.runs.commands = (plan, level) => level === "all" ? "free" : plan === "claude" ? "contained" : "asks";
  const project = { access: "all", id: folder, follow_auto: true, consent: 2 };
  await one.say(main, "read the project", { project });
  const opened = drivers.claude.log.at(-1);
  assert.equal(opened.commands, "confined");
  assert.equal(opened.access, "folder");
  assert.doesNotMatch(opened.instructions, /dangerouslyDisableSandbox/);
  assert.equal(app.runs.auto(main), true);
  await one.say(main, "read it again", { project, model_id: "plan:chatgpt:gpt-test" });
  assert.equal(drivers.chatgpt.log.at(-1).commands, "");
  await one.give([{ title: "Work", task: "do it" }], { project });
  await one.quiet();
  const task = one.named("Work").id;
  assert.equal(app.runs.auto(task), true);
  app.runs.setAuto(main, false);
  assert.equal(app.runs.auto(task), false);
  await one.say(main, "resume", { project });
  assert.equal(app.runs.auto(main), false);
});

test("the project owner's decision controls use of the original", async t => {
  const one = await setup(t, { access: "all" });
  await one.give([{ title: "Original", task: "hello", own_copy: false }]);
  await one.quiet();
  assert.equal(one.begun().length, 0);
});

test("tasks work within the copy even with the computer default", async t => {
  const one = await setup(t, { access: "all" });
  one.app.access.grant("all", undefined, 2);
  await one.give([{ title: "Copy", task: "hello" }], { project: { access: "all", id: one.folder, follow_auto: true, consent: 2 } });
  await one.quiet();
  const task = one.named("Copy");
  const entry = one.drivers.claude.log.find(item => item.text.startsWith("[Task"));
  assert.deepEqual([entry.access, entry.commands], ["folder", one.app.runs.commands("claude", "folder")]);
  assert.equal(one.app.runs.projects.brings(task), false);
});

test("a request to a chat working in the original needs the same project decision at delivery", async t => {
  const one = await setup(t);
  const { main, app, server, folder, browser } = one;
  const to = await newChat(server);
  await one.say(to, "my chat");
  one.say(main, "steps hush");
  const run = await one.at(main);
  const { look } = app.letters;
  app.letters.look = async () => "limit";
  try {
    assert.equal(await app.letters.send(run, to, "one"), "original");
    assert.equal(app.letters.of(to).length, 0);
    app.access.setOriginal(folder, browser.id);
    assert.equal(await app.letters.send(run, to, "two"), "limit");
    const [letter] = app.letters.of(to);
    const recipient = { chat: to, place: run.place };
    assert.equal(app.letters.fits(recipient, letter), true);
    app.access.setOriginal(folder, "");
    app.access.setOriginal(folder, browser.id);
    assert.equal(app.letters.fits(recipient, letter), false);
    assert.equal(await app.letters.send({ ...run, fixedPermissions: true }, to, "three"), "original");
    assert.equal(await app.letters.send({ ...run, tamed: true }, to, "four"), "original");
  } finally {
    app.letters.look = look;
    app.runs.stop(main, run.request);
    await one.quiet();
  }
});
