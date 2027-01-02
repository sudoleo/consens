/** Many tasks at once: who runs, who waits, and what every page hears of it. */
import assert from "node:assert/strict";
import test from "node:test";

import { ChatTools } from "../../connect/chats_tool.mjs";
import { Runs } from "../../connect/runs.mjs";
import { Slots } from "../../connect/slots.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { saidIn, stepOf, Tasks } from "../../connect/tasks.mjs";
import { computer, frames, newChat, question, roomy, sleep, tempDir, until } from "./helpers.mjs";

const GB = 1024 ** 3;
const last = (result) => result.frames.at(-1);
const conversation = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;

/** What a page knows from its stream: the newest state of each task. */
function watch(server) {
  const exchange = server.request("GET", "/tasks");
  const seen = () => frames(exchange.text()).filter((frame) => frame.type === "tasks").map((frame) => frame.data);
  return {
    exchange, seen,
    now() {
      const tasks = new Map();
      for (const change of seen()) {
        if (change.all) tasks.clear();
        change.tasks.forEach((task) => tasks.set(task.id, task));
        change.gone.forEach((id) => tasks.delete(id));
        change.steps?.forEach(({ id, step }) => tasks.set(id, { ...tasks.get(id), step }));
      }
      return tasks;
    },
  };
}

async function chats(server, count) {
  const made = [];
  for (let i = 0; i < count; i += 1) made.push(await newChat(server));
  return made;
}

test("list_chats tells the project chat why each task waits as the available places change", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const project = { id: "p", access: "folder" };
  const store = new ChatStore(tempDir());
  for (const id of ["busy", "other", "folder", "worker", "provider", "comparison", "permission", "later"]) store.chats.set(id, { id, title: id, project, turn_count: 1 });
  let free = 16 * GB;
  const slots = new Slots({ total: 32 * GB, free: async () => free, now: () => 10_000 });
  await slots.look();
  slots.easy = true;
  slots.ended("claude", "provider_busy", 2);
  const runs = new Runs({ store, slots, access: {} });
  const add = (chat, more = {}) => runs.running.set(chat, {
    chat, provider: "chatgpt", turn: { position: 1, status: "pending", question: chat, agent_settings: {}, agent_activity: [] }, holds: {}, writer: { queued() {} },
    startedAt: Date.now(), queued: true, unprompted: true, ...more,
  });
  add("busy", { queued: false, target: "project", provider: "claude" });
  add("other", { queued: false });
  add("folder", { target: "project" });
  add("worker");
  add("provider", { provider: "claude" });
  add("comparison", { queued: false, apart: true, several: true, helpers: [{ helper: { id: "model", state: "queued" } }] });
  add("model");
  add("permission", { queued: false, step: { command: "secret" }, holds: { open: { hold: { access: { kind: "command", command: "secret" } } } } });
  runs.later = { turnOf: (id) => id === "later" ? "pending" : "" };
  const tools = new ChatTools(runs, { of: () => [] });
  const lead = { chat: "lead", place: project, turn: { agent_activity: [] }, writer: { looked() {} } };
  const list = () => {
    runs.next();
    return tools.list(lead, {}).parts[0];
  };
  const easy = list();
  assert.match(easy, /"busy" .*\nState: at work since/);
  assert.match(easy, /"folder" .*\nState: waits .*project folder/);
  assert.match(easy, /"provider" .*\nState: waits .*provider/);
  assert.match(easy, /"worker" .*\nState: waits .*Go easy on this computer/);
  assert.match(easy, /"comparison" .*\nState: waits .*Go easy on this computer/);
  assert.match(easy, /"permission" .*\nState: waits .*running a command/);
  assert.doesNotMatch(easy, /secret/);
  assert.match(easy, /"later" .*\nState: waits .*plan limit/);
  const read = tools.read(lead, store.get("worker"), {}).parts[0];
  assert.match(read, /Go easy on this computer/);
  assert.doesNotMatch(read, /the model is thinking or writing/);
  assert.equal(runs.tasks.describe("provider").short, undefined, "the page has no special action for a provider limit");
  slots.easy = false;
  free = GB;
  await slots.look();
  const tight = list();
  assert.match(tight, /"worker" .*\nState: waits .*RAM/);
  assert.match(tight, /"provider" .*\nState: waits .*provider/);
  assert.match(tight, /"folder" .*\nState: waits .*project folder/);
  runs.slots = roomy(2);
  await runs.slots.look();
  assert.match(list(), /"worker" .*\nState: waits .*free slot on this computer/);
});

test("a full test queue releases the next answer as soon as one finishes", async (t) => {
  const { server, app, drivers } = await computer(t, { slots: 8 });
  const all = await chats(server, 9);
  const asked = all.map((chat, index) => question(chat, index < 8 ? "hush" : "hi"));
  const answers = asked.map((body) => server.request("POST", "/agent", body));
  await until(() => drivers.claude.log.length === 8);
  assert.equal(app.runs.active.length, 8);
  await until(() => answers[8].text().includes("\"status\":\"queued\""));
  assert.ok(!answers[8].text().includes("event: started"));
  assert.equal((await server.ask("POST", "/agent", question(all[0], "x"))).json.code, "busy", "still one answer per chat");
  assert.equal(drivers.claude.log.length, 8);
  for (const run of app.runs.active) run.session.hurried = true;
  const done = await Promise.all(answers.map((answer) => answer.finish()));
  assert.ok(done.every((answer) => last(answer).type === "final"));
  assert.deepEqual(done.filter((answer) => answer.text.includes("\"queued\"")).length, 1, "who gets in at once never reads that it waits");
});

test("stopping one in line takes it out without asking the provider, the others stay", async (t) => {
  const { server, app, drivers } = await computer(t, { slots: 2 });
  const all = await chats(server, 4);
  const asked = all.map((chat) => question(chat, "slow"));
  const answers = asked.map((body) => server.request("POST", "/agent", body));
  await until(() => answers[3].text().includes("queued"));
  await server.ask("POST", `/agent/chats/${all[2]}/requests/${asked[2].client_request_id}/stop`, {});
  assert.equal(last(await answers[2].finish()).data.code, "cancelled");
  assert.ok(app.runs.running.has(all[3]));
  await Promise.all([0, 1, 3].map((i) => answers[i].finish()));
  assert.equal(drivers.claude.log.length, 3);
});

test("a word to one in line is read once it begins, and shown as read", async (t) => {
  const { server } = await computer(t, { slots: 2 });
  const all = await chats(server, 3);
  const asked = all.map((chat) => question(chat, "slow"));
  const answers = asked.map((body) => server.request("POST", "/agent", body));
  await until(() => answers[2].text().includes("queued"));
  const note = { text: "in French", note_id: "0123456789ab" };
  const notes = `/agent/chats/${all[2]}/requests/${asked[2].client_request_id}/notes`;
  assert.equal((await server.ask("POST", notes, note)).json.status, "added");
  assert.equal((await server.ask("POST", notes, note)).json.status, "added");
  const { response, turn } = last(await answers[2].finish()).data;
  assert.equal(response.split("[in French]").length, 2);
  assert.equal(turn.unread_notes, undefined);
});

test("a used-up plan ends those in line for it, not those of the other plan", async (t) => {
  const { server, app, drivers } = await computer(t, { slots: 2 });
  const all = await chats(server, 4);
  const running = server.request("POST", "/agent", question(all[0], "slow"));
  await until(() => running.text().includes("Hello"));
  let give;
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async (options) => { await new Promise((resolve) => { give = resolve; }); return open(options); };
  const limited = server.request("POST", "/agent", question(all[1], "limit"));
  const same = server.request("POST", "/agent", question(all[2], "hi"));
  const other = server.request("POST", "/agent", question(all[3], "hi", { model_id: "plan:chatgpt:gpt-test" }));
  await until(() => give && other.text().includes("queued"));
  give();
  assert.equal(last(await limited.finish()).data.code, "limit_reached");
  const { data } = last(await same.finish());
  assert.deepEqual([data.code, data.resets_at], ["limit_reached", "2030-03-17T17:46:40.000Z"]);
  assert.equal(last(await other.finish()).type, "final");
  assert.equal(last(await running.finish()).type, "final");
  assert.equal(app.providers.states.claude.state, "limited", "an answer that began before says nothing about the plan now");
  drivers.claude.open = open;
  assert.equal(last(await server.ask("POST", "/agent", question(all[2], "again"))).type, "final");
  assert.equal(app.providers.states.claude.state, "ready", "a later one does");
});

test("a plan that is closed while one waits for it says so when the turn comes", async (t) => {
  const { server, app } = await computer(t, { slots: 2 });
  const all = await chats(server, 3);
  const answers = all.map((chat) => server.request("POST", "/agent", question(chat, "slow")));
  await until(() => answers[2].text().includes("queued"));
  app.providers.allowed = ["chatgpt"];
  assert.equal(last(await answers[2].finish()).data.code, "not_eligible");
});

test("every page sees what runs, waits and ended, and one that comes later as well", async (t) => {
  const { server, app } = await computer(t, { slots: 2 });
  const all = await chats(server, 3);
  const early = watch(server);
  await until(() => early.seen().length === 1);
  assert.deepEqual(early.seen()[0].tasks, []);
  const asked = all.map((chat, index) => question(chat, `slow command ${index}${index < 2 ? " hush" : ""}`));
  const answers = asked.map((body) => server.request("POST", "/agent", body));
  await until(() => early.now().get(all[2])?.state === "queued" && early.now().get(all[0])?.step);
  const task = early.now().get(all[0]);
  assert.deepEqual([task.state, task.title, task.provider, task.label, task.request], ["running", "slow command 0 hush", "claude", "Claude Opus", asked[0].client_request_id]);
  assert.deepEqual(task.step, { kind: "tool", name: "vm_exec", status: "succeeded", command: "python3 sum.py" });
  assert.ok(!early.exchange.text().includes("Hello"), "the text of an answer is not in it");
  const late = watch(server);
  await until(() => late.now().size === 3);
  for (const run of app.runs.active) run.session.hurried = true;
  await Promise.all(answers.map((answer) => answer.finish()));
  await until(() => [...late.now().values()].every((one) => one.state === "done"));
  assert.deepEqual(early.now().size, 3);
  // A page that shows an older answer of the chat has not seen this one.
  await server.ask("POST", `/chats/${all[0]}/seen`, { turn: "f".repeat(32) });
  assert.ok(early.now().has(all[0]));
  await server.ask("POST", `/chats/${all[0]}/seen`, { turn: early.now().get(all[0]).turn });
  await until(() => !early.now().has(all[0]) && !late.now().has(all[0]));
  await server.ask("DELETE", `/chats/${all[1]}`);
  await until(() => !early.now().has(all[1]));
  assert.deepEqual(early.seen().flatMap((change) => change.deleted || []), [all[1]]);
  const next = watch(server);
  await until(() => next.seen().length);
  assert.deepEqual([...next.now().keys()], [all[2]]);
  // News from before the turn was kept with it: the page is told the last one, and that one ends it.
  const { turn, ...older } = app.store.get(all[2]).unseen;
  assert.ok(turn);
  app.store.save({ ...app.store.get(all[2]), unseen: older });
  assert.equal(app.runs.tasks.describe(all[2]).turn, turn);
  await server.ask("POST", `/chats/${all[2]}/seen`, { turn });
  await until(() => !next.now().has(all[2]));
});

test("a task that waits says what the model asks, and nothing of a command", () => {
  const chat = { id: "a", title: "T", updated_at: "now", turns: [] };
  const run = { request: "r", provider: "claude", startedAt: 0, turn: { agent_settings: { label: "M" }, agent_activity: [] } };
  const tasks = new Tasks({ store: { get: () => chat, known: () => chat, gone: () => !chat, chats: new Map() }, running: new Map([["a", run]]) });
  const open = (request) => { run.holds = { open: { request } }; return tasks.describe("a"); };
  assert.deepEqual([open({ question: "Which one?" }).waiting, open({ question: "Which one?" }).asks], [true, "Which one?"]);
  assert.equal(open({ question: "x".repeat(900) }).asks.length, 300);
  assert.deepEqual([open({ command: "rm -rf build" }).waiting, "asks" in open({ command: "rm -rf build" })], [true, false]);
});

test("a task says what the model said last, once", async () => {
  const note = { kind: "progress", id: "completion:1/note", text: "The bug is in the sign-in.\n\nMore of it." };
  assert.equal(saidIn(note), note.text);
  assert.deepEqual([{ ...note, id: "completion:1/thinking" }, { ...note, id: "completion:1/note-aaaaaaaaaaaa", from_user: true }, { kind: "tool", name: "vm_exec" }, { ...note, id: "blocked-task/note" }].map(saidIn), ["", "", "", ""]);
  // A command behind the answer is not what the answer does now, nor is its end.
  assert.equal(stepOf({ kind: "tool", name: "vm_exec", status: "running", behind: true }), null);
  assert.equal(stepOf({ kind: "tool", name: "vm_exec", status: "succeeded", behind: false }), null);
  const chat = { id: "a", title: "T", updated_at: "now", turns: [] };
  const run = { request: "r", provider: "claude", startedAt: 0, step: stepOf({ kind: "tool", name: "vm_exec", status: "running" }), said: saidIn(note), turn: { agent_settings: { label: "M" }, agent_activity: [] } };
  const tasks = new Tasks({ store: { get: () => chat, known: () => chat, gone: () => !chat, chats: new Map() }, running: new Map([["a", run]]) });
  assert.deepEqual([tasks.describe("a").said, tasks.describe("a").step.name], [note.text, "vm_exec"]);
  const stream = tasks.follow();
  const next = async () => JSON.parse(/^data: (.*)$/m.exec((await stream.next()).value)[1]);
  assert.equal((await next()).tasks[0].said, note.text);
  const changes = [];
  for (const said of [note.text, "It works now.", "It works now."]) {
    const change = next();
    await sleep(5);
    run.said = said;
    tasks.changed("a", false);
    changes.push((await change).steps[0].said);
  }
  assert.deepEqual(changes, [undefined, "It works now.", undefined]);
  stream.leave();
});

test("what a Stop ended and what is temporary is no news", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const secret = await newChat(server, { temporary: true });
  const page = watch(server);
  // All of it is over before the other chat begins, so its news would have come by then.
  await server.ask("POST", "/agent", question(secret, "command"));
  await server.ask("DELETE", `/chats/${secret}`);
  const body = question(chat, "hush");
  const answer = server.request("POST", "/agent", body);
  await until(() => page.now().get(chat)?.state === "running");
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
  await answer.finish();
  await until(() => !page.now().size);
  assert.ok(!page.exchange.text().includes(secret));
});

test("a page that says little is told little: many steps become few messages", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const page = watch(server);
  const answer = server.request("POST", "/agent", question(chat, "hush"));
  await until(() => page.now().get(chat));
  const [before, begun] = [page.seen().length, performance.now()];
  const run = app.runs.running.get(chat);
  for (let i = 0; i < 100; i += 1) {
    app.runs.step(run, { kind: "tool", name: "vm_read_file", status: "running", path: `${i}.txt` });
    await sleep(5);
  }
  await until(() => page.now().get(chat).step.path === "99.txt");
  const most = (performance.now() - begun) / 400 + 3;
  assert.ok(page.seen().length - before <= most, `${page.seen().length - before} of ${most}`);
  app.runs.stopAll();
  await answer.finish();
});

test("a page that leaves while nothing happens leaves nothing behind", async (t) => {
  const { server, app } = await computer(t);
  const pages = Array.from({ length: 5 }, () => watch(server));
  await until(() => pages.every((page) => page.seen().length));
  assert.equal(app.runs.tasks.followers.size, 5);
  pages.forEach((page) => server.tell({ t: "cancel", id: page.exchange.id }));
  await until(() => !app.runs.tasks.followers.size);
});

test("a plan that is used up is asked nothing more, not even by one that stopped or was just opening", async (t) => {
  const { server, app, drivers } = await computer(t, { slots: 3 });
  const all = await chats(server, 4);
  const open = drivers.claude.open.bind(drivers.claude);
  let ready;
  drivers.claude.open = async (options) => {
    if (options.chat === all[2]) await new Promise((resolve) => { ready = resolve; });
    return open(options);
  };
  const asked = all.map((chat, i) => question(chat, i < 2 ? "slow" : "x"));
  const answers = asked.map((body) => server.request("POST", "/agent", body));
  await until(() => drivers.claude.log.length === 2 && ready && app.runs.running.get(all[3])?.queued);
  // The person stops the first one just as the provider says that the plan is used up.
  const run = app.runs.running.get(all[0]);
  app.runs.heard(run, { k: "failed", code: "limit_reached", resets_at: 2_000_000_000 });
  app.runs.end(run, { k: "failed", code: "cancelled" });
  assert.equal(last(await answers[0].finish()).data.code, "cancelled");
  assert.equal(last(await answers[3].finish()).data.code, "limit_reached");
  ready();
  const opening = await answers[2].finish();
  assert.equal(last(opening).data.code, "limit_reached");
  assert.ok(!opening.text.includes("event: started"));
  assert.equal(drivers.claude.log.length, 2);
  await answers[1].finish();
});

test("a question that comes in while the program closes is refused, not left pending", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  app.runs.shutdown();
  const answer = await server.ask("POST", "/agent", question(chat, "x"));
  assert.equal(answer.json.code, "device_offline");
  assert.ok(!app.store.get(chat).running);
});

test("a word to one in line that cannot be saved stays with the page", async (t) => {
  const { server, app } = await computer(t, { slots: 2 });
  const all = await chats(server, 3);
  const asked = all.map((chat) => question(chat, "slow"));
  const answers = asked.map((body) => server.request("POST", "/agent", body));
  await until(() => app.runs.running.get(all[2])?.queued);
  const save = app.store.saveTurn;
  app.store.saveTurn = () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
  const note = () => server.ask("POST", `/agent/chats/${all[2]}/requests/${asked[2].client_request_id}/notes`, { note_id: "abcdefabcdef", text: "and this" });
  assert.equal((await note()).status, 409);
  app.store.saveTurn = save;
  assert.equal((await note()).json.status, "added");
  await Promise.all(answers.map((answer) => answer.finish()));
});

test("room depends on current free memory and what the provider bears", async () => {
  let free = 14 * GB;
  let now = 100_000;
  const slots = new Slots({ total: 32 * GB, free: async () => free, now: () => now });
  assert.deepEqual([slots.left(0), slots.left(1), slots.left(2)], [2, 1, 0], "two at any time, more once the computer was looked at");
  await slots.look();
  assert.deepEqual([slots.left(2), slots.left(8), slots.left(16)], [20, 20, 20]);
  assert.equal(slots.reason(8), "");
  free = 3.3 * GB;
  await slots.look();
  assert.equal(slots.left(2), 2);
  slots.started();
  slots.started();
  assert.deepEqual([slots.left(4), slots.tight(4), slots.tight(8)], [0, true, true]);
  now += 6000;
  assert.equal(slots.left(4), 0, "what was seen a while ago does not count");
  assert.equal(new Slots({ total: 8 * GB }).auxiliary, 2);
  assert.equal(new Slots({ total: 128 * GB }).auxiliary, 8);

  assert.ok(slots.takes("claude", 7));
  slots.ended("claude", "provider_busy", 6);
  assert.deepEqual([slots.takes("claude", 2), slots.takes("claude", 3), slots.takes("chatgpt", 7)], [true, false, true]);
  slots.ended("claude", "", 3);
  assert.ok(slots.takes("claude", 3));
  now += 3 * 60_000;
  assert.ok(slots.takes("claude", 7));
});

test("a program kept ready gives way to a question while memory is short, and one of them begins all the same", async (t) => {
  const { server, app } = await computer(t);
  const all = await chats(server, 5);
  await server.ask("POST", "/agent", question(all[0], "hi"));
  assert.equal(app.runs.ready.size, 1);
  app.runs.slots = roomy(8);
  app.runs.slots.free = async () => 1 * GB;
  const answers = all.slice(1).map((chat) => server.request("POST", "/agent", question(chat, "slow")));
  await until(() => app.runs.busy.length === 3 && all.some((chat) => app.runs.running.get(chat)?.short === "memory"));
  assert.equal(app.runs.ready.has(all[0]), false);
  await Promise.all(answers.map((answer) => answer.finish()));
});

test("the programs of the last three chats stay ready", async (t) => {
  const { server, app } = await computer(t);
  const all = await chats(server, 4);
  for (const chat of all) await server.ask("POST", "/agent", question(chat, "hi"));
  assert.deepEqual([...app.runs.ready.keys()], all.slice(1));
  const kept = app.runs.ready.get(all[1]).session;
  await server.ask("POST", "/agent", question(all[1], "hi"));
  assert.equal(app.runs.ready.get(all[1]).session, kept);
  app.runs.closeWarm();
  assert.ok(!kept.alive);
});

test("what waited when the program ended is interrupted, not begun later", async (t) => {
  const { server, app, home } = await computer(t, { slots: 2 });
  const all = await chats(server, 3);
  const answers = all.map((chat) => server.request("POST", "/agent", question(chat, "slow")));
  await until(() => answers[2].text().includes("queued"));
  await app.stop();
  const next = await computer(t, { server, home });
  assert.equal((await conversation(server, all[2])).turns[0].error_code, "interrupted");
  assert.equal(next.drivers.claude.log.length, 0);
});

test("settling an unread result removes it from tasks across reconnect and Undo restores it", async t => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "answer"));
  const page = watch(server);
  await until(() => page.now().has(chat));
  const settle = archived => server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived });
  await settle(true);
  await until(() => !page.now().has(chat));
  const again = watch(server);
  await until(() => again.seen().length);
  assert.equal(again.now().has(chat), false);
  assert.ok((await server.ask("GET", "/bookmarks/archived")).json.bookmarks.some(row => row.id === chat));
  await settle(false);
  await until(() => again.now().has(chat));
});

test("only a fresh reply reopens a running archived chat and sends its real row", async t => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const page = watch(server);
  const answer = server.request("POST", "/agent", question(chat, "slow hush"));
  await until(() => app.runs.running.get(chat)?.session && page.now().has(chat));
  await server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived: true });
  const rows = stream => stream.seen().flatMap(change => change.rows || []).filter(row => row.id === chat);
  await until(() => rows(page).at(-1)?.archived);
  const again = watch(server);
  await until(() => rows(again).at(-1)?.archived);
  app.runs.running.get(chat).session.hurried = true;
  await answer.finish();
  await until(() => [page, again].every(stream => rows(stream).at(-1)?.archived === false));
  assert.equal(page.now().get(chat).state, "done");
});

test("a chat named, pinned or put away on one page is so on the others", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const page = watch(server);
  await until(() => page.seen().length === 1);
  const rows = () => page.seen().flatMap((change) => change.rows || []);
  await server.ask("PATCH", `/bookmarks/${chat}/title`, { title: "Eggs" });
  await until(() => rows().length === 1);
  await server.ask("PATCH", `/bookmarks/${chat}/pin`, { pinned: true });
  await until(() => rows().length === 2);
  await server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived: true });
  await until(() => rows().length === 3);
  await server.ask("PATCH", `/bookmarks/${chat}/archive`, { archived: true });
  assert.deepEqual(rows().map(({ id, title, pinned, archived }) => [id, title, pinned, archived]),
    [[chat, "Eggs", false, false], [chat, "Eggs", true, false], [chat, "Eggs", true, true]]);
  assert.ok(page.seen().slice(1).every((change) => !change.deleted), "it is still there");
});

test("no page hears of the entry of a temporary chat", async (t) => {
  const { server } = await computer(t);
  const chat = (await server.ask("POST", "/chats", { temporary: true })).json.chat.id;
  const page = watch(server);
  await until(() => page.seen().length === 1);
  await server.ask("PATCH", `/bookmarks/${chat}/title`, { title: "Secret" });
  await sleep(150);
  assert.equal(page.seen().length, 1);
});
