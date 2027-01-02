/** What a task of a project chat makes goes from its own copy into the project by itself, and what it tells meanwhile goes to the project's page. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Coordination } from "../../connect/coordinate.mjs";
import { taskMeta } from "../../connect/frames.mjs";
import { MOST_TWINS } from "../../connect/projects.mjs";
import { backup } from "./backups.mjs";
import { checkoutText } from "./git_text.mjs";
import { granted, newChat, png, question, tempDir, until } from "./helpers.mjs";

const lines = (changed = {}) => Array.from({ length: 20 }, (_, i) => `${changed[i + 1] || `line ${i + 1}`}\n`).join("");
const save = (files) => `save ${JSON.stringify(files)}`;
/** The same, only that it takes a while. */
const work = (steps, files, ...more) => `use ${JSON.stringify([["work", { steps, files }], ...more])}`;
const git = (folder, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args], { cwd: folder, stdio: "pipe" }).toString().trim();

async function setup(t, { files = {}, prepare = () => {}, copied = false, direct = true, ...options } = {}) {
  const made = await granted(t, { letters: { settles: 0, again: 30 }, ...options });
  const { app, server, browser, folder, project, drivers } = made;
  for (const [name, text] of Object.entries({ "a.txt": lines(), ...files })) fs.writeFileSync(path.join(project, name), text);
  prepare(project);
  if (direct) app.access.setOriginal(folder, browser.id);
  // As a copy from before there were worktrees, or of a project that can have none.
  if (copied) {
    app.runs.projects.copies.worktrees = false;
    // What such copies still do in a folder with repositories in it.
    app.runs.projects.gitted = () => false;
  }
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project: { id: folder, access: "all" }, ...more }));
  const main = await newChat(server);
  await say(main, "coordinate", { coordinates: true, ...options.first });
  const use = (tools, more) => say(main, `use ${JSON.stringify(tools)}`, more);
  const give = (tasks, more) => use(tasks.map((task) => ["start_chat", task]), more);
  const named = (title) => [...app.store.chats.values()].find((chat) => chat.started_by && chat.title === title);
  const quiet = () => until(() => !app.runs.running.size && !app.letters.waking.size && !app.letters.timers.size && !app.coordination.bringing.size && !app.coordination.timers.size);
  const reports = () => drivers.claude.log.map(({ text }) => text).filter((text) => text.startsWith("[Written by the app"));
  const read = (name, root = project) => { try { return fs.readFileSync(path.join(root, name), "utf8"); } catch { return null; } };
  return { ...made, main, say, use, give, named, quiet, reports, read };
}

test("Connect chooses the folder at admission, applies safe work after the other writer and never adopts an older copy", async (t) => {
  const { app, server, say, read, project, quiet } = await setup(t);
  const direct = await newChat(server), other = await newChat(server), manual = await newChat(server);
  const running = say(direct, "steps hush", { auto_workspace: true });
  await until(() => app.runs.running.get(direct)?.begun);
  assert.equal(app.runs.running.get(direct).folder, project);
  await say(other, save({ "a.txt": lines({ 2: "copy" }), "new.txt": "ok" }), { auto_workspace: true });
  await until(() => app.store.get(other).brought?.state === "waits");
  assert.notEqual(app.store.get(other).twin.folder, project);
  const changes = () => server.ask("GET", `/agent/chats/${other}/changes`);
  assert.equal((await changes()).json.delivery, "waits");
  assert.equal(read("new.txt"), null);
  fs.writeFileSync(path.join(project, "a.txt"), lines({ 2: "keep me" }));
  app.runs.stop(direct, app.runs.running.get(direct).request);
  await running;
  await quiet();
  assert.deepEqual([read("a.txt"), read("new.txt")], [lines({ 2: "keep me" }), "ok"]);
  const result = (await changes()).json;
  assert.equal(result.files[0].open, "clash");
  assert.ok(result.taken.id);
  await say(manual, save({ "old.txt": "manual" }), { own_copy: true });
  await say(manual, "hello", { auto_workspace: true });
  await quiet();
  assert.equal(read("old.txt"), null);
});

test("a project too large for the copy nobody asked for waits for the folder and then works there", async (t) => {
  const { app, server, say, read, quiet, folder } = await setup(t);
  const direct = await newChat(server), other = await newChat(server), stopped = await newChat(server), manual = await newChat(server);
  t.mock.method(app.runs.projects.copies, "make", async () => { throw Object.assign(new Error("large"), { code: "project_large" }); });
  const running = say(direct, "steps hush");
  await until(() => app.runs.running.get(direct)?.begun);
  const waits = (chat) => until(() => { const run = app.runs.running.get(chat); return run?.queued && run.short === "folder" && run; });
  const later = say(other, save({ "new.txt": "ok" }), { auto_workspace: true });
  const run = await waits(other);
  assert.equal(run.over, undefined);
  assert.deepEqual([app.store.get(other).apart, app.store.get(other).twin, read("new.txt")], [undefined, undefined, null]);
  // One that waits can still be taken back.
  const gone = say(stopped, save({ "gone.txt": "no" }), { auto_workspace: true });
  app.runs.stop(stopped, (await waits(stopped)).request);
  await gone;
  assert.equal(app.store.turn(stopped, 1).agent_failure.code, "cancelled");
  // Who asked for a copy hears that there is none.
  await say(manual, save({ "manual.txt": "no" }), { own_copy: true });
  assert.equal(app.store.turn(manual, 1).agent_failure.code, "copy_large");
  app.runs.stop(direct, app.runs.running.get(direct).request);
  await Promise.all([running, later]);
  await quiet();
  const turn = app.store.turn(other, 1);
  assert.deepEqual([turn.status, turn.agent_failure, read("new.txt"), read("gone.txt"), read("manual.txt")], ["completed", undefined, "ok", null, null]);
  assert.equal(turn.agent_settings.project.id, folder);
  assert.ok(!turn.agent_settings.project.copy);
});

test("a full set of protected copies does not queue an automatic writer", async t => {
  const { app, server, say, main, quiet, read } = await setup(t);
  for (let i = 0; i < MOST_TWINS; ++i) app.store.save({ ...app.store.get(main), id: i.toString(16).padStart(32, "f"), twin: { id: "0".repeat(16), folder: "/none" } });
  const first = await newChat(server), next = await newChat(server);
  const writing = say(first, "steps hush");
  await until(() => app.runs.running.get(first)?.begun);
  try {
    await say(next, save({ "new.txt": "ok" }), { auto_workspace: true });
    assert.equal(app.store.get(next).apart, "automatic");
    assert.equal(read("new.txt"), null);
  } finally {
    app.runs.stop(first, app.runs.running.get(first).request);
    await writing;
  }
  await quiet();
  assert.equal(read("new.txt"), "ok");
  const folder = app.store.get(next).twin.folder;
  const spare = () => app.runs.projects.spare(() => true, async () => {});
  fs.writeFileSync(path.join(folder, "local"), "mine");
  await spare();
  assert.equal(read("local", folder), "mine");
  fs.unlinkSync(path.join(folder, "local"));
  let idle = true;
  await app.runs.projects.spare(() => idle, async () => { idle = false; });
  assert.equal(app.store.get(next).twin.folder, folder);
  await spare();
  assert.equal(app.store.get(next).twin, undefined);
});

/** A project in Git, so that a chat beside another one gets a worktree. */
const inGit = (project) => { git(project, "init", "-q", "-b", "main"); git(project, "add", "."); git(project, "commit", "-qm", "start"); };

/** A chat beside a direct writer that is gone by now: what its copy made is in the project, and what its worktree made stands there. */
async function rested(t, options = {}) {
  const one = await setup(t, options);
  const { app, server, say, quiet } = one;
  const direct = await newChat(server), chat = await newChat(server);
  const running = say(direct, "steps hush");
  await until(() => app.runs.running.get(direct)?.begun);
  await say(chat, save({ "new.txt": "ok" }), { auto_workspace: true });
  app.runs.stop(direct, app.runs.running.get(direct).request);
  await running;
  await quiet();
  assert.equal(one.read("new.txt"), options.prepare && !options.copied ? null : "ok");
  const { folder } = app.store.get(chat).twin, day = 24 * 60 * 60_000;
  // Each round is a day after the one before, so that nothing counts as looked at already.
  let round = Date.parse(app.store.get(chat).updated_at);
  const after = (days) => app.runs.projects.outdated((id) => app.coordination.rests(id), async () => {}, round += days * day);
  return { ...one, chat, folder, after, twin: () => app.store.get(chat).twin, moved: () => app.store.get(chat).moved };
}

test("a copy that rested goes if the project has all of it, but not while what it brought over can still be taken back", async (t) => {
  const { app, after, twin, moved, folder } = await rested(t);
  await after(2);
  assert.equal(twin().folder, folder);
  await after(1.1);
  assert.deepEqual([twin(), fs.existsSync(folder), moved().spare, moved().kept], [undefined, false, true, undefined]);
  assert.ok(app.store.chats.size);
});

test("what was put aside goes again where the copy could not be given up", async (t) => {
  const { app, after, twin, folder } = await rested(t);
  fs.writeFileSync(path.join(folder, "small.txt"), "only here");
  t.mock.method(app.runs.projects.copies, "prepareDiscard", () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); });
  await after(4);
  assert.equal(twin().folder, folder);
  const { copies } = app.runs.projects;
  assert.deepEqual(fs.readdirSync(copies.files).filter((name) => /saved files|gesicherte Dateien/.test(name)), []);
  assert.equal(fs.readFileSync(path.join(backup(copies.recovery(), "unfinished").files, "small.txt"), "utf8"), "only here");
});

test("a small rest only the copy has is put aside after three days, and only then the copy goes", async (t) => {
  const { app, server, chat, after, twin, moved, folder, drivers, say } = await rested(t);
  fs.mkdirSync(path.join(folder, "notes"));
  fs.writeFileSync(path.join(folder, "notes", "small.txt"), "only here");
  fs.unlinkSync(path.join(folder, "a.txt"));
  await after(1.5);
  assert.equal(twin().folder, folder, "somebody may still decide about it");
  await after(2);
  assert.deepEqual([twin(), fs.existsSync(folder)], [undefined, false]);
  const { kept, lost } = moved();
  assert.deepEqual(lost, ["a.txt", "notes/small.txt"]);
  assert.equal(fs.readFileSync(path.join(kept, "notes", "small.txt"), "utf8"), "only here");
  assert.equal((await server.ask("GET", `/agent/chats/${chat}/folder`)).json.kept, path.basename(kept));
  await say(chat, "hello");
  assert.ok(drivers.claude.log.some(({ text, instructions }) => `${text}${instructions}`.includes(path.basename(kept))), "the model hears where they are");
  assert.ok(app.store.get(chat));
});

test("a copy stays whole where its rest is too much, cannot be copied, or changes while it is put aside", async (t) => {
  const { app, after, twin, folder } = await rested(t);
  const kept = () => fs.readdirSync(app.runs.projects.copies.files).filter((name) => /saved files|gesicherte Dateien/.test(name));
  for (let i = 0; i < 301; i += 1) fs.writeFileSync(path.join(folder, `many-${i}.txt`), String(i));
  await after(4);
  assert.deepEqual([twin().folder, kept()], [folder, []]);
  for (let i = 0; i < 301; i += 1) fs.unlinkSync(path.join(folder, `many-${i}.txt`));
  fs.writeFileSync(path.join(folder, "big.bin"), Buffer.alloc(51 * 1024 * 1024));
  await after(4);
  assert.deepEqual([twin().folder, kept()], [folder, []]);
  fs.unlinkSync(path.join(folder, "big.bin"));
  if (process.platform !== "win32") {
    fs.symlinkSync("/etc/hosts", path.join(folder, "link"));
    await after(4);
    assert.deepEqual([twin().folder, kept()], [folder, []]);
    fs.unlinkSync(path.join(folder, "link"));
  }
  fs.writeFileSync(path.join(folder, "small.txt"), "one");
  const { copies } = app.runs.projects, aside = copies.setAside.bind(copies);
  const late = t.mock.method(copies, "setAside", async (...args) => {
    const made = await aside(...args);
    fs.writeFileSync(path.join(folder, "small.txt"), "written later");
    return made;
  });
  await after(4);
  late.mock.restore();
  // The copy is only cleared as it was when it was compared, so the later words stand somewhere.
  const later = [folder, ...fs.readdirSync(path.dirname(folder)).filter((name) => name.endsWith(".leaving")).map((name) => path.join(path.dirname(folder), name))]
    .filter((place) => fs.existsSync(path.join(place, "small.txt"))).map((place) => fs.readFileSync(path.join(place, "small.txt"), "utf8"));
  assert.deepEqual(later, ["written later"]);
});

test("a folder copy keeps worktree records no longer in the project", async t => {
  const prepare = project => {
    inGit(project);
    for (const name of ["older", "used"]) git(project, "worktree", "add", "-q", "-b", name, project + "-" + name);
  };
  const { project, after, twin, folder } = await rested(t, { copied: true, prepare });
  const dir = path.join(folder, ".git", "worktrees");
  const index = name => fs.readFileSync(path.join(dir, name, "index"));
  const names = fs.readdirSync(dir).sort(), before = names.map(index);
  git(project, "worktree", "remove", "--force", project + "-older");
  git(project, "branch", "-D", "older");
  git(project + "-used", "checkout", "-q", "--detach");
  await after(4);
  assert.equal(twin()?.folder, folder);
  assert.deepEqual(names.map(index), before);
});

test("Git in a copy keeps it only for what the project's own Git does not have", async (t) => {
  const prepare = (project) => { fs.mkdirSync(path.join(project, "Pods")); fs.writeFileSync(path.join(project, "Pods", "lib.txt"), "lib\n"); git(project, "init", "-q", "-b", "main"); git(project, "add", "."); git(project, "commit", "-qm", "start"); for (const name of ["older", "used"]) git(project, "worktree", "add", "-q", "-b", name, `${project}-${name}`); };
  const { project, after, twin, folder } = await rested(t, { copied: true, prepare });
  fs.writeFileSync(path.join(project, "Pods", "lib.txt"), checkoutText(project, "lib\n"));
  const stays = async (why) => { await after(4); assert.equal(twin()?.folder, folder, why); };
  const at = (...args) => git(folder, ...args);
  at("commit", "-q", "--allow-empty", "-m", "only in the copy");
  await stays("a commit");
  // Taken back, it still stands in the log.
  at("reset", "-q", "--hard", "HEAD~1");
  fs.writeFileSync(path.join(folder, "new.txt"), "ok");
  await stays("a commit only the log knows");
  // The project gets it: from here on nothing of Git is only in the copy.
  git(project, "fetch", "-q", folder, `${at("rev-parse", "HEAD@{1}")}:refs/heads/fetched`);
  fs.writeFileSync(path.join(folder, "a.txt"), "staged\n");
  at("add", "a.txt");
  fs.writeFileSync(path.join(folder, "a.txt"), lines());
  await stays("a staged version that no file has");
  at("reset", "-q");
  at("stash", "push", "-q", "--include-untracked");
  at("stash", "apply", "-q");
  await stays("a stash");
  at("stash", "drop", "-q");
  at("notes", "add", "-m", "a note");
  await stays("a note");
  at("update-ref", "-d", "refs/notes/commits");
  at("worktree", "add", "-q", "-b", "inner", path.join(".claude", "worktrees", "inner"));
  fs.writeFileSync(path.join(folder, ".claude", "worktrees", "inner", "open.txt"), "not committed");
  await stays("a worktree of its own");
  fs.renameSync(path.join(folder, ".claude", "worktrees", "inner"), path.join(folder, ".claude", "worktrees", "moved"));
  await stays("one that was moved past Git");
  fs.rmSync(path.join(folder, ".git", "worktrees", "inner"), { recursive: true });
  await stays("one whose record is gone");
  fs.rmSync(path.join(folder, ".claude", "worktrees"), { recursive: true });
  const gone = path.join(path.dirname(folder), "gone");
  at("worktree", "add", "-q", "--detach", gone);
  git(gone, "commit", "-q", "--allow-empty", "-m", "on no branch");
  fs.rmSync(gone, { recursive: true });
  await stays("a commit only a worktree that is gone knows");
  fs.rmSync(path.join(folder, ".git", "worktrees", "gone"), { recursive: true });
  assert.deepEqual(fs.readdirSync(path.join(folder, ".git", "worktrees")).map((name) => name.replace(/.*-/, "")).sort(), ["older", "used"]);
  fs.writeFileSync(path.join(folder, "Pods", "lib.txt"), "changed where nobody compares\n");
  await stays("a changed file in a folder that is not compared");
  at("add", "Pods");
  await stays("the same, staged");
  at("reset", "-q", "--hard");
  fs.writeFileSync(path.join(folder, "new.txt"), "ok");
  at("branch", "beside");
  await after(4);
  assert.deepEqual([twin(), fs.existsSync(folder)], [undefined, false]);
});

test("a worktree that rested goes, and the chat goes on in it with its next message", async (t) => {
  const prepare = inGit;
  const { app, chat, project, folder, after, twin, say, drivers, server, read } = await rested(t, { prepare });
  const last = () => drivers.claude.log.at(-1).text;
  assert.equal(git(folder, "branch", "--show-current"), git(project, "for-each-ref", "--format=%(refname:short)", "refs/heads/consens"));
  assert.equal(git(project, "rev-parse", "--git-common-dir"), ".git");
  fs.writeFileSync(path.join(folder, "kept.txt"), "kept");
  await after(4);
  // It was not committed anywhere, so it is put aside.
  assert.deepEqual([twin(), app.store.get(chat).resume, read("kept.txt", app.store.get(chat).moved.kept)], [undefined, undefined, "kept"]);
  await say(chat, "hello");
  assert.match(last(), /You work in the project itself now/);
  // Another one, and this time all of it stands in commits the project's files do not have.
  const direct = await newChat(server), other = await newChat(server), running = say(direct, "steps hush");
  await until(() => app.runs.running.get(direct)?.begun);
  await say(other, "hello", { auto_workspace: true });
  assert.match(last(), /You work in a Git worktree of the project/);
  const { folder: place } = app.store.get(other).twin, branch = git(place, "branch", "--show-current");
  fs.writeFileSync(path.join(place, "a.txt"), "committed\n");
  git(place, "commit", "-qam", "two");
  app.runs.stop(direct, app.runs.running.get(direct).request);
  await running;
  await until(() => !app.runs.running.size && !app.coordination.bringing.size && !app.coordination.timers.size);
  fs.writeFileSync(path.join(project, "a.txt"), "the project went on\n");
  // Neither pushed nor in the project: for three days somebody may still decide on it.
  assert.equal(await app.runs.projects.clear(other, () => true, async () => {}), false);
  assert.equal(await app.runs.projects.clear(other, () => true, async () => {}, true), true);
  const place_ = (await server.ask("GET", `/agent/chats/${other}/folder`)).json;
  assert.deepEqual([place_.stands, place_.resumes], [branch, true]);
  assert.deepEqual([fs.existsSync(place), app.store.get(other).twin, app.store.get(other).apart, app.store.get(other).resume.branch], [false, undefined, "automatic", branch]);
  await say(other, "and now?");
  assert.deepEqual([app.store.get(other).twin.folder, app.store.get(other).resume, read("a.txt", place), git(place, "branch", "--show-current")], [place, undefined, checkoutText(place, "committed\n"), branch]);
  assert.match(last(), /rested for days.*made anew/);
  await say(other, "once more");
  assert.doesNotMatch(last(), /made anew/);
});

test("commits a squash left behind hold a worktree for three days only, and get a branch the chat hears of", async (t) => {
  const prepare = inGit;
  const { app, chat, project, folder, after, twin, say, drivers } = await rested(t, { prepare });
  const branch = git(folder, "branch", "--show-current");
  git(folder, "commit", "-q", "--allow-empty", "-m", "two");
  const commit = git(folder, "rev-parse", "HEAD");
  git(folder, "checkout", "-q", "--detach", "main");
  git(project, "branch", "-q", "-D", branch);
  await after(2);
  assert.equal(twin()?.folder, folder);
  await after(4);
  assert.deepEqual([twin(), app.store.get(chat).moved.stands, git(project, "rev-parse", `${branch}-kept`)], [undefined, `${branch}-kept`, commit]);
  await say(chat, "hello");
  assert.ok(drivers.claude.log.at(-1).text.includes(`${branch}-kept`));
});

test("a worktree that went missing is made anew where it stood", async (t) => {
  const prepare = inGit;
  const { chat, folder, twin, say, drivers, server, browser, read } = await rested(t, { prepare });
  const branch = git(folder, "branch", "--show-current");
  fs.writeFileSync(path.join(folder, "a.txt"), "committed\n");
  git(folder, "commit", "-qam", "two");
  fs.renameSync(folder, `${folder}-away`);
  const post = (body) => browser.send(server, `POST /agent/chats/${chat}/copy/replace`, body);
  const { json } = await post({});
  assert.equal(json.code, "copy_missing");
  const made = await post({ sure: true, copy: json.copy, seen: json.seen });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  assert.equal(read("a.txt", twin().folder), checkoutText(twin().folder, "committed\n"));
  await say(chat, "and now?");
  assert.match(drivers.claude.log.at(-1).text, /is missing, so it has a new one/);
  assert.ok(drivers.claude.log.at(-1).text.includes(branch));
});

test("a task whose worktree was cleared away goes on there when it is written to again", async (t) => {
  const one = await setup(t, { prepare: inGit });
  await one.give([{ title: "Task", task: "slow" }]);
  await until(() => one.named("Task")?.twin);
  const { id, twin: { folder } } = one.named("Task");
  await one.quiet();
  fs.writeFileSync(path.join(folder, "a.txt"), "committed\n");
  git(folder, "commit", "-qam", "two");
  const clear = () => one.app.runs.projects.clear(id, () => true, async () => {}, true);
  assert.equal(await clear(), true);
  assert.equal(one.named("Task").apart, true);
  await one.say(id, "hello");
  assert.equal(one.read("a.txt", one.named("Task").twin.folder), checkoutText(one.project, "committed\n"));
  // Where no worktree can be made any more it gets a copy, and hears where its commits are.
  fs.rmSync(path.join(one.named("Task").twin.folder, "ergebnis.csv"), { force: true });
  git(one.named("Task").twin.folder, "commit", "-q", "--allow-empty", "-m", "three");
  assert.equal(await clear(), true);
  git(one.project, "config", "core.sparseCheckout", "true");
  await one.say(id, "and now?");
  assert.equal(one.app.runs.projects.planted(one.named("Task").twin.id), false);
  assert.match(one.drivers.claude.log.at(-1).text, /could not be made anew: you work in a copy.*on the branch `?consens\/task/);
});

test("an interrupted automatic copy is retried in isolation on the next message", async (t) => {
  const { app, server, say, read, quiet, project } = await setup(t);
  const writer = await newChat(server), other = await newChat(server);
  const running = say(writer, "steps hush");
  await until(() => app.runs.running.get(writer)?.begun);
  const fail = t.mock.method(app.runs.projects.copies, "make", async () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); });
  await say(other, "first", { auto_workspace: true });
  assert.equal(app.store.get(other).twin, undefined);
  fail.mock.restore();
  await say(other, save({ "retried.txt": "ok" }));
  assert.notEqual(app.store.get(other).twin.folder, project);
  assert.equal(read("retried.txt"), null);
  app.runs.stop(writer, app.runs.running.get(writer).request);
  await running;
  await quiet();
  assert.equal(read("retried.txt"), "ok");
});

test("only tasks begun and finished with the same project approval may deliver automatically", async t => {
  const one = await setup(t, { direct: false });
  const { app, folder, browser } = one;
  await one.give([{ title: "First", task: save({ "first.txt": "copy" }) }]);
  await one.quiet();
  app.access.setOriginal(folder, browser.id);
  assert.equal(app.runs.projects.brings(one.named("First")), false);
  await one.give([{ title: "Second", task: save({ "second.txt": "project" }) }]);
  await one.quiet();
  assert.deepEqual([one.read("first.txt"), one.read("second.txt")], [null, "project"]);
  app.access.setOriginal(folder, "");
  app.access.setOriginal(folder, browser.id);
  assert.equal(app.runs.projects.brings(one.named("Second")), false);
});

test("a task whose changes stay in its copy says so wherever it is done, until they are taken over or discarded", async (t) => {
  const one = await setup(t, { direct: false });
  const { app, browser, server, folder } = one;
  await one.give([{ title: "Mine", task: save({ "a.txt": lines({ 2: "two" }), "new.txt": "n\n" }) }, { title: "Looks", task: "hello" }]);
  await one.quiet();
  const { id } = one.named("Mine"), entry = (title) => taskMeta(one.named(title)), said = [];
  app.runs.tasks.listed = (chat) => said.push(chat);
  assert.deepEqual([one.read("new.txt"), entry("Mine").state, entry("Mine").left, one.named("Mine").left.files], [null, "done", true, 2]);
  // Nothing waits where nothing was changed.
  assert.deepEqual([entry("Looks").state, entry("Looks").left], ["done", undefined]);
  assert.match(one.reports().find((text) => text.includes('"Mine"')), /2 files it changed there are not in the project until the person takes them over in that chat\./);
  assert.match(one.reports().find((text) => text.includes('"Looks"')), /changed nothing|no file/i);
  assert.deepEqual([app.coordination.leaves(id), app.coordination.leaves(one.main), app.coordination.leaves(one.named("Looks").id)], [true, true, false]);

  const at = browser.at(server, { access: "all", id: folder }), post = (way, body) => at.ask("POST", `/agent/chats/${id}/copy/${way}`, body);
  await post("take", { paths: ["new.txt"] });
  assert.deepEqual([one.read("new.txt"), entry("Mine").left], ["n\n", true]);
  const { json } = await post("take", {});
  assert.deepEqual([one.read("a.txt"), entry("Mine").left, app.coordination.leaves(one.main)], [lines({ 2: "two" }), undefined, false]);
  assert.ok(said.includes(id), "the pages hear of it");
  // Taken back it waits again, and with the copy it is gone for good.
  await post("back", { take: json.taken?.id || one.named("Mine").takes.at(-1).id });
  assert.deepEqual([one.read("a.txt"), entry("Mine").left], [lines(), true]);
  said.length = 0;
  const { json: { copy, seen } } = await post("drop", {});
  assert.equal((await post("drop", { sure: true, copy, seen })).status, 200);
  await until(() => !one.named("Mine").twin);
  assert.deepEqual([entry("Mine").left, said.includes(id)], [undefined, true]);
});

test("what waits for the person is not put aside after three days, and goes nowhere by itself", async (t) => {
  const one = await setup(t, { direct: false });
  const { app } = one;
  await one.give([{ title: "Mine", task: save({ "new.txt": "n\n" }) }, { title: "Looks", task: "hello" }]);
  await one.quiet();
  const copies = ["Mine", "Looks"].map((title) => one.named(title).twin.folder);
  let round = Date.parse(one.named("Mine").updated_at);
  for (const days of [1.5, 0.1, 2, 0.1, 2, 0.1]) await app.runs.projects.outdated((id) => app.coordination.rests(id), async () => {}, round += days * 24 * 60 * 60_000);
  assert.deepEqual(copies.map((folder) => fs.existsSync(folder)), [true, false]);
  assert.deepEqual([taskMeta(one.named("Mine")).left, one.read("new.txt")], [true, null]);
});

test("where a copy cannot be compared nobody hears that its changes are in the project", async (t) => {
  const one = await setup(t, { direct: false });
  t.mock.method(one.app.runs.projects.copies, "changes", async () => { throw Object.assign(new Error("gone"), { code: "EIO" }); });
  await one.give([{ title: "Mine", task: save({ "new.txt": "n\n" }) }]);
  await one.quiet();
  assert.deepEqual([one.named("Mine").left.files, taskMeta(one.named("Mine")).left], [null, true]);
});

test("what tasks made is in the project once their answers are over, also in the same file, and can be taken back", async (t) => {
  const one = await setup(t);
  const { app, drivers } = one;
  await one.give([{ title: "Top", task: save({ "a.txt": lines({ 2: "two" }), "new.txt": "n\n" }) }, { title: "Bottom", task: save({ "a.txt": lines({ 18: "eighteen" }) }) }]);
  await one.quiet();
  assert.deepEqual([one.read("a.txt"), one.read("new.txt")], [lines({ 2: "two", 18: "eighteen" }), "n\n"]);
  // The other task's report can wake the coordinator before Top delivers.
  // In that case the one report says it waits, even after both files arrived.
  const { state, files } = one.named("Top").brought;
  assert.deepEqual({ state, files }, { state: "done", files: 2 });
  assert.match(one.reports().find((text) => text.includes('"Top"')), /has brought its changes into the project folder \(2 files\)|brings its changes over by itself once that is over/);
  assert.match(drivers.claude.log.find(({ text }) => text.startsWith("[Task")).instructions, /brings the files you changed into the project folder by itself/);

  // What the person takes back stays back: from then on every change waits for their click.
  const { id, takes } = one.named("Top");
  const { json } = await one.browser.at(one.server, { access: "all", id: one.folder }).ask("POST", `/agent/chats/${id}/copy/back`, { take: takes.at(-1).id });
  assert.ok(json.files.length);
  assert.equal(one.read("new.txt"), null);
  await one.say(id, save({ "new.txt": "again\n" }));
  await one.quiet();
  assert.equal(one.read("new.txt"), null);
  assert.equal(app.store.get(id).by_hand, true);
});

test("where both changed the same place the project keeps what it has, until the task has put the two together", async (t) => {
  const one = await setup(t);
  await one.give([{ title: "Mine", task: work(40, { "a.txt": lines({ 2: "mine" }), "b.txt": "b\n" }) }]);
  await until(() => one.named("Mine")?.twin);
  fs.writeFileSync(path.join(one.project, "a.txt"), lines({ 2: "theirs" }));
  await one.quiet();
  assert.deepEqual([one.read("a.txt"), one.read("b.txt")], [lines({ 2: "theirs" }), "b\n"]);
  assert.match(one.reports().at(-1), /\(1 file\)\..*other changes at the same places since: a\.txt\. Ask that chat with `message_chat` \(kind=request\)/);
  await one.use([["message_chat", { kind: "request", chat_id: one.named("Mine").id, message: save({ "a.txt": lines({ 2: "theirs and mine" }) }) }]]);
  await one.quiet();
  assert.equal(one.read("a.txt"), lines({ 2: "theirs and mine" }));
  assert.match(one.reports().at(-1), /has brought its changes into the project folder \(1 file\)/);

  // What the project has would be gone: that is for the person.
  await one.give([{ title: "Other", task: work(40, { "a.txt": lines({ 5: "mine" }) }) }]);
  await until(() => one.named("Other")?.twin);
  const now = lines({ 5: "theirs", 2: "theirs and mine" });
  fs.writeFileSync(path.join(one.project, "a.txt"), now);
  await one.quiet();
  await one.use([["message_chat", { kind: "request", chat_id: one.named("Other").id, message: save({ "a.txt": lines({ 5: "only mine", 2: "theirs and mine" }) }) }]]);
  await one.quiet();
  assert.equal(one.read("a.txt"), now);
  assert.match(one.reports().at(-1), /because the person has to decide it in that chat: a\.txt/);
});

test("a value the person set in the project is not set back because the same words stand elsewhere in the file", async (t) => {
  const one = await setup(t, { files: { "a.txt": "wait = 30\nname = x\n" } });
  await one.give([{ title: "Mine", task: work(40, { "a.txt": "wait = 45\nname = x\nagain = 60\n" }) }]);
  await until(() => one.named("Mine")?.twin);
  const theirs = "wait = 60\nname = x\n";
  fs.writeFileSync(path.join(one.project, "a.txt"), theirs);
  await one.quiet();
  await one.use([["message_chat", { kind: "request", chat_id: one.named("Mine").id, message: save({ "a.txt": "wait = 45\nname = x\nagain = 60\nmore = 1\n" }) }]]);
  await one.quiet();
  assert.equal(one.read("a.txt"), theirs);
  assert.match(one.reports().at(-1), /because the person has to decide it in that chat: a\.txt/);
});

test("a copy from a version that left it to the person's click stays theirs to take over", async (t) => {
  const one = await setup(t);
  const { app } = one;
  const deliver = t.mock.method(app.runs.projects, "deliver", async () => ({ state: "none", files: 0 }));
  await one.give([{ title: "Old", task: save({ "old.txt": "old\n" }) }, { title: "New", task: save({ "new.txt": "new\n" }) }]);
  await one.quiet();
  deliver.mock.restore();
  // Neither has been brought over, and only the newer version says that it is to be.
  const without = (title) => { const { brought: _brought, ...chat } = one.named(title); return chat; };
  const { started_by: { brings: _brings, ...by }, ...old } = without("Old");
  app.store.save({ ...old, started_by: by });
  app.store.save(without("New"));
  app.coordination.recover();
  await one.quiet();
  assert.deepEqual([one.read("old.txt"), one.read("new.txt")], [null, "new\n"]);
  const changes = (await one.server.ask("GET", `/agent/chats/${old.id}/changes`)).json;
  assert.deepEqual([changes.delivery, changes.files.map((file) => file.path)], [undefined, ["old.txt"]]);
  await one.say(old.id, "and now?");
  await one.quiet();
  assert.equal(one.read("old.txt"), null);
});

test("the copy of a task whose result waits for the person rests for as long as they like, and goes once it was taken over or is none", async (t) => {
  const one = await setup(t, { direct: false }), { app, browser, server } = one, day = 24 * 60 * 60_000;
  await one.give(["Taken", "Undone", "Waits"].map((title) => ({ title, task: save({ [`${title}.txt`]: title }) })));
  await one.quiet();
  const chats = ["Taken", "Undone", "Waits"].map((title) => one.named(title)), folders = chats.map(({ twin }) => twin.folder);
  const there = () => folders.map((folder) => fs.existsSync(folder));
  let round = Date.now();
  // One copy is looked at each time, and the next ones soon after it.
  const rests = async (days) => { for (let i = 0; i < chats.length + 1; i += 1) await app.runs.projects.outdated((id) => app.coordination.rests(id), async () => {}, round += (i ? 0.01 : days) * day); };
  await rests(4);
  assert.deepEqual([there(), chats.map(({ title }) => one.read(`${title}.txt`))], [[true, true, true], [null, null, null]]);
  const ask = (chat, step, body) => browser.send(server, `POST /agent/chats/${chat.id}/${step}`, body);
  const list = (await server.ask("GET", `/agent/chats/${chats[0].id}/changes`)).json;
  const taken = await ask(chats[0], "copy/take", { names: list.files.map((file) => file.path) });
  assert.equal(taken.status, 200, JSON.stringify(taken.json));
  // The task itself took back what it had made.
  fs.unlinkSync(path.join(folders[1], "Undone.txt"));
  await rests(4);
  assert.deepEqual([there(), one.read("Taken.txt")], [[false, false, true], "Taken"]);
});

test("somebody at work in the project folder holds up neither the task nor its result, and the changes follow by themselves", async (t) => {
  const one = await setup(t);
  const other = await newChat(one.server), at = one.say(other, "steps hush");
  await until(() => one.app.runs.running.get(other)?.begun);
  await one.give([{ title: "Task", task: save({ "b.txt": "b\n" }) }]);
  await until(() => one.reports().length);
  assert.match(one.reports()[0], /brings its changes over by itself once that is over/);
  assert.equal(one.read("b.txt"), null);
  one.app.runs.stop(other, one.app.runs.running.get(other).request);
  await at;
  await one.quiet();
  assert.equal(one.read("b.txt"), "b\n");
  assert.equal(one.reports().length, 1, "that it is there now needs no word");
});

test("half of an answer goes nowhere", async (t) => {
  const one = await setup(t);
  await one.give([{ title: "Task", task: work(1, { "b.txt": "b\n" }, ["work", { steps: 100_000 }]) }]);
  const { id } = one.named("Task");
  await until(() => one.app.store.get(id).twin && one.read("b.txt", one.app.store.get(id).twin.folder));
  one.app.runs.stop(id, one.app.runs.running.get(id).request);
  await one.quiet();
  assert.equal(one.read("b.txt"), null);
});

test("what a task has pushed comes through Git, and only the rest is written into the project", async (t) => {
  const far = tempDir();
  const one = await setup(t, { copied: true, prepare: (project) => {
    git(far, "init", "--bare", "-b", "main");
    git(project, "init", "-b", "main");
    git(project, "add", "-A");
    git(project, "commit", "-m", "one");
    git(project, "remote", "add", "origin", far);
    git(project, "push", "origin", "main");
    git(project, "fetch", "origin");
    // Something of the person's that Git does not know.
    fs.writeFileSync(path.join(project, "notes.txt"), "mine\n");
  } });
  await one.give([{ title: "Task", task: "slow" }]);
  await until(() => one.named("Task")?.twin);
  const { folder } = one.named("Task").twin;
  fs.writeFileSync(path.join(folder, "a.txt"), lines({ 2: "pushed" }));
  git(folder, "commit", "-am", "two");
  git(folder, "push", "origin", "main");
  fs.writeFileSync(path.join(folder, "left.txt"), "left\n");
  await one.quiet();
  assert.deepEqual([one.read("a.txt"), one.read("left.txt")], [lines(), "left\n"]);
  assert.match(one.reports().at(-1), /\(1 file\)\..*it has pushed \(its branch is main\)/);
  const changes = () => one.server.ask("GET", `/agent/chats/${one.named("Task").id}/changes`);
  assert.equal((await changes()).json.published, undefined);
  git(folder, "add", "notes.txt", "left.txt");
  git(folder, "commit", "-m", "three");
  git(folder, "push", "origin", "main");
  assert.equal((await changes()).json.published, true);
  fs.writeFileSync(path.join(folder, "new.txt"), "not pushed");
  assert.equal((await changes()).json.published, undefined);
});

test("what a task made in a worktree stays on its branch: the project gets it by a pull or a merge, and nothing is written there", async (t) => {
  const far = tempDir();
  const one = await setup(t, { files: { "b.txt": "b\n" }, prepare: (project) => {
    git(far, "init", "--bare", "-b", "main");
    git(project, "init", "-b", "main");
    // The app commits here itself, also on a machine whose Git knows no name.
    git(project, "config", "user.name", "T");
    git(project, "config", "user.email", "t@example.org");
    git(project, "add", "-A");
    git(project, "commit", "-m", "one");
    git(project, "remote", "add", "origin", far);
    git(project, "push", "origin", "main");
  } });
  await one.give([{ title: "Pushed", task: "slow" }, { title: "Committed", task: "slow" }]);
  await until(() => one.named("Pushed")?.twin && one.named("Committed")?.twin);
  const [pushed, only] = ["Pushed", "Committed"].map((title) => one.named(title).twin.folder);
  fs.writeFileSync(path.join(pushed, "a.txt"), lines({ 2: "pushed" }));
  git(pushed, "commit", "-am", "two");
  git(pushed, "push", "origin", "HEAD:main");
  fs.writeFileSync(path.join(pushed, "left.txt"), "left\n");
  fs.writeFileSync(path.join(only, "b.txt"), "committed\n");
  git(only, "commit", "-am", "two");
  await one.quiet();
  assert.deepEqual([one.read("a.txt"), one.read("left.txt"), one.read("b.txt")], [lines(), null, "b\n"]);
  const { state, files, commits, open, branch } = one.named("Pushed").brought;
  assert.deepEqual([state, files, commits, open, branch], ["branch", 0, 0, 1, "consens/pushed"]);
  assert.match(Coordination.placeTold(one.named("Committed")), /on the branch consens\/committed \(1 commit\) and not in the project folder/);
  const { id } = one.named("Committed");
  const get = async () => {
    const { json, status } = await one.server.ask("GET", `/agent/chats/${id}/changes?preview=1`);
    assert.equal(status, 200);
    return json;
  };
  // Slow comparisons can show names first. A preview must not authorize
  // a merge or provide an approval for a particular file.
  const projects = one.app.runs.projects, changes = projects.changes.bind(projects);
  const gate = Promise.withResolvers();
  const hold = t.mock.method(projects, "changes", async (...args) => {
    await gate.promise;
    return changes(...args);
  });
  const preview = await get();
  assert.equal(preview.checking, true);
  assert.equal(preview.tree, undefined);
  assert.deepEqual(preview.files, []);
  assert.ok(preview.previewFiles.every(file => !file.seen));
  hold.mock.restore();
  gate.resolve();
  const look = () => until(async () => {
    const listed = await get();
    return !listed.checking && listed;
  });
  const { files: shown, tree: { seen, ...tree } } = await look();
  assert.match(seen, /^[0-9a-f]{64}$/);
  assert.deepEqual([shown.map((file) => file.path), tree], [["b.txt"], { branch: "consens/committed", commit: git(only, "rev-parse", "HEAD"), commits: 1, open: 0, into: "main", to: "main", head: git(one.project, "rev-parse", "HEAD"), remote: true }]);
  const post = (path, body) => one.browser.send(one.server, `POST /agent/chats/${id}/copy/${path}`, body);
  assert.equal((await post("take", {})).json.code, "use_git");
  // A yes covers what was shown, and nothing that came after it.
  fs.writeFileSync(path.join(only, "b.txt"), "and more\n");
  assert.deepEqual([(await post("merge", { shown: { ...tree, seen } })).json.code, one.read("b.txt")], ["merge_moved", "b\n"]);
  assert.equal((await post("merge", { shown: { ...tree, seen, commit: "x" } })).status, 422);
  assert.equal((await post("merge", { shown: tree })).status, 422);
  // Another change in as many files is another one.
  const { tree: before } = await look();
  fs.writeFileSync(path.join(only, "b.txt"), "and other\n");
  assert.deepEqual([(await post("merge", { shown: before })).json.code, one.read("b.txt")], ["merge_moved", "b\n"]);
  fs.writeFileSync(path.join(only, "b.txt"), "and more\n");
  const { status, json } = await post("merge", { shown: (await look()).tree });
  assert.deepEqual([status, json.branch, json.into, json.files, one.read("b.txt")], [200, "consens/committed", "main", 1, checkoutText(one.project, "and more\n")]);
  const after = await look();
  assert.deepEqual([after.files, after.tree.commits, after.tree.open, one.named("Committed").brought.state], [[], 0, 0, "merged"]);
  assert.equal(git(only, "log", "-1", "--format=%s"), "Committed");
  git(one.project, "pull", "-q", "--no-rebase", "--no-edit", "origin", "main");
  assert.equal(one.read("a.txt"), checkoutText(one.project, lines({ 2: "pushed" })));
});

test("a file Git never knew does not count as pushed when it is gone from the copy, and a name counts however the disk writes it", async (t) => {
  const far = tempDir(), umlaut = "a\u0308.txt";
  const one = await setup(t, { files: { [umlaut]: "1\n", ".gitignore": "*.log\n" }, copied: true, prepare: (project) => {
    git(far, "init", "--bare", "-b", "main");
    git(project, "init", "-b", "main");
    git(project, "add", "-A");
    git(project, "commit", "-m", "one");
    git(project, "remote", "add", "origin", far);
    git(project, "push", "origin", "main");
    fs.writeFileSync(path.join(project, "own.log"), "mine\n");
  } });
  await one.give([{ title: "Task", task: "slow" }]);
  await until(() => one.named("Task")?.twin);
  const { folder } = one.named("Task").twin;
  fs.writeFileSync(path.join(folder, umlaut), "2\n");
  fs.rmSync(path.join(folder, "a.txt"));
  fs.rmSync(path.join(folder, "own.log"));
  git(folder, "commit", "-am", "two");
  git(folder, "push", "origin", "main");
  await one.quiet();
  const { brought: { turn: _turn, ...brought }, id } = one.named("Task");
  assert.deepEqual(brought, { state: "done", files: 0, asks: ["own.log"], pushed: 2, branch: "main" });
  assert.deepEqual([one.read(umlaut), one.read("a.txt"), one.read("own.log")], ["1\n", lines(), "mine\n"]);
  assert.equal((await one.server.ask("GET", `/agent/chats/${id}/changes`)).json.published, undefined);
});

test("work of the person that no Git has does not go because the copy was cleaned up, and what the task made or renamed itself does", async (t) => {
  const one = await setup(t, { files: { "notes.txt": "mine\n", "plan.txt": "a plan\n" }, copied: true, prepare: (project) => {
    git(project, "init", "-b", "main");
    git(project, "add", "a.txt");
    git(project, "commit", "-m", "one");
    fs.writeFileSync(path.join(project, "a.txt"), lines({ 3: "not committed" }));
  } });
  await one.give([{ title: "Task", task: "slow" }]);
  await until(() => one.named("Task")?.twin);
  const { id, twin: { folder } } = one.named("Task");
  assert.equal(one.read("notes.txt", folder), "mine\n");
  // As `git stash -u` does it, which an agent takes for a clean start.
  git(folder, "stash", "-u");
  fs.writeFileSync(path.join(folder, "made.txt"), "1\n");
  fs.writeFileSync(path.join(folder, "renamed.txt"), "a plan\n");
  await one.quiet();
  const all = () => ["a.txt", "notes.txt", "plan.txt", "renamed.txt", "made.txt"].map((name) => one.read(name));
  assert.deepEqual(all(), [lines({ 3: "not committed" }), "mine\n", null, "a plan\n", "1\n"]);
  assert.deepEqual(one.named("Task").brought.asks, ["a.txt", "notes.txt"]);
  await one.use([["message_chat", { kind: "request", chat_id: id, message: "slow" }]]);
  await until(() => one.app.runs.running.get(id)?.begun);
  fs.rmSync(path.join(folder, "made.txt"));
  fs.writeFileSync(path.join(folder, "a.txt"), lines({ 3: "not committed", 9: "nine" }));
  await one.quiet();
  assert.deepEqual(all(), [lines({ 3: "not committed", 9: "nine" }), "mine\n", null, "a plan\n", null]);
});

test("an old copy the project has all of makes room for the next one, and without room the task waits", async (t) => {
  const one = await setup(t);
  await one.give([{ title: "Old", task: save({ "b.txt": "b\n" }) }]);
  await one.quiet();
  const { id, twin } = one.named("Old");
  const fill = async (count) => { for (let i = 0; i < count; i += 1) one.app.store.save({ ...one.app.store.get(one.main), coordinates: undefined, orders: undefined, spree: undefined, id: i.toString(16).padStart(32, "f"), twin: { id: "0".repeat(16), folder: "/none", at: "" } }); };
  await fill(MOST_TWINS - 1);
  await one.give([{ title: "New", task: "work" }]);
  await one.quiet();
  assert.deepEqual([one.app.store.get(id).twin, fs.existsSync(twin.folder), Boolean(one.named("New").twin)], [undefined, false, true]);
  assert.equal((await one.say(id, "and now?")).status, 409);
  one.app.store.delete("0".padStart(32, "f"));
  assert.equal((await one.say(id, "and now?")).status, 200);
  assert.ok(one.app.store.get(id).twin);
  assert.match(one.drivers.claude.log.at(-1).text, /copy of the project was cleared away/);
  await fill(MOST_TWINS);
  const said = await one.give([{ title: "Third", task: "work" }]);
  assert.match(said.frames.at(-1).data.response, /no room for another copy/);
  await one.quiet();
  assert.equal(one.named("Third"), undefined);
});

test("room below the threshold is recovered even after several simultaneous admissions", async t => {
  const { app, main } = await setup(t);
  const projects = app.runs.projects;
  const ids = Array.from({ length: MOST_TWINS + 2 }, (_, n) => n.toString(16).padStart(32, "f"));
  for (const id of ids) app.store.save({ ...app.store.get(main), id, coordinates: undefined, apart: "automatic", twin: { id: id.slice(-16), folder: "/none" } });
  t.mock.method(projects, "rejoin", async (id, consent) => {
    const chat = app.store.get(id);
    if (!consent?.copy) return { copy: chat.twin.id, seen: "seen", files: 0, git: false };
    app.store.save({ ...chat, twin: undefined, apart: undefined });
    return null;
  });
  assert.equal(await app.coordination.room(), true);
  assert.equal(ids.filter(id => app.store.get(id).twin).length, MOST_TWINS - 1);
});

test("a task posts updates with pictures, and only a task can", async (t) => {
  const one = await setup(t);
  fs.writeFileSync(path.join(one.project, "cart.png"), png(400, 300));
  await one.give([{ title: "Task", task: `use ${JSON.stringify([["post_update", { text: "The cart stands.", pictures: ["cart.png", "none.png"] }], ["post_update", { text: "" }]])}` }]);
  await one.quiet();
  const row = (await one.server.ask("GET", "/bookmarks")).json.bookmarks.find(({ title }) => title === "Task").task;
  assert.deepEqual(row.updates.map(({ text, pictures }) => [text, pictures]), [["The cart stands.", [row.pictures[0].id]]]);
  assert.ok(Date.parse(row.updates[0].at));
  const { json: { turns } } = await one.server.ask("GET", `/bookmarks/${one.named("Task").id}/conversation`);
  assert.match(turns[0].assistant_response, /Posted\. Not shown: none\.png: There is no such file/);
  assert.match(turns[0].assistant_response, /Nothing was posted/);
  const said = await one.use([["post_update", { text: "Me too." }]]);
  assert.match(said.frames.at(-1).data.response, /REFUSED|no such tool|Unknown tool/i);
});

test("a reviewer reads what came of the tasks, not that they are at work", async (t) => {
  const one = await setup(t);
  const check = { source: "other", model_id: "plan:chatgpt:gpt-test", reasoning_effort: "default" };
  await one.give([{ title: "Task", task: "slow" }], { check });
  await one.quiet();
  const { json: { turns } } = await one.server.ask("GET", `/bookmarks/${one.main}/conversation`);
  assert.deepEqual([turns[1].interim, turns[1].agent_review], [true, undefined]);
  assert.equal(turns.at(-1).agent_settings.from_chats[0].title, "Task");
  assert.deepEqual([turns.at(-1).interim, turns.at(-1).agent_review?.source], [undefined, "plan"]);
});

/** One chat is using the project, another finishes in a copy. The comparison
 * can be made now even though the actual transfer has to wait for the first. */
async function simultaneous(t, decide, { base = {}, copy = {}, other = {} } = {}) {
  const one = await setup(t, { files: { "a.txt": "red blue green\n", ...base } });
  const { app, server, say, project, drivers } = one;
  const writer = await newChat(server), chat = await newChat(server);
  const writing = say(writer, "steps hush");
  await until(() => app.runs.running.get(writer)?.begun);
  const requests = [];
  app.checks.room = async () => true;
  drivers.claude.titles = text => {
    requests.push(JSON.parse(text));
    return decide(one, chat);
  };
  const working = say(chat, work(50, { "a.txt": "black blue green\n", ...copy }), { auto_workspace: true });
  await until(() => app.store.get(chat)?.twin);
  for (const [file, text] of Object.entries({ "a.txt": "red blue white\n", ...other })) fs.writeFileSync(path.join(project, file), text);
  const finish = async () => {
    app.runs.stop(writer, app.runs.running.get(writer).request);
    await writing;
    await one.quiet();
  };
  return { ...one, chat, working, finish, requests };
}

test("the answering model can accept independent edits on one line before the turn ends, with no tools or extra turn", async (t) => {
  const side = await simultaneous(t, (one, id) => {
    assert.ok(one.app.runs.running.get(id));
    return "[0]";
  });
  const { chat, working, finish, requests, drivers, app, read, browser, server, folder } = side;
  await working;
  await until(() => app.store.get(chat).brought?.state === "waits");
  assert.deepEqual(requests.map(batch => batch.map(file => file.name)), [["a.txt"]]);
  assert.match(JSON.stringify(requests), /black blue white/);
  const [check] = drivers.claude.named;
  assert.equal(check.commands, false);
  assert.equal(check.review, true);
  assert.equal(check.search, false);
  assert.equal(check.model, drivers.claude.log.at(-1).model);
  assert.equal(app.store.get(chat).turn_count, 1);
  assert.equal(read("a.txt"), "red blue white\n");
  await finish();
  assert.equal(read("a.txt"), "black blue white\n");
  const { json } = await server.ask("GET", `/agent/chats/${chat}/changes`);
  assert.deepEqual(json.files, []);
  assert.ok(json.taken.id);
  await browser.at(server, { access: "all", id: folder }).ask("POST", `/agent/chats/${chat}/copy/back`, { take: json.taken.id });
  assert.equal(read("a.txt"), "red blue white\n");
});

test("a later edit invalidates approval, and protected files never reach the question", async (t) => {
  const side = await simultaneous(t, () => "[0]", {
    base: { "AGENTS.md": "red blue green\n" }, copy: { "AGENTS.md": "black blue green\n" }, other: { "AGENTS.md": "red blue white\n" },
  });
  await side.working;
  assert.deepEqual(side.requests.map(batch => batch.map(file => file.name)), [["a.txt"]]);
  fs.writeFileSync(path.join(side.project, "a.txt"), "red blue NEW\n");
  await side.finish();
  assert.equal(side.read("a.txt"), "red blue NEW\n");
  assert.equal(side.read("AGENTS.md"), "red blue white\n");
  const { json } = await side.server.ask("GET", `/agent/chats/${side.chat}/changes`);
  assert.deepEqual(json.files.map(f => f.open).sort(), ["clash", "guarded"]);
});

test("an invalid reply supplies no code, approves nothing and leaves the decision in the list", async (t) => {
  const side = await simultaneous(t, () => '[0,"untrusted text"]');
  await side.working;
  await side.finish();
  assert.equal(side.requests.length, 1);
  assert.equal(side.read("a.txt"), "red blue white\n");
  assert.deepEqual(side.app.store.get(side.chat).brought.clash, ["a.txt"]);
});

test("stop during comparison keeps the work in its copy and never delivers it", async (t) => {
  let reply;
  const side = await simultaneous(t, () => new Promise(resolve => { reply = resolve; }));
  await until(() => reply);
  const { app, chat } = side;
  app.runs.stop(chat, app.runs.running.get(chat).request);
  reply("[0]");
  await side.working;
  await side.finish();
  assert.equal(side.read("a.txt"), "red blue white\n");
  assert.equal(side.read("a.txt", app.store.get(chat).twin.folder), "black blue green\n");
  assert.equal(app.store.get(chat).combined, undefined);
  const { json } = await side.server.ask("GET", `/agent/chats/${chat}/changes`);
  assert.equal(json.files[0].open, "clash");
});

test("in a project with Git nothing is written by itself, not even where it can have no worktree, and no task moves into its folder unasked", async (t) => {
  const one = await setup(t, { prepare: inGit });
  one.app.runs.projects.copies.worktrees = false;
  await one.give([{ title: "Copied", task: save({ "new.txt": "ok" }) }]);
  await one.quiet();
  assert.deepEqual([one.read("new.txt"), one.read("new.txt", one.named("Copied").twin.folder)], [null, "ok"]);
  assert.match(one.reports().at(-1), /not in the project until the person takes it over/);
  one.app.runs.projects.copies.worktrees = true;
  for (let i = 0; i < MOST_TWINS; i += 1) one.app.store.save({ ...one.app.store.get(one.main), coordinates: undefined, orders: undefined, spree: undefined, id: i.toString(16).padStart(32, "f"), twin: { id: "0".repeat(16), folder: "/none" } });
  const said = await one.give([{ title: "Crowded", task: save({ "other.txt": "x" }) }]);
  await one.quiet();
  assert.match(JSON.stringify(said.frames), /no room for another copy/);
  assert.deepEqual([one.named("Crowded"), one.read("other.txt")], [undefined, null]);
  // Git's own folder lies elsewhere, which this program does not follow.
  const far = `${one.project}-git`;
  fs.renameSync(path.join(one.project, ".git"), far);
  fs.writeFileSync(path.join(one.project, ".git"), `gitdir: ${far}\n`);
  assert.equal(one.app.runs.projects.gitted(one.project), true);
  assert.equal(one.app.runs.projects.gitted(path.join(one.project, "deeper")), true);
});

test("that a task was merged says nothing of an answer that broke off since, and a task at set times keeps its worktree", async (t) => {
  const twin = { id: "a", folder: "/x", tree: true }, brought = { turn: "one", state: "merged", into: "main" };
  assert.match(Coordination.placeTold({ twin, brought, turns: ["one"] }), /merged into main/);
  assert.match(Coordination.placeTold({ twin, brought, turns: ["one", "two"] }), /since its last merge is not in the project/);
  const { app, chat, twin: there } = await rested(t, { prepare: inGit });
  assert.ok(there());
  assert.equal(app.runs.projects.may(app.store.get(chat), () => true), true);
  app.planned.tasks.set("x", { chat, enabled: true });
  assert.equal(app.runs.projects.may(app.store.get(chat), () => true), false);
  app.planned.tasks.delete("x");
});
