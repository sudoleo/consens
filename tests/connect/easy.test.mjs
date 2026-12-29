/** "Go easy on this computer" (connect/easy.mjs). No load is made: processes and readings are made up, but for one small child whose priority is read back. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { Easy } from "../../connect/easy.mjs";
import { stepBack } from "../../connect/process.mjs";
import { Slots } from "../../connect/slots.mjs";
import { computer, frames, granted, newChat, question, tempDir, until } from "./helpers.mjs";
import { Processes, TOTAL, WELL } from "./struggles.mjs";

const GB = 1024 ** 3;
const RARELY = { idle: 60_000, open: 60_000, working: 60_000, again: 60_000, critical: 60_000 };

/** A computer that is well. */
async function well(t, { make = computer, times = {}, ...more } = {}) {
  const processes = new Processes([{ pid: process.pid, parent: 1, mb: 200, age: 9000 }]);
  const setup = await make(t, {
    strain: { platform: "darwin", read: async () => WELL, times: RARELY },
    relief: { platform: "darwin", total: TOTAL, execute: processes.execute, kill: processes.kill, there: processes.there, room: async () => true, times }, ...more,
  });
  return { ...setup, processes, easy: (on) => setup.server.ask("POST", "/load/easy", { on }) };
}
const works = (app, chat) => until(() => app.runs.running.get(chat)?.session && app.runs.running.get(chat).sentAt);

test("it is off until somebody turns it on, is kept, and counts what waited for the day", () => {
  const file = path.join(tempDir(), "easy.json");
  let now = new Date(2026, 5, 1, 23, 50).getTime();
  const clock = () => now;
  const easy = new Easy({ file, clock });
  assert.deepEqual(easy.shown(), { on: false, times: 0, ms: 0 });
  assert.equal(fs.existsSync(file), false);
  easy.set(true);
  easy.waited(12_000);
  easy.waited(28_400);
  easy.waited(40);
  assert.deepEqual(easy.shown(), { on: true, times: 2, ms: 40_400 }, "what nobody notices is no wait");
  assert.deepEqual(new Easy({ file, clock }).shown(), { on: true, times: 2, ms: 40_400 });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8"))).sort(), ["day", "ms", "on", "times"], "numbers alone");
  now += 20 * 60_000;
  assert.deepEqual(easy.shown(), { on: true, times: 0, ms: 0 });
  easy.set(false);
  assert.deepEqual(new Easy({ file, clock }).shown(), { on: false, times: 0, ms: 0 });
  fs.writeFileSync(file, "{");
  assert.equal(new Easy({ file, clock }).on, false, "a damaged file is none");
});

test("two at a time, whoever is alone never waits, and the reason is the true one", async () => {
  let free = 20 * GB;
  const slots = new Slots({ total: 32 * GB, free: async () => free, mains: async () => true });
  await slots.look();
  assert.deepEqual([slots.left(2), slots.reason(2)], [6, ""]);
  slots.easy = true;
  assert.deepEqual([slots.left(0), slots.left(1), slots.left(2), slots.left(3)], [2, 1, 0, -1].map((left) => Math.max(0, left)));
  assert.equal(slots.left(0, 4), 2, "beside those that wait for their helpers");
  assert.equal(slots.reason(2), "easy");
  assert.equal(slots.easy, true);
  free = 1 * GB;
  await slots.look();
  assert.equal(slots.reason(2), "memory", "it would wait without the switch as well");
  const small = new Slots({ total: 8 * GB, free: async () => 6 * GB, mains: async () => true });
  await small.look();
  small.easy = true;
  assert.equal(small.reason(2), "", "this computer never takes more");
});

test("a third question waits, says why, and begins with a place, a word of the person's or the switch off", async (t) => {
  const { app, server, easy } = await well(t);
  // The one of the tests lets everything in.
  app.runs.slots = new Slots({ total: TOTAL, free: async () => 0.5 * TOTAL, mains: async () => true });
  assert.deepEqual((await easy(true)).json, { easy: { on: true, times: 0, ms: 0 } });
  assert.deepEqual((await server.ask("GET", "/load")).json.easy, { on: true, times: 0, ms: 0 });
  assert.deepEqual((await server.ask("GET", "/access")).json.easy, { on: true });
  const chats = [], asked = [];
  for (let i = 0; i < 5; i += 1) chats.push(await newChat(server));
  for (const chat of chats) {
    const one = question(chat, "hush");
    asked.push({ one, stream: server.request("POST", "/agent", one) });
    await until(() => app.runs.running.get(chat));
  }
  const [, , third, fourth, fifth] = chats;
  await until(() => [third, fourth, fifth].every((chat) => app.runs.running.get(chat).short === "easy"));
  assert.equal(app.runs.busy.length, 2);
  assert.deepEqual([app.runs.tasks.describe(third).state, app.runs.tasks.describe(third).short], ["queued", "easy"]);
  await until(() => frames(asked[2].stream.text()).some(({ data }) => data.status === "queued" && data.short === "easy"));

  app.runs.running.get(fourth).sparedAt -= 30_000;
  assert.equal((await server.ask("POST", `/agent/chats/${fourth}/requests/${asked[3].one.client_request_id}/start`, {})).status, 200);
  await works(app, fourth);
  assert.equal(app.easy.shown().times, 1, "it counts until the person had enough of it");
  assert.ok(app.easy.shown().ms >= 30_000 && app.easy.shown().ms < 40_000);
  assert.equal(app.runs.running.get(third).queued, true, "only the one it was said of");
  assert.equal(app.runs.beginAnyway(chats[0], asked[0].one.client_request_id), true);
  assert.equal(app.runs.asked(app.runs.running.get(chats[0])), false, "a late tap grants no new exception");

  app.runs.running.get(third).sparedAt -= 5000;
  app.runs.stop(chats[0], asked[0].one.client_request_id);
  app.runs.stop(chats[1], asked[1].one.client_request_id);
  await works(app, third);
  assert.equal(app.easy.shown().times, 2);
  assert.equal(app.runs.running.get(fifth).queued, true);
  await easy(false);
  await works(app, fifth);
  assert.equal(app.runs.slots.easy, false);
  app.runs.stopAll();
});

test("turning it on needs an approved browser where there are any, turning it off none; what cannot be kept is not on", async (t) => {
  const { app, server, browser, easy } = await well(t, { make: granted });
  assert.deepEqual([(await easy(true)).status, app.easy.on], [403, false]);
  assert.equal((await browser.send(server, "POST /load/easy", { on: true })).status, 200);
  assert.equal(app.easy.on, true);
  assert.equal((await easy(false)).status, 200);
  assert.equal(app.easy.on, false);
  assert.equal((await easy("yes")).status, 422);
  app.easy.file = path.join(app.easy.file, "nowhere", "easy.json");
  assert.equal((await browser.send(server, "POST /load/easy", { on: true })).status, 500);
  assert.deepEqual([app.easy.on, app.runs.slots.easy], [false, false]);
});

test("two heavy commands of two chats run one after the other, the second no longer than the limit", async (t) => {
  const { app, server, processes, easy } = await well(t, { times: { breath: 900, again: 20 } });
  const [heavy, light] = [await newChat(server), await newChat(server)];
  for (const chat of [heavy, light]) server.request("POST", "/agent", question(chat, "hush"));
  await until(() => [heavy, light].every((chat) => app.runs.running.get(chat)?.session));
  const [a, b] = [heavy, light].map((chat) => app.runs.running.get(chat));
  for (const run of [a, b]) {
    run.sentAt = Date.now() - 100_000;
    processes.rows.push({ pid: run.session.pid, parent: process.pid, mb: 400, age: 9000 });
  }
  const command = (pid, mb) => processes.rows.push({ pid, parent: a.session.pid, mb, age: 30 });
  const waited = async (run) => { const before = performance.now(); await app.relief.breath(run); return performance.now() - before; };
  command(301, 3000);
  processes.asked = [];
  assert.ok(await waited(b) < 400);
  assert.deepEqual(processes.asked, [], "off, nobody even looks");
  await easy(true);
  b.anyway = true;
  processes.asked = [];
  await app.relief.breath(b);
  await app.relief.breath(b);
  assert.deepEqual(processes.asked, [], "the request started anyway stays exempt across commands");
  b.anyway = false;
  assert.ok(await waited(a) < 400, "its own");
  assert.ok(await waited(b) >= 890, "never longer");
  assert.equal(app.easy.shown().times, 1);
  assert.ok(await waited(b) < 400, "once for each");
  processes.drop(301);
  command(302, 700);
  assert.ok(await waited(b) < 400, "a light one");
  command(303, 3000);
  app.relief.times.breath = 60_000;
  const over = app.relief.breath(b);
  await until(() => app.relief.waiting.size);
  processes.drop(303);
  await over;
  command(304, 3000);
  const off = app.relief.breath(b);
  await until(() => app.relief.waiting.size);
  await easy(false);
  await off;
  app.runs.stopAll();
});

test("what nobody uses closes after its usual times, but not the program of the last chat, nor a page an answer may come back to", async (t) => {
  const { app, server, easy } = await well(t);
  const chats = [];
  for (let i = 0; i < 2; i += 1) {
    chats.push(await newChat(server));
    await server.ask("POST", "/agent", question(chats[i], "hello"));
  }
  assert.equal(app.runs.ready.size, 2);
  const ended = [], closed = [];
  const project = (id, more = {}) => ({ id, chat: id, title: id, state: "up", pid: 0, port: 0, watching: 0, unseen: 10 * 60_000, ...more });
  for (const entry of [project("1"), project("2", { watching: 1 }), project("3", { unseen: 60_000 })]) app.running.entries.set(entry.id, entry);
  app.running.stop = async (id, why) => { ended.push([id, why]); app.running.entries.delete(id); };
  const screen = (chat) => app.looks.screens.set(chat, { chat, page: {}, viewers: new Set(), taken: false, busy: false, used: Date.now() - 61_000, close: async () => closed.push(chat) });
  const working = await newChat(server);
  server.request("POST", "/agent", question(working, "hush"));
  await until(() => app.runs.running.get(working)?.session);
  for (const chat of ["idle", working]) screen(chat);
  Object.defineProperty(app.looks, "pid", { value: 77 });
  const rested = [];
  app.simulators.rest = async (time) => { rested.push(time); return 0; };
  t.after(() => { app.running.entries.clear(); app.looks.screens.clear(); });

  await app.strain.look();
  assert.deepEqual([app.runs.ready.size, ended, closed, rested], [2, [], [], []], "off, a computer that is well is left alone");
  await easy(true);
  await until(() => ended.length);
  assert.deepEqual([...app.runs.ready.keys()], [chats[1]]);
  assert.deepEqual([ended, closed, rested], [[["1", "scarce"]], ["idle"], [5 * 60_000]]);
  app.running.entries.get("3").unseen = 6 * 60_000;
  await app.strain.look();
  assert.deepEqual(ended.at(-1), ["3", "scarce"], "with every look from then on");
  await easy(false);
  app.running.entries.set("4", project("4"));
  await app.strain.look();
  assert.equal(ended.length, 2);
  app.runs.stopAll();
});

test("whatever does the work of an answer runs behind the person's own programs, with the switch and without", async (t) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => child.kill());
  stepBack(child);
  assert.ok(os.getPriority(child.pid) >= os.constants.priority.PRIORITY_BELOW_NORMAL);
  assert.doesNotThrow(() => stepBack({ pid: 0 }));
});
