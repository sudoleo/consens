import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { computer, frames, granted, newChat, question, tempDir, until } from "./helpers.mjs";
import { Processes, TOTAL, WELL } from "./struggles.mjs";

const TIGHT = { ...WELL, warned: 2 };
const CRITICAL = { ...WELL, warned: 4 };
const QUICK = { idle: 60_000, open: 60_000, working: 60_000, again: 60_000, critical: 60_000, calms: 0, eases: 0 };

/** A computer whose state the test sets: `is(reading)` looks at it until that counts. */
async function struggling(t, { times = {}, make = computer, ...more } = {}) {
  const processes = new Processes([{ pid: process.pid, parent: 1, mb: 200, age: 9000 }]);
  let seen = WELL;
  const setup = await make(t, {
    strain: { platform: "darwin", read: async () => seen, times: { ...QUICK, ...times.strain } },
    relief: { platform: "darwin", total: TOTAL, execute: processes.execute, kill: processes.kill, there: processes.there, room: async () => true, times: { tell: 0, last: 0, next: 0, quiet: 0, ...times.relief } }, ...more,
  });
  const { app } = setup;
  const look = async (reading = seen) => {
    seen = reading;
    await app.strain.look();
    await app.strain.look();
    return app.strain.name;
  };
  /** Gives the program of a chat a place in the made-up table. */
  const process_ = (chat, mb = 400) => {
    const { pid } = (app.runs.running.get(chat) || app.runs.ready.get(chat)).session;
    processes.rows.push({ pid, parent: process.pid, mb, age: 9000 });
    return pid;
  };
  const follow = setup.server.request("GET", "/tasks");
  const told = () => frames(follow.text()).filter(({ data }) => "strain" in data).map(({ data }) => data.strain);
  return { ...setup, look, processes, place: process_, told };
}
const at = (app, chat) => until(() => app.runs.running.get(chat)?.sentAt || app.runs.running.get(chat)?.entry);

test("a program kept ready goes first, and what it held is said; a computer that is well is left alone", async (t) => {
  const { app, server, look, place, told } = await struggling(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hello"));
  place(chat, 700);
  assert.equal(await look(), "good");
  assert.equal(app.runs.ready.size, 1);
  assert.equal(await look(TIGHT), "tight");
  assert.equal(app.runs.ready.size, 0);
  await until(() => told().at(-1)?.freed);
  assert.deepEqual([told().at(-1).level, told().at(-1).freed], ["tight", 700 * 1024 ** 2]);
  const later = await server.ask("POST", "/agent", question(chat, "and now"));
  assert.equal(later.frames.at(-1).type, "final", "it is there again as soon as it is needed");
  await look(WELL);
  await until(() => told().at(-1) === null);
});

test("as long as the computer holds, the last chat keeps its program", async (t) => {
  const { app, server, look } = await struggling(t);
  await look(TIGHT);
  app.strain.calm = true;
  for (let i = 0; i < 2; i += 1) {
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "hello"));
  }
  assert.equal(app.runs.ready.size, 2);
  const last = [...app.runs.ready.keys()].at(-1);
  await app.relief.look();
  assert.deepEqual([...app.runs.ready.keys()], [last]);
});

test("one waits for room and says so, whoever is alone never does, and the person can begin it all the same", async (t) => {
  const { app, server, look, told } = await struggling(t);
  assert.equal(await look(CRITICAL), "critical");
  const [first, second, third] = [await newChat(server), await newChat(server), await newChat(server)];
  const one = question(first, "hush"), two = question(second, "hello"), three = question(third, "hello");
  server.request("POST", "/agent", one);
  await at(app, first);
  const waiting = server.request("POST", "/agent", two);
  const patient = server.request("POST", "/agent", three);
  await until(() => app.runs.running.get(second)?.short === "memory" && app.runs.running.get(third)?.short === "memory");
  assert.equal(app.runs.tasks.describe(second).state, "queued");
  assert.equal(app.runs.tasks.describe(second).short, "memory");
  await until(() => frames(waiting.text()).some(({ data }) => data.status === "queued" && data.short === "memory"));
  assert.equal(told().at(-1).level, "critical");

  assert.equal((await server.ask("POST", `/agent/chats/${second}/requests/${two.client_request_id}/start`, {})).status, 200);
  assert.equal((await waiting.finish()).frames.at(-1).type, "final");
  assert.equal(app.runs.running.get(third).queued, true, "only the one it was said of");
  assert.equal((await server.ask("POST", `/agent/chats/${second}/requests/${two.client_request_id}/start`, {})).status, 404);

  await look(WELL);
  await look(WELL);
  assert.equal((await patient.finish()).frames.at(-1).type, "final");
  assert.equal(app.runs.running.has(first), true, "what worked went on all the while");
  app.runs.stop(first, one.client_request_id);
});

test("a computer that stands at its warning takes one question somebody waits for, and while it holds one more after the other", async (t) => {
  const { app, server, look } = await struggling(t);
  await look(TIGHT);
  let now = Date.now();
  app.runs.slots.now = () => now;
  const chats = [];
  for (let i = 0; i < 3; i += 1) {
    chats.push(await newChat(server));
    server.request("POST", "/agent", question(chats[i], "hush"));
  }
  await at(app, chats[0]);
  await until(() => chats.every((chat) => app.runs.running.has(chat)));
  const working = () => chats.filter((chat) => app.runs.running.get(chat) && !app.runs.running.get(chat).queued).length;
  const again = async () => { await app.runs.slots.look(); app.runs.next(); return working(); };
  app.strain.calm = false;
  assert.equal(await again(), 2, "it still gets worse, but the person sits in front of it");
  const [ahead, waits] = [app.runs.running.get(chats[1]), app.runs.running.get(chats[2])];
  assert.deepEqual([ahead.ahead, waits.short], [true, "memory"], "one at a time");
  ahead.ahead = false;
  assert.equal(app.runs.attended({}), true);
  for (const nobody of [{ unprompted: true }, { parent: {} }, { several: {} }]) assert.equal(app.runs.attended(nobody), false, "nobody waits for that one");
  app.runs.slots.easy = true;
  assert.equal(app.runs.attended({}), false, "the person wants it spared");
  app.runs.slots.easy = false;
  ahead.ahead = true;
  app.strain.calm = true;
  assert.equal(await again(), 2, "what the second one takes is not known yet");
  now += 21_000;
  assert.equal(await again(), 3);
  app.runs.stopAll();
});

test("starting a project on its own brings the next critical look forward", async (t) => {
  const { app, look } = await struggling(t, { times: { strain: { open: 15_000, critical: 3000 } } });
  app.strain.clock = () => 100_000;
  await look(CRITICAL);
  assert.equal(app.strain.due, 115_000);
  app.running.launch = async () => {};
  const { id } = app.running.start({ chat: "only", command: "serve", folder: tempDir() });
  try {
    assert.equal(app.strain.due, 103_000);
  } finally {
    app.running.entries.delete(id);
  }
});

test("projects go after that, but none that somebody looks at, that an answer works on, or that a browser is connected to", async (t) => {
  const { app, processes } = await struggling(t);
  const ended = [];
  const project = (id, more = {}) => ({ id, chat: id, title: id, state: "up", pid: 100 + Number(id), port: 5000 + Number(id), watching: 0, unseen: 10 * 60_000, ...more });
  for (const entry of [project("1"), project("2", { watching: 1 }), project("3"), project("4"), project("5", { unseen: 60_000 })]) app.running.entries.set(entry.id, entry);
  processes.rows.push({ pid: 101, parent: process.pid, mb: 1200, age: 9000 });
  processes.open.add(5004);
  app.running.busy = (chat) => chat === "3";
  app.running.stop = async (id, why) => { ended.push([id, why]); app.running.entries.delete(id); };
  t.after(() => app.running.entries.clear());
  await app.strain.look();
  assert.deepEqual(ended, []);
  app.strain.read = async () => TIGHT;
  app.strain.hinted = true;
  await app.strain.look();
  assert.deepEqual(ended, [], "first what nobody would miss at all");
  await app.strain.look();
  assert.deepEqual(ended, [["1", "scarce"]]);
  assert.equal(app.relief.spell.freed, 1200 * 1024 ** 2);
  app.strain.read = async () => CRITICAL;
  await app.strain.look();
  assert.deepEqual(ended.at(-1), ["5", "scarce"], "sooner when it is critical");
});

test("the last resort ends one command, the largest, and the answer goes on and learns why", async (t) => {
  const { app, server, look, place, processes, told } = await struggling(t, { times: { relief: { last: 0, next: 60_000 } } });
  const [chat, other] = [await newChat(server), await newChat(server)];
  const asked = question(chat, "hush");
  server.request("POST", "/agent", asked);
  server.request("POST", "/agent", question(other, "hush"));
  await until(() => app.runs.running.get(chat)?.session && app.runs.running.get(other)?.session);
  const run = app.runs.running.get(chat);
  for (const id of [chat, other]) app.runs.running.get(id).sentAt = Date.now() - 100_000;
  const pid = place(chat), its = place(other);
  // Its largest child was there before the question: a server of the person's.
  processes.rows.push({ pid: 300, parent: pid, mb: 9000, age: 5000 }, { pid: 301, parent: pid, mb: 100, real: 200, age: 30 }, { pid: 302, parent: 301, mb: 900, real: 6000, age: 20 }, { pid: 303, parent: its, mb: 5000, age: 20 });
  assert.equal(await look(TIGHT), "tight");
  assert.deepEqual(processes.ended, [], "never while it is only tight");
  await look(CRITICAL);
  assert.deepEqual(processes.ended, [[301, "SIGTERM"]]);
  assert.equal(app.runs.running.get(chat), run, "the answer is still there");
  assert.match(run.session.notes.at(-1).text, /about to run out of memory.*6\.1 GB.*exit code/s);
  await until(() => told().at(-1)?.ended);
  assert.deepEqual(told().at(-1).ended, [{ kind: "command", chat, bytes: 6200 * 1024 ** 2 }]);
  await look(CRITICAL);
  assert.equal(processes.ended.length, 1, "what that brought is seen first");
  app.runs.stopAll();
});

test("nothing is ended that would save little, nor once the computer has caught itself", async (t) => {
  const { app, server, look, place, processes } = await struggling(t);
  const chat = await newChat(server);
  server.request("POST", "/agent", question(chat, "hush"));
  await until(() => app.runs.running.get(chat)?.session);
  app.runs.running.get(chat).sentAt = Date.now() - 100_000;
  const pid = place(chat);
  processes.rows.push({ pid: 301, parent: pid, mb: 2000, age: 30 });
  await look(CRITICAL);
  assert.deepEqual(processes.ended, []);
  processes.rows.find((row) => row.pid === 301).mb = 8000;
  app.strain.still = async () => 0;
  await look(CRITICAL);
  assert.deepEqual(processes.ended, []);
  app.runs.stopAll();
});

test("a command waits for the heavy one of another chat, not for its own, once and not for long", async (t) => {
  const { app, server, look, place, processes } = await struggling(t, { times: { relief: { last: 60_000, breath: 200 } } });
  const [heavy, light] = [await newChat(server), await newChat(server)];
  for (const chat of [heavy, light]) server.request("POST", "/agent", question(chat, "hush"));
  await until(() => [heavy, light].every((chat) => app.runs.running.get(chat)?.session));
  const [a, b] = [heavy, light].map((chat) => app.runs.running.get(chat));
  for (const run of [a, b]) run.sentAt = Date.now() - 100_000;
  processes.rows.push({ pid: 301, parent: place(heavy), mb: 3000, age: 30 });
  place(light);
  const waited = async (run) => { const before = performance.now(); await app.relief.breath(run); return performance.now() - before; };
  assert.ok(await waited(b) < 50, "all is well");
  await look(CRITICAL);
  assert.ok(await waited(a) < 50, "its own");
  b.anyway = true;
  assert.ok(await waited(b) >= 190, "real memory pressure still applies to an explicit start");
  assert.ok(await waited(b) < 50, "it has waited for that one");
  b.waited.clear();
  app.relief.times.breath = 60_000;
  const over = app.relief.breath(b);
  processes.drop(301);
  await app.strain.look();
  await over;
  processes.rows.push({ pid: 302, parent: a.session.pid, mb: 3000, age: 30 });
  await app.strain.look();
  const stopped = app.relief.breath(b);
  app.runs.stop(light, b.request);
  await stopped;
  app.runs.stopAll();
});

test("a browser of the AI waits a moment for room right before a stall, and begins whenever it is only tight", async (t) => {
  const { app, look } = await struggling(t, { times: { relief: { breath: 100 } } });
  await look(TIGHT);
  assert.equal(await app.relief.air(), true);
  await look(CRITICAL);
  assert.equal(await app.relief.air(), false);
  app.relief.times.breath = 60_000;
  const soon = app.relief.air();
  await look(WELL);
  assert.equal(await soon, true);
});

test("an unused page of the AI's browser goes, one it is at, somebody looks at or has taken over does not", async (t) => {
  const { app, look } = await struggling(t);
  const closed = [];
  const long = Date.now() - 61_000;
  const screen = (chat, more) => app.looks.screens.set(chat, { chat, page: {}, viewers: new Set(), taken: false, busy: false, used: long, close: async () => closed.push(chat), ...more });
  screen("working", { busy: true });
  screen("fresh", { used: Date.now() });
  screen("seen", { viewers: new Set([1]) });
  screen("taken", { taken: true });
  screen("idle");
  screen("gone", { page: null });
  t.after(() => app.looks.screens.clear());
  Object.defineProperty(app.looks, "pid", { value: 77 });
  await look(TIGHT);
  assert.deepEqual(closed, ["idle"]);
  await app.looks.rest(0, { used: true });
  assert.deepEqual(closed, ["idle", "working", "fresh", "seen", "taken", "idle"]);
});

test("what a command of an ended answer left running is looked for once more, but never by the folder of one that works", async (t) => {
  const { app, processes } = await struggling(t);
  const [old, live] = ["old", "live"].map((name) => path.join(tempDir(), name));
  for (const dir of [old, live]) fs.mkdirSync(dir);
  app.runs.marks = [old, live];
  app.runs.ready.set("x", { tmp: live, chat: "x", session: { close() {} } });
  await app.relief.leftovers();
  assert.deepEqual(app.runs.marks, [live]);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(live), true);
  if (process.platform === "darwin") assert.deepEqual(processes.asked.map(([command]) => command), ["ps", "lsof"]);
  app.runs.ready.delete("x");
});

test("the person hears late of what solves itself, no longer than needed of what holds, and at once of what is critical", async (t) => {
  let now = 1_000_000;
  const { app } = await struggling(t, { times: { relief: { tell: 15_000, hush: 120_000, quiet: 1_200_000 } } });
  app.relief.clock = () => now;
  const strain = (level, calm = false) => { Object.assign(app.strain, { level, calm }); };
  const says = async (seconds) => { now += seconds * 1000; await app.relief.look(); return app.relief.shown()?.level || ""; };
  strain(1);
  assert.equal(await says(0), "");
  assert.equal(await says(10), "");
  strain(0);
  assert.equal(await says(3), "", "solved without a word");
  strain(1);
  assert.equal(await says(0), "");
  assert.equal(await says(16), "tight");
  strain(1, true);
  assert.equal(await says(10), "tight");
  assert.equal(await says(121), "", "it holds");
  strain(1);
  assert.equal(await says(60), "", "and that is not said again and again");
  strain(2);
  assert.equal(await says(3), "critical");
  strain(0);
  assert.equal(await says(1), "");
  assert.equal(app.runs.tasks.strain, null);
});

test("the view: what is ours by chat with its size; the names of others only for an approved browser", async (t) => {
  const { app, server, browser, place, processes } = await struggling(t, { make: granted });
  const chat = await newChat(server);
  server.request("POST", "/agent", question(chat, "hush"));
  await until(() => app.runs.running.get(chat)?.session);
  const pid = place(chat, 500);
  processes.rows.push({ pid: 301, parent: pid, mb: 1500, age: 3 }, { pid: 400, parent: 1, mb: 3000, age: 9, file: "/Applications/Secret Notes.app/Contents/MacOS/Secret Notes" });
  const own = await server.ask("POST", "/load", {});
  assert.deepEqual(own.json.items.map(({ kind, bytes }) => [kind, bytes / 1024 ** 2]), [["chat", 2000], ["program", 200]]);
  assert.equal(own.json.items[0].title, "hush");
  assert.equal(own.json.others, undefined);
  assert.ok(!own.text.includes("Secret"));
  assert.ok((await server.ask("POST", "/load", { others: true })).status >= 400);
  const all = await browser.send(server, "POST /load", { others: true });
  assert.deepEqual(all.json.others, [{ name: "Secret Notes", bytes: 3000 * 1024 ** 2 }]);
  const kept = [];
  const walk = (dir) => { for (const one of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, one.name); if (one.isDirectory()) walk(file); else if (one.isFile()) kept.push(fs.readFileSync(file, "latin1")); } };
  walk(app.paths.home);
  assert.ok(!kept.some((text) => text.includes("Secret Notes")), "it stands nowhere on the disk");
  assert.equal((await server.ask("POST", "/load/free", { kind: "everything" })).status, 422);
  app.runs.stopAll();
});

test("the programs kept ready can be ended from there", async (t) => {
  const { app, server } = await struggling(t);
  await server.ask("POST", "/agent", question(await newChat(server), "hello"));
  assert.equal(app.runs.ready.size, 1);
  assert.equal((await server.ask("POST", "/load/free", { kind: "ready" })).status, 200);
  assert.equal(app.runs.ready.size, 0);
});

test("critical pressure with no commands or projects needs no process table or second weighing", async t => {
  const { app, look } = await struggling(t);
  const table = t.mock.method(app.load, "table");
  const weighed = t.mock.method(app.load, "weighed");
  assert.equal(await look(CRITICAL), "critical");
  assert.equal(table.mock.callCount(), 0);
  assert.equal(weighed.mock.callCount(), 0);
});
