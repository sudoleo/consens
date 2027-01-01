/** Tasks at set times on the person's own plan (connect/planned.mjs): what runs when, with which rights, and what is said when it does not. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { markOf } from "../../connect/guide.mjs";
import { cron } from "../../connect/rhythm.mjs";
import { TASK_CHARS, nextTime, readWhen, whenFrom } from "../../connect/planned.mjs";
import { Browser } from "./browser.mjs";
import { callTool } from "./fake_driver.mjs";
import { FakeServer, computer, granted, held, newChat, question, sleep, until } from "./helpers.mjs";
import { HOUR, MORNING, OPUS, daily, local, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";

const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;

// Times -----------------------------------------------------------------------

test("each rhythm finds its next time by this computer's clock, over the change of the clocks as well", () => {
  const next = (when, after) => new Date(nextTime(readWhen(when), local(after))).toString().slice(0, 21);
  assert.equal(next({ every: "daily", time: "08:00" }, "2026-03-02T08:00"), "Tue Mar 03 2026 08:00");
  assert.equal(next({ every: "weekdays", time: "08:00" }, "2026-03-06T09:00"), "Mon Mar 09 2026 08:00");
  assert.equal(next({ every: "weekly", time: "17:30", day: 5 }, "2026-03-02T09:00"), "Fri Mar 06 2026 17:30");
  assert.equal(next({ every: "hourly" }, "2026-03-02T09:10"), "Mon Mar 02 2026 10:00");
  assert.equal(next({ every: "every_6_hours" }, "2026-03-02T18:00"), "Tue Mar 03 2026 00:00");
  assert.equal(next({ every: "days", n: 3, time: "09:00" }, "2026-03-02T08:00"), "Wed Mar 04 2026 09:00");
  assert.equal(next({ every: "days", n: 3, time: "09:00" }, "2026-03-31T09:00"), "Wed Apr 01 2026 09:00", "the count begins anew with each month");
  assert.equal(next({ every: "daily", time: "02:30" }, "2026-03-28T12:00"), "Sun Mar 29 2026 03:30", "02:30 does not exist that night");
  assert.equal(next({ every: "daily", time: "02:30" }, "2026-10-25T02:30:00+02:00"), "Mon Oct 26 2026 02:30", "02:30 comes twice that night");
});

test("a month too short for its day has it on its last one", () => {
  const next = (after) => new Date(nextTime(readWhen({ every: "monthly", time: "08:00", day: 31 }), local(after))).toString().slice(4, 21);
  assert.equal(next("2026-01-31T09:00"), "Feb 28 2026 08:00");
  assert.equal(next("2026-02-28T09:00"), "Mar 31 2026 08:00");
  assert.equal(next("2026-12-31T09:00"), "Jan 31 2027 08:00");
});

test("times nobody can keep are refused", () => {
  for (const when of [{}, { every: "daily" }, { every: "daily", time: "24:00" }, { every: "weekly", time: "08:00" }, { every: "weekly", time: "08:00", day: 8 }, { every: "monthly", time: "08:00", day: "3" }, { every: "once", at: "soon" }, { every: "yearly", time: "08:00" },
    { every: "days", time: "08:00" }, { every: "days", n: 1, time: "08:00" }, { every: "days", n: 11, time: "08:00" }, { every: "days", n: 3 }]) {
    assert.equal(readWhen(when), null, JSON.stringify(when));
  }
});

test("another app's times are taken over only where they stay exactly the same", () => {
  const from = (text) => whenFrom(cron(text, { now: MORNING }).rule);
  for (const [text, when] of [
    ["50 3 * * *", { every: "daily", time: "03:50" }], ["0 9 */3 * *", { every: "days", n: 3, time: "09:00" }], ["0 9 */10 * *", { every: "days", n: 10, time: "09:00" }],
    ["0 7 * * 5", { every: "weekly", time: "07:00", day: 5 }], ["0 7 * * 0", { every: "weekly", time: "07:00", day: 7 }], ["15 8 * * 1-5", { every: "weekdays", time: "08:15" }],
    ["0 * * * *", { every: "hourly" }], ["0 */6 * * *", { every: "every_6_hours" }], ["0 8 28 * *", { every: "monthly", time: "08:00", day: 28 }],
    ["0 8 31 * *", null], ["15 * * * *", null], ["0 8,20 * * *", null], ["*/10 * * * *", null], ["0 9 * * 1,3", null], ["0 9 1 1 *", null], ["0 9 2-31/3 * *", null], ["0 9 */3 * 1", null], ["nonsense", null],
  ]) {
    assert.deepEqual(from(text), when, text);
    if (!when) continue;
    for (let after = MORNING, i = 0; i < 60; i += 1) {
      const next = nextTime(when, after);
      assert.equal(next, cron(text, { now: after }).next, `${text} after ${new Date(after)}`);
      after = next;
    }
  }
});

// Runs ------------------------------------------------------------------------

test("a due task can start beside eight busy chats without anyone pressing Start anyway", async (t) => {
  const { app, server, plan, go, settled } = await planner(t);
  await plan();
  const chats = [];
  for (let i = 0; i < 8; i += 1) chats.push(await newChat(server));
  const held = chats.map((chat) => server.request("POST", "/agent", question(chat, "hush")));
  await until(() => app.runs.busy.length === 8 && app.runs.busy.every((run) => run.session));
  go(MORNING);
  const task = await settled("done");
  assert.equal(task.runs[0].due, new Date(MORNING).toISOString());
  assert.ok(chats.every((chat) => app.runs.running.has(chat)));
  for (const chat of chats) app.runs.running.get(chat).session.hurried = true;
  await Promise.all(held.map((answer) => answer.finish()));
});

test("a task runs at its time in a chat of its own, and the next time in the same one", async (t) => {
  const { server, plan, go, settled, only, drivers } = await planner(t);
  const made = await plan({ name: "Morning news" });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.task.next, new Date(MORNING).toISOString());
  assert.equal(made.json.task.chat, "");
  go(MORNING - 60_000);
  assert.deepEqual((await only()).runs, []);
  go(MORNING + 1000);
  const task = await settled("done");
  assert.equal(task.runs[0].due, new Date(MORNING).toISOString());
  assert.equal(task.next, new Date(MORNING + 24 * HOUR).toISOString());
  const [turn] = await turnsOf(server, task.chat);
  assert.equal(turn.question, "hi there");
  assert.deepEqual(turn.agent_settings.planned, { task: task.id, due: task.runs[0].due });
  assert.match(drivers.claude.log.at(-1).text, /sent by a schedule the person set up/);
  const { bookmarks } = (await server.ask("GET", "/bookmarks")).json;
  assert.equal(bookmarks[0].title, "Morning news");
  assert.equal(task.unread, true);
  await server.ask("POST", `/chats/${task.chat}/seen`, { turn: task.runs[0].turn });
  assert.equal((await only()).unread, false);

  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).runs.length === 2);
  const again = await settled("done");
  assert.equal(again.chat, task.chat);
  assert.equal((await turnsOf(server, task.chat)).length, 2);
  const asked = drivers.claude.log.at(-1);
  assert.equal(asked.session, "", "it begins anew and does not carry every step of the runs before");
  assert.match(asked.text, /earlier_in_this_chat/);
});

test("its chat has no last message: after 600 of them the next run is there as ever", async (t) => {
  const { app, plan, go, settled, only, drivers } = await planner(t);
  await plan();
  go(MORNING);
  const { chat: id } = await settled("done");
  const { store } = app;
  const chat = store.get(id);
  const first = store.turn(id, 1);
  for (let position = 2; position <= 600; position += 1) {
    const turn = { ...first, id: randomBytes(16).toString("hex"), position };
    store.saveTurn(turn);
    chat.turns.push(turn.id);
    // A slow disk takes seconds for all of them, and the line would be taken for dead meanwhile.
    if (position % 20 === 0) await sleep(0);
  }
  chat.turn_count = 600;
  store.save(chat);
  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).runs.length === 2);
  const task = await settled("done");
  assert.equal(task.chat, id);
  assert.equal(store.get(id).turn_count, 601);
  assert.match(drivers.claude.log.at(-1).text, /earlier_in_this_chat/);
});

test("of many runs only the last answers go along", async (t) => {
  const { plan, go, only, drivers } = await planner(t);
  await plan({ when: { every: "hourly" } });
  for (let i = 0; i < 8; i += 1) {
    go(MORNING + i * HOUR);
    await until(async () => { const { runs } = await only(); return runs.length === i + 1 && runs[0].state === "done"; });
  }
  assert.equal(drivers.claude.log.at(-1).text.match(/Person: hi there/g).length, 5);
});

test("what the person wrote in the chat of a task is not forgotten by the next run", async (t) => {
  const { server, plan, go, settled, only, drivers, browser } = await planner(t);
  await plan();
  go(MORNING);
  const { chat } = await settled("done");
  await browser.send(server, "POST /agent", { ...question(chat, "leave out sport"), project: { id: "", access: "own" } });
  const known = drivers.claude.log.at(-1).id;
  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).runs.length === 2);
  await settled("done");
  assert.equal(drivers.claude.log.at(-1).id, known, "the same session goes on");
});

test("a time the computer slept through is missed, and one less than two hours ago still runs", async (t) => {
  const { plan, go, settled, only } = await planner(t);
  await plan();
  go(MORNING + 3 * HOUR);
  const missed = await settled("missed");
  assert.equal(missed.chat, "");
  assert.equal(missed.runs[0].code, "asleep");
  assert.equal(missed.next, new Date(MORNING + 24 * HOUR).toISOString());
  // Off for days, and on again an hour after the last time.
  go(MORNING + 4 * 24 * HOUR + HOUR);
  const task = await settled("done");
  assert.deepEqual(task.runs.map(({ state }) => state), ["done", "missed", "missed"]);
  assert.equal(task.runs[0].due, new Date(MORNING + 4 * 24 * HOUR).toISOString());
  assert.equal((await only()).runs.length, 3, "one line for all the times in between");
});

test("without a line it waits for one, and is missed when none comes in two hours", async (t) => {
  const { app, plan, go, settled, only, time } = await planner(t);
  await plan();
  let line = false;
  app.planned.online = () => line;
  go(MORNING);
  await sleep(20);
  assert.deepEqual((await only()).runs, []);
  line = true;
  time.now += 10 * 60_000;
  app.planned.linked();
  app.clock.check();
  const task = await settled("done");
  assert.equal(task.runs[0].due, new Date(MORNING).toISOString());
  assert.equal(task.runs[0].at, new Date(MORNING + 10 * 60_000).toISOString());

  line = false;
  go(MORNING + 24 * HOUR);
  await sleep(20);
  go(MORNING + 27 * HOUR);
  assert.equal((await settled("missed")).runs[0].code, "offline");
});

test("a run waits until the answer before in its chat is over", async (t) => {
  const { app, server, plan, go, settled, only, time, browser } = await planner(t);
  await plan();
  go(MORNING);
  const { chat } = await settled("done");
  const body = { ...question(chat, "hush"), project: { id: "", access: "own" } };
  server.request("POST", "/agent", await browser.sign("POST /agent", body));
  await until(() => app.runs.running.has(chat));
  go(MORNING + 24 * HOUR);
  await sleep(20);
  assert.equal((await only()).runs.length, 1);
  app.runs.stop(chat, body.client_request_id);
  await until(() => !app.runs.running.has(chat));
  time.now += 60_000;
  app.clock.check();
  await until(async () => (await only()).runs.length === 2);
  await settled("done");
});

test("a one-time task that elapses during the account check is refused before saving", async t => {
  const { app, time, plan, list } = await planner(t);
  const agreed = app.planned.agreed.bind(app.planned);
  app.planned.agreed = async (...args) => {
    const result = await agreed(...args);
    time.now += 1000;
    return result;
  };
  const result = await plan({ when: { every: "once", at: new Date(time.now + 500).toISOString() } });
  assert.deepEqual([result.status, result.json.code, await list()], [422, "time_over", []]);
});

test("one time only: it runs, is over and cannot be set to a time that has passed", async (t) => {
  const { plan, go, settled, change } = await planner(t);
  const past = await plan({ when: { every: "once", at: new Date(MORNING - 2 * HOUR).toISOString() } });
  assert.deepEqual([past.status, past.json.code], [422, "time_over"]);
  const at = new Date(MORNING + 5 * 60_000).toISOString();
  const { json: { task } } = await plan({ when: { every: "once", at } });
  assert.equal(task.next, at);
  go(at);
  const over = await settled("done");
  assert.deepEqual([over.over, over.enabled, over.next], [true, false, null]);
  assert.equal((await change(task.id, { enabled: true })).json.code, "time_over");
  const later = await change(task.id, { enabled: true, when: { every: "once", at: new Date(MORNING + HOUR).toISOString() } });
  assert.deepEqual([later.status, later.json.task.over, later.json.task.enabled], [200, false, true]);
});

test("the same time does not come twice when the clock is set back a little, and a new time zone counts from then on", async (t) => {
  const { app, plan, go, settled, only, time } = await planner(t);
  await plan();
  go(MORNING);
  await settled("done");
  time.now = MORNING - 10 * 60_000;
  app.clock.check();
  assert.equal((await only()).next, new Date(MORNING + 24 * HOUR).toISOString());
  assert.equal((await only()).runs.length, 1);
  process.env.TZ = "America/New_York";
  t.after(() => { process.env.TZ = "Europe/Berlin"; });
  time.now = MORNING + HOUR;
  app.clock.check();
  assert.equal((await only()).next, new Date(MORNING + 6 * HOUR).toISOString());
});

// What goes wrong -------------------------------------------------------------

test("a used-up plan and a lost sign-in stand in the chat with their reason, once and without another try", async (t) => {
  const { app, server, plan, go, settled, only } = await planner(t);
  await plan({ text: "limit" });
  go(MORNING);
  const task = await settled("failed");
  assert.equal(task.runs[0].code, "limit_reached");
  assert.ok(task.runs[0].resets_at);
  go(MORNING + HOUR);
  await sleep(20);
  assert.equal((await only()).runs.length, 1);
  assert.equal(task.enabled, true);
  app.providers.states.claude.state = "signed_out";
  app.providers.seen = async () => {};
  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).runs.length === 2);
  assert.equal((await settled("failed")).runs[0].code, "signed_out");
  const turns = await turnsOf(server, task.chat);
  assert.deepEqual(turns.map(({ error_code: code }) => code), ["limit_reached", "signed_out"]);
});

test("a question nobody answers stands as waiting, and the person hears of it and of the end", async (t) => {
  const server = await FakeServer.open(t, { greeting: { news: true } });
  const { app, plan, go, settled, folder } = await planner(t, { server });
  await plan({ text: "allow", project: { id: folder, access: "folder" } });
  go(MORNING);
  const waiting = await settled("needs");
  const news = () => server.said.filter(({ t: kind }) => kind === "news").map(({ kind }) => kind);
  await until(() => news().length === 1);
  const run = app.runs.running.get(waiting.chat);
  const decide = (action) => server.ask("POST", `/agent/chats/${waiting.chat}/requests/${run.request}/hold`, { id: run.holds.hold.id, action });
  assert.equal((await decide("continue")).status, 403, "a yes needs an approved browser as in any chat");
  assert.equal((await decide("deny")).status, 200);
  await settled("done");
  await until(() => news().length === 3);
  assert.deepEqual(news(), ["waiting", "over", "done"]);
});

test("after a restart a run that was cut off is told, and its time is not made up for", async (t) => {
  const server = await FakeServer.open(t);
  const { app, plan, go, settled, home, user, time } = await planner(t, { server });
  const { json: { task } } = await plan({ text: "hush" });
  go(MORNING);
  await settled("running");
  await app.stop();
  const next = await computer(t, { server, home, userHome: user, start: false, hosts: { planned: { now: () => time.now, again: 0 } } });
  next.app.clock.now = () => time.now;
  await next.app.start();
  const [found] = next.app.planned.list().tasks;
  assert.equal(found.id, task.id);
  assert.deepEqual([found.runs.length, found.runs[0].state, found.runs[0].code], [1, "failed", "interrupted"]);
  assert.equal(found.next, new Date(MORNING + 24 * HOUR).toISOString());
});

test("a program that ended before anything was asked begins the run after its restart, one that ended after that does not", async (t) => {
  for (const asked of [false, true]) {
    const server = await FakeServer.open(t);
    const { app, plan, go, only, home, user, time } = await planner(t, { server });
    await plan();
    if (asked) app.runs.start = () => {};
    else app.planned.online = () => false;
    go(MORNING);
    await until(async () => (asked ? (await only()).runs.length : app.planned.tasks.values().next().value.waits?.code));
    await app.stop();
    const next = await computer(t, { server, home, userHome: user, start: false, hosts: { planned: { now: () => time.now, again: 0 } } });
    next.app.clock.now = () => time.now;
    await next.app.start();
    const [run] = await until(() => { const [{ runs }] = next.app.planned.list().tasks; return runs[0] && runs[0].state !== "running" && runs; });
    assert.deepEqual([run.state, run.code, next.drivers.claude.log.length], asked ? ["missed", "interrupted", 0] : ["done", undefined, 1]);
    assert.equal(next.app.planned.list().tasks[0].next, new Date(MORNING + 24 * HOUR).toISOString());
  }
});

// Rights ----------------------------------------------------------------------

test("making, changing and starting one needs an approved browser on every level, pausing and deleting does not", async (t) => {
  const { server, plan, change, only, list, app } = await planner(t);
  const stranger = await Browser.make("Somebody");
  assert.equal((await plan({}, { by: stranger })).status, 403);
  assert.equal((await server.ask("POST", "/planned", { id: "a".repeat(32), text: "hi", when: daily, ...OPUS })).status, 403);
  const { json: { task } } = await plan();
  assert.equal((await change(task.id, { text: "something else" }, stranger)).status, 403);
  assert.equal((await stranger.send(server, `POST /planned/${task.id}/run`, { request: "r1" })).status, 403);
  assert.equal((await server.ask("PATCH", `/planned/${task.id}`, { enabled: false, text: "something else" })).status, 403);
  assert.equal((await only()).prompt, "hi there");
  assert.equal((await server.ask("PATCH", `/planned/${task.id}`, { enabled: false })).json.task.enabled, false);
  assert.equal(app.clock.of("plan").length, 0);
  assert.equal((await server.ask("PATCH", `/planned/${task.id}`, { enabled: true })).status, 403);
  assert.equal((await server.ask("DELETE", `/planned/${task.id}`)).status, 200);
  assert.deepEqual(await list(), []);
});

test("a run works in the folder it was signed for, and not beyond what the computer granted", async (t) => {
  const { plan, go, settled, folder, project, drivers } = await planner(t, { most: "folder" });
  assert.equal((await plan({ project: { id: folder, access: "all" } })).json.code, "access_denied");
  assert.equal((await plan({ project: { id: "0".repeat(12), access: "folder" } })).json.code, "folder_unknown");
  await plan({ project: { id: folder, access: "folder" } });
  go(MORNING);
  const task = await settled("done");
  assert.equal(task.folder, "shop");
  assert.deepEqual([drivers.claude.log.at(-1).workspace, drivers.claude.log.at(-1).access], [project, "folder"]);
});

for (const [what, code, lose] of [
  ["the access of the computer", "access_denied", ({ app }) => app.access.grant("own")],
  ["the folder", "folder_unknown", ({ app, folder }) => app.access.removeFolder(folder)],
  ["the browser that signed", "device_unknown", ({ app, browser }) => app.access.removeDevice(browser.id)],
  ["the connection of the computer", "device_unknown", ({ app }) => { app.planned.tasks.values().next().value.connection = "another"; app.enforce(); }],
]) {
  test(`without ${what} a task is off at once, says why and stays off when that comes back`, async (t) => {
    const setup = await planner(t);
    const { plan, go, only, folder, app, browser } = setup;
    await plan({ project: { id: folder, access: "folder" } });
    await lose(setup);
    const task = await only();
    assert.deepEqual([task.enabled, task.off, task.next], [false, code, null]);
    app.access.grant("all");
    await app.access.addFolder(setup.given);
    await browser.approved(app);
    go(MORNING);
    await sleep(20);
    assert.deepEqual((await only()).runs, []);
    const on = await setup.change(task.id, { enabled: true });
    assert.deepEqual([on.status, on.json.task.enabled, on.json.task.off], [200, true, ""]);
  });
}

test("a folder that is not there right now is no lost right: the run says so and the next one tries again", async (t) => {
  const { plan, go, settled, only, folder, project } = await planner(t);
  await plan({ project: { id: folder, access: "folder" } });
  fs.renameSync(project, `${project}-away`);
  go(MORNING);
  const task = await settled("failed");
  assert.deepEqual([task.runs[0].code, task.enabled], ["folder_gone", true]);
  fs.renameSync(`${project}-away`, project);
  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).runs.length === 2);
  await settled("done");
});

test("a task whose chat is damaged says so, and goes on in a new one once the person resumes it", async (t) => {
  const { app, server, plan, go, settled, only, change } = await planner(t);
  const { json: { task } } = await plan({});
  go(MORNING);
  const { chat } = await settled("done");
  fs.writeFileSync(app.store.path(chat, "chat.json"), "\0".repeat(200));
  app.store.chats.delete(chat);
  app.store.unread.add(chat);
  await server.ask("GET", "/bookmarks");
  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).off);
  assert.deepEqual([(await only()).off, (await only()).runs[0].code], ["chat_damaged", "chat_damaged"]);
  assert.equal((await change(task.id, { enabled: true })).json.task.enabled, true);
  go(MORNING + 48 * HOUR);
  await until(async () => (await only()).runs[0].state === "done");
  assert.notEqual((await only()).chat, chat);
});

test("a chat that was given less access takes its task along, and a deleted one ends it until the person says otherwise", async (t) => {
  const { app, server, plan, go, settled, only, folder, change } = await planner(t);
  const { json: { task } } = await plan({ project: { id: folder, access: "folder" } });
  go(MORNING);
  const { chat } = await settled("done");
  app.runs.lower(chat, "own");
  assert.equal((await only()).off, "access_changed");
  // With the rights of the chat it may go on there.
  assert.equal((await change(task.id, { enabled: true, project: { id: folder, access: "own" } })).json.task.chat, chat);
  await server.ask("DELETE", `/chats/${chat}`);
  const gone = await only();
  assert.deepEqual([gone.off, gone.chat, gone.runs[0].chat], ["chat_gone", "", ""]);
  assert.equal((await change(task.id, { enabled: true })).json.task.enabled, true);
  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).runs.length === 2);
  assert.notEqual((await settled("done")).chat, chat);
});

// What the person does --------------------------------------------------------

test("run now is the one run of a task that runs once", async (t) => {
  const { app, server, browser, plan, go, settled } = await planner(t);
  const { json: { task } } = await plan({ when: { every: "once", at: new Date(MORNING + HOUR).toISOString() } });
  assert.equal((await browser.send(server, `POST /planned/${task.id}/run`, { request: "click" })).status, 202);
  const now = await settled("done");
  assert.deepEqual([now.over, now.enabled, now.next, now.runs.length], [true, false, null, 1]);
  assert.ok(!app.clock.get(`plan:${task.id}`));
  go(MORNING + 2 * HOUR);
  assert.equal((await settled("done")).runs.length, 1);
});

test("run now begins once per click, also on a paused task, and leaves its times alone", async (t) => {
  const { server, plan, settled, only, browser } = await planner(t);
  const { json: { task } } = await plan({ text: "slow" });
  const run = (request) => browser.send(server, `POST /planned/${task.id}/run`, { request });
  assert.equal((await run("click-1")).status, 202);
  assert.equal((await run("click-1")).status, 202, "the same click once more");
  assert.equal((await run("click-2")).json.code, "busy");
  const running = await settled("running");
  assert.deepEqual([running.runs.length, running.runs[0].due, running.next], [1, null, new Date(MORNING).toISOString()]);
  await server.ask("POST", `/agent/chats/${running.chat}/requests/click-1/stop`, {});
  await settled("stopped");
  await server.ask("PATCH", `/planned/${task.id}`, { enabled: false });
  assert.equal((await run("click-3")).status, 202);
  assert.equal((await only()).enabled, false);
});

test("paused, changed, deleted or stopped while a file still goes back in its chat, a task does not begin", async (t) => {
  for (const [how, code] of [["paused", "task_changed"], ["changed", "task_changed"], ["deleted", "task_changed"], ["stopped", "cancelled"]]) {
    const { app, server, plan, settled, browser, drivers } = await planner(t);
    const { json: { task } } = await plan({ text: "hi" });
    const run = (request) => browser.send(server, `POST /planned/${task.id}/run`, { request });
    await run("click-1");
    const { chat } = await settled("done");
    const waits = held(app);
    const asked = run("click-2");
    await waits.reached;
    if (how === "stopped") await server.ask("POST", `/agent/chats/${chat}/requests/click-2/stop`, {});
    else if (how === "deleted") assert.equal((await server.ask("DELETE", `/planned/${task.id}`)).status, 200);
    else assert.equal((await (how === "paused" ? server.ask("PATCH", `/planned/${task.id}`, { enabled: false }) : browser.send(server, `PATCH /planned/${task.id}`, { text: "something else" }))).status, 200, how);
    waits.go();
    const { json } = await asked;
    assert.equal(json.code, code, `${how} ${JSON.stringify(json)}`);
    assert.deepEqual([(await turnsOf(server, chat)).length, drivers.claude.log.length], [1, 1], how);
  }
});

test("a Stop that overtakes its own Run now keeps it from starting, and says so", async (t) => {
  const { server, plan, settled, only, browser } = await planner(t);
  const { json: { task } } = await plan({ text: "hi" });
  const run = (request) => browser.send(server, `POST /planned/${task.id}/run`, { request });
  await run("click-1");
  const { chat } = await settled("done");
  await server.ask("POST", `/agent/chats/${chat}/requests/click-2/stop`, {});
  assert.deepEqual([(await run("click-2")).json.code, (await only()).runs.length], ["cancelled", 1]);
  assert.equal((await run("click-3")).status, 202);
});

test("a task sent twice is one, a changed one keeps its chat, and another folder begins a new one", async (t) => {
  const { plan, list, go, settled, change, folder } = await planner(t);
  const id = "b".repeat(32);
  await plan({}, { id });
  await plan({}, { id });
  assert.equal((await list()).length, 1);
  go(MORNING);
  const { chat } = await settled("done");
  const changed = await change(id, { text: "hi again", when: { every: "weekly", time: "09:30", day: 5 }, model_id: "plan:chatgpt:gpt-test" });
  assert.deepEqual([changed.json.task.prompt, changed.json.task.provider, changed.json.task.chat], ["hi again", "chatgpt", chat]);
  assert.deepEqual([changed.json.task.rhythm.every, changed.json.task.rhythm.days], ["week", [5]]);
  assert.equal((await change(id, { project: { id: folder, access: "folder" } })).json.task.chat, "");
  for (const body of [{ text: "" }, { when: { every: "daily" } }, { model_id: "openai/gpt" }]) assert.equal((await change(id, body)).status, 422);
  assert.equal((await list())[0].prompt, "hi again");
});

test("the next run follows the instructions of the project its chat was moved into, and an approved browser has to say so", async (t) => {
  const { server, plan, only, change, go, settled, drivers } = await planner(t);
  const { json: { task } } = await plan();
  assert.equal("guide" in task, false);
  assert.equal((await change(task.id, { project_instructions: "Prices in euros." })).json.code, "chat_gone");
  go(MORNING);
  const { chat, guide } = await settled("done");
  assert.equal(guide, "");
  assert.equal((await server.ask("PATCH", `/planned/${task.id}`, { project_instructions: "Prices in euros." })).json.code, "proof_required");
  assert.equal((await change(task.id, { project_instructions: "x".repeat(8001) })).status, 422);
  assert.equal((await change(task.id, { project_instructions: "Prices in euros." })).json.task.guide, markOf("Prices in euros."));
  go(MORNING + 24 * HOUR);
  await until(async () => (await only()).runs.length === 2 && (await only()).runs[0].state === "done");
  assert.match(drivers.claude.log.at(-1).instructions, /<project_instructions>\nPrices in euros\.\n/);
  assert.equal((await only()).chat, chat);
  assert.equal((await change(task.id, { project_instructions: "" })).json.task.guide, "");
});

test("a long prompt is taken whole or not at all, and all of them fit into one answer", async (t) => {
  const { plan, list, change } = await planner(t);
  const long = "ü".repeat(TASK_CHARS);
  const made = await plan({ text: long, when: { every: "days", n: 3, time: "09:00" } });
  assert.deepEqual([made.json.task.prompt.length, made.json.task.when, made.json.task.rhythm.every, made.json.task.rhythm.n], [16_000, { every: "days", n: 3, time: "09:00" }, "day", 3]);
  assert.equal((await plan({ text: `${long}x` })).status, 422);
  const answers = [];
  for (let i = 0; i < 25; i += 1) answers.push(await plan({ text: long }));
  const refused = answers.filter(({ status }) => status !== 201);
  assert.ok(refused.length && refused.every(({ status, json }) => status === 409 && json.code === "tasks_full"));
  assert.equal((await list()).length, 26 - refused.length);
  assert.equal((await change(made.json.task.id, { text: "short" })).status, 200);
  assert.equal((await plan({ text: long })).status, 201);
});

test("a deleted task runs no more and its chat stays", async (t) => {
  const { server, app, plan, go, settled } = await planner(t);
  const { json: { task } } = await plan();
  go(MORNING);
  const { chat } = await settled("done");
  await server.ask("DELETE", `/planned/${task.id}`);
  go(MORNING + 24 * HOUR);
  await sleep(20);
  assert.equal(app.store.get(chat).turn_count, 1);
});

test("a task that cannot be written down is not there", async (t) => {
  const { app, plan, list } = await planner(t);
  const save = app.planned.save.bind(app.planned);
  app.planned.save = () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
  const refused = await plan();
  assert.deepEqual([refused.status, refused.json.code], [500, "disk_full"]);
  app.planned.save = save;
  assert.deepEqual(await list(), []);
  assert.equal(app.clock.of("plan").length, 0);
});

test("a damaged list is an empty one, and the program starts", async (t) => {
  const server = await FakeServer.open(t);
  const { app, home, user } = await planner(t, { server });
  await app.stop();
  fs.writeFileSync(path.join(app.device.dir, "planned.json"), "{\"tasks\": [{\"id\": 7}, null");
  const next = await computer(t, { server, home, userHome: user });
  assert.deepEqual(next.app.planned.list().tasks, []);
});

// The tool ----------------------------------------------------------------------

test("the AI of a chat prepares a card and creates nothing; what the person confirms runs in that chat", async (t) => {
  const { server, list, plan, go, only, app } = await planner(t);
  const chat = await newChat(server);
  const said = { task: "Sum up the open issues", repeat: "weekly", time: "08:00", day: "monday" };
  await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["prepare_schedule", said]])}`, { schedules: true }));
  const [turn] = await turnsOf(server, chat);
  assert.deepEqual(turn.agent_schedule.when, { every: "weekly", time: "08:00", day: 1 });
  assert.deepEqual([turn.agent_schedule.text, turn.agent_schedule.model_id], [said.task, "plan:claude:opus"]);
  assert.deepEqual(await list(), []);
  const { text, when } = turn.agent_schedule;
  assert.equal((await plan({ chat, text, when })).status, 201);
  go(MORNING);
  await until(async () => (await only()).runs[0]?.state === "done");
  assert.equal(app.store.get(chat).turn_count, 2);
});

test("the tool says no where nobody could see its card or its times make no sense", async (t) => {
  const { app, server } = await planner(t);
  const chat = await newChat(server);
  const call = async (args, more = {}) => {
    const body = question(chat, "hush", more);
    server.request("POST", "/agent", body);
    const run = await until(() => { const found = app.runs.running.get(chat); return found?.entry?.door && found.begun !== undefined && found; });
    const { message } = await callTool(run.entry.door, "tools/call", { name: "prepare_schedule", arguments: args });
    const { agent_schedule: made } = run.turn;
    app.runs.stop(chat, body.client_request_id);
    await until(() => !app.runs.running.has(chat));
    return { text: message.result.content[0].text, made };
  };
  const fine = { task: "hi", repeat: "daily", time: "08:00" };
  assert.match((await call(fine)).text, /cannot show this/);
  for (const [more, reason] of [[{ time: "8" }, /cannot be read/], [{ task: "" }, /has to have/], [{ repeat: "once", day: "2020-01-01" }, /is over/], [{ repeat: "once", day: "2026-02-31" }, /cannot be read/]]) {
    const { text, made } = await call({ ...fine, ...more }, { schedules: true });
    assert.match(text, reason);
    assert.equal(made, undefined);
  }
});

test("the model hears when a task would run and what time it is, and may say how long from now", async (t) => {
  const { app, server } = await planner(t);
  const chat = await newChat(server);
  const prepare = async (args) => {
    const body = question(chat, "hush", { schedules: true });
    server.request("POST", "/agent", body);
    const run = await until(() => { const found = app.runs.running.get(chat); return found?.entry?.door && found.begun !== undefined && found; });
    const { message } = await callTool(run.entry.door, "tools/call", { name: "prepare_schedule", arguments: args });
    const { agent_schedule: made } = run.turn;
    app.runs.stop(chat, body.client_request_id);
    await until(() => !app.runs.running.has(chat));
    return { text: message.result.content[0].text, made };
  };
  const before = Date.now();
  const soon = await prepare({ task: "Remind me of the tea", repeat: "once", in_minutes: 30 });
  const at = Date.parse(soon.made.when.at);
  assert.ok(at >= before + 30 * 60_000 && at <= Date.now() + 30 * 60_000);
  const clock = (moment) => new Date(moment).toTimeString().slice(0, 5);
  assert.ok(soon.text.includes(`would run on ${new Date(at).toLocaleDateString("en-GB", { weekday: "long" })}`) && soon.text.includes(clock(at)), soon.text);
  assert.match((await prepare({ task: "hi", repeat: "daily", time: "08:00" })).text, /first run would be on \w+[^;]* 08:00; it is /);
  assert.match((await prepare({ task: "hi", repeat: "once", day: "2020-01-01", time: "08:00" })).text, /This time is over\. It is \w+/);
  for (const minutes of [0, 1.5, 600_000]) assert.match((await prepare({ task: "hi", repeat: "once", in_minutes: minutes })).text, /cannot be read/);
});

test("a temporary chat does not have the tool", async (t) => {
  const { app, server } = await planner(t);
  const chat = await newChat(server, { temporary: true });
  const names = (entry) => app.runs.toolbox.parts.find((part) => part.planned).tools(entry).map(({ name }) => name);
  assert.deepEqual(names({ chat }), []);
  assert.deepEqual(names({ chat: await newChat(server) }), ["prepare_schedule"]);
});

test("version evidence: an imported task keeps its release through edits and refuses a changed alias", async t => {
  const { app, plan, only, change } = await planner(t);
  const state = app.providers.states.claude;
  const select = label => { state.models = [{ id: "opus", label }]; };
  select("Claude Opus 5.6");
  const { json: { task } } = await plan({ taken: "a".repeat(16), taken_model: "claude-opus-5-6", confirmed_model: "Opus 5.6" });
  const original = app.planned.tasks.get(task.id);
  select("Claude Opus 5.7");
  await change(task.id, { text: "same model" });
  const shown = await only();
  assert.equal(shown.taken_model, "claude-opus-5-6");
  assert.equal(shown.model, "Claude Opus 5.6");
  assert.equal(shown.current_model, "Claude Opus 5.7");
  const why = () => app.planned.overtaken({ task: task.id, order: original.order });
  assert.equal(why(), "model_changed");
  select("Claude Opus 5.6");
  state.models_stale = true;
  assert.equal(why(), "models_unavailable");
  state.models_stale = false;
  assert.equal(why(), "");
  select("Claude Opus 5.7");
  await change(task.id, { ...OPUS, confirmed_model: "Opus 5.7" });
  assert.equal(why(), "");
  assert.equal((await only()).taken_model, "claude-opus-5-6");
});

test("version evidence: a change after selection cannot silently start a different scheduled model", async t => {
  const { app, plan, drivers } = await planner(t);
  const state = app.providers.states.claude;
  state.models = [{ id: "opus", label: "Claude Opus 5.6" }];
  const taken = "b".repeat(16);
  const { json: { task } } = await plan({ taken });
  const saved = app.planned.tasks.get(task.id);
  state.models = [{ id: "opus", label: "Claude Opus 5.7" }];
  assert.equal(app.planned.overtaken({ task: task.id, order: saved.order }), "model_changed");
  assert.equal((await plan({ taken, confirmed_model: "Opus 5.6" })).status, 409);
  assert.equal(drivers.claude.log.length, 0);
});

test("version evidence: a due import refreshes the alias and waits for a new choice before dispatch", async t => {
  const { app, drivers: { claude }, plan, go, change, settled, browser, server } = await planner(t);
  const look = claude.look.bind(claude);
  let label = "Claude Opus 5.6";
  claude.look = async () => ({ ...await look(), models: [{ id: "opus", label, efforts: [] }] });
  await app.providers.refresh("claude");
  await plan({ taken: "a".repeat(16), taken_model: "claude-opus-5-6", confirmed_model: "Opus 5.6" });
  label = "Claude Opus 5.7";
  go(MORNING);
  const task = await settled("failed");
  assert.deepEqual([task.enabled, task.off, task.current_model], [false, "model_changed", label]);
  assert.equal(claude.log.length, 0);
  assert.equal((await change(task.id, { enabled: true })).status, 409);
  assert.equal((await change(task.id, { enabled: true, ...OPUS, confirmed_model: "Opus 5.7" })).status, 200);
  assert.equal((await browser.send(server, `POST /planned/${task.id}/run`, { request: "click" })).status, 202);
  assert.equal((await settled("done")).model, label);
  assert.equal(claude.log.length, 1);
});
