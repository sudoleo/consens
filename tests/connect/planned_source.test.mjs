import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { localRevision } from "../../connect/planned_source.mjs";
import { computer, held, question, until } from "./helpers.mjs";
import { HOUR, MORNING, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";
const when = { if_changed: "git_head", schedule: { every: "hourly" } };
const projectOf = id => ({ id, access: "folder" });
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(64);

function head(project, value) {
  const git = path.join(project, ".git");
  fs.mkdirSync(git, { recursive: true });
  fs.writeFileSync(path.join(git, "HEAD"), value + "\n");
  return git;
}

async function setup(t) {
  const one = await planner(t);
  head(one.project, A);
  const made = await one.plan({ when, project: projectOf(one.folder) });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.task.if_changed, "git_head");
  assert.ok(!made.text.includes(A));
  const at = async (hour, state) => {
    const due = MORNING + hour * HOUR;
    one.go(due);
    return until(async () => {
      const task = await one.only();
      const last = task.runs[0];
      return last?.due === new Date(due).toISOString() && last.state === state && task;
    });
  };
  return { ...one, id: made.json.task.id, at };
}

test("three unchanged slots need no model or chat, a changed commit runs once and stays local", async t => {
  const { app, project, drivers, at } = await setup(t);
  const refresh = t.mock.method(app.providers, "fresh");
  for (let i = 0; i < 3; i++) {
    fs.writeFileSync(path.join(project, "uncommitted"), String(i));
    assert.equal((await at(i, "unchanged")).chat, "");
  }
  assert.equal(refresh.mock.callCount(), 0);
  assert.equal(drivers.claude.log.length, 0);
  head(project, B);
  const task = await at(3, "done");
  assert.equal(task.runs[0].changed, true);
  assert.ok(!JSON.stringify(task).includes(B));
  assert.equal((await at(4, "unchanged")).runs.length, 5);
  assert.equal(drivers.claude.log.length, 1);
});

for (const mode of ["pause", "resume", "edit", "save failed"]) {
  test(`a commit completed across a pause belongs only to the same order: ${mode}`, async t => {
    const { app, project, drivers, plan, folder, change, go, settled, only } = await planner(t);
    head(project, A);
    const { json: { task } } = await plan({ text: "hush", when, project: projectOf(folder) });
    head(project, B);
    go(MORNING);
    const { chat } = await settled("running");
    const run = await until(() => app.runs.running.get(chat)?.begun && app.runs.running.get(chat));
    assert.equal((await change(task.id, { enabled: false })).status, 200);
    if (mode === "save failed") {
      const save = t.mock.method(app.planned, "save", () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); });
      const refused = await change(task.id, { enabled: true });
      save.mock.restore();
      assert.equal(refused.json.code, "disk_full");
      assert.equal((await only()).enabled, false);
    } else if (mode !== "pause") {
      const resume = mode === "edit" ? { enabled: true, text: "new order" } : { enabled: true };
      assert.equal((await change(task.id, resume)).status, 200);
    }
    run.session.hurried = true;
    await settled("done");
    if (!(await only()).enabled) assert.equal((await change(task.id, { enabled: true })).status, 200);
    go(MORNING + HOUR);
    const next = await until(async () => {
      const last = (await only()).runs[0];
      return last?.due === new Date(MORNING + HOUR).toISOString() && last;
    });
    if (mode === "edit") {
      await settled("done");
      assert.equal(drivers.claude.log.length, 2);
      assert.match(drivers.claude.log[1].text, /new order/);
    } else {
      assert.equal(next.state, "unchanged");
      assert.equal(drivers.claude.log.length, 1);
    }
  });
}

test("changing project during the check discards the old positive and compares in the new folder", async t => {
  const { app, project, user, drivers, change, id, at, go, only } = await setup(t);
  head(project, B);
  await at(0, "done");
  const other = path.join(user, "Projekte", "second");
  head(other, C);
  assert.equal(await app.access.addFolder(other), "");
  const folder = app.access.shown("", {}).folders.find(one => one.name === "second").id;
  assert.equal((await change(id, { project: projectOf(folder) })).status, 422);
  head(project, A);
  const hold = held(app);
  go(MORNING + HOUR);
  await hold.reached;
  const changed = await change(id, { when, project: projectOf(folder), text: "new project" });
  assert.equal(changed.status, 200, changed.text);
  hold.go();
  await until(async () => (await only()).runs[0]?.state === "unchanged");
  assert.equal(drivers.claude.log.length, 1);
  head(other, B);
  const task = await at(2, "done");
  assert.equal(task.project.id, folder);
  assert.equal(drivers.claude.log.length, 2);
  assert.match(drivers.claude.log.at(-1).text, /new project/);
});

test("a positive overtaken before the reservation disappears when HEAD returns to the baseline", async t => {
  const { app, project, drivers, at } = await setup(t);
  head(project, B);
  await at(0, "done");
  const hold = held(app);
  head(project, C);
  const result = at(1, "unchanged");
  await hold.reached;
  head(project, B);
  hold.go();
  assert.equal((await result).runs.length, 2);
  assert.equal(drivers.claude.log.length, 1);
});

test("a queued result overtaken after reservation neither reaches the provider nor consumes a commit", async t => {
  const { app, project, drivers, at, settled } = await setup(t);
  const { slots } = app.runs;
  const { takes } = slots;
  slots.takes = () => false;
  head(project, B);
  await at(0, "running");
  head(project, C);
  slots.takes = takes;
  app.runs.next();
  assert.equal((await settled("failed")).runs[0].code, "source_overtaken");
  assert.equal(drivers.claude.log.length, 0);
  head(project, B);
  await at(1, "done");
  assert.equal(drivers.claude.log.length, 1);
});

test("moving a scheduled chat into a copy disables the Git check before another revision is read", async t => {
  const { app, project, drivers, folder, browser, server, at, go, only, change, id } = await setup(t);
  head(project, B);
  const { chat } = await at(0, "done");
  const inProject = browser.at(server, projectOf(folder));
  const result = await inProject.ask("POST", "/agent", question(chat, "separately", { own_copy: true }));
  assert.equal(result.status, 200);
  assert.ok(app.store.get(chat).twin);
  const sent = drivers.claude.log.length;
  head(project, A);
  const stopped = await at(1, "failed");
  assert.deepEqual([stopped.enabled, stopped.off, stopped.runs[0].code], [false, "folder_changed", "folder_changed"]);
  const resumed = await change(id, {
    enabled: true, when, text: "resume", only_news: false, project: { ...projectOf(folder), again: true },
  });
  assert.equal(resumed.status, 409);
  assert.equal(resumed.json.code, "source_unreadable");
  const paused = await only();
  assert.deepEqual([paused.enabled, paused.off, paused.prompt], [false, "folder_changed", stopped.prompt]);
  head(project, B);
  go(MORNING + 2 * HOUR);
  await until(() => app.idle);
  assert.deepEqual((await only()).runs, stopped.runs);
  assert.equal(drivers.claude.log.length, sent);
});

test("read failures have their own result, survive clock rollback and never advance the baseline", async t => {
  const { project, drivers, at, go, only } = await setup(t);
  head(project, "broken");
  const task = await at(0, "failed");
  assert.equal(task.runs[0].code, "source_unreadable");
  assert.equal(task.enabled, true);
  head(project, A);
  go(MORNING - HOUR);
  assert.equal((await only()).next, task.next);
  await at(1, "unchanged");
  head(project, B);
  await at(2, "done");
  assert.equal(drivers.claude.log.length, 1);
});

test("a backward clock and restart do not recheck even a slot outside visible history", async t => {
  const { project, app, home, user, time, at } = await setup(t);
  for (let i = 0; i < 12; i++) await at(i, "unchanged");
  await app.stop();
  head(project, B);
  time.now = MORNING - 1;
  const again = await computer(t, { home, userHome: user, start: false, hosts: { planned: { now: () => time.now } } });
  again.app.clock.now = () => time.now;
  await again.app.start();
  await until(() => again.app.link.up);
  const task = () => again.app.planned.list().tasks[0];
  assert.equal(task().next, new Date(MORNING + 12 * HOUR).toISOString());
  time.now = MORNING + 11 * HOUR;
  again.app.clock.check();
  assert.equal(again.drivers.claude.log.length, 0);
  time.now += HOUR;
  again.app.clock.check();
  await until(() => task().runs[0].state === "done");
  assert.equal(again.drivers.claude.log.length, 1);
});

test("only signed, folder-bound, recurring Git checks are accepted and rights still apply", async t => {
  const { app, folder, project, plan, drivers, go, only, change, id } = await setup(t);
  assert.equal((await plan({ project: projectOf(folder), if_changed: "git_head" })).status, 422);
  for (const bad of [false, "https://example.invalid", "script", { command: "echo" }]) {
    assert.equal((await plan({ project: projectOf(folder), when: { ...when, if_changed: bad } })).status, 422);
  }
  for (const scope of [{ id: "", access: "own" }, { id: folder, access: "all" }]) {
    assert.equal((await plan({ project: scope, when })).status, 422);
  }
  assert.equal((await change(id, { when: { ...when, schedule: { every: "once", at: new Date(MORNING).toISOString() } } })).status, 422);
  assert.equal((await change(id, { when: { ...when, script: "anything" } })).status, 422);
  assert.equal((await change(id, { mail: true })).json.task.if_changed, "git_head");
  head(project, B);
  app.access.grant("own");
  go(MORNING);
  await until(async () => (await only()).off === "access_denied");
  assert.equal(drivers.claude.log.length, 0);
});

test("a manual click bypasses the condition, disabling it restores ordinary scheduling", async t => {
  const { browser, server, id, settled, at, change, drivers } = await setup(t);
  assert.equal((await browser.send(server, `POST /planned/${id}/run`, { request: "click" })).status, 202);
  await settled("done");
  await at(0, "unchanged");
  assert.equal((await change(id, { when: { ...when, if_changed: null } })).status, 200);
  await at(1, "done");
  assert.equal(drivers.claude.log.length, 2);
});

test("only bounded, regular, local Git refs count, never a parent, link, malformed ref or stale packed value", async t => {
  const { project, folder, plan } = await planner(t);
  assert.equal((await plan({ project: projectOf(folder), when })).json.code, "source_unreadable");
  const git = head(project, "ref: refs/heads/topic/test");
  const ref = path.join(git, "refs", "heads", "topic", "test");
  fs.writeFileSync(path.join(git, "packed-refs"), A + " refs/heads/topic/test\n");
  assert.equal(localRevision(project), A);
  fs.mkdirSync(path.dirname(ref), { recursive: true });
  fs.writeFileSync(ref, B);
  assert.equal(localRevision(project), B);
  for (const bad of ["0".repeat(40), A + "x", A + "\n" + B, A.padEnd(4100)]) {
    fs.writeFileSync(ref, bad);
    assert.equal(localRevision(project), "");
  }
  fs.unlinkSync(ref);
  const outside = path.join(project, "unrelated");
  fs.writeFileSync(outside, C);
  fs.linkSync(outside, ref);
  assert.equal(localRevision(project), "");
  fs.unlinkSync(ref);
  if (process.platform !== "win32") {
    fs.symlinkSync(outside, ref);
    assert.equal(localRevision(project), "");
  }
  head(project, "ref: refs/heads/../../unrelated");
  assert.equal(localRevision(project), "");
  head(project, C);
  assert.equal(localRevision(project), C);
  assert.equal(localRevision(path.dirname(ref)), "");
  const sub = path.join(project, "sub");
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, ".git"), `gitdir: ${git}\n`);
  assert.equal(localRevision(sub), "");
});

test("the chat's Full auto and standing network rights never widen a conditional order", async t => {
  const { project, app, id, change, at, server, browser, go } = await setup(t);
  head(project, B);
  const { chat } = await at(0, "done");
  const auto = () => browser.send(server, `PATCH /chats/${chat}/auto`, { on: true, consent: 2 });
  assert.equal((await auto()).status, 200);
  const current = app.store.get(chat);
  app.store.keep({ ...current, allowed: { ...current.allowed, hosts: ["example.org"] } });
  assert.equal((await change(id, { text: "host" })).status, 200);
  head(project, C);
  go(MORNING + HOUR);
  const run = await until(() => {
    const active = app.runs.running.get(chat);
    return active?.holds.hold && active;
  });
  assert.equal(run.entry.auto, false);
  assert.equal(run.holds.hold.access.host, "example.org");
  assert.equal(run.holds.hold.auto, undefined);
  assert.equal((await auto()).status, 200);
  assert.equal(run.holds.known({ command: "example" }), "");
  assert.equal(run.holds.decide(run.holds.hold.id, { action: "deny" }), "");
  await until(() => !app.runs.running.has(chat));
  assert.equal(app.runs.auto(chat), true);
});

test("a commit in the newly selected folder during the old check starts only the current order", async t => {
  const { app, project, user, drivers, change, id, at, go, settled } = await setup(t);
  head(project, B);
  await at(0, "done");
  const other = path.join(user, "Projekte", "fresh");
  head(other, A);
  assert.equal(await app.access.addFolder(other), "");
  const folder = app.access.shown("", {}).folders.find(one => one.name === "fresh").id;
  const hold = held(app);
  head(project, C);
  go(MORNING + HOUR);
  await hold.reached;
  assert.equal((await change(id, { when, project: projectOf(folder), text: "new order" })).status, 200);
  head(other, B);
  hold.go();
  await until(() => drivers.claude.log.length === 2);
  const task = await settled("done");
  const latest = drivers.claude.log.at(-1);
  assert.deepEqual([latest.workspace, latest.access], [app.access.path(folder), "folder"]);
  assert.match(latest.text, /new order/);
  assert.equal(task.runs[0].due, new Date(MORNING + HOUR).toISOString());
  await at(2, "unchanged");
  assert.equal(drivers.claude.log.length, 2);
});
