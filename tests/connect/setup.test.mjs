/** What a project wants done in each new worktree: only after a yes to its very words, once for each, and its model hears how it stands. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { setupOf } from "../../connect/setup.mjs";
import { computer, granted, newChat, question, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const git = (folder, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args], { cwd: folder, stdio: "pipe" }).toString().trim();
const script = (command, more = {}) => JSON.stringify({ scripts: [{ name: "Dev", command: "npm run dev" }, { name: "Setup", command, runOnWorktreeCreate: true, ...more }] });

async function place(t, command, more, options) {
  const made = await granted(t, options), { app, server, browser, folder, project, drivers } = made;
  fs.writeFileSync(path.join(project, "a.txt"), "one\n");
  fs.writeFileSync(path.join(project, ".gitignore"), "packages\nnode_modules\n");
  if (command) fs.writeFileSync(path.join(project, "t3.json"), script(command, more));
  git(project, "init", "-q", "-b", "main");
  git(project, "add", ".");
  git(project, "commit", "-qm", "start");
  const say = (chat, text, extra = { own_copy: true }) => browser.send(server, "POST /agent", question(chat, text, { project: { id: folder, access: "folder" }, ...extra }));
  /** Writes it, and answers what is asked before the AI begins. */
  const asked = async (chat, text, action, extra) => {
    const answer = say(chat, text, extra), run = await until(() => app.runs.running.get(chat)?.holds.hold && app.runs.running.get(chat)), { hold } = run.holds;
    assert.equal(app.runs.decide(chat, run.request, hold.id, { action }), "");
    await answer;
    return hold;
  };
  const read = (chat, name) => { try { return fs.readFileSync(path.join(app.store.get(chat).twin.folder, name), "utf8"); } catch { return null; } };
  const last = () => drivers.claude.log.at(-1).text;
  const step = async (chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.at(-1).agent_activity.find(({ id }) => id.includes("setup-"));
  return { ...made, say, asked, read, last, step };
}

test("the command stands in consens.json or t3.json, and nothing odd counts as one", posix, (t) => {
  const dir = tempDir(t), put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  assert.equal(setupOf(dir), null);
  put("t3.json", script("npm ci", { async: false }));
  assert.deepEqual(setupOf(dir), { command: "npm ci", waits: true });
  put("consens.json", "{ not json");
  assert.deepEqual(setupOf(dir), { command: "npm ci", waits: true });
  put("consens.json", script("  make setup "));
  assert.deepEqual(setupOf(dir), { command: "make setup", waits: false });
  put("consens.json", script("x".repeat(5000)));
  assert.equal(setupOf(dir), null, "what cannot be shown whole does not run, nor another one in its place");
  fs.rmSync(path.join(dir, "consens.json"));
  fs.renameSync(path.join(dir, "t3.json"), path.join(dir, "far.json"));
  fs.symlinkSync("far.json", path.join(dir, "t3.json"));
  assert.equal(setupOf(dir), null);
  fs.rmSync(path.join(dir, "t3.json"));
  put("t3.json", '\uFEFF{ // ours\n "scripts": [{ "command": "echo \\"a // b,]\\"", /* each */ "runOnWorktreeCreate": true, },], }');
  assert.deepEqual(setupOf(dir), { command: 'echo "a // b,]"', waits: false }, "with comments and commas, as T3 Code reads it");
});

test("a yes runs it once in the new worktree, with where the project is, and a yes for good holds for the next chat", posix, async (t) => {
  const { app, server, project, asked, say, read, last, step } = await place(t, 'printf "%s|%s|%s" "$PWD" "$CONSENS_PROJECT_ROOT" "$T3CODE_WORKTREE_PATH" >> packages', { async: false });
  const chat = await newChat(server), hold = await asked(chat, "hello", "always");
  assert.deepEqual([hold.access.kind, hold.access.setup], ["command", true]);
  assert.equal(hold.access.folder, path.basename(project));
  const { folder } = app.store.get(chat).twin, done = `${folder}|${project}|${folder}`;
  assert.equal(read(chat, "packages"), done);
  assert.match(last(), /has run without an error/);
  const { name, status, exit_code: code } = await step(chat);
  assert.deepEqual([name, status, code], ["vm_exec", "succeeded", 0]);
  assert.ok(!app.runs.ran({ turn: app.store.turn(chat, 1) }).some(({ text }) => text.includes("packages")), "what it made is not listed as the work of the AI");
  assert.equal(app.store.get(chat).allowed?.commands, undefined, "the AI itself may not run it for that");
  await say(chat, "and more", {});
  assert.equal(read(chat, "packages"), done);
  assert.doesNotMatch(last(), /setup command/);
  const next = await newChat(server);
  await say(next, "hello");
  assert.ok(read(next, "packages"));
  // Another command is another question.
  fs.writeFileSync(path.join(project, "t3.json"), script("touch packages", { async: false }));
  await asked(await newChat(server), "hello", "deny");
});

test("Full Auto keeps the setup choice separate for every new command", posix, async t => {
  const { folder, server, asked, read, project } = await place(t, "echo first", { async: false });
  const choice = { own_copy: true, project: { id: folder, access: "all", consent: 2, follow_auto: true } };
  for (const command of ["echo first", "echo second"]) {
    fs.writeFileSync(path.join(project, "t3.json"), script(command, { async: false }));
    const chat = await newChat(server);
    const hold = await asked(chat, "hello", "deny", choice);
    assert.deepEqual([hold.access.command, hold.access.setup, hold.auto], [command, true, undefined]);
    assert.equal(read(chat, "packages"), null);
  }
});

test("without a yes the AI begins without it and knows", posix, async (t) => {
  const { server, asked, say, read, last } = await place(t, "touch packages", { async: false }), chat = await newChat(server);
  await asked(chat, "hello", "deny");
  assert.equal(read(chat, "packages"), null);
  assert.match(last(), /did not run in this new worktree, because the person has not said yes to it/);
  await say(chat, "and more", {});
  assert.doesNotMatch(last(), /setup command/, "nobody is asked twice about one worktree");
});

test("the AI hears why it failed, and the step shows it", posix, async (t) => {
  const { server, drivers, asked, say, last, step } = await place(t, "echo no such package; exit 3", { async: false }), chat = await newChat(server);
  await asked(chat, "hello", "continue");
  const { status, output, exit_code: code } = await step(chat), turn = async () => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.at(-1);
  assert.deepEqual([status, output.trim(), code], ["failed", "no such package", 3]);
  assert.deepEqual([(await turn()).agent_failure?.code, drivers.claude.log.length], ["setup_failed", 0], "the AI does not begin where the project waits for its command");
  await say(chat, "all the same", {});
  assert.equal((await turn()).status, "completed");
  assert.match(last(), /failed with exit code 3.*no such package/s);
  await say(chat, "and more", {});
  assert.doesNotMatch(last(), /setup command/);
});

test("one that failed beside the AI stops nothing", posix, async (t) => {
  const { app, server, asked, say, last } = await place(t, "exit 3"), chat = await newChat(server);
  await asked(chat, "hello", "continue");
  await until(() => !app.setups.busy);
  assert.match(last(), /runs now|failed with exit code 3/);
  await say(chat, "and more", {});
});

test("what it left running ends with the worktree", posix, async (t) => {
  const { app, server, asked, read } = await place(t, "sleep 300 & echo $! > packages", { async: false }), chat = await newChat(server);
  await asked(chat, "hello", "continue");
  const pid = Number(read(chat, "packages")), { twin } = app.store.get(chat);
  process.kill(pid, 0);
  assert.equal(app.setups.busy, false);
  await app.setups.end(twin.id);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
});

test("cut off with the program it is not begun a second time, and the AI hears of it", posix, async (t) => {
  const made = await place(t, "echo x >> packages; sleep 60"), { app, server, asked, home, user } = made, chat = await newChat(server);
  await asked(chat, "hello", "continue");
  await until(() => made.read(chat, "packages"));
  const { folder } = app.store.get(chat).twin;
  await app.stop();
  const next = await computer(t, { server, home, userHome: user });
  const turn = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.at(-1);
  assert.equal(turn.agent_activity.find(({ id }) => id.includes("setup-")).status, "cancelled");
  await made.browser.send(server, "POST /agent", question(chat, "go on", { project: { id: made.folder, access: "folder" } }));
  assert.match(next.drivers.claude.log.at(-1).text, /was cut off when the app on this computer ended/);
  assert.equal(fs.readFileSync(path.join(folder, "packages"), "utf8"), "x\n");
});

test("it begins as in a terminal of the person's own", { skip: !fs.existsSync("/bin/bash") }, async (t) => {
  const home = tempDir(t);
  fs.writeFileSync(path.join(home, ".bash_profile"), "packed() { echo packed > packages; }\n");
  const { server, asked, read, step } = await place(t, "packed", { async: false }, { hosts: { setups: { env: { PATH: process.env.PATH, HOME: home, SHELL: "/bin/bash" } } } }), chat = await newChat(server);
  await asked(chat, "hello", "continue");
  assert.deepEqual([read(chat, "packages"), (await step(chat)).output || ""], ["packed\n", ""]);
});

test("a yes for good also holds for several answers in a chat with a worktree of its own", posix, async (t) => {
  const { app, server, asked, say, project } = await place(t, 'printf "%s" "$CONSENS_PROJECT_ROOT" > packages', { async: false }), chat = await newChat(server);
  await asked(chat, "hello", "always");
  await say(chat, "both", { models: ["plan:claude:opus", "plan:chatgpt:gpt-test"].map((model_id) => ({ model_id, reasoning_effort: "default" })) });
  const copies = [...app.store.chats.values()].filter(({ copy }) => copy);
  assert.equal(copies.length, 2);
  for (const { folder } of copies) assert.equal(fs.readFileSync(path.join(folder, "packages"), "utf8"), project);
});

test("one that is stopped while the shell still reads the person's settings does not begin", { skip: !fs.existsSync("/bin/bash") }, async (t) => {
  const home = tempDir(t), { app, server, say, read } = await place(t, "touch packages", { async: false }), chat = await newChat(server), { setups } = app.runs;
  setups.env = { ...setups.env, SHELL: "/bin/bash", HOME: home };
  setups.search = async () => process.env.PATH;
  fs.writeFileSync(path.join(home, ".bash_profile"), `touch "${home}/reads"\nfor i in 1 2 3 4 5 6 7 8 9 10; do sleep 0.1; done\n`);
  const answer = say(chat, "hello"), run = await until(() => app.runs.running.get(chat)?.holds.hold && app.runs.running.get(chat));
  assert.equal(app.runs.decide(chat, run.request, run.holds.hold.id, { action: "continue" }), "");
  await until(() => fs.existsSync(path.join(home, "reads")));
  app.runs.stop(chat, run.request);
  await answer;
  await new Promise((resolve) => { setTimeout(resolve, 1500); });
  assert.equal(read(chat, "packages"), null);
});

test("by default the AI begins meanwhile, and the step ends when the command does, also after the answer", posix, async (t) => {
  const { app, server, asked, read, last, step } = await place(t, "while [ ! -e go ]; do sleep 0.05; done; rm go; touch packages"), chat = await newChat(server);
  await asked(chat, "hello", "continue");
  assert.match(last(), /runs now, begun by the app.*while the process \d+ lives/s);
  assert.deepEqual([(await step(chat)).status, app.idle], ["running", false]);
  fs.writeFileSync(path.join(app.store.get(chat).twin.folder, "go"), "");
  await until(() => read(chat, "packages") !== null && !app.setups.busy);
  await until(async () => (await step(chat)).status === "succeeded");
});

test("it ends with its chat, and what it wrote until then goes along", posix, async (t) => {
  const { app, server, asked } = await place(t, "mkdir node_modules; touch node_modules/one; sleep 60"), chat = await newChat(server);
  await asked(chat, "hello", "continue");
  const { twin } = app.store.get(chat), { pid } = app.setups.of(twin.id);
  // What the answer itself left would keep the folder.
  fs.rmSync(path.join(twin.folder, "ergebnis.csv"));
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.folder_kept, false);
  assert.equal(fs.existsSync(twin.folder), false);
  assert.throws(() => process.kill(pid, 0));
});

test("a project without such a command asks nothing, and a worktree begins with the branch that was chosen", posix, async (t) => {
  const { app, server, browser, folder, project, say, read } = await place(t), chat = await newChat(server);
  git(project, "checkout", "-q", "-b", "side");
  fs.writeFileSync(path.join(project, "a.txt"), "side\n");
  git(project, "commit", "-qam", "side");
  git(project, "checkout", "-q", "main");
  const { json } = await browser.send(server, `POST /access/folders/${folder}/branches`, {});
  assert.deepEqual(json, { branches: { current: "main", first: "main", names: ["side"] } });
  assert.equal((await say(chat, "hello", { base: "side" })).status, 422, "only a chat with a worktree has one");
  await say(chat, "hello", { own_copy: true, base: "side" });
  assert.deepEqual([read(chat, "a.txt"), app.store.get(chat).base], ["side\n", undefined]);
  assert.equal((await server.ask("GET", `/agent/chats/${chat}/changes`)).json.tree.into, "main");
});

test("without a choice it begins with the server's main branch, and a chosen one that is gone is told of", posix, async (t) => {
  const { app, server, browser, folder, project, drivers, say, read } = await place(t), away = tempDir(t);
  git(away, "init", "-q", "--bare", "-b", "main");
  git(project, "remote", "add", "origin", away);
  git(project, "push", "-q", "-u", "origin", "main");
  git(project, "remote", "set-head", "origin", "main");
  git(project, "checkout", "-q", "-b", "side");
  fs.writeFileSync(path.join(project, "a.txt"), "side\n");
  git(project, "commit", "-qam", "side");
  const { json } = await browser.send(server, `POST /access/folders/${folder}/branches`, {});
  assert.deepEqual(json, { branches: { current: "side", first: "main", names: ["main"] } });
  const chat = await newChat(server), next = await newChat(server);
  await say(chat, "hello");
  assert.equal(read(chat, "a.txt"), "one\n");
  await say(next, "hello", { own_copy: true, base: "side" });
  assert.equal(read(next, "a.txt"), "side\n");
  const last = await newChat(server), before = drivers.claude.log.length;
  await say(last, "hello", { own_copy: true, base: "gone" });
  assert.deepEqual([(await server.ask("GET", `/bookmarks/${last}/conversation`)).json.turns.at(-1).agent_failure?.code, drivers.claude.log.length, app.store.get(last).twin], ["base_gone", before, undefined]);
  await say(last, "again");
  assert.equal(read(last, "a.txt"), "one\n");
});

test("a worktree whose folder somebody deleted comes back with the next message, and a chat that branches off begins with its commits", posix, async (t) => {
  const { app, server, say, read, last } = await place(t), chat = await newChat(server);
  await say(chat, "hello");
  const { folder } = app.store.get(chat).twin;
  fs.writeFileSync(path.join(folder, "b.txt"), "two\n");
  git(folder, "add", ".");
  git(folder, "commit", "-qm", "two");
  const branch = git(folder, "branch", "--show-current"), { json } = await server.ask("POST", `/agent/chats/${chat}/branch`, {});
  fs.rmSync(folder, { recursive: true });
  await say(chat, "go on", {});
  assert.deepEqual([read(chat, "b.txt"), git(app.store.get(chat).twin.folder, "branch", "--show-current")], ["two\n", branch]);
  assert.match(last(), /folder of this chat's worktree is missing, so it has a new one\. What was committed on .* is in it/);
  await say(json.chat_id, "go on", {});
  assert.equal(read(json.chat_id, "b.txt"), "two\n");
  assert.notEqual(git(app.store.get(json.chat_id).twin.folder, "branch", "--show-current"), branch);
  assert.match(last(), new RegExp(`begins with what is committed on .*${branch}`));
  const { from } = app.runs.projects.copies.get(app.store.get(json.chat_id).twin.id).tree;
  assert.deepEqual([from.name, from.commit], ["main", git(app.store.get(json.chat_id).twin.folder, "rev-parse", "HEAD")], "and it goes where the other one was to go");
});
