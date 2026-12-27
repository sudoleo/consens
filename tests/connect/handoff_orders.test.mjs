/** A conversation can travel. A scheduled run belongs to one computer, a continuation to one answer there. */
import assert from "node:assert/strict";
import test from "node:test";

import { locate } from "../../connect/paths.mjs";
import { FakeServer, computer, connected, newChat, question, tempDir, until } from "./helpers.mjs";
import { HOUR, MORNING, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";

const turns = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const from = chat => ({ chat, entry: chat });
const noon = MORNING + 4 * HOUR;
const once = { every: "once", at: new Date(noon).toISOString() };

async function discard(browser, server, chat) {
  const route = `POST /agent/chats/${chat}/copy/drop`;
  const result = await browser.send(server, route, {});
  if (result.json.code !== "copy_unsaved") return assert.equal(result.status, 200);
  const { copy, seen } = result.json;
  assert.equal((await browser.send(server, route, { sure: true, copy, seen })).status, 200);
}

test("a move just before noon and two reconnects leave one run at home and two independent histories", async t => {
  const home = await planner(t);
  const { server, app, plan, go, settled, drivers } = home;
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "First"));
  const [first] = await turns(server, chat);
  const id = "b".repeat(32);
  const order = { chat, when: once, text: "At noon" };
  assert.equal((await plan(order, { id })).status, 201);
  go(noon - 60_000);

  const line = await FakeServer.open(t);
  const dir = tempDir();
  connected(locate({ CONSENS_HOME: dir }), { base: line.base, id: "fedcba9876543210" });
  const away = await computer(t, { server: line, home: dir });
  assert.notEqual(away.app.access.device, app.access.device);
  const sent = { request: "carry", from: from(chat), turns: [first] };
  const moved = (await line.ask("POST", "/chats/carried", sent)).json.chat_id;
  assert.ok(moved);
  assert.equal((await server.ask("DELETE", `/agent/chats/${chat}/later?turn=${first.id}&moved=1`)).status, 200);
  server.greet = line.greet = false;
  server.cut();
  line.cut();
  await until(() => server.hellos.length > 1 && line.hellos.length > 1);
  go(noon);
  await until(() => app.planned.tasks.get(id).waits?.code === "offline");
  server.welcome();
  line.welcome();
  await until(() => app.link.up && away.app.link.up);
  assert.equal((await line.ask("POST", "/chats/carried", sent)).json.chat_id, moved);
  assert.equal((await plan(order, { id })).json.task.id, id);
  app.planned.linked();
  go(noon + 1000);
  const task = await settled("done");
  assert.deepEqual(task.runs.map(run => run.due), [once.at]);
  assert.equal(task.chat, chat);
  assert.equal(drivers.claude.log.length, 2);
  assert.deepEqual((await line.ask("GET", "/planned")).json.tasks, []);
  assert.equal(away.drivers.claude.log.length, 0);

  await line.ask("POST", "/agent", question(moved, "Elsewhere"));
  const [, next] = await turns(line, moved);
  const back = { request: "back", from: from(moved), turns: [next] };
  const refused = await server.ask("POST", "/chats/carried", { ...back, chat, after: first.id });
  assert.equal(refused.json.code, "chat_moved_on");
  const branch = (await server.ask("POST", "/chats/carried", { ...back, turns: [first, next] })).json.chat_id;
  assert.notEqual(branch, chat);
  assert.deepEqual((await turns(server, chat)).map(turn => turn.question), ["First", "At noon"]);
  assert.deepEqual((await turns(server, branch)).map(turn => turn.question), ["First", "Elsewhere"]);
  assert.deepEqual((await home.list()).map(task => task.chat), [chat]);
});

test("a task agreed for a copy cannot run in the original after that copy is discarded", async t => {
  const { server, app, plan, go, settled, change, drivers, browser, folder, project } = await planner(t);
  const chat = await newChat(server);
  const place = { id: folder, access: "folder" };
  await browser.send(server, "POST /agent", question(chat, "First", { project: place, own_copy: true }));
  assert.ok(app.store.get(chat).twin);
  const { json: { task } } = await plan({ chat, project: place });
  await discard(browser, server, chat);
  go(MORNING);
  const off = await settled("failed");
  assert.equal(off.off, "folder_changed");
  assert.equal(drivers.claude.log.length, 1);
  assert.equal((await change(task.id, { enabled: true })).json.code, "folder_changed");
  assert.equal((await change(task.id, { project: { ...place, again: true }, enabled: true })).status, 200);
  go(MORNING + 24 * HOUR);
  await settled("done");
  assert.equal(drivers.claude.log.at(-1).workspace, project);
});

test("a repeated run request that overtakes the first one cannot start a second run", async t => {
  const { app, server, browser, plan, settled, drivers, only } = await planner(t);
  const { json: { task } } = await plan();
  const held = Promise.withResolvers();
  const fresh = app.providers.fresh.bind(app.providers);
  const gate = t.mock.method(app.providers, "fresh", async plan => { await held.promise; return fresh(plan); });
  const run = () => browser.send(server, `POST /planned/${task.id}/run`, { request: "one-click" });
  const first = run();
  await until(() => gate.mock.callCount());
  gate.mock.restore();
  assert.equal((await run()).status, 202);
  await settled("done");
  held.resolve();
  assert.equal((await first).status, 202);
  await until(() => app.runs.idle);
  assert.equal((await only()).runs.length, 1);
  assert.equal(drivers.claude.log.length, 1);
});

test("a copy stays bound across restart and an ambiguous old schedule needs a new folder choice", async t => {
  const { app, server, home, user, plan, browser, folder, time } = await planner(t);
  const chat = await newChat(server);
  const project = { id: folder, access: "folder" };
  await browser.send(server, "POST /agent", question(chat, "First", { project, own_copy: true }));
  const copy = app.store.get(chat).twin;
  const { json: { task } } = await plan({ chat, project });
  await app.stop();
  const next = await computer(t, { server, home, userHome: user, hosts: { planned: { now: () => time.now } } });
  const start = request => browser.send(server, `POST /planned/${task.id}/run`, { request });
  assert.equal((await start("before")).status, 202);
  await until(() => next.app.runs.idle);
  assert.deepEqual(next.drivers.claude.log.map(call => call.workspace), [copy.folder]);
  await discard(browser, server, chat);
  const known = next.app.planned.tasks.get(task.id);
  const { target, ...legacy } = known.order;
  assert.equal(target, copy.id);
  known.order = legacy;
  next.app.planned.recover();
  assert.equal((await start("after")).json.code, "folder_changed");
  assert.equal(next.drivers.claude.log.length, 1);
});
