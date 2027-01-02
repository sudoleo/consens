/** A chat in a copy of the project of its own: what it changes stays there until the person takes it over, and that can be taken back as well. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { besides } from "../../connect/exchange.mjs";
import { MOST_TWINS } from "../../connect/projects.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { backup, backups } from "./backups.mjs";
import { computer, fullDisk, granted, held, newChat, question, until } from "./helpers.mjs";
import { editor } from "./open_editor.mjs";
import { Browser } from "./browser.mjs";
import { Storm } from "./storm.mjs";

const posix = { skip: process.platform === "win32" };
const lines = (changed = {}) => Array.from({ length: 20 }, (_, i) => `${changed[i + 1] || `line ${i + 1}`}\n`).join("");
const save = (files, how = "save") => `${how} ${JSON.stringify(files)}`;
const how = (files) => Object.fromEntries(files.map(({ path: name, done, back, why }) => [name, why || (done || back === false ? "there" : "back")]));
const git = (folder, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args], { cwd: folder, stdio: "pipe" }).toString();

/** A chat that asked for its copy with its first question, `first`. */
async function twin(t, files = {}, first = "hello", { prepare = () => {}, copied = false, ...options } = {}) {
  const setup = await granted(t, options);
  const { app, project, browser, folder, drivers } = setup;
  // Copies from before there were worktrees go on as they are, and some projects with Git still get one.
  if (copied) app.runs.projects.copies.worktrees = false;
  const at = (name) => path.join(project, name);
  const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  const read = (name, root = project) => { try { return fs.readFileSync(path.join(root, name), "utf8"); } catch { return null; } };
  for (const [name, text] of Object.entries({ "a.txt": lines(), ".gitignore": "dist/\n", ...files })) put(project, name, text);
  prepare(at);
  const server = browser.at(setup.server, { access: "folder", id: folder });
  const chat = await newChat(setup.server);
  const ask = async (words, more = {}, id = chat) => (await server.ask("POST", "/agent", question(id, words, more))).frames.at(-1).data.turn;
  const turn = first && await ask(first, { own_copy: true });
  const post = (what, body, id = chat) => server.ask("POST", `/agent/chats/${id}/copy/${what}`, body);
  const copies = () => (fs.existsSync(setup.paths.files) ? fs.readdirSync(setup.paths.files) : []);
  return {
    ...setup, server, plain: setup.server, at, read, ask, post, chat, turn, copies,
    write: (name, text) => put(project, name, text),
    copy: () => app.store.get(chat).twin.folder,
    mine: (name) => read(name, app.store.get(chat).twin.folder),
    all: () => fs.readdirSync(project, { recursive: true }).sort(),
    changes: async (id = chat) => (await setup.server.ask("GET", `/agent/chats/${id}/changes`)).json,
    take: async (paths, id = chat) => (await post("take", paths ? { paths } : {}, id)).json.files,
    back: async (take, id = chat) => (await post("back", { take }, id)).json,
    last: () => drivers.claude.log.at(-1),
  };
}
const names = ({ files }) => files.map(({ path: name }) => name);

const consent = ({ copy, seen }) => ({ sure: true, copy, seen });
async function warning(post, body = {}) {
  const { status, json } = await post("drop", body);
  assert.deepEqual([status, json.code], [409, "copy_unsaved"]);
  assert.match(json.copy, /^[0-9a-f]{16}$/);
  assert.match(json.seen, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(json).sort(), ["code", "copy", "error", "files", "git", "savesFiles", "seen"]);
  return json;
}
function archived(app) {
  return backup(app.runs.projects.copies.recovery(), "copy").files;
}
async function discard(post) {
  const shown = await warning(post);
  assert.equal((await post("drop", consent(shown))).status, 200);
}

test("a chat works in its copy, says so, and one click brings everything over and another takes it back", async (t) => {
  const { app, server, chat, turn, project, read, copy, changes, take, back, all, last, plain, folder } = await twin(t, { "old/x.txt": "x\n", "run.sh": "x\n", "same.txt": "same" },
    save({ "a.txt": lines({ 2: "two" }), "new/deep/n.txt": "n\n", "old/x.txt": null, "run.sh": "y\n" }), { prepare: (at) => fs.chmodSync(at("run.sh"), 0o755) });
  assert.equal(server.hellos.at(-1).copies, 4);
  assert.deepEqual([last().workspace, last().reads], [copy(), []]);
  assert.match(last().instructions, /a copy of the person's project that belongs to this chat/);
  assert.notEqual(copy(), project);
  assert.deepEqual([read("a.txt"), read("new/deep/n.txt"), read("old/x.txt")], [lines(), null, "x\n"]);
  assert.deepEqual(turn.agent_settings.project, { id: folder, name: "shop", access: "folder", keyed: true, copy: true });
  assert.deepEqual((await plain.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns[0].agent_settings.project.copy, true);
  const lacks = await changes();
  assert.deepEqual([names(lacks), lacks.own, lacks.commits, lacks.taken], [["a.txt", "new/deep/n.txt", "old/x.txt", "run.sh"], true, 0, undefined]);
  const before = all();
  assert.deepEqual(how(await take()), { "a.txt": "there", "new/deep/n.txt": "there", "old/x.txt": "there", "run.sh": "there" });
  assert.deepEqual([read("a.txt"), read("new/deep/n.txt"), read("run.sh")], [lines({ 2: "two" }), "n\n", "y\n"]);
  assert.ok(all().includes("old") && !all().includes("old/x.txt"), "an empty folder stays, as it does in the copy");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(project, "run.sh")).mode & 0o777, 0o755);
  const taken = await changes();
  assert.deepEqual([names(taken), taken.taken.files.length], [[], 4]);
  assert.deepEqual(await take(), [], "a second click finds nothing");
  const undone = await back(taken.taken.id);
  assert.deepEqual(how(undone.files), { "a.txt": "back", "new/deep/n.txt": "back", "old/x.txt": "back", "run.sh": "back" });
  assert.deepEqual([all(), read("a.txt")], [before, lines()]);
  assert.equal((await back(taken.taken.id)).code, "undo_gone");
  assert.deepEqual([names(await changes()), (await changes()).taken], [names(lacks), undefined]);
  assert.deepEqual(how(await take(["a.txt"])), { "a.txt": "there" });
  assert.deepEqual(names(await changes()), ["new/deep/n.txt", "old/x.txt", "run.sh"]);
  assert.equal(app.store.get(chat).taking, undefined);
});

test("the copy goes on after a take: only what is new since is missing, and what the project got meanwhile stays", async (t) => {
  const { ask, take, back, changes, read, write, mine } = await twin(t, { "b.txt": "1\n" }, save({ "a.txt": lines({ 2: "two" }) }));
  await take();
  write("a.txt", lines({ 2: "two", 10: "the person" }));
  await ask(save({ "a.txt": lines({ 2: "two", 18: "again" }), "b.txt": "2\n" }));
  assert.deepEqual(names(await changes()), ["a.txt", "b.txt"]);
  assert.deepEqual(how(await take()), { "a.txt": "there", "b.txt": "there" });
  assert.equal(read("a.txt"), lines({ 2: "two", 10: "the person", 18: "again" }), "both changes in one file");
  assert.equal(mine("a.txt"), lines({ 2: "two", 18: "again" }));
  assert.deepEqual(names(await changes()), []);
  // Back again one after the other, the newest first.
  await back((await changes()).taken.id);
  assert.deepEqual([read("a.txt"), read("b.txt")], [lines({ 2: "two", 10: "the person" }), "1\n"]);
  assert.deepEqual(names(await changes()), ["a.txt", "b.txt"]);
  await back((await changes()).taken.id);
  assert.equal(read("a.txt"), lines({ 10: "the person" }));
  assert.deepEqual([names(await changes()), (await changes()).taken], [["a.txt", "b.txt"], undefined]);
  assert.deepEqual(how(await take()), { "a.txt": "there", "b.txt": "there" });
  assert.equal(read("a.txt"), lines({ 2: "two", 10: "the person", 18: "again" }));
});

test("what only the person or the AI can decide does not go by itself", posix, async (t) => {
  const { changes, take, read, write, at, copy } = await twin(t, { "clash.txt": "1\n", "CLAUDE.md": "rules\n", "link.txt": "1", "open.txt": "1\n" },
    save({ "clash.txt": "mine\n", "CLAUDE.md": "new rules\n", "a.txt": lines({ 3: "x" }), "link.txt": "2", ".git/hooks/pre-commit": "x" }));
  write("clash.txt", "theirs\n");
  fs.rmSync(at("link.txt"));
  fs.symlinkSync("/etc/hosts", at("link.txt"));
  fs.writeFileSync(path.join(copy(), "large.bin"), Buffer.alloc(11 * 1024 * 1024));
  const said = Object.fromEntries((await changes()).files.map(({ path: name, open = "" }) => [name, open]));
  assert.deepEqual([said["clash.txt"], said["CLAUDE.md"], said["a.txt"]], ["clash", "guarded", ""]);
  const done = how(await take());
  assert.deepEqual([done["clash.txt"], done["CLAUDE.md"], done["a.txt"], done["large.bin"]], ["clash", "guarded", "there", "large"]);
  assert.notEqual(done["link.txt"], "there");
  assert.deepEqual([read("clash.txt"), read("CLAUDE.md"), fs.existsSync(at(".git"))], ["theirs\n", "rules\n", false]);
  assert.ok(fs.lstatSync(at("link.txt")).isSymbolicLink());
  assert.deepEqual(how(await take(["CLAUDE.md"])), { "CLAUDE.md": "guarded" }, "also when it is asked for by name");
});

test("a clash is put together by the chat's own model in the copy, and then goes over like anything else", async (t) => {
  const { ask, take, back, changes, read, write, last, project } = await twin(t, { "c.txt": "1\n" }, save({ "c.txt": "mine\n" }));
  write("c.txt", "theirs\n");
  assert.deepEqual(how(await take()), { "c.txt": "clash" });
  await ask("what now?");
  assert.deepEqual(last().reads, [project]);
  assert.match(last().text, /also_changed_in_the_project.*not write in it: .*\n.*\n- c\.txt\n/s);
  assert.deepEqual(how(await take()), { "c.txt": "clash" }, "an answer that did nothing about it changes nothing");
  await ask(save({ "c.txt": "mine\ntheirs\n" }, "write"));
  assert.deepEqual((await changes()).files.map(({ path: name, open, replaces }) => [name, open, replaces]), [["c.txt", undefined, undefined]]);
  assert.deepEqual(how(await take()), { "c.txt": "there" });
  assert.equal(read("c.txt"), "mine\ntheirs\n");
  await back((await changes()).taken.id);
  assert.equal(read("c.txt"), "theirs\n");
  await ask("thanks");
  assert.deepEqual(last().reads, []);
  // Whoever leaves out what the project has is said to.
  write("c.txt", "somebody\n");
  await ask("look");
  await ask(save({ "c.txt": "only mine\n" }, "write"));
  assert.deepEqual((await changes()).files.map(({ path: name, open, replaces }) => [name, open, replaces]), [["c.txt", undefined, true]]);
  write("c.txt", "and again\n");
  assert.deepEqual(how(await take()), { "c.txt": "clash" }, "what came after that is no longer the version it was put together with");
  assert.equal(read("c.txt"), "and again\n");
});

test("a helper puts a clash together, also one that is told something afterwards", async (t) => {
  const { write, ask, take, read } = await twin(t, { "c.txt": "1\n" }, save({ "c.txt": "mine\n" }));
  write("c.txt", "theirs\n");
  const task = `write ${JSON.stringify({ "c.txt": "mine\ntheirs\n" })}`;
  await ask(`use ${JSON.stringify([["delegate", { tasks: [{ title: "Part", task }] }], ["message_helper", { helper: 1, message: "thanks" }], ["wait_for_helpers", {}]])}`);
  assert.deepEqual([how(await take()), read("c.txt")], [{ "c.txt": "there" }, "mine\ntheirs\n"]);
});

test("a chat in a worktree may read the project's repository and not write in it, and hears where its commits are when it is given up", async (t) => {
  const { app, chat, post, copy, copies, project, ask, last, plain: setup_ } = await twin(t, {}, "hello", { prepare: (at) => committed(at(".")) });
  const common = path.join(project, ".git");
  assert.ok([common, project].every((dir) => last().reads.includes(dir)));
  assert.doesNotMatch(last().instructions || "", /for reading only: [^.]*shop/);
  await ask("once more");
  assert.equal(app.runs.projects.besides(chat).length, 2);
  fs.writeFileSync(path.join(copy(), "a.txt"), "two\n");
  git(copy(), "commit", "-qam", "two");
  fs.writeFileSync(path.join(copy(), "b.txt"), "b");
  const shown = await warning(post);
  assert.deepEqual([shown.files, shown.git], [1, false], "only what no commit has is lost");
  assert.equal((await post("drop", consent(shown))).status, 200);
  assert.deepEqual([app.store.get(chat).twin, app.store.get(chat).resume, git(project, "show", "consens/hello:a.txt")], [undefined, undefined, "two\n"]);
  await ask("and now?");
  assert.equal(last().workspace, project);
  assert.match(last().text, /committed there is on the branch `?consens\/hello`? of the project's own repository/);
  assert.ok(!last().reads.includes(common));
  assert.equal((await setup_.ask("GET", `/agent/chats/${chat}/folder`)).json.stands, "consens/hello");
  assert.ok(copies().every((name) => name !== "worktrees" || !fs.readdirSync(path.join(app.runs.files, name)).length));
});

test("a commit stays in the copy and is counted, and giving the copy up asks first", async (t) => {
  const { app, chat, post, changes, take, read, copy, copies, project, ask, last } = await twin(t, {}, save({ "a.txt": lines({ 2: "two" }) }), {
    copied: true, prepare: (at) => { git(at("."), "init", "-q"); git(at("."), "add", "."); git(at("."), "commit", "-qm", "one"); },
  });
  const was = git(project, "rev-parse", "HEAD");
  git(copy(), "commit", "-qam", "two");
  assert.equal((await changes()).commits, 1);
  assert.equal(git(project, "rev-parse", "HEAD"), was);
  assert.deepEqual(how(await take()), { "a.txt": "there" });
  assert.equal(git(project, "rev-parse", "HEAD"), was);
  assert.equal(git(project, "status", "--short"), " M a.txt\n");
  let refused = await post("drop", {});
  assert.deepEqual([refused.status, refused.json.code, refused.json.files, refused.json.git], [409, "copy_unsaved", 0, true]);
  await ask(save({ "b.txt": "b" }));
  refused = await post("drop", {});
  assert.deepEqual([refused.json.files, refused.json.git, copies().length], [1, true, 1]);
  const { status, json } = await post("drop", consent(refused.json));
  assert.equal(status, 200, json.code);
  assert.equal(app.store.get(chat).twin, undefined);
  assert.equal(read("a.txt"), lines({ 2: "two" }), "what was taken over stays");
  assert.equal(git(archived(app), "show", "HEAD:a.txt"), lines({ 2: "two" }));
  assert.equal(read("b.txt", archived(app)), "b");
});

test("the warning discounts work pushed from the copy but counts what Git leaves out", async (t) => {
  const far = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "far-")), "far.git");
  t.after(() => fs.rmSync(path.dirname(far), { recursive: true, force: true }));
  const { post, copy, copies, ask, last, project } = await twin(t, {}, save({ "a.txt": lines({ 2: "two" }), "dist/out.js": "built\n" }), {
    copied: true, prepare: (at) => { git(at("."), "init", "-q", "-b", "main"); git(at("."), "add", "."); git(at("."), "commit", "-qm", "one"); git(at("."), "commit", "-q", "--allow-empty", "-m", "never pushed, but still in the project"); git(path.dirname(far), "init", "-q", "--bare", far); git(at("."), "remote", "add", "origin", far); },
  });
  git(copy(), "switch", "-qc", "feat/two");
  git(copy(), "commit", "-qam", "two");
  const asked = async () => { const { status, json } = await post("drop", {}); return [status, json.files, json.git]; };
  assert.deepEqual(await asked(), [409, 2, true], "nobody else has it");
  git(copy(), "push", "-q", "-u", "origin", "HEAD");
  assert.deepEqual(await asked(), [409, 1, false], "only what was built, which Git leaves out");
  fs.rmSync(path.join(copy(), "dist"), { recursive: true });
  fs.writeFileSync(path.join(copy(), "b.txt"), "b");
  assert.deepEqual(await asked(), [409, 2, true]);
  git(copy(), "stash", "push", "-q", "-u");
  assert.deepEqual(await asked(), [409, 1, true], "put aside is not pushed either");
  git(copy(), "stash", "drop", "-q");
  assert.deepEqual(await asked(), [409, 0, false]);
  await discard(post);
  assert.deepEqual([copies(), git(project, "status", "--short")], [[], ""]);
  await ask("and now?");
  assert.match(last().text, /copy_discarded_.*\n.*\nWhat was committed in the copy was pushed; its branch was feat\/two\. .*\n<\//);
});

/** A repository in `root` whose own settings name a filter that would leave `mark` behind. */
function filtered(root, mark) {
  const program = path.join(path.dirname(mark), "filter.sh");
  fs.writeFileSync(program, `#!/bin/sh\ntouch "${mark}"\ncat\n`, { mode: 0o755 });
  fs.mkdirSync(root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(root, "part.txt"), "part\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "part");
  fs.writeFileSync(path.join(root, ".git", "info", "attributes"), "* filter=own\n");
  git(root, "config", "filter.own.clean", program);
}
const committed = (root) => { git(root, "init", "-q", "-b", "main"); git(root, "add", "."); git(root, "commit", "-qm", "one"); };
const marker = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mark-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "ran");
};

test("two restarts without the project keep the copy attached and only the original can receive it", async (t) => {
  const { app, project, plain, user, home, post, chat, copy, mine, take, read } = await twin(t, {}, save({ "a.txt": "only here\n" }));
  const folder = copy();
  await app.stop();
  fs.renameSync(project, project + "-away");
  for (const replacement of [false, false, true]) {
    if (replacement) fs.mkdirSync(project);
    const next = await computer(t, { server: plain, home, userHome: user });
    assert.equal(next.app.store.get(chat).twin.folder, folder);
    assert.equal((await post("take", {})).status, 409);
    for (const sure of [false, true]) {
      const { status, json } = await post("drop", { sure });
      assert.deepEqual([status, json.code], [409, "folder_gone"]);
    }
    assert.equal(mine("a.txt"), "only here\n");
    assert.equal(read("a.txt"), null);
    if (!replacement) await next.app.stop();
  }
  fs.rmdirSync(project);
  fs.renameSync(project + "-away", project);
  assert.deepEqual(how(await take()), { "a.txt": "there" });
  assert.equal(read("a.txt"), "only here\n");
  await discard(post);
});

test("even with zero changed files a disappearing project stops discard and chat deletion keeps the folder", async (t) => {
  const { app, server, chat, project, copy, post } = await twin(t);
  const folder = copy();
  const { projects } = app.runs;
  const lost = projects.lost.bind(projects);
  projects.lost = async (id) => {
    const result = await lost(id);
    fs.renameSync(project, project + "-away");
    return result;
  };
  assert.equal((await post("drop", {})).json.code, "folder_gone");
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.folder_kept, true);
  assert.ok(fs.existsSync(folder));
});

test("a conflicted cherry-pick restored to exactly HEAD is still open when discarding or deleting", async (t) => {
  // Git restore must reproduce the original bytes even with core.autocrlf enabled.
  const { server, chat, copy, post, changes, read, mine } = await twin(t, { ".gitattributes": "a.txt text eol=lf\n" }, "hello", { copied: true, prepare(at) {
    const root = at(".");
    committed(root);
    git(root, "switch", "-qc", "feature");
    fs.writeFileSync(at("a.txt"), "feature\n");
    git(root, "commit", "-qam", "feature");
    git(root, "switch", "-q", "main");
    fs.writeFileSync(at("a.txt"), "main\n");
    git(root, "commit", "-qam", "main");
  } });
  const folder = copy();
  assert.throws(() => git(folder, "cherry-pick", "feature"));
  git(folder, "restore", "--source=HEAD", "--staged", "--worktree", "a.txt");
  assert.equal(mine("a.txt"), read("a.txt"));
  const marker = path.join(folder, ".git", "CHERRY_PICK_HEAD");
  assert.deepEqual([git(folder, "status", "--porcelain"), (await changes()).files, fs.existsSync(marker)], ["", [], true]);
  const { status, json } = await post("drop", {});
  assert.deepEqual([status, json.code, json.files, json.git], [409, "copy_unsaved", 0, true]);
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.folder_kept, true);
  assert.equal(fs.readFileSync(marker, "utf8"), git(folder, "rev-parse", "feature"));
});

test("a gitlink alone protects files in an uninitialized submodule, even outside the file comparison", async (t) => {
  const { server, chat, copy, post, changes } = await twin(t, {}, "hello", { prepare(at) {
    const root = at(".");
    committed(root);
    git(root, "update-index", "--add", "--cacheinfo", "160000", git(root, "rev-parse", "HEAD").trim(), "vendor");
    fs.writeFileSync(at(".gitmodules"), '[submodule "vendor"]\n\tpath = vendor\n\turl = ./vendor\n');
    git(root, "add", ".gitmodules");
    git(root, "commit", "-qm", "module");
    fs.mkdirSync(at("vendor"));
  } });
  const data = path.join(copy(), "vendor", ".venv", "only.txt");
  fs.mkdirSync(path.dirname(data));
  fs.writeFileSync(data, "only here");
  assert.equal(git(copy(), "status", "--porcelain"), "");
  assert.deepEqual((await changes()).files, []);
  const { status, json } = await post("drop", {});
  assert.deepEqual([status, json.code, json.git], [409, "copy_unsaved", true]);
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.folder_kept, true);
  assert.equal(fs.readFileSync(data, "utf8"), "only here");
});

test("a reset commit and an unreadable branch are never proof that every commit was pushed", async (t) => {
  const { post, copy } = await twin(t, {}, "hello", { copied: true, prepare: at => committed(at(".")) });
  const branch = path.join(copy(), ".git", "refs", "heads", "unfinished");
  fs.writeFileSync(branch, "not a commit\n");
  assert.equal((await post("drop", {})).json.git, true);
  fs.rmSync(branch);
  git(copy(), "commit", "--allow-empty", "-qm", "only in the reflog");
  git(copy(), "reset", "--hard", "HEAD~1");
  assert.equal((await post("drop", {})).json.git, true);
});

test("staging a blob already present in Git leaves no new object or working file and still protects the copy", async (t) => {
  const { post, copy, server, chat } = await twin(t, { "b.txt": "other\n" }, "hello", { prepare: at => committed(at(".")) });
  const folder = copy();
  const blob = git(folder, "rev-parse", "HEAD:b.txt").trim();
  git(folder, "update-index", "--cacheinfo", "100644", blob, "a.txt");
  const { status, json } = await post("drop", {});
  assert.deepEqual([status, json.files, json.git], [409, 0, true]);
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.folder_kept, true);
  assert.equal(git(folder, "rev-parse", ":a.txt").trim(), blob);
});

test("an older window cannot stop the next preview or discard the next copy even when both warnings look the same", async t => {
  const { app, post, ask, copy, mine } = await twin(t, {}, save({ "b.txt": "one" }));
  const shown = await warning(post);
  assert.equal((await post("drop", consent(shown))).status, 200);
  await ask(save({ "b.txt": "two" }), { own_copy: true });
  const folder = copy();
  const forget = t.mock.method(app.running, "forget");
  const next = await warning(post, consent(shown));
  assert.notEqual(next.copy, shown.copy);
  assert.deepEqual([shown.files, next.files, mine("b.txt")], [1, 1, "two"]);
  assert.deepEqual(await warning(post, { ...consent(next), copy: shown.copy }), next);
  assert.deepEqual(await warning(post, { sure: true }), next);
  assert.equal(forget.mock.callCount(), 0);
  assert.equal((await post("drop", consent(next))).status, 200);
  assert.equal(fs.existsSync(folder), false);
});

test("changes on either side invalidate consent even at the same path, size and count", async t => {
  const { post, copy, mine, write } = await twin(t, {}, save({ "b.txt": "one" }));
  let shown = await warning(post);
  for (const edit of [
    () => fs.writeFileSync(path.join(copy(), "b.txt"), "two"),
    () => write("b.txt", "abc"),
    () => fs.writeFileSync(path.join(copy(), "later.txt"), "new"),
  ]) {
    edit();
    const next = await warning(post, consent(shown));
    assert.equal(shown.copy, next.copy);
    assert.notEqual(shown.seen, next.seen);
    assert.equal(next.files, mine("later.txt") ? 2 : 1);
    assert.equal(mine("b.txt"), "two");
    shown = next;
  }
  assert.equal((await post("drop", consent(shown))).status, 200);
});

test("a different index or a new commit needs another yes even while the Git warning stays", async t => {
  const { post, copy, app } = await twin(t, { "b.txt": "other\n", "c.txt": "third\n" }, "hello", { copied: true, prepare: at => committed(at(".")) });
  const stage = name => git(copy(), "update-index", "--cacheinfo", "100644", git(copy(), "rev-parse", `HEAD:${name}`).trim(), "a.txt");
  stage("b.txt");
  const shown = await warning(post);
  stage("c.txt");
  const staged = await warning(post, consent(shown));
  git(copy(), "commit", "-qm", "only in the copy");
  const committedHere = await warning(post, consent(staged));
  for (const one of [shown, staged, committedHere]) assert.deepEqual([one.files, one.git], [0, true]);
  assert.equal(new Set([shown.seen, staged.seen, committedHere.seen]).size, 3);
  assert.equal((await post("drop", consent(committedHere))).status, 200);
  assert.equal(git(archived(app), "show", "HEAD:a.txt").trim(), "third");
});

test("a preview writing between warning and confirmation stops before the final comparison", async t => {
  const { app, chat, copy, mine, post } = await twin(t, {
    "preview.cjs": `require("node:http").createServer((request, response) => {
      require("node:fs").appendFileSync("requests.log", "x");
      response.end("ok");
    }).listen(0, "127.0.0.1");`,
  });
  const folder = copy();
  const { running } = app;
  running.found = { at: Infinity, path: Promise.resolve(process.env.PATH) };
  const node = process.platform === "win32" ? `"${process.execPath}"` : JSON.stringify(process.execPath);
  const { id } = running.start({ chat, folder, command: `${node} preview.cjs`, title: "Preview" });
  const { state, port } = await running.ready(id);
  assert.equal(state, "up");
  const shown = await warning(post);
  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(await response.text(), "ok");
  const next = await warning(post, consent(shown));
  assert.deepEqual(running.of(chat), []);
  assert.notEqual(next.seen, shown.seen);
  assert.deepEqual([shown.files, next.files, mine("requests.log")], [0, 1, "x"]);
  assert.equal((await post("drop", consent(next))).status, 200);
  assert.equal(fs.existsSync(folder), false);
});

test("shutdown itself can invalidate consent through Git or the last file written", async t => {
  const { app, chat, copy, post } = await twin(t, {}, "hello", { copied: true, prepare: at => committed(at(".")) });
  const { projects } = app.runs;
  let closed = 0;
  const before = async () => {
    if (++closed === 1) fs.mkdirSync(path.join(copy(), ".git", "sequencer"));
    else fs.writeFileSync(path.join(copy(), "final.txt"), "last write");
  };
  const clean = await projects.rejoin(chat, false, before);
  assert.deepEqual([clean.files, clean.git, closed], [0, false, 0]);
  const gitChanged = await projects.rejoin(chat, consent(clean), before);
  assert.deepEqual([gitChanged.files, gitChanged.git, closed], [0, true, 1]);
  const fileChanged = await projects.rejoin(chat, consent(gitChanged), before);
  assert.deepEqual([fileChanged.files, fileChanged.git, closed], [1, true, 2]);
  assert.ok(fs.existsSync(path.join(copy(), "final.txt")));
  assert.equal((await post("drop", consent(fileChanged))).status, 200);
  assert.ok(fs.existsSync(path.join(archived(app), ".git", "sequencer")));
  assert.equal(fs.readFileSync(path.join(archived(app), "final.txt"), "utf8"), "last write");
});

test("even a replacement during shutdown gets its own warning", async t => {
  const { app, post, chat, project } = await twin(t);
  const { projects } = app.runs;
  const shown = await warning(post);
  const other = await projects.copies.make(project, "another");
  const latest = await projects.rejoin(chat, consent(shown), async () => {
    app.store.save({ ...app.store.get(chat), twin: { id: other.id, folder: other.folder, at: other.made } });
  });
  assert.equal(latest.copy, other.id);
  assert.notEqual(latest.seen, shown.seen);
  assert.ok(fs.existsSync(other.folder));
  assert.equal(app.store.get(chat).twin.id, other.id);
});

test("an incomplete comparison cannot authorize a discard", async t => {
  const { app, post, copy, chat } = await twin(t);
  const shown = await warning(post);
  const { projects } = app.runs;
  const lost = await projects.lost(chat);
  for (const key of ["snapshot", "comparison"]) {
    const stub = t.mock.method(projects, "lost", async () => ({ ...lost, [key]: "" }));
    assert.equal((await post("drop", consent(shown))).json.code, "folder_gone");
    assert.ok(fs.existsSync(copy()));
    stub.mock.restore();
  }
});

test("the approval cannot release the copy if its recovery record cannot be saved", async t => {
  const { app, post, copy, chat } = await twin(t);
  const shown = await warning(post);
  const folder = copy();
  const fail = t.mock.method(app.runs.projects.copies, "save", () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); });
  const { status, json } = await post("drop", consent(shown));
  assert.deepEqual([status, json.code], [500, "disk_full"]);
  assert.equal(app.store.get(chat).twin.id, shown.copy);
  assert.ok(fs.existsSync(folder));
  fail.mock.restore();
  assert.equal((await post("drop", consent(shown))).status, 200);
});

test("work outside the normal comparison invalidates a clean warning", async t => {
  const { post, copy, app } = await twin(t);
  const shown = await warning(post);
  const dependencies = path.join(copy(), "node_modules");
  fs.mkdirSync(dependencies);
  fs.writeFileSync(path.join(dependencies, "only-here.txt"), "keep");
  const { status, json: next } = await post("drop", consent(shown));
  assert.deepEqual([status, next.code, next.files, next.git, next.dependencies], [409, "copy_unsaved", 0, false, true]);
  assert.notEqual(next.seen, shown.seen);
  assert.equal(fs.readFileSync(path.join(dependencies, "only-here.txt"), "utf8"), "keep");
  assert.equal((await post("drop", consent(next))).status, 200);
  const root = app.runs.projects.copies.recovery();
  assert.equal(fs.readFileSync(path.join(backup(root, "copy").files, "node_modules", "only-here.txt"), "utf8"), "keep");
});

test("a repository within the project is never asked how it stands, and its copy goes only after a question", posix, async (t) => {
  const mark = marker(t);
  const { post, copy, copies, app } = await twin(t, {}, save({ "b.txt": "b\n" }), { prepare: (at) => { filtered(at("inner"), mark); committed(at(".")); } });
  assert.match(git(copy(), "ls-files", "-s", "inner"), /^160000 /);
  fs.writeFileSync(path.join(copy(), "inner", "part.txt"), "PART\n");
  git(copy(), "add", "b.txt");
  git(copy(), "commit", "-qm", "two");
  fs.rmSync(mark, { force: true });
  const { status, json } = await post("drop", {});
  assert.deepEqual([status, json.git, fs.existsSync(mark)], [409, true, false]);
  git(path.join(copy(), "inner"), "status");
  assert.ok(fs.existsSync(mark), "Git itself would have run it");
  fs.rmSync(mark);
  // Git status can leave the index untouched. An actual edit must invalidate the first approval.
  const part = path.join(copy(), "inner", "part.txt");
  fs.writeFileSync(part, "second edit\n");
  const updated = await warning(post, consent(json));
  assert.notEqual(updated.seen, json.seen);
  assert.equal((await post("drop", consent(updated))).status, 200);
  assert.deepEqual([copies().length, fs.existsSync(mark)], [0, false]);
  assert.ok(fs.existsSync(path.join(archived(app), "inner", ".git")));
  assert.equal(fs.readFileSync(path.join(archived(app), "inner", "part.txt"), "utf8"), "second edit\n");
});

test("the same for a submodule whose state is another one in the copy", posix, async (t) => {
  const mark = marker(t), from = path.join(path.dirname(mark), "from");
  const { post, copy } = await twin(t, {}, save({ "b.txt": "b\n" }), {
    prepare: (at) => {
      fs.mkdirSync(from);
      fs.writeFileSync(path.join(from, "part.txt"), "part\n");
      committed(from);
      git(at("."), "init", "-q", "-b", "main");
      git(at("."), "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", from, "inner");
      git(at("."), "add", ".");
      git(at("."), "commit", "-qm", "one");
    },
  });
  fs.rmSync(path.join(copy(), "inner"), { recursive: true });
  filtered(path.join(copy(), "inner"), mark);
  fs.writeFileSync(path.join(copy(), "inner", "part.txt"), "PART\n");
  fs.rmSync(mark, { force: true });
  const { status, json } = await post("drop", {});
  assert.deepEqual([status, json.git, fs.existsSync(mark)], [409, true, false]);
});

test("what was committed in a repository that the project's own leaves out is not lost without a question", async (t) => {
  const { post, copy, copies } = await twin(t, { ".gitignore": "inner/\n", "inner/part.txt": "part\n" }, "hello", { copied: true, prepare: (at) => { committed(at("inner")); committed(at(".")); } });
  git(path.join(copy(), "inner"), "commit", "-q", "--allow-empty", "-m", "only here");
  const { status, json } = await post("drop", {});
  assert.deepEqual([status, json.git, copies().length], [409, true, 1]);
});

test("what an earlier version brought over goes back whole as well", async (t) => {
  const { app, chat, take, back, read } = await twin(t, {}, save({ "a.txt": lines({ 2: "two" }), "new.txt": "n\n" }));
  await take();
  const [{ id }] = app.store.get(chat).takes;
  const file = path.join(app.store.path(chat, "undo"), `${id}.json`);
  const { own, ...older } = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(own, true);
  fs.writeFileSync(file, JSON.stringify(older));
  await back(id);
  assert.deepEqual([read("a.txt"), read("new.txt")], [lines(), null]);
});

test("discarding a chat copy records its deletion with the chat, before the folder can go", async (t) => {
  for (const replace of [false, true]) {
    const { app, home, plain, user, post, chat, copy } = await twin(t);
    const folder = copy();
    const id = app.store.get(chat).twin.id;
    // The approval is durable but the program stops before marking the folder for removal.
    app.runs.projects.copies.drop = async () => {};
    await discard(post);
    await app.stop();
    const { removing } = JSON.parse(fs.readFileSync(app.runs.projects.copies.path(id, "copy.json")));
    assert.ok(fs.existsSync(path.join(removing.slot, "files")));
    assert.ok(!fs.existsSync(folder));
    if (replace) {
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, "new.bin"), Buffer.from([0, 255, 7]));
    }
    const next = await computer(t, { server: plain, home, userHome: user });
    const copies = next.app.runs.projects.copies;
    await until(() => replace ? copies.keptOther : !fs.existsSync(copies.path(id)));
    assert.equal(fs.existsSync(copies.path(id)), replace);
    assert.equal(next.app.store.get(chat).twin, undefined);
    assert.equal(Boolean(copies.keptOther), replace);
    if (replace) assert.deepEqual(fs.readFileSync(path.join(folder, "new.bin")), Buffer.from([0, 255, 7]));
    else assert.equal(fs.existsSync(folder), false);
    await next.app.stop();
  }
});

test("even an empty warning needs an explicit yes for this copy and this state", async (t) => {
  const { post, copies, take, chat, app } = await twin(t, {}, save({ "a.txt": lines({ 2: "two" }) }));
  await take();
  const forget = t.mock.method(app.running, "forget");
  const shown = await warning(post);
  assert.deepEqual([shown.files, shown.git], [0, false]);
  for (const body of [
    { sure: true }, { sure: true, copy: shown.copy }, { sure: true, seen: shown.seen }, { ...consent(shown), sure: 1 },
    { ...consent(shown), copy: "other" }, { ...consent(shown), seen: "bad" }, { ...consent(shown), seen: [shown.seen] },
  ]) {
    assert.deepEqual(await warning(post, body), shown);
  }
  assert.equal(forget.mock.callCount(), 0);
  assert.equal((await post("drop", consent(shown))).status, 200);
  assert.equal(forget.mock.callCount(), 1);
  assert.deepEqual([copies(), app.store.get(chat).apart], [[], undefined]);
});

test("what was brought over and is gone from the project again is only in the copy: giving it up asks", async (t) => {
  const { app, chat, post, take, write, at, copies, mine, read, ask, last } = await twin(t, {}, save({ "a.txt": lines({ 2: "two" }), "new.txt": "n\n", "stays.txt": "s\n" }));
  await take();
  // As `git checkout` and `git clean` do it, or a hand.
  write("a.txt", lines());
  fs.rmSync(at("new.txt"));
  const { status, json } = await post("drop", {});
  assert.deepEqual([status, json.code, json.files, json.git, "names" in json], [409, "copy_unsaved", 2, false, false]);
  assert.deepEqual([copies().length, mine("a.txt"), mine("new.txt")], [1, lines({ 2: "two" }), "n\n"]);
  assert.equal((await post("drop", consent(json))).status, 200);
  const kept = app.store.get(chat).moved.kept;
  assert.deepEqual([copies(), app.store.get(chat).twin, read("stays.txt")], [[path.basename(kept)], undefined, "s\n"]);
  assert.deepEqual([read("a.txt", kept), read("new.txt", kept)], [lines({ 2: "two" }), "n\n"]);
  // Another window still offers it.
  const { json: late } = await post("take", {});
  assert.deepEqual([late.code, late.project.access, "copy" in late.project], ["access_denied", "folder", false]);
  await ask("and now?");
  assert.match(last().text, /copy_discarded_.*\n.*\nThe files that only the copy had were kept in this folder: .*\n.*\n- a\.txt\n- new\.txt\n<\//);
});

test("the copy may never do more than the project: withdrawn, exchanged or gone, and only an approved browser", async (t) => {
  const { app, chat, take, post, changes, project, folder, plain, browser, read, at, server, copy } = await twin(t, {}, save({ "a.txt": "mine\n" }));
  assert.equal((await plain.ask("POST", `/agent/chats/${chat}/copy/take`, {})).status, 403);
  assert.equal((await browser.send(plain, `POST /agent/chats/${chat}/copy/take`, {}, { key: "0".repeat(32) })).status, 403);
  assert.equal((await plain.ask("POST", `/agent/chats/${chat}/copy/drop`, { sure: true })).status, 403);
  for (const [what, body] of [["take", { paths: [] }], ["take", { paths: "a" }], ["back", {}], ["back", { take: "x" }]]) assert.equal((await post(what, body)).status, 422);
  fs.renameSync(project, `${project}-moved`);
  fs.mkdirSync(project);
  fs.writeFileSync(at("a.txt"), lines());
  assert.equal((await post("take", {})).status, 409);
  assert.equal(read("a.txt"), lines());
  fs.rmSync(project, { recursive: true });
  assert.equal((await post("take", {})).status, 409);
  fs.renameSync(`${project}-moved`, project);
  app.access.removeFolder(folder);
  const withdrawn = await post("take", {});
  assert.deepEqual([withdrawn.status, withdrawn.json.project.copy], [409, true], "the copy is still there");
  assert.deepEqual([read("a.txt"), names(await changes())], [lines(), ["a.txt"]]);
  assert.notEqual((await server.ask("POST", "/agent", question(chat, "go on"))).status, 200);
  assert.equal(app.store.get(chat).turn_count, 1, "no answer works in the copy either");
  assert.equal(await app.access.addFolder(project), "");
  assert.deepEqual(how(await take()), { "a.txt": "there" });
  fs.rmSync(copy(), { recursive: true });
  assert.equal((await post("take", {})).status, 409);
  const { json } = await post("drop", {});
  assert.equal(json.code, "folder_gone");
  assert.ok(app.store.get(chat).twin);
});

test("a chat cannot use a copy that is unfinished or belongs to a different folder", async (t) => {
  const { app, server, chat, project, drivers } = await twin(t);
  const { copies } = app.runs.projects;
  const initial = app.store.get(chat);
  const copy = copies.get(initial.twin.id);
  for (const unfinished of [true, false]) {
    copies.save({ ...copy, ready: !unfinished });
    if (!unfinished) app.store.save({ ...initial, twin: { ...initial.twin, folder: project } });
    assert.equal(app.runs.placeOf(chat), "");
    const reply = await server.ask("POST", "/agent", question(chat, "go on"));
    assert.equal(reply.frames.at(-1).data.code, "folder_gone");
    assert.equal(drivers.claude.log.length, 1);
  }
});

test("nothing goes over while an answer works in the project or in the copy", async (t) => {
  const { app, plain, server, chat, post, take, read, folder } = await twin(t, {}, save({ "a.txt": "mine\n" }));
  const other = await newChat(plain, { title: "The other one" });
  for (const [id, what] of [[other, ["take"]], [chat, ["take", "drop"]]]) {
    const running = server.request("POST", "/agent", question(id, "slow"));
    await until(() => app.runs.running.get(id)?.folder);
    if (id === other) assert.equal(app.runs.tasks.describe(other).works_in, folder);
    for (const one of what) {
      const { status, json } = await post(one, {});
      assert.deepEqual([status, json.code, json.chat], [409, "folder_busy", id]);
    }
    assert.equal(read("a.txt"), lines());
    await server.ask("POST", `/agent/chats/${id}/requests/${app.runs.running.get(id).request}/stop`, {});
    await running.finish();
  }
  assert.deepEqual(how(await take()), { "a.txt": "there" });
});

test("a writer in an approved subfolder blocks a take and a direct chat, but not a sibling or a read", async (t) => {
  const { app, server, browser, plain, project, post, changes, read } = await twin(t, {}, save({ "a.txt": "mine" }));
  const working = await newChat(plain), waiting = await newChat(plain), neighbor = await newChat(plain);
  const here = async (dir) => {
    fs.mkdirSync(dir);
    assert.equal(await app.access.addFolder(dir), "");
    const [{ id }] = app.access.shown("", {}).folders;
    return browser.at(plain, { access: "folder", id });
  };
  const child = await here(path.join(project, "src"));
  const sibling = await here(`${project}-other`);
  const body = question(working, "hush");
  const first = child.request("POST", "/agent", body);
  await until(() => app.runs.running.get(working)?.looked);
  const { status, json } = await post("take", {});
  assert.deepEqual([status, json.code, json.chat], [409, "folder_busy", working]);
  const second = server.request("POST", "/agent", question(waiting, save({ "new.txt": "second" })));
  await until(() => second.text().includes('"short":"folder"'));
  assert.deepEqual(names(await changes()), ["a.txt"]);
  assert.equal((await sibling.ask("POST", "/agent", question(neighbor, "hello"))).frames.at(-1).data.turn.status, "completed");
  assert.deepEqual([read("new.txt"), read("a.txt")], [null, lines()]);
  await child.ask("POST", `/agent/chats/${working}/requests/${body.client_request_id}/stop`, {});
  await first.finish();
  assert.equal((await second.finish()).frames.at(-1).data.turn.status, "completed");
  assert.equal(read("new.txt"), "second");
});

test("a take reserves the source and destination through comparison, while changes remain readable", async (t) => {
  const { app, chat, server, plain, take, changes, write, read, mine } = await twin(t, {}, save({ "a.txt": "mine", "b.txt": "clean" }));
  const writer = await newChat(plain);
  const copies = app.runs.projects.copies;
  const compare = copies.changed.bind(copies);
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  copies.changed = async (...args) => {
    copies.changed = compare;
    const result = await compare(...args);
    await gate.promise;
    return result;
  };
  const taking = take();
  await until(() => copies.changed === compare);
  const direct = server.request("POST", "/agent", question(writer, "hello"));
  const own = server.request("POST", "/agent", question(chat, "hello"));
  await until(() => [writer, chat].every((id) => app.runs.running.get(id)?.folder));
  assert.deepEqual(names(await changes()), ["a.txt", "b.txt"]);
  assert.ok([writer, chat].every((id) => !app.runs.running.get(id).looked));
  write("a.txt", "outside");
  gate.resolve();
  assert.deepEqual(how(await taking), { "a.txt": "changed", "b.txt": "there" });
  for (const answer of [direct, own]) assert.equal((await answer.finish()).frames.at(-1).data.turn.status, "completed");
  assert.deepEqual([read("a.txt"), mine("a.txt"), read("b.txt")], ["outside", "mine", "clean"]);
  assert.equal((await changes()).files[0].open, "clash");
  assert.equal(app.runs.undo.steps.size, 0);
});

test("two chats take over at the same time: one after the other, and the second one's part is joined or waits", async (t) => {
  const { plain, ask, chat, take, read, app } = await twin(t, { "c.txt": "1\n" }, save({ "a.txt": lines({ 2: "one" }), "c.txt": "one\n" }));
  const other = await newChat(plain);
  await ask(save({ "a.txt": lines({ 18: "two" }), "c.txt": "two\n" }), { own_copy: true }, other);
  const both = await Promise.all([take(), take(undefined, other)]);
  const all = both.map(how);
  assert.equal(all.filter((one) => one["c.txt"] === "there").length, 1, JSON.stringify(all));
  assert.ok(["one\n", "two\n"].includes(read("c.txt")));
  await take(["a.txt"]);
  await take(["a.txt"], other);
  assert.equal(read("a.txt"), lines({ 2: "one", 18: "two" }));
  // The same button twice at once.
  assert.deepEqual([app.store.get(chat).taking, app.store.get(other).taking], [undefined, undefined]);
});

test("a double click on both buttons does each thing once", async (t) => {
  const { take, back, changes, read } = await twin(t, {}, save({ "a.txt": lines({ 2: "two" }), "n.txt": "n" }));
  await Promise.all([take(), take()]);
  assert.deepEqual([read("a.txt"), read("n.txt"), names(await changes())], [lines({ 2: "two" }), "n", []]);
  const { id } = (await changes()).taken;
  await Promise.all([back(id), back(id)]);
  assert.deepEqual([read("a.txt"), read("n.txt"), (await changes()).taken], [lines(), null, undefined]);
});

test("a file changed between the look and the write stays as it is", async (t) => {
  const { app, take, read, at, changes, mine } = await twin(t, { "b.txt": "1\n" }, save({ "a.txt": "mine\n", "b.txt": "2\n" }));
  const { step } = app.runs.undo;
  app.runs.undo.step = function late(...given) {
    fs.writeFileSync(at("a.txt"), "the person\n");
    return step.apply(this, given);
  };
  assert.deepEqual(how(await take()), { "a.txt": "changed", "b.txt": "there" });
  app.runs.undo.step = step;
  assert.deepEqual([read("a.txt"), mine("a.txt"), read("b.txt")], ["the person\n", "mine\n", "2\n"]);
  const lacks = await changes();
  assert.deepEqual(names(lacks.taken), ["b.txt"]);
  assert.deepEqual(lacks.files.map(({ path: name, open }) => [name, open]), [["a.txt", "clash"]]);
});

test("an external save in the copy while taking never publishes the stale version", async (t) => {
  const { app, take, read, copy, mine, changes } = await twin(t, {}, save({ "a.txt": "mine", "b.txt": "clean" }));
  const { undo } = app.runs;
  const step = undo.step.bind(undo);
  undo.step = (...args) => {
    fs.writeFileSync(path.join(copy(), "a.txt"), "newer");
    return step(...args);
  };
  assert.deepEqual(how(await take()), { "a.txt": "changed", "b.txt": "there" });
  assert.deepEqual([read("a.txt"), mine("a.txt"), read("b.txt")], [lines(), "newer", "clean"]);
  const left = await changes();
  assert.deepEqual([names(left), names(left.taken)], [["a.txt"], ["b.txt"]]);
});

test("without room there is no copy, nothing is left lying around, and the question is refused before it is asked", async (t) => {
  const { app, server, chat, copies, post, project } = await twin(t, {}, "");
  const { copies: made } = app.runs.projects;
  made.free = () => 1024;
  const { status, json } = await server.ask("POST", "/agent", question(chat, "hello", { own_copy: true }));
  assert.deepEqual([status, json.code, app.store.get(chat).turn_count, app.store.get(chat).apart, copies()], [409, "disk_full", 0, undefined, []]);
  // It fills up while the copy is made.
  let asked = 0;
  made.free = () => ((asked += 1) > 1 ? 1024 : Infinity);
  const full = (await server.ask("POST", "/agent", question(chat, "hello", { own_copy: true }))).frames.at(-1).data;
  assert.equal(full.turn?.error_code || full.code, "disk_full", JSON.stringify(full));
  assert.deepEqual([copies(), app.store.get(chat).twin, app.store.get(chat).apart, fs.readdirSync(made.dir)], [[], undefined, true, []]);
  made.free = () => Infinity;
  assert.equal(app.runs.placeOf(chat), "");
  assert.equal(app.runs.projects.where(app.store.get(chat)), "");
  assert.throws(() => app.runs.folder(chat), { code: "copy_incomplete" });
  const held = await server.ask("POST", "/agent", question(chat, "go on"));
  assert.deepEqual([held.status, held.json.code, app.store.get(chat).turn_count], [409, "copy_incomplete", 1]);
  for (let i = 0; i < MOST_TWINS; i += 1) app.store.save({ ...app.store.get(chat), id: i.toString(16).padStart(32, "f"), twin: { id: "0".repeat(16), folder: "/none", at: "" } });
  assert.equal((await server.ask("POST", "/agent", question(chat, "hello", { own_copy: true }))).json.code, "copies_full");
  assert.equal((await post("drop", {})).status, 200);
  assert.equal(app.runs.placeOf(chat), project);
});

test("a hard end during a copy keeps both the question and its waiting note out of the project", { ...posix, timeout: 60_000 }, async (t) => {
  const storm = new Storm(3);
  await storm.begin();
  t.after(() => storm.end());
  const chat = await storm.newChat();
  const project = { id: (await storm.state()).folder, access: "folder" };
  const page = storm.browser.at(storm.server, project);
  const files = path.join(storm.home, "files");
  const original = path.join(storm.project, "read.txt");
  fs.writeFileSync(path.join(storm.project, "large.bin"), Buffer.alloc(8 * 1024 * 1024, 17));
  const first = question(chat.id, save({ "read.txt": "first" }), { own_copy: true });
  const note = { note_id: "abcdef012345", text: save({ "second.txt": "second" }) };
  storm.tell({ holdCopy: true });
  await storm.state();
  page.request("POST", "/agent", first);
  await until(() => fs.existsSync(files) && fs.readdirSync(files).some(name => fs.existsSync(path.join(files, name, "large.bin"))), 15_000);
  const notes = `/agent/chats/${chat.id}/requests/${first.client_request_id}/notes`;
  for (let i = 0; i < 2; i += 1) assert.equal((await page.ask("POST", notes, note)).status, 200);
  const { child, server: { lines } } = storm;
  child.kill("SIGKILL");
  await child.gone;
  await until(() => storm.server.lines > lines && storm.server.up && !fs.readdirSync(files).length, 20_000);
  const turn = await storm.last(chat);
  assert.deepEqual([turn.error_code, turn.unread_notes], ["interrupted", [{ id: note.note_id, text: note.text }]]);
  assert.equal((await page.ask("POST", "/agent", first)).json.code, "answer_unavailable");
  const second = question(chat.id, note.text);
  const held = await page.ask("POST", "/agent", second);
  assert.deepEqual([held.status, held.json?.code, storm.everyAsked()], [409, "copy_incomplete", []]);

  const retry = question(chat.id, first.question, { own_copy: true });
  for (const body of [retry, second]) {
    const done = await page.ask("POST", "/agent", body);
    assert.equal(done.frames.at(-1)?.type, "final", done.text);
    assert.equal((await page.ask("POST", "/agent", body)).json.turn.id, done.frames.at(-1).data.turn.id);
  }
  assert.equal(storm.everyAsked().length, 2);
  const [copy] = fs.readdirSync(files);
  assert.equal(fs.readFileSync(path.join(files, copy, "read.txt"), "utf8"), "first");
  assert.equal(fs.readFileSync(path.join(files, copy, "second.txt"), "utf8"), "second");
  assert.equal(fs.readFileSync(original, "utf8"), "read\n");
  assert.equal(fs.existsSync(path.join(storm.project, "second.txt")), false);
});

test("a full disk during the take leaves both sides whole, and the next click goes on", posix, async (t) => {
  const { take, read, app, changes } = await twin(t, { "b.txt": "1\n" }, save({ "a.txt": "mine\n", "b.txt": "2\n" }));
  const { step } = app.runs.undo;
  let free;
  app.runs.undo.step = async function late(...given) {
    free = fullDisk(t);
    try { return await step.apply(this, given); } finally { free(); }
  };
  await take();
  app.runs.undo.step = step;
  assert.deepEqual([read("a.txt"), read("b.txt")], [lines(), "1\n"]);
  assert.deepEqual(names(await changes()), ["a.txt", "b.txt"]);
  assert.deepEqual(how(await take()), { "a.txt": "there", "b.txt": "there" });
});

test("a program that ends hard at any step of a take has whole files and a list that is true", posix, async (t) => {
  const { app, chat, copy, project, read, write, mine } = await twin(t, { "b.txt": "1\n" }, save({ "a.txt": lines({ 2: "two" }), "b.txt": null, "n/n.txt": "n\n" }));
  const { projects, undo } = app.runs;
  const names = ["writeFileSync", "renameSync", "linkSync", "unlinkSync", "openSync", "mkdirSync", "rmSync", "rmdirSync", "chmodSync"];
  const real = Object.fromEntries([...names, "fsyncSync"].map((name) => [name, fs[name]]));
  t.after(() => Object.assign(fs, real));
  const start = JSON.stringify(app.store.get(chat));
  const kept = app.store.path(chat), beginnings = projects.copies.path(app.store.get(chat).twin.id);
  const safe = fs.mkdtempSync(path.join(path.dirname(project), "safe-"));
  fs.cpSync(kept, path.join(safe, "chat"), { recursive: true });
  fs.cpSync(beginnings, path.join(safe, "copy"), { recursive: true });
  const reset = () => {
    for (const [from, to] of [["chat", kept], ["copy", beginnings]]) { fs.rmSync(to, { recursive: true, force: true }); fs.cpSync(path.join(safe, from), to, { recursive: true, preserveTimestamps: true }); }
    fs.rmSync(path.join(project, "n"), { recursive: true, force: true });
    write("a.txt", lines());
    write("b.txt", "1\n");
    app.store.chats.set(chat, JSON.parse(start));
  };
  fs.fsyncSync = () => {};
  let ends = 0;
  for (let at = 1; ; at += 1) {
    reset();
    let count = 0, dead = false;
    for (const name of names) fs[name] = (...given) => {
      if (name === "openSync" && !/^[wa]/.test(String(given[1] ?? "r"))) return real.openSync(...given);
      if (dead || (count += 1) === at) { dead = true; throw Object.assign(new Error("end"), { code: "END" }); }
      return real[name](...given);
    };
    await projects.take(chat, { undo }).catch(() => {});
    Object.assign(fs, real, { fsyncSync: () => {} });
    if (!dead) break;
    ends += 1;
    // What the next start reads from the disk.
    const again = new ChatStore(app.store.root ?? path.dirname(path.dirname(kept)));
    app.store.chats.set(chat, again.get(chat));
    undo.steps.clear();
    undo.recover();
    projects.recover(undo);
    assert.ok([lines(), lines({ 2: "two" })].includes(read("a.txt")), `a.txt at ${at}`);
    assert.ok(["1\n", null].includes(read("b.txt")), `b.txt at ${at}`);
    assert.ok([null, "n\n"].includes(read("n/n.txt")), `n.txt at ${at}`);
    assert.deepEqual(fs.readdirSync(project, { recursive: true }).filter((name) => /\.consens-/.test(name)), [], `left over at ${at}`);
    const lacks = (await projects.changes(chat)).files.map(({ path: name }) => name);
    const open = [["a.txt", read("a.txt") === lines()], ["b.txt", read("b.txt") !== null], ["n/n.txt", read("n/n.txt") === null]].filter(([, is]) => is).map(([name]) => name);
    assert.deepEqual(lacks, open, `list at ${at}`);
    assert.equal(app.store.get(chat).taking, undefined, `taking at ${at}`);
    // And the next click finishes it.
    await projects.take(chat, { undo });
    assert.deepEqual([read("a.txt"), read("b.txt"), read("n/n.txt"), mine("a.txt")], [lines({ 2: "two" }), null, "n\n", lines({ 2: "two" })], `again at ${at}`);
    while (app.store.get(chat).takes?.length) await projects.untake(chat, app.store.get(chat).takes.at(-1).id, { undo });
    assert.deepEqual([read("a.txt"), read("b.txt"), read("n/n.txt")], [lines(), "1\n", null], `back at ${at}`);
  }
  assert.ok(ends > 20, String(ends));
  assert.ok(fs.existsSync(copy()));
  t.diagnostic(`${ends} ends`);
});

test("other letters in a name, on a disk that takes both for one", { skip: process.platform !== "darwin" }, async (t) => {
  const { take, back, changes, copy, all } = await twin(t, { "Read.txt": "1\n" });
  fs.renameSync(path.join(copy(), "Read.txt"), path.join(copy(), "READ.txt"));
  fs.writeFileSync(path.join(copy(), "READ.txt"), "2\n");
  assert.deepEqual(names(await changes()), ["READ.txt"]);
  assert.deepEqual(how(await take()), { "READ.txt": "there" });
  assert.ok(all().includes("READ.txt") && !all().includes("Read.txt"), String(all()));
  await back((await changes()).taken.id);
  assert.ok(all().includes("Read.txt") && !all().includes("READ.txt"), String(all()));
});

test("an ß that became ss is a new name for a Mac as well", { skip: process.platform !== "darwin" }, async (t) => {
  const { take, back, changes, copy, all } = await twin(t, { "Straße.txt": "1\n" });
  fs.renameSync(path.join(copy(), "Straße.txt"), path.join(copy(), "Strasse.txt"));
  assert.deepEqual(names(await changes()), ["Strasse.txt"]);
  assert.deepEqual(how(await take()), { "Strasse.txt": "there" });
  assert.deepEqual(all(), [".gitignore", "Strasse.txt", "a.txt"]);
  await back((await changes()).taken.id);
  assert.deepEqual(all(), [".gitignore", "Straße.txt", "a.txt"]);
});

test("other letters in the name of a folder go over with its files, and back", { skip: process.platform !== "darwin" }, async (t) => {
  const { take, back, changes, copy, all, read } = await twin(t, { "Web/in/a.js": "1\n", "Web/b.js": "1\n" });
  const before = all();
  fs.renameSync(path.join(copy(), "Web"), path.join(copy(), "web"));
  fs.writeFileSync(path.join(copy(), "web", "b.js"), "2\n");
  assert.deepEqual(how(await take()), { "web/b.js": "there", "web/in/a.js": "there" });
  assert.deepEqual([all(), read("web/b.js")], [[".gitignore", "a.txt", "web", "web/b.js", "web/in", "web/in/a.js"], "2\n"]);
  const { files } = await back((await changes()).taken.id);
  assert.ok(files.every((file) => file.back), JSON.stringify(files));
  assert.deepEqual([all(), read("Web/b.js")], [before, "1\n"]);
  assert.deepEqual(names(await changes()), ["web/b.js", "web/in/a.js"]);
});

test("a deleted chat takes its copy along, but not work that is nowhere else", async (t) => {
  const { server, copies, chat, take, plain, ask, copy, app } = await twin(t, {}, save({ "a.txt": "mine\n" }));
  const other = await newChat(plain);
  await ask(save({ "b.txt": "b" }), { own_copy: true }, other);
  await take();
  assert.equal(copies().length, 2);
  assert.ok(copy());
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.folder_kept, false);
  assert.deepEqual(copies(), [path.basename(app.store.get(other).twin.folder)]);
  assert.equal((await server.ask("DELETE", `/chats/${other}`)).json.folder_kept, true);
  assert.equal(copies().length, 1);
  assert.deepEqual(fs.readdirSync(app.runs.projects.copies.dir), []);
});

test("several models in a chat with a copy begin from it, and the chosen answer goes back into it", async (t) => {
  const { server, app, chat, ask, read, mine, project, take, changes, copy } = await twin(t, {}, save({ "b.txt": "b\n" }));
  const models = ["plan:claude:opus", "plan:chatgpt:gpt-test"].map((model_id) => ({ model_id, reasoning_effort: "default" }));
  const turn = await ask(save({ "c.txt": "c\n" }), { models });
  const [{ id }] = turn.agent_activity.find((item) => item.helpers).helpers;
  assert.equal(read("b.txt", app.store.get(id).folder), "b\n");
  assert.deepEqual([read("c.txt"), mine("c.txt")], [null, null]);
  await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer: id });
  assert.deepEqual(how(await take(undefined, id)), { "c.txt": "there" });
  assert.deepEqual([read("c.txt"), mine("c.txt")], [null, "c\n"]);
  assert.deepEqual(names(await changes()), ["b.txt", "c.txt"]);
  assert.ok(copy() !== project);
});

test("the chosen answer of several models goes into the project on one click, and back", async (t) => {
  const { server, chat, ask, read, take, back, changes, write, last } = await twin(t, {}, "");
  const models = ["plan:claude:opus", "plan:chatgpt:gpt-test"].map((model_id) => ({ model_id, reasoning_effort: "default" }));
  const turn = await ask(save({ "a.txt": lines({ 2: "two" }), "c.txt": "c\n" }), { models });
  const [{ id }] = turn.agent_activity.find((item) => item.helpers).helpers;
  await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer: id });
  write("a.txt", lines({ 18: "the person" }));
  assert.deepEqual(how(await take(undefined, id)), { "a.txt": "there", "c.txt": "there" });
  assert.deepEqual([read("a.txt"), read("c.txt")], [lines({ 2: "two", 18: "the person" }), "c\n"]);
  await ask("go on");
  assert.ok(!last().text.includes("not_in_the_project_yet"));
  await back((await changes(id)).taken.id, id);
  assert.deepEqual([read("a.txt"), read("c.txt")], [lines({ 18: "the person" }), null]);
  assert.deepEqual(names(await changes(id)), ["a.txt", "c.txt"]);
  await ask("and now?");
  assert.match(last().text, /not_in_the_project_yet/);
});

test("a chat that branches off gets a copy of its own", async (t) => {
  const { server, chat, turn, app, ask, copy, read, last } = await twin(t, {}, save({ "b.txt": "b\n" }));
  const { status, json } = await server.ask("POST", `/agent/chats/${chat}/branch`, { turn_id: turn.id });
  assert.equal(status, 201);
  const other = json.chat_id;
  await ask("go on", {}, other);
  const { twin: made } = app.store.get(other);
  assert.ok(made && made.folder !== copy());
  assert.equal(read("b.txt", made.folder), null);
  assert.match(last().text, /You work in a new copy of the project now\. It need not have/);
});

test("a chat without a project has no copy, and one that has asked keeps it without asking again", async (t) => {
  const { plain, ask, app, chat, copies, copy, last } = await twin(t);
  const other = await newChat(plain);
  assert.equal((await plain.ask("POST", "/agent", question(other, "hello", { own_copy: true }))).status, 422);
  const was = copy();
  await ask("again");
  await ask("again", { own_copy: true });
  assert.deepEqual([copy(), last().workspace, copies().length, app.store.get(chat).apart], [was, was, 1, true]);
});

test("what a hard end left beside a copy and beside the rights goes at the next start, and the copy stays", async (t) => {
  const { app, copy, home, server } = await twin(t, {}, save({ "a.txt": "mine\n" }));
  const { copies } = app.runs.projects;
  const [id] = fs.readdirSync(copies.dir);
  copies.layer(id, "a".repeat(32), new Map([["a.txt", null]]));
  const left = [path.join(copies.path(id), "copy.json.99999999.0123abcd"), path.join(copies.path(id), "layer-nobody"), path.join(app.device.dir, "access.json.99999999.0123abcd")];
  for (const file of left) if (file.endsWith("nobody")) fs.mkdirSync(file); else fs.writeFileSync(file, "{}");
  const folder = copy();
  await app.stop();
  await computer(t, { server, home });
  await until(() => !left.some((file) => fs.existsSync(file)));
  assert.ok(fs.existsSync(folder));
  assert.ok(fs.existsSync(path.join(copies.path(id), `layer-${"a".repeat(32)}`)));
});

test("two unfinished discards in the same chat both survive a restart", async t => {
  const { app, home, plain, user, post, ask, copy, chat } = await twin(t);
  const first = copy();
  t.mock.method(app.runs.projects.copies, "drop", async () => {});
  await discard(post);
  await ask("work separately again", { own_copy: true });
  const second = copy();
  const id = app.store.get(chat).twin.id;
  assert.notEqual(first, second);
  await discard(post);
  await app.stop();
  const recovery = app.runs.projects.copies.recovery();
  const saved = backups(recovery, "copy").map(({ files }) => files);
  assert.equal(saved.length, 2);
  assert.ok(saved.every(file => fs.existsSync(file)));
  assert.ok(!fs.existsSync(first) && !fs.existsSync(second));
  const next = await computer(t, { server: plain, home, userHome: user });
  await until(() => !fs.existsSync(next.app.runs.projects.copies.path(id)) && !fs.existsSync(first));
  assert.deepEqual([first, second].map(folder => fs.existsSync(folder)), [false, false]);
  assert.ok(saved.every(file => fs.existsSync(file)));
  await next.app.stop();
});

async function replacement(post) {
  const { status, json } = await post("replace", {});
  assert.deepEqual([status, json.code, json.project?.copy], [409, "copy_missing", true]);
  assert.match(json.copy, /^[0-9a-f]{16}$/);
  assert.match(json.seen, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(json).sort(), ["code", "copy", "error", "project", "seen"]);
  return consent(json);
}

for (const timing of ["before replacement", "after replacement", "after restart"]) {
  test(`an answer picked ${timing} cannot change a replaced copy when it returns`, async t => {
    const { server, plain, home, user, app, chat, ask, read, copy, post, changes } = await twin(t, {}, save({ "b.txt": "keep", "e.txt": "original" }));
    const models = ["plan:claude:opus", "plan:chatgpt:gpt-test"].map(model_id => ({ model_id, reasoning_effort: "default" }));
    const turn = await ask(save({ "b.txt": null, "e.txt": "child" }), { models });
    const [{ id }] = turn.agent_activity.find(item => item.helpers).helpers;
    const pick = () => server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer: id });
    if (timing === "before replacement") assert.equal((await pick()).status, 200);
    const old = copy();
    fs.renameSync(old, old + "-away");
    assert.equal((await post("replace", await replacement(post))).status, 200);
    const current = copy();
    fs.renameSync(old + "-away", old);
    let active = app;
    if (timing === "after restart") {
      await app.stop();
      active = (await computer(t, { server: plain, home, userHome: user })).app;
    }
    if (timing !== "before replacement") assert.equal((await pick()).status, 200);
    const taken = await post("take", {}, id);
    assert.deepEqual([read("b.txt", old), read("e.txt", old)], ["keep", "original"]);
    assert.deepEqual([read("b.txt", current), read("e.txt", current)], [null, null]);
    assert.equal(taken.status, 409);
    assert.equal(await active.runs.projects.missing(chat), null);
    const list = await changes(id);
    assert.equal(list.detached, true);
    assert.equal(list.taken, undefined);
    assert.equal(list.files.length, 2);
  });
}

test("a missing copy can only be replaced once, from its original, and old work stays put when it comes back", async t => {
  const { chat, copy, app, home, user, server, plain, post, changes, write, read, mine, drivers, folder } = await twin(t, {}, save({ "private.txt": "only here" }));
  const old = copy();
  const task = "a".repeat(32);
  const planned = await app.planned.create({ id: task, chat, text: "daily", when: { every: "once", at: new Date(Date.now() + 3600_000).toISOString() }, project: { id: folder, access: "folder" }, model_id: "plan:claude:opus" }, app.access.state.devices[0].id, body => app.api.asked(body));
  assert.equal(planned.enabled, true);
  assert.equal((await post("replace", {})).status, 409);
  fs.renameSync(old, old + "-away");
  assert.equal((await changes()).missing, true);
  assert.equal((await server.ask("GET", `/agent/chats/${chat}/folder`)).json.missing, true);
  const yes = await replacement(post);
  assert.equal((await post("replace", { sure: true })).status, 409);
  assert.equal((await post("replace", { ...yes, copy: "0".repeat(16) })).status, 409);
  assert.equal((await post("replace", { ...yes, seen: "0".repeat(64) })).status, 409);
  assert.equal(copy(), old);
  assert.equal(planned.enabled, true);
  write("today.txt", "today");
  const results = await Promise.all([post("replace", yes), post("replace", yes)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(results.find(r => r.status === 200).json.project.copy, true);
  assert.equal(planned.enabled, false);
  assert.equal(drivers.claude.log.length, 1);
  const fresh = copy();
  assert.notEqual(fresh, old);
  assert.equal(mine("today.txt"), "today");
  assert.equal(mine("private.txt"), null);
  assert.equal(read("private.txt"), null);
  assert.deepEqual(app.store.get(chat).sessions, {});
  fs.renameSync(old + "-away", old);
  await app.stop();
  const next = await computer(t, { server: plain, home, userHome: user });
  await next.app.runs.projects.tidy();
  assert.equal(next.app.planned.find(task).enabled, false);
  assert.equal(next.app.store.get(chat).twin.folder, fresh);
  assert.equal(read("private.txt", old), "only here");
  assert.equal((await post("replace", yes)).status, 409);
  assert.equal((await server.ask("POST", "/agent", question(chat, "new work"))).status, 200);
  assert.equal(next.drivers.claude.log.at(-1).workspace, fresh);
  assert.match(next.drivers.claude.log.at(-1).text, /fresh copy of the original project/);
});

test("no replacement on a missing drive, with another project, without rights or after a restart on a stale click", async t => {
  const { app, chat, home, user, plain, post, copy, project, folder, paths, changes } = await twin(t);
  const old = copy();
  fs.renameSync(old, old + "-away");
  const yes = await replacement(post);
  const blocked = async () => {
    assert.equal((await changes()).missing, undefined);
    assert.equal((await post("replace", yes)).status, 409);
    assert.equal(copy(), old);
  };
  fs.renameSync(paths.files, paths.files + "-away");
  fs.mkdirSync(paths.files);
  await blocked();
  fs.rmdirSync(paths.files);
  fs.renameSync(paths.files + "-away", paths.files);
  fs.renameSync(project, project + "-away");
  fs.mkdirSync(project);
  await blocked();
  fs.rmdirSync(project);
  fs.renameSync(project + "-away", project);
  app.access.removeFolder(folder);
  await blocked();
  await app.access.addFolder(project);
  assert.equal((await post("replace", yes)).status, 409);
  const current = await replacement(post);
  await app.stop();
  const next = await computer(t, { server: plain, home, userHome: user });
  assert.equal((await post("replace", current)).status, 409);
  assert.equal(next.app.store.get(chat).twin.folder, old);
  assert.equal((await post("replace", await replacement(post))).status, 200);
});

for (const why of ["returned", "revoked", "disk full"]) {
  test(`the old binding survives if the copy cannot be switched at the last moment: ${why}`, async t => {
    const { app, chat, copy, post, folder, read, project } = await twin(t, {}, save({ "private.txt": "never remove" }));
    const old = copy();
    fs.renameSync(old, old + "-away");
    const yes = await replacement(post);
    const { copies } = app.runs.projects;
    const make = copies.make.bind(copies);
    t.mock.method(copies, "make", async (...args) => {
      const made = await make(...args);
      if (why === "returned") fs.renameSync(old + "-away", old);
      if (why === "revoked") app.access.removeFolder(folder);
      if (why === "disk full") t.mock.method(app.store, "save", () => { throw Object.assign(new Error(), { code: "ENOSPC" }); }, { times: 1 });
      return made;
    });
    const answer = await post("replace", yes);
    assert.equal(answer.json.code, why === "disk full" ? "disk_full" : "folder_gone");
    if (why !== "returned") fs.renameSync(old + "-away", old);
    assert.equal(copy(), old);
    assert.equal(app.store.get(chat).twin.id, yes.copy);
    assert.equal(read("private.txt", old), "never remove");
    assert.equal(read("private.txt", project), null);
  });
}

test("a replacement refuses the intermediate name left by a failed undo without repairing it", posix, async t => {
  const { app, plain, post, copy, ask, read, mine, all } = await twin(t, { "x.txt": "old\n" });
  const other = await newChat(plain);
  const turn = await ask(save({ "x.txt": "answer\n" }, "run"), {}, other);
  const old = copy();
  fs.renameSync(old, old + "-away");
  const yes = await replacement(post);
  const { undo, projects: { copies } } = app.runs;
  // Neither the new version nor the original can take the name back.
  const refused = ["linkSync", "renameSync"].map(method => {
    const original = fs[method];
    return t.mock.method(fs, method, (from, to) => {
      if (path.basename(to) === "x.txt" && !/[\\/]recovery[\\/]/.test(to)) throw Object.assign(new Error(), { code: "ENOSPC" });
      return original(from, to);
    });
  });
  await assert.rejects(undo.step(other, turn.id, { back: true }), { code: "ENOSPC" });
  for (const mock of refused) mock.mock.restore();
  const record = undo.record(other, turn.id);
  const { aside } = record.doing;
  assert.deepEqual([read("x.txt"), read(aside)], [null, "answer\n"]);
  const make = t.mock.method(copies, "make");
  const answer = await post("replace", yes);
  assert.deepEqual([answer.status, answer.json.code, answer.json.undoPending], [409, "folder_busy", true]);
  assert.equal(make.mock.callCount(), 0);
  assert.equal(copy(), old);
  assert.equal(app.store.get(other).undoing, turn.id);
  assert.deepEqual(undo.record(other, turn.id), record);
  assert.deepEqual([read("x.txt"), read(aside), undo.steps.size], [null, "answer\n", 0]);

  undo.recover();
  assert.equal(app.store.get(other).undoing, undefined);
  assert.ok(!all().includes(aside));
  assert.equal((await post("replace", yes)).status, 200);
  assert.deepEqual([mine("x.txt"), mine(aside)], ["answer\n", null]);
});

test("an unreadable or nested pending undo blocks a replacement, a separate one does not", async t => {
  const { app, plain, post, copy, project, at } = await twin(t, { "sub/x.txt": "x" });
  const other = await newChat(plain);
  const { undo } = app.runs;
  const turn = "a".repeat(32);
  fs.renameSync(copy(), copy() + "-away");
  const yes = await replacement(post);
  undo.mark(other, turn);
  const file = undo.file(other, turn);
  for (const folder of [null, "", at("sub"), path.dirname(project), at("missing")]) {
    if (folder !== null) app.store.write(file, { folder, doing: {} });
    const answer = await post("replace", yes);
    assert.deepEqual([answer.status, answer.json.code, answer.json.undoPending], [409, "folder_busy", true]);
    assert.equal(app.store.get(other).undoing, turn);
  }
  app.store.write(file, { folder: copy() + "-away", doing: {} });
  assert.equal((await post("replace", yes)).status, 200);
  assert.equal(app.store.get(other).undoing, turn);
});

for (const interrupt of [false, true]) {
  test(`recovery waits until the replacement stops on ${interrupt ? "a new answer" : "a newly visible step"}`, posix, async t => {
    const { app, server, plain, post, copy, ask, at, read, project, copies: folders } = await twin(t, { "x.txt": "old\n" });
    const other = await newChat(plain);
    const turn = await ask(save({ "x.txt": "answer\n" }, "run"), {}, other);
    const next = interrupt && await newChat(plain);
    const old = copy();
    fs.renameSync(old, old + "-away");
    const { undo, projects: { copies } } = app.runs;
    const before = folders();
    const begin = copies.begin.bind(copies);
    const { fresh, aside } = besides();
    let answer, during;
    t.mock.method(copies, "begin", async (...args) => {
      // A record that becomes visible to recovery only after the reservation was checked.
      const record = undo.record(other, turn.id);
      const file = record.files.find(one => one.path === "x.txt");
      record.doing = { path: file.path, back: true, from: file.after, to: file.before, fresh, aside };
      undo.mark(other, turn.id);
      app.store.write(undo.file(other, turn.id), record);
      fs.renameSync(at("x.txt"), at(aside));
      undo.recover();
      during = [read("x.txt"), read(aside), app.store.get(other).undoing];
      if (interrupt) {
        answer = server.request("POST", "/agent", question(next, "hello"));
        await until(() => app.runs.running.get(next)?.folder === project);
      }
      return begin(...args);
    });
    const result = await post("replace", await replacement(post));
    await answer?.finish();
    assert.deepEqual(during, [null, "answer\n", turn.id]);
    assert.deepEqual([result.status, result.json.code], [409, "folder_busy"]);
    assert.equal(copy(), old);
    // The replacement is the only proven copy of x.txt at its normal
    // name until recovery restores the project. Then it can go.
    if (!interrupt) {
      const extra = folders().filter(name => !before.includes(name));
      assert.equal(extra.length, 1);
      assert.equal(read("x.txt", path.join(copies.files, extra[0])), "answer\n");
    }
    assert.equal(undo.steps.size, 0);
    undo.recover();
    assert.deepEqual([read("x.txt"), read(aside), app.store.get(other).undoing], ["answer\n", null, undefined]);
    await app.runs.projects.tidy();
    assert.deepEqual(folders(), before);
  });
}

for (const undoFirst of [true, false]) {
  test(`a replacement copies one complete state when another chat takes changes back ${undoFirst ? "first" : "second"}`, posix, async t => {
    const { app, server, plain, post, copy, ask, read, mine } = await twin(t, { "x.txt": "old\n", "y.txt": "old\n" });
    const other = await newChat(plain);
    const turn = await ask(save({ "x.txt": "answer\n", "y.txt": "answer\n" }, "run"), {}, other);
    fs.renameSync(copy(), copy() + "-away");
    const yes = await replacement(post);
    const { undo, projects: { copies } } = app.runs;
    const hold = Promise.withResolvers(), arrived = Promise.withResolvers(), waiting = Promise.withResolvers();
    const write = undo.write.bind(undo), make = copies.make.bind(copies), quiet = undo.quietBut.bind(undo);
    t.mock.method(undo, "quietBut", step => {
      if (undo.steps.size === 2) waiting.resolve();
      return quiet(step);
    });
    if (undoFirst) {
      t.mock.method(undo, "write", async (chat, id, record, how) => {
        const first = await write(chat, id, record, { ...how, paths: new Set(["x.txt"]) });
        arrived.resolve();
        await hold.promise;
        return [...first, ...await write(chat, id, undo.record(chat, id), { ...how, paths: new Set(["y.txt"]) })];
      });
    } else {
      t.mock.method(copies, "make", async (...args) => {
        arrived.resolve();
        await hold.promise;
        return make(...args);
      });
    }
    const back = () => server.ask("POST", `/agent/chats/${other}/turns/${turn.id}/undo`, { back: true });
    const replace = () => post("replace", yes);
    const first = undoFirst ? back() : replace();
    await Promise.race([arrived.promise, first.then(() => assert.fail("first operation ended before the pause"))]);
    const second = undoFirst ? replace() : back();
    try {
      assert.equal(await Promise.race([waiting.promise.then(() => "waiting"), second.then(() => "finished")]), "waiting");
    } finally {
      hold.resolve();
      await Promise.all([first, second]);
    }
    assert.equal((await first).status, 200);
    assert.equal((await second).status, 200);
    assert.equal(undo.steps.size, 0);
    for (const name of ["x.txt", "y.txt"]) {
      assert.equal(read(name), "old\n");
      assert.equal(mine(name), undoFirst ? "old\n" : "answer\n");
    }
  });
}

for (const stop of [false, true]) {
  test(`a new answer in the project interrupts the copy at the next checkpoint${stop ? " even when stopped" : ""}`, async t => {
    const { app, server, plain, post, copy, project, drivers } = await twin(t);
    const old = copy();
    fs.renameSync(old, old + "-away");
    const other = await newChat(plain);
    const { copies } = app.runs.projects;
    const make = copies.make.bind(copies);
    let answer, interrupted;
    t.mock.method(copies, "make", async (source, title, cancelled, valid) => {
      answer = server.request("POST", "/agent", question(other, "hello"));
      await until(() => app.runs.running.get(other)?.folder === project);
      if (stop) app.runs.stop(other, app.runs.running.get(other).request);
      interrupted = cancelled();
      return make(source, title, cancelled, valid);
    });
    const result = await post("replace", await replacement(post));
    await answer.finish();
    assert.equal(interrupted, true);
    assert.deepEqual([result.status, result.json.code], [409, "folder_busy"]);
    assert.equal(copy(), old);
    assert.equal(app.runs.undo.steps.size, 0);
    assert.equal(drivers.claude.log.length, stop ? 1 : 2);
  });
}

test("revoking access while the replacement waits prevents even the first copy read", async t => {
  const { app, folder, post, copy, plain, project } = await twin(t);
  const old = copy();
  fs.renameSync(old, old + "-away");
  const { undo, projects: { copies } } = app.runs;
  const make = t.mock.method(copies, "make");
  const hold = Promise.withResolvers();
  const previous = undo.reserve(await newChat(plain), project, "", () => hold.promise);
  const request = post("replace", await replacement(post));
  try {
    await until(() => undo.steps.size === 2);
    app.access.removeFolder(folder);
  } finally {
    hold.resolve();
    await previous;
  }
  const result = await request;
  assert.deepEqual([result.status, result.json.code], [409, "folder_gone"]);
  assert.equal(make.mock.callCount(), 0);
  assert.equal(undo.steps.size, 0);
  assert.equal(copy(), old);
});


test("the replacement reports a busy project even when the other chat stops during cleanup", async t => {
  const { app, server, plain, post, copy } = await twin(t);
  const old = copy();
  fs.renameSync(old, old + "-away");
  const other = await newChat(plain);
  const { copies } = app.runs.projects;
  const make = copies.make.bind(copies);
  const drop = copies.drop.bind(copies);
  let running;
  t.mock.method(copies, "make", async (...args) => {
    const made = await make(...args);
    running = server.request("POST", "/agent", question(other, "slow"));
    await until(() => app.runs.running.get(other)?.folder);
    return made;
  });
  t.mock.method(copies, "drop", async (...args) => {
    app.runs.stop(other, app.runs.running.get(other).request);
    await running.finish();
    await until(() => !app.runs.running.has(other));
    return drop(...args);
  });
  const result = await post("replace", await replacement(post));
  assert.equal(copy(), old);
  assert.deepEqual([result.status, result.json.code], [409, "folder_busy"]);
});

test("the signed warning belongs to one chat, browser and uninterrupted grant", async t => {
  const { app, chat, folder, post, copy, plain, server } = await twin(t);
  const other = await newChat(plain);
  await server.ask("POST", "/agent", question(other, "also separate", { own_copy: true }));
  const second = app.store.get(other).twin;
  const first = copy();
  for (const dir of [first, second.folder]) fs.rmSync(dir, { recursive: true });
  const yes = await replacement(post);
  const elsewhere = await (await Browser.make()).approved(app);
  assert.equal((await elsewhere.send(plain, `POST /agent/chats/${chat}/copy/replace`, yes)).status, 409);
  assert.equal((await post("replace", { ...yes, copy: second.id }, other)).status, 409);
  app.access.grant("own");
  assert.equal((await post("replace", yes)).status, 409);
  app.access.grant("all");
  assert.equal((await post("replace", yes)).status, 409);
  const fresh = await replacement(post);
  const busy = await newChat(plain);
  const running = server.request("POST", "/agent", question(busy, "slow"));
  await until(() => app.runs.running.get(busy)?.folder);
  assert.equal(app.runs.tasks.describe(busy).works_in, folder);
  assert.equal((await post("replace", fresh)).json.code, "folder_busy");
  assert.equal(copy(), first);
  app.runs.stop(busy, app.runs.running.get(busy).request);
  await running.finish();
});

test("an unread project message cannot start work in a replacement copy, even alongside a fresh message", async t => {
  const { app, server, chat, post, copy, ask, drivers, browser } = await twin(t);
  const from = await newChat(server);
  await ask("sender", {}, from);
  const sender = { chat: from, place: { access: "folder" }, device: browser.id, timezone: "" };
  const { letters } = app;
  letters.linked = () => 0;
  assert.equal(await letters.send(sender, chat, "OLD COPY"), "soon");
  fs.renameSync(copy(), copy() + "-away");
  assert.equal((await post("replace", await replacement(post))).status, 200);
  letters.linked = () => Date.now() - 60_000;
  await letters.reach(chat);
  assert.equal(drivers.claude.log.length, 2);
  assert.equal(app.runs.running.has(chat), false);
  assert.equal(await letters.send(sender, chat, "slow NEW COPY"), "goes_on");
  await until(() => !app.runs.running.has(chat) && !letters.waking.has(chat));
  assert.equal(drivers.claude.log.length, 3);
  assert.deepEqual(letters.of(chat).map(one => one.text), ["OLD COPY"]);
  const turn = await ask("slow");
  assert.deepEqual(turn.agent_activity.filter(one => one.from_chat).map(one => one.text), ["OLD COPY"]);
  assert.deepEqual(letters.of(chat), []);
});

test("messages written before a copy changed stay quiet across a restart, including older records without a target", async t => {
  const { app, server, plain, user, home, chat, post, copy, ask, browser } = await twin(t);
  const from = await newChat(server);
  await ask("sender", {}, from);
  const sender = { chat: from, place: { access: "folder" }, device: browser.id, timezone: "" };
  app.letters.linked = () => 0;
  await app.letters.send(sender, chat, "LEGACY");
  delete app.letters.of(chat)[0].target;
  const chosen = app.providers.chosen.bind(app.providers);
  t.mock.method(app.providers, "chosen", async (...args) => {
    fs.renameSync(copy(), copy() + "-away");
    assert.equal((await post("replace", await replacement(post))).status, 200);
    return chosen(...args);
  }, { times: 1 });
  await app.letters.send(sender, chat, "IN FLIGHT");
  await app.stop();
  const again = await computer(t, { server: plain, home, userHome: user, letters: { settles: 0 } });
  const { letters } = again.app;
  await letters.reach(chat);
  assert.equal(again.app.store.get(chat).turn_count, 1);
  assert.deepEqual(letters.of(chat).map(one => one.text), ["LEGACY", "IN FLIGHT"]);
  const turn = await ask("slow");
  assert.deepEqual(turn.agent_activity.filter(one => one.from_chat).map(one => one.text), ["LEGACY", "IN FLIGHT"]);
  assert.deepEqual(letters.of(chat), []);
});

test("an older message with no recorded target cannot wake the original after a copy was discarded", async t => {
  const { app, server, plain, user, home, chat, post, ask, browser } = await twin(t);
  const from = await newChat(server);
  await ask("sender", {}, from);
  const sender = { chat: from, place: { access: "folder" }, device: browser.id, timezone: "" };
  app.letters.linked = () => 0;
  await app.letters.send(sender, chat, "OLD COPY");
  delete app.letters.of(chat)[0].target;
  await discard(post);
  await app.letters.send(sender, chat, "slow ORIGINAL");
  await app.stop();
  const again = await computer(t, { server: plain, home, userHome: user, letters: { settles: 0, again: 30 } });
  await until(() => again.app.store.turn(chat, 2)?.status === "completed");
  assert.equal(again.app.store.turn(chat, 2).question, "slow ORIGINAL");
  assert.deepEqual(again.app.letters.of(chat).map(one => one.text), ["OLD COPY"]);
  const turn = await ask("slow");
  assert.deepEqual(turn.agent_activity.filter(one => one.from_chat).map(one => one.text), ["OLD COPY"]);
  assert.deepEqual(again.app.letters.of(chat), []);
});

for (const stage of ["account", "dispatch"]) {
  test(`replacing the copy during a project message's ${stage} check prevents an automatic start`, async t => {
    const { app, server, chat, post, copy, ask, browser } = await twin(t);
    const from = await newChat(server);
    await ask("sender", {}, from);
    const sender = { chat: from, place: { access: "folder" }, device: browser.id, timezone: "" };
    app.letters.linked = () => 0;
    await app.letters.send(sender, chat, "OLD COPY");
    app.letters.linked = () => Date.now() - 60_000;
    const owner = stage === "account" ? app.providers : app.letters;
    const method = stage === "account" ? "seen" : "go";
    const original = owner[method].bind(owner);
    const step = t.mock.method(owner, method, async (...args) => {
      fs.renameSync(copy(), copy() + "-away");
      assert.equal((await post("replace", await replacement(post))).status, 200);
      return original(...args);
    }, { times: 1 });
    const old = copy();
    await app.letters.reach(chat);
    assert.equal(step.mock.callCount(), 1);
    assert.notEqual(copy(), old);
    assert.equal(app.store.get(chat).turn_count, 1);
    assert.deepEqual(app.letters.of(chat).map(one => one.text), ["OLD COPY"]);
  });
}

test("an old message arriving during automatic work on the replacement is reported as kept", async t => {
  const { app, server, chat, post, copy, ask, browser } = await twin(t);
  const from = await newChat(server);
  await ask("sender", {}, from);
  const sender = { chat: from, place: { access: "folder" }, device: browser.id, timezone: "" };
  app.letters.linked = () => Date.now() - 60_000;
  const chosen = app.providers.chosen.bind(app.providers);
  t.mock.method(app.providers, "chosen", async (...args) => {
    fs.renameSync(copy(), copy() + "-away");
    assert.equal((await post("replace", await replacement(post))).status, 200);
    assert.equal(await app.letters.send(sender, chat, "slow NEW COPY"), "goes_on");
    return chosen(...args);
  }, { times: 1 });
  assert.equal(await app.letters.send(sender, chat, "OLD COPY"), "late");
  await until(() => !app.runs.running.has(chat));
  assert.deepEqual(app.letters.of(chat).map(one => one.text), ["OLD COPY"]);
});

test("a paused schedule needs an explicit choice of the replacement copy before it can run again", async t => {
  const { chat, copy, app, folder, post, browser, drivers, last } = await twin(t);
  const id = "a".repeat(32), project = { id: folder, access: "folder" };
  const asked = body => app.api.asked(body);
  const task = await app.planned.create({
    id, chat, project, text: "daily", model_id: "plan:claude:opus",
    when: { every: "once", at: new Date(Date.now() + 3600_000).toISOString() },
  }, browser.id, asked);
  const old = copy();
  fs.renameSync(old, old + "-away");
  assert.equal((await post("replace", await replacement(post))).status, 200);
  assert.notEqual(copy(), old);
  assert.equal(task.enabled, false);
  await assert.rejects(app.planned.runNow(id, "old-click", browser.id), { code: "folder_changed" });
  await assert.rejects(app.planned.change(id, { enabled: true }, browser.id, asked), { code: "folder_changed" });
  assert.equal(app.planned.find(id).enabled, false);
  assert.equal(drivers.claude.log.length, 1);

  await app.planned.change(id, { enabled: true, project: { ...project, again: true } }, browser.id, asked);
  await app.planned.runNow(id, "click-1", browser.id);
  await until(() => app.planned.find(id).runs[0]?.state === "done");
  assert.equal(drivers.claude.log.length, 2);
  assert.equal(last().workspace, copy());
});

test("neither a message on its way nor a schedule waiting for the account can cross a copy replacement", async t => {
  const { app, server, chat, folder, post, copy, drivers, browser } = await twin(t);
  fs.rmSync(copy(), { recursive: true });
  const wait = held(app);
  const message = server.ask("POST", "/agent", question(chat, "pending"));
  await wait.reached;
  const gate = Promise.withResolvers();
  const agree = app.planned.agreed.bind(app.planned);
  t.mock.method(app.planned, "agreed", async read => { await gate.promise; return agree(read); });
  const task = app.planned.create({
    id: "c".repeat(32), chat, text: "pending", when: { every: "daily", time: "08:00" },
    project: { id: folder, access: "folder" }, model_id: "plan:claude:opus",
  }, browser.id, body => app.api.asked(body));
  assert.equal((await post("replace", await replacement(post))).status, 200);
  wait.go();
  gate.resolve();
  await assert.rejects(task, { code: "folder_changed" });
  assert.equal((await message).json.code, "cancelled");
  assert.equal(drivers.claude.log.length, 1);
});

test("discarding a folder copy keeps its only version separately and preserves its own Git data", async t => {
  const { app, chat, post, copy } = await twin(t, {}, save({ "a": "only here" }));
  const shown = (await post("drop", {})).json;
  assert.equal((await post("drop", consent(shown))).status, 200);
  assert.equal(fs.readFileSync(path.join(app.store.get(chat).moved.kept, "a"), "utf8"), "only here");
  const second = await twin(t, {}, "hello", { copied: true, prepare: at => committed(at(".")) });
  // A background maintenance lock would change the confirmed snapshot.
  git(second.copy(), "-c", "maintenance.auto=false", "-c", "gc.auto=0", "commit", "-qm", "only here", "--allow-empty");
  const warning = (await second.post("drop", {})).json;
  assert.equal(warning.git, true);
  assert.equal((await second.post("drop", consent(warning))).status, 200);
  assert.equal(git(archived(second.app), "log", "-1", "--format=%s").trim(), "only here");
});

test("retention: a busy worktree remains attached and the person can retry", async t => {
  const { post, copy, app, chat } = await twin(t, {}, "hello", { prepare: at => committed(at(".")) });
  const shown = await warning(post), folder = copy(), rename = fs.renameSync;
  const stop = t.mock.method(fs, "renameSync", (from, to) => {
    if (from === folder) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return rename(from, to);
  });
  const response = await post("drop", consent(shown));
  assert.deepEqual([response.status, response.json.code], [409, "copy_busy"]);
  assert.equal(app.store.get(chat).twin.folder, folder);
  assert.ok(fs.existsSync(folder));
  stop.mock.restore();
  await discard(post);
});

test("retention: a long discard yields a receipt, polling it never repeats the work", async t => {
  const { post, app } = await twin(t);
  const projects = app.runs.projects, rejoin = projects.rejoin.bind(projects);
  const calls = t.mock.method(projects, "rejoin", async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 2300));
    return rejoin(...args);
  });
  const start = await post("drop", { wait: true });
  assert.equal(start.status, 202);
  assert.match(start.json.check, /^[0-9a-f]{32}$/);
  const done = await post("drop", { check: start.json.check });
  assert.equal(done.json.code, "copy_unsaved");
  assert.equal(calls.mock.callCount(), 1);
});

for (const action of ["take", "undo"]) test("retention: delayed folder save through a second process after " + action, async t => {
  const { app, project, read, take, back, changes } = await twin(t, { "a.txt": "base" }, save({ "a.txt": "next" }));
  if (action === "undo") await take();
  const flush = await editor(t, path.join(project, "a.txt"));
  if (action === "undo") await back((await changes()).taken.id);
  else await take();
  await flush();
  assert.equal(read("a.txt"), action === "undo" ? "base" : "next");
  const home = path.dirname(app.store.dir);
  const late = () => fs.readdirSync(home, { recursive: true, withFileTypes: true })
    .some(entry => entry.isFile() && fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8") === "late");
  assert.ok(late());
  const copies = app.runs.projects.copies;
  for (const { slot, name, record } of backups(copies.recovery(), "exchange")) {
    assert.match(name, /^shop - /);
    fs.writeFileSync(path.join(slot, "record.json"), JSON.stringify({ ...record, saved: 1 }));
  }
  await copies.tidy(new Set([...app.store.chats.values()].flatMap(chat => chat.twin ? [chat.twin.id] : [])));
  assert.ok(late());
});

test("retention: confirmed discard of more than 300 drafts keeps the entire folder", async t => {
  const { post, copy, app, chat } = await twin(t);
  const folder = copy();
  for (let i = 0; i < 301; i++) fs.writeFileSync(path.join(folder, "file" + i), "unique " + i);
  const discard = async body => {
    let answer = await post("drop", { ...body, wait: true });
    while (answer.status === 202) answer = await post("drop", { check: answer.json.check });
    return answer;
  };
  const preview = (await discard({})).json;
  assert.equal(preview.files, 301);
  assert.equal(preview.whole, true);
  const done = await discard(consent(preview));
  assert.equal(done.status, 200);
  assert.equal(app.store.get(chat).twin, undefined);
  const root = app.runs.projects.copies.recovery();
  const { files } = backup(root, "copy");
  for (let i = 0; i < 301; i++) assert.equal(fs.readFileSync(path.join(files, "file" + i), "utf8"), "unique " + i);
});

for (const action of ["take", "undo"]) test("archive: an open folder file outlives a clock adjustment after " + action, async t => {
  const { app, chat, project, take, back, changes } = await twin(t, { "a.txt": "base" }, save({ "a.txt": "next" }));
  if (action === "undo") await take();
  const flush = await editor(t, path.join(project, "a.txt"));
  if (action === "undo") await back((await changes()).taken.id);
  else await take();
  const { uptime } = await import("node:os");
  const later = Date.now() + (uptime() + 172800) * 1000;
  t.mock.method(Date, "now", () => later);
  const copies = app.runs.projects.copies;
  await copies.tidy(new Set([app.store.get(chat).twin.id]));
  await flush();
  const root = copies.recovery();
  assert.ok(fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .some(e => e.isFile() && fs.readFileSync(path.join(e.parentPath, e.name), "utf8") === "late"));
});

test("compatibility: two clicks from a page without receipts share a pending merge", async t => {
  const { app, chat, post } = await twin(t);
  const gate = Promise.withResolvers();
  let calls = 0;
  t.mock.method(app.runs.projects, "merge", async () => {
    calls++;
    await gate.promise;
    return { branch: "work", into: "main", files: 1 };
  });
  const shown = { branch: "work", commit: "a".repeat(40), open: 1, seen: "b".repeat(64), into: "main", head: "c".repeat(40) };
  const first = post("merge", { shown });
  await until(() => calls > 0);
  const next = post("merge", { shown });
  await new Promise(resolve => setTimeout(resolve, 150));
  gate.resolve();
  const results = await Promise.all([first, next]);
  assert.deepEqual(results.map(r => r.status), [200, 200], chat);
  assert.equal(calls, 1);
});

test("compatibility: a page without receipts hears that a long merge goes on, and then its outcome", async t => {
  const { app, post } = await twin(t);
  app.api.oldPageMs = 100;
  const gate = Promise.withResolvers();
  let calls = 0;
  t.mock.method(app.runs.projects, "merge", async () => {
    calls++;
    await gate.promise;
    throw Object.assign(new Error("merge_conflict"), { code: "merge_conflict", files: ["a.txt"] });
  });
  const shown = { branch: "work", commit: "a".repeat(40), open: 1, seen: "b".repeat(64), into: "main", head: "c".repeat(40) };
  const waits = await post("merge", { shown });
  assert.deepEqual([waits.status, waits.json.code], [409, "merge_pending"]);
  gate.resolve();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await post("merge", { shown })).json.code, "merge_conflict");
  assert.equal(calls, 1);
  assert.equal((await post("merge", { shown })).json.code, "merge_conflict");
  assert.equal(calls, 2, "only the outcome nobody heard of is kept");
});

test("compatibility: a page without receipts can discard a copy that takes long to check", async t => {
  const { app, chat, post } = await twin(t);
  app.api.oldPageMs = 100;
  const gate = Promise.withResolvers(), { projects } = app.runs, rejoin = projects.rejoin.bind(projects);
  const slow = t.mock.method(projects, "rejoin", async (...args) => { await gate.promise; return rejoin(...args); });
  assert.equal((await post("drop", {})).json.code, "folder_busy");
  gate.resolve();
  const shown = await until(async () => { const { json } = await post("drop", {}); return json.code === "copy_unsaved" && json; });
  slow.mock.restore();
  app.api.oldPageMs = 10_000;
  assert.equal((await post("drop", consent(shown))).status, 200);
  assert.equal(app.store.get(chat).twin, undefined);
});

test("compatibility: a list still being checked goes only to a page that asks for it", async t => {
  const { app, chat, server, changes } = await twin(t, {}, "hello", { prepare: at => committed(at(".")) });
  const gate = Promise.withResolvers();
  t.mock.method(app.runs.projects, "changes", () => gate.promise);
  const pending = (await server.ask("GET", `/agent/chats/${chat}/changes?preview=1`)).json;
  const old = changes();
  assert.equal(await Promise.race([old, new Promise(resolve => setTimeout(resolve, 1500, "waits"))]), "waits");
  gate.resolve({ files: [], own: true });
  assert.deepEqual(await old, { files: [], own: true });
  assert.equal(pending.checking, true);
  assert.equal(pending.delivery, undefined);
  assert.equal(pending.tree, undefined);
  assert.deepEqual(pending.files, []);
});

async function recovery(server, body = {}) {
  const post = data => server.ask("POST", "/recovery", data);
  let reply = await post({ wait: true, ...body });
  while (reply.status === 202) reply = await post({ check: reply.json.check });
  return reply;
}

test("backups: an approved browser learns how much there is, and where on a click", async t => {
  const { server, plain, app, chat, post, read } = await twin(t, {}, save({ "a.txt": "my draft" }));
  await discard(post);
  assert.equal(read("a.txt", app.store.get(chat).moved.kept), "my draft");
  const shown = (await recovery(server)).json, root = app.runs.projects.copies.recovery();
  assert.deepEqual([shown.count, shown.places.length], [1, 1]);
  assert.ok(shown.bytes >= 8 && shown.first > 0 && shown.last >= shown.first);
  assert.ok(!JSON.stringify(shown).includes(root));
  const seen = [], open = shown.places[0].id;
  app.api.show = async dir => { seen.push(dir); };
  assert.deepEqual((await recovery(server, { open, here: true })).json, { status: "success", path: root, open: true });
  // From a phone nothing opens on a computer nobody sits at.
  assert.deepEqual((await recovery(server, { open })).json, { status: "success", path: root, open: false });
  assert.deepEqual(seen, [root]);
  // The page never names a place of its own.
  assert.equal((await recovery(server, { open: root, here: true })).status, 422);
  assert.equal((await recovery(server, { open: "0".repeat(32), here: true })).status, 404);
  assert.notEqual((await recovery(plain, { open, here: true })).status, 200);
  assert.deepEqual(seen, [root]);
  const { name, files } = backup(root, "copy");
  assert.match(name, /^shop - \d{4}-\d\d-\d\d \d\d\.\d\d - .+ - [0-9a-f]{8}$/);
  assert.equal(fs.readFileSync(path.join(files, "a.txt"), "utf8"), "my draft");
  assert.ok(fs.readdirSync(root).some(one => /^(?:Read me|Lies mich)\.txt$/.test(one)));
});

test("backups: every page hears that they have grown, and any page may put that away", async t => {
  const { server, plain, app, post } = await twin(t, {}, save({ "a.txt": "my draft" }));
  await discard(post);
  const { copies } = app.runs.projects, big = path.join(backup(copies.recovery(), "copy").files, "big");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, 11 * 1024 ** 3);
  const stream = app.runs.tasks.follow(), next = async () => JSON.parse(/^data: (.*)$/m.exec((await stream.next()).value)[1]);
  assert.equal((await next()).saved, undefined);
  // A look the person asked for says it at once.
  await recovery(server);
  const { saved } = await next();
  assert.ok(saved.bytes > 11 * 1024 ** 3);
  assert.equal((await plain.ask("POST", "/recovery", { later: true })).status, 200);
  assert.deepEqual(await next(), { strain: null, tasks: [], gone: [] });
  await recovery(server);
  assert.equal(app.runs.tasks.saved, null);
  stream.leave();
});

test("backups: nothing of them is ever deleted, and the person may do it", async t => {
  const { server, app, chat, post } = await twin(t);
  await discard(post);
  const { copies } = app.runs.projects, { slot } = backup(copies.recovery(), "copy");
  for (const body of [{ release: "d".repeat(32) }, { release: true }]) await recovery(server, body);
  await copies.tidy(new Set(), new Set(), Date.now() + 400 * 86400000);
  assert.ok(fs.existsSync(slot));
  fs.rmSync(slot, { recursive: true });
  await copies.tidy(new Set());
  const { status, json } = await recovery(server);
  assert.deepEqual([status, json.count, json.bytes], [200, 0, 0]);
  assert.equal(app.store.get(chat).twin, undefined);
});

test("backups: a merge puts what it replaced beside the others", async t => {
  const { app, server, post, changes, project } = await twin(t, {}, save({ "a.txt": "next\n" }), { prepare: at => {
    committed(at("."));
    git(at("."), "config", "user.name", "Test");
    git(at("."), "config", "user.email", "t@example.org");
  } });
  const merged = await post("merge", { shown: (await changes()).tree });
  assert.equal(merged.status, 200, JSON.stringify(merged.json));
  const saved = (await recovery(server)).json;
  assert.deepEqual([saved.count, saved.places.length], [1, 1]);
  const { files, record } = backup(app.runs.projects.copies.recovery(), "merge");
  assert.equal(fs.readFileSync(path.join(files, "a.txt"), "utf8"), lines());
  assert.ok(record.title);
  assert.ok(!fs.readdirSync(path.join(project, ".git")).some(name => name.startsWith("consens-")));
});

test("storage: discard with a staged draft in a self-contained repository", async t => {
  const { post, copy, app } = await twin(t, {}, "hello", { copied: true, prepare: at => committed(at(".")) });
  fs.writeFileSync(path.join(copy(), "a.txt"), "staged");
  git(copy(), "add", "a.txt");
  fs.writeFileSync(path.join(copy(), "a.txt"), "working");
  await discard(post);
  const root = app.runs.projects.copies.recovery();
  const saved = backup(root, "copy").files;
  assert.equal(git(saved, "show", ":a.txt"), "staged");
  assert.equal(fs.readFileSync(path.join(saved, "a.txt"), "utf8"), "working");
});

test("repeat: the same request after a completed merge reports the outcome without another write", async t => {
  const { project, post, changes, write, read } = await twin(t, {}, save({ "a.txt": "next\n" }), { prepare: at => {
    committed(at("."));
    git(at("."), "config", "user.name", "Test");
    git(at("."), "config", "user.email", "t@example.org");
  } });
  let list;
  await until(async () => !(list = await changes()).checking);
  const old = () => post("merge", { shown: list.tree });
  const result = await old();
  assert.equal(result.status, 200);
  const head = git(project, "rev-parse", "HEAD");
  write("a.txt", "later");
  const reply = await old();
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.json, result.json);
  assert.equal(read("a.txt"), "later");
  assert.equal(git(project, "rev-parse", "HEAD"), head);
  git(project, "commit", "-qam", "another");
  assert.equal((await old()).json.code, "merge_moved");
});

test("repeat: discard keeps the repository inside an ignored folder intact", async t => {
  const { post, app, copy } = await twin(t, {}, "hello", { prepare: at => committed(at(".")) });
  const nested = path.join(copy(), "dist", "demo");
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, "file"), "nested");
  committed(nested);
  await discard(post);
  assert.equal(git(path.join(archived(app), "dist", "demo"), "show", "HEAD:file"), "nested");
});

for (const state of ["merge", "staged"]) test("repeat: keep external working data intact during " + state, async t => {
  const { post, copy } = await twin(t, {}, "hello", { prepare: at => committed(at(".")) });
  const folder = copy(), dir = git(folder, "rev-parse", "--absolute-git-dir").trim();
  if (state === "merge") fs.writeFileSync(path.join(dir, "MERGE_HEAD"), git(folder, "rev-parse", "HEAD"));
  else {
    fs.writeFileSync(path.join(folder, "a.txt"), "staged");
    git(folder, "add", "a.txt");
    fs.writeFileSync(path.join(folder, "a.txt"), "saved");
  }
  const offer = await warning(post);
  assert.equal(offer.git, true);
  assert.equal((await post("drop", consent(offer))).json.code, "copy_uncertain");
  assert.equal(copy(), folder);
  if (state === "staged") {
    assert.equal(git(folder, "show", ":a.txt"), "staged");
    assert.equal(fs.readFileSync(path.join(folder, "a.txt"), "utf8"), "saved");
  } else assert.ok(fs.existsSync(path.join(dir, "MERGE_HEAD")));
});

for (const why of ["discard", "capacity", "age"]) test("capacity: an ignored file can move at the chat limit, " + why, async t => {
  const { app, chat, post, copy } = await twin(t, { ".gitignore": "__pycache__/\n" }, "hello", { prepare: at => committed(at(".")) });
  const { projects } = app.runs;
  const dir = path.join(copy(), "__pycache__");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "draft.pyc"), "personal");
  for (let i = 0; i < MOST_TWINS - 1; i++) {
    app.store.save({ ...app.store.get(chat), id: i.toString(16).padStart(32, "f"), twin: { id: "0".repeat(16), folder: "/none", at: "" } });
  }
  assert.equal(projects.full, "copies_full");
  const idle = id => id === chat;
  if (why === "discard") await discard(post);
  if (why === "capacity") await projects.spare(idle, async () => {});
  if (why === "age") await projects.outdated(idle, async () => {}, Date.now() + 4 * 86400000);
  assert.equal(app.store.get(chat).twin, undefined);
  assert.notEqual(projects.full, "copies_full");
  assert.equal(fs.readFileSync(path.join(archived(app), "__pycache__", "draft.pyc"), "utf8"), "personal");
});
