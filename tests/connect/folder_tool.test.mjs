import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { MOST_TWINS } from "../../connect/projects.mjs";
import { shownPath } from "../../connect/text.mjs";
import { callTool } from "./fake_driver.mjs";
import { granted, newChat, question, until } from "./helpers.mjs";

const ALL = { access: "all", id: "", consent: 2, follow_auto: true };
const select = (folder) => "use " + JSON.stringify([["work_in_folder", { path: folder }]]);

async function start(t) {
  const setup = await granted(t);
  const { app, server, browser, user } = setup;
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(user, "website-")));
  const chat = await newChat(server);
  const ask = (text, project = ALL, id = chat) => browser.send(server, "POST /agent", question(id, text, { project }));
  const live = async () => {
    const done = ask("hush");
    const run = await until(() => { const r = app.runs.running.get(chat); return r?.begun && r.entry?.door && r; });
    const call = async (target) => (await callTool(run.entry.door, "tools/call", { name: "work_in_folder", arguments: { path: target } })).message.result;
    const finish = async () => { app.runs.stop(chat, run.request); await done; };
    return { run, call, finish };
  };
  return { ...setup, original: setup.folder, chat, folder, ask, live };
}

test("a signed whole-computer answer binds once, without granting a folder to other chats", async (t) => {
  const { app, server, chat, folder, ask, drivers, project, original } = await start(t);
  fs.writeFileSync(path.join(folder, "AGENTS.md"), "Use this project only.");
  const { chosen, folders } = app.access.shown("", {});
  await ask(select(folder));
  const bound = app.store.get(chat).project;
  assert.equal(bound.name, path.basename(folder));
  assert.equal(bound.access, "all");
  assert.ok(bound.id);
  assert.deepEqual(app.access.shown("", {}).chosen, chosen);
  assert.deepEqual(app.access.shown("", {}).folders, folders);
  assert.equal(app.runs.placeOf(chat), folder);
  assert.match(drivers.claude.log.at(-1).instructions, /work_in_folder.*original project folder/);
  const turn = app.store.turn(chat, 1);
  assert.match(turn.assistant_response, /Use this project only/);
  assert.equal(turn.agent_settings.project.id, bound.id);
  assert.equal(turn.agent_settings.project.path, undefined);
  assert.throws(() => app.access.place({}, { ...bound, access: "folder" }), { code: "folder_unknown" });
  assert.throws(() => app.access.place(app.store.get(chat), { ...ALL, id: original }), { code: "project_fixed" });
  assert.equal((await server.ask("PATCH", "/chats/" + chat + "/access", { access: "folder" })).status, 409);
  await ask("hello", bound);
  const next = drivers.claude.log.at(-1);
  assert.equal(next.workspace, folder);
  assert.doesNotMatch(next.instructions, /call work_in_folder/);
  assert.match(next.instructions, /Use this project only/);
  app.access.grant("folder");
  assert.equal(app.access.path(bound.id), "");
  assert.equal(app.runs.placeOf(chat), "");
  assert.equal(app.access.path(original), project);
  assert.equal(await app.access.addFolder(folder), "");
  assert.equal(app.access.path(bound.id), folder);
});

test("the first answer can edit in the found project and the change is reversible", async (t) => {
  const { chat, app, folder, live, server, browser } = await start(t);
  const file = path.join(folder, "receipt.txt");
  fs.writeFileSync(file, "before");
  const { run, call, finish } = await live();
  const cwd = run.folder;
  assert.equal((await call(folder)).isError, false);
  assert.equal(app.runs.atWork(folder).chat, chat);
  assert.equal(run.folder, folder);
  assert.equal((await call(folder)).isError, true);
  assert.equal(shownPath(cwd, "receipt.txt", path, () => run.folder), "…/receipt.txt");
  assert.equal(shownPath(cwd, file, path, () => run.folder), "receipt.txt");
  fs.writeFileSync(file, "after");
  run.writer.handle({ k: "tool", id: "patch", name: "edit", path: "receipt.txt", state: "succeeded" });
  await finish();
  const turn = app.store.turn(chat, 1);
  assert.equal(turn.changes.files[0].path, "receipt.txt");
  assert.equal(turn.changes.files[0].undo, true);
  await browser.at(server, app.store.get(chat).project).ask("POST", "/agent/chats/" + chat + "/turns/" + turn.id + "/undo", { back: true });
  assert.equal(fs.readFileSync(file, "utf8"), "before");
});

for (const count of [0, MOST_TWINS]) test(`a concurrent writer triggers an automatic copy with ${count} copies and keeps the folder id`, async (t) => {
  const { chat, app, project, original, ask, server } = await start(t);
  const other = await newChat(server), working = ask("hush", { ...ALL, id: original }, other);
  const writer = await until(() => { const r = app.runs.running.get(other); return r?.begun && r; });
  try {
    for (let i = 0; i < count; i++) app.store.save({ ...app.store.get(chat),
      id: i.toString(16).padStart(32, "f"), twin: { id: "0".repeat(16), folder: "/none" } });
    if (count) assert.equal(app.runs.projects.full, "copies_full");
    await ask(select(project));
    const picked = app.store.get(chat);
    assert.equal(picked.project.id, original);
    assert.equal(picked.apart, "automatic");
    assert.ok(picked.twin?.folder);
    assert.notEqual(picked.twin.folder, project);
    assert.equal(app.runs.placeOf(chat), picked.twin.folder);
    assert.match(app.store.turn(chat, 1).assistant_response, /isolated copy/);
  } finally {
    app.runs.stop(other, writer.request);
    await working;
  }
});

test("a setup command the AI waits for and that fails ends the answer there as well", { skip: process.platform === "win32" }, async (t) => {
  const { chat, app, project, original, ask, server } = await start(t);
  const git = (...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args], { cwd: project, stdio: "pipe" });
  fs.writeFileSync(path.join(project, "t3.json"), JSON.stringify({ scripts: [{ command: "exit 3", runOnWorktreeCreate: true, async: false }] }));
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "start");
  app.runs.setups.remember(project, "exit 3");
  const other = await newChat(server), working = ask("hush", { ...ALL, id: original }, other);
  const writer = await until(() => { const r = app.runs.running.get(other); return r?.begun && r; });
  try {
    await ask(select(project));
    const turn = app.store.turn(chat, 1);
    assert.equal(turn.agent_failure?.code, "setup_failed");
    assert.doesNotMatch(JSON.stringify(turn), /undefined|has not said yes/);
  } finally {
    app.runs.stop(other, writer.request);
    await working;
  }
});

async function withCopy(t) {
  const setup = await start(t);
  const { app, server, browser, original } = setup;
  const other = await newChat(server);
  await browser.send(server, "POST /agent", question(other, "hello", { project: { ...ALL, id: original }, own_copy: true }));
  return { ...setup, other, copy: app.store.get(other).twin.folder };
}

test("a chat copy and its subfolders suggest the verified original without binding or redirecting edits", async (t) => {
  const { app, chat, project, original, live, other, copy } = await withCopy(t);
  const sub = path.join(copy, "build");
  fs.mkdirSync(sub);
  const { run, call, finish } = await live();
  const initial = run.folder;
  try {
    for (const target of [copy, sub]) {
      const reply = await call(target);
      assert.equal(reply.isError, true);
      const reason = reply.content[0].text;
      assert.ok(reason.includes(JSON.stringify(project)), reason);
      assert.match(reason, /retry work_in_folder/i);
      assert.match(reason, /only.*copy.*owning chat/i);
      assert.equal(run.folder, initial);
      assert.equal(app.store.get(chat).project.id, "");
    }
    assert.equal((await call(project)).isError, false);
    assert.equal(app.store.get(chat).project.id, original);
    assert.equal(run.folder, project);
    assert.equal(app.runs.placeOf(other), copy);
    assert.ok(fs.existsSync(sub));
    assert.ok(!fs.existsSync(path.join(project, "build")));
  } finally { await finish(); }
});

test("revoked access or a replacement of either folder suppresses the project hint", async (t) => {
  const { app, live, original, project, copy } = await withCopy(t);
  const { run, call, finish } = await live();
  try {
    const noHint = async (target) => {
      const reply = await call(target);
      assert.equal(reply.isError, true);
      assert.ok(!reply.content[0].text.includes(JSON.stringify(project)));
      assert.equal(run.place.id, "");
    };
    await noHint(run.folder);
    for (const folder of [copy, project]) {
      fs.renameSync(folder, folder + "-old");
      fs.mkdirSync(folder);
      await noHint(copy);
      fs.rmdirSync(folder);
      fs.renameSync(folder + "-old", folder);
    }
    app.access.removeFolder(original);
    await noHint(copy);
  } finally { await finish(); }
});

test("replacing a directory needs a new explicit grant, which reopens the existing chat", async (t) => {
  const { app, chat, folder, ask } = await start(t);
  await ask(select(folder));
  const { id } = app.store.get(chat).project;
  fs.renameSync(folder, folder + "-old");
  fs.mkdirSync(folder);
  assert.equal(app.runs.placeOf(chat), "");
  assert.equal(await app.access.addFolder(folder), "");
  assert.equal(app.access.path(id), folder);
  assert.equal(app.runs.placeOf(chat), folder);
});

test("an oversized automatic copy can be retried directly once the writer leaves", async (t) => {
  const { app, chat, project, original, server, ask } = await start(t);
  const other = await newChat(server), working = ask("hush", { ...ALL, id: original }, other);
  const writer = await until(() => { const r = app.runs.running.get(other); return r?.begun && r; });
  t.mock.method(app.runs.projects.copies, "make", async () => { throw Object.assign(new Error("large"), { code: "project_large" }); });
  try {
    await ask(select(project));
    assert.equal(app.store.turn(chat, 1).agent_failure.code, "copy_large");
    assert.equal(app.store.get(chat).apart, undefined);
    assert.equal(app.store.get(chat).twin, undefined);
  } finally {
    app.runs.stop(other, writer.request);
    await working;
  }
  await ask("hello", app.store.get(chat).project);
  assert.equal(app.store.turn(chat, 2).status, "completed");
  assert.equal(app.runs.placeOf(chat), project);
});

test("helpers wait while a working directory is being reserved", async (t) => {
  const { app, live, folder } = await start(t);
  const { run, call, finish } = await live();
  const gate = Promise.withResolvers();
  t.mock.method(app.runs.undo, "quiet", () => gate.promise);
  const picking = call(folder);
  try {
    await until(() => run.locating && run.target === folder);
    const reply = await callTool(run.entry.door, "tools/call",
      { name: "delegate", arguments: { tasks: [{ title: "Test", task: "hi" }] } }, { id: 21 });
    assert.ok(reply.message.result.isError);
    assert.match(reply.message.result.content[0].text, /work_in_folder/);
    assert.equal(run.helpers.length, 0);
  } finally {
    gate.resolve();
    await picking;
    await finish();
  }
});

test("no redirection through a revoked, missing or protected path or after editing", async (t) => {
  const { app, live, folder, original, project, user } = await start(t);
  app.access.removeFolder(original);
  const { run, call, finish } = await live();
  for (const bad of [user, project, path.join(user, "absent"), "relative", run.folder]) assert.ok((await call(bad)).isError, bad);
  fs.writeFileSync(path.join(run.folder, "made.txt"), "mine");
  assert.ok((await call(folder)).isError);
  assert.equal(run.place.id, "");
  await finish();
});

test("contents: choosing a busy Git project explains a folder copy in the chat details", async t => {
  const { chat, app, project, original, ask, server } = await start(t);
  app.runs.known.value.language = "de";
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project });
  const other = await newChat(server), working = ask("hush", { ...ALL, id: original }, other);
  const writer = await until(() => { const r = app.runs.running.get(other); return r?.begun && r; });
  try {
    await ask(select(project));
    assert.ok(app.store.get(chat).twin?.folder);
    const notes = app.store.turn(chat, 1).agent_activity.filter(item => item.told);
    assert.equal(notes.length, 1);
    assert.match(notes[0].text, /Details zum Chat.*Ins Projekt übernehmen/s);
  } finally {
    app.runs.stop(other, writer.request);
    await working;
  }
});
