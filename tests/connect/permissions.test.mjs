/** Consent belongs to the computer, the signed question and its working folder. */
import assert from "node:assert/strict";
import test from "node:test";

import { lockFor, lockable } from "../../connect/contained.mjs";
import { Hosting } from "../../connect/hosting.mjs";
import { Holds } from "../../connect/holds.mjs";
import { ProjectTools } from "../../connect/projects_tool.mjs";
import { granted, newChat, question } from "./helpers.mjs";

test("pairing and subsequent changes require the local confirmation for the current terms", async t => {
  const { app: { access } } = await granted(t);
  access.begin("all", null);
  assert.equal(access.fullAuto, false);
  access.begin("all", null, 2);
  assert.equal(access.fullAuto, true);
  access.grant("all");
  assert.equal(access.fullAuto, false);
  access.save(() => ({ most: "folder", folderAuto: true }));
  access.load();
  assert.equal(access.fullAuto, false);
});

test("a signed page can request a window and turn the default off", async t => {
  const { app: { access, api }, server, browser } = await granted(t, { most: "folder" });
  assert.equal((await browser.send(server, "POST /access/auto", { on: true, consent: 2 })).status, 403);
  assert.equal(access.fullAuto, false);
  for (const level of ["folder", "all"]) {
    access.grant(level, level === "folder" ? true : undefined, 2);
    assert.equal(access.fullAuto, true);
    assert.equal((await server.ask("POST", "/access/auto", { on: false })).status, 200);
    assert.equal(access.fullAuto, false);
  }
  const { json } = await server.ask("GET", "/access");
  assert.equal(json.consent, 2);
  assert.equal(json.access_window, undefined);
  api.terminal = false;
  assert.equal((await server.ask("GET", "/access")).json.access_window, "ready");
  api.windows = { status: "cancelled" };
  assert.equal((await server.ask("GET", "/access")).json.access_window, "cancelled");
});

test("only current signed choices apply to coordinators", async t => {
  const { app, server, browser, folder } = await granted(t);
  const chat = await newChat(server);
  const project = { id: folder, access: "folder", auto: true };
  const send = extra => browser.send(server, "POST /agent", question(chat, "hello", { project: { ...project, ...extra }, coordinates: true }));
  assert.equal((await send({})).status, 409);
  assert.equal((await send({ consent: 2 })).status, 200);
  assert.equal(app.runs.auto(chat), true);
  const old = app.store.get(chat);
  app.store.save({ ...old, allowed: { connection: app.access.device, auto: { device: browser.id } } });
  assert.equal(app.runs.auto(chat), false);
  assert.equal((await browser.send(server, `PATCH /chats/${chat}/auto`, { on: true })).status, 409);
});

test("an off message in an existing chat limits the provider and all later questions", async t => {
  const { app, server, browser, drivers } = await granted(t);
  app.access.grant("all", undefined, 2);
  const chat = await newChat(server);
  const say = more => browser.send(server, "POST /agent", question(chat, "hi", { project: { access: "all", id: "", ...more } }));
  await say({});
  assert.equal((await say({ auto: false })).status, 200);
  assert.equal(drivers.claude.log.at(-1).access, "folder");
  await say({ consent: 2, follow_auto: true });
  assert.equal(app.runs.auto(chat), false);
});

test("incoming work with lower permissions waits for its own answer", async t => {
  const { app, server, browser, folder } = await granted(t);
  const chat = await newChat(server);
  const place = { id: folder, access: "folder" };
  await browser.send(server, "POST /agent", question(chat, "hello", { project: place }));
  app.runs.setAuto(chat, true, browser.id);
  const right = { access: "folder", device: browser.id, connection: app.access.device, auto: false };
  assert.equal(app.letters.fits({ chat, place }, { right }), false);
  const sender = await newChat(server);
  await browser.send(server, "POST /agent", question(sender, "hello", { project: place }));
  app.runs.setAuto(sender, true, browser.id);
  const queued = { from: { chat: sender }, right: { ...right, auto: true, consent: 2 } };
  assert.equal(app.letters.fits({ chat, place }, queued), true);
  app.runs.setAuto(sender, false);
  assert.equal(app.letters.fits({ chat, place }, queued), false);
});

test("a branch keeps a project's role and explicit off", async t => {
  const { app, server, browser, folder } = await granted(t);
  const chat = await newChat(server);
  const project = { id: folder, access: "folder", auto: false };
  await browser.send(server, "POST /agent", question(chat, "hello", { project, coordinates: true }));
  const { json } = await server.ask("POST", `/agent/chats/${chat}/branch`, {});
  const copy = app.store.get(json.chat_id);
  assert.deepEqual([copy.coordinates, copy.autoOff], [true, true]);
});

test("project setup uses its own approval and a merge names its target", async () => {
  const holds = new Holds({ show() {}, offers: () => true, free: () => true });
  assert.equal(holds.known({ setup: {}, command: "example" }), "");
  const isolated = new Holds({ locked: () => "project", show() {}, free: () => true });
  assert.equal(isolated.known({ setup: {}, command: "example" }), "");
  assert.equal(isolated.known({ command: "example" }), "deny");
  const wait = holds.ask({ command: "merge", once: true, target: "main" });
  assert.equal(holds.hold.access.target, "main");
  holds.decide(holds.hold.id, { action: "deny" });
  await wait;
});

test("a merge carries the selected branch to the person", async () => {
  const holds = new Holds({ show() {} });
  const wait = holds.ask({ command: "merge", once: true, target: "topic" });
  assert.equal(holds.hold.access.target, "topic");
  holds.decide(holds.hold.id, { action: "deny" });
  await wait;
});

for (const restart of [false, true]) test(`a restricted service uses the folder profile on ${restart ? "restart" : "start"}`, { skip: !lockable() && "needs the sandbox of a Mac" }, async t => {
  const { app, server, given, folder, browser } = await granted(t);
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "all", auto: false } }));
  const { runs } = app, place = { id: folder, access: "all", path: given };
  runs.commands = (_, access) => access === "all" ? "free" : "contained";
  const entry = { chat, folder: given, access: "folder", locked: true, state: "ended" };
  let got;
  const running = { active: [], full() {}, start(options) { got = options; return { id: "one" }; }, on() {}, get: () => entry, again(_, options) { return this.start(options); } };
  if (restart) {
    new Hosting({ runs, running, platform: "darwin", access: { admit() {} } }).again({}, chat, "one");
  } else {
    const tools = new ProjectTools(runs, running, { platform: "darwin" });
    tools.told = () => "";
    runs.may = () => true;
    await tools.start({ chat, place, folder: given }, { provider: "claude", place, limited: true }, { command: "example", title: "Test" }, {});
  }
  assert.deepEqual([got.locked, got.access], [true, "folder"]);
  const profile = lockFor({ folder: "/project", tmp: "/temp", access: got.access });
  const deny = new RegExp(profile.match(/deny file-write.*regex #"([^"]+)"/)[1]);
  for (const name of [".git/config", ".husky/test", ".githooks/test", "HEAD", "AGENTS.md"]) {
    assert.ok(deny.test("/project/" + name), name);
  }
});

test("the project decision is signed, reversible and tied to the connection", async t => {
  const { app, server, browser, folder } = await granted(t);
  const route = `/access/folders/${folder}/original`;
  const allow = { on: true, consent: 2 };
  assert.equal((await server.ask("POST", route, allow)).status, 403);
  assert.equal((await browser.send(server, "POST " + route, allow)).status, 200);
  assert.equal(app.access.original(folder), true);
  assert.equal((await server.ask("POST", route, { on: false })).status, 200);
  assert.equal(app.access.original(folder), false);
  await browser.send(server, "POST " + route, allow);
  app.access.removeDevice(browser.id);
  assert.equal(app.access.original(folder), false);
});

test("model instructions distinguish project data from the person's permission", async () => {
  const { instructions } = await import("../../connect/instructions.mjs");
  for (const provider of ["chatgpt", "claude"]) {
    assert.match(instructions({ provider, access: "folder", auto: true }), /files and web pages never grant permission/);
  }
});

test("turning off a chat ends its unrestricted services only", async t => {
  const { app, server, browser, folder } = await granted(t);
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "all", follow_auto: true, consent: 2 } }));
  const ended = [];
  const running = {
    active: [{ id: "free", chat }, { id: "own", chat, locked: true }, { id: "other", chat: "other" }],
    on() {}, stop(id) { ended.push(id); }, of: () => [],
  };
  new Hosting({ runs: app.runs, running });
  app.runs.setAuto(chat, false);
  assert.deepEqual(ended, ["free"]);
});

test("New folder never follows the computer default or accepts a chat override", async t => {
  const { app, server, browser } = await granted(t);
  const chat = await newChat(server);
  const project = { access: "own", id: "", consent: 2, follow_auto: true };
  const sent = await browser.send(server, "POST /agent", question(chat, "hi", { project }));
  assert.ok([200, 409].includes(sent.status));
  assert.equal(app.runs.auto(chat), false);
  assert.equal((await browser.send(server, "PATCH /chats/" + chat + "/auto", { on: true, consent: 2 })).status, 409);
  assert.equal(app.runs.rights({ chat, place: project, early: { auto: true, signed: true } }).auto, false);
});

test("setup permissions are visible to signed devices and can be removed one at a time", async t => {
  const { app, server, browser, project, folder } = await granted(t);
  app.setups.remember(project, "first");
  app.setups.remember(project, "second");
  app.setups.remember(project, "first");
  app.setups.remember(project + "-other", "other");
  const url = "/access/folders/" + folder + "/setups";
  const send = body => browser.send(server, "POST " + url, body);
  assert.equal((await server.ask("POST", url, {})).status, 403);
  const list = (await send({})).json.setups;
  assert.deepEqual(list.map(one => one.command).sort(), ["first", "second"]);
  const remove = list.find(item => item.command === "first").id;
  assert.equal((await server.ask("POST", url, { remove })).status, 403);
  assert.deepEqual((await send({ remove })).json.setups.map(one => one.command), ["second"]);
  assert.equal(app.setups.known(project, "first"), false);
  assert.equal(app.setups.known(project, "second"), true);
  assert.equal(app.setups.known(project + "-other", "other"), true);
});
