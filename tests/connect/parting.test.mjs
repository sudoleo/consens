/** Worktrees whose chat goes, and branches that go into the project: nothing somebody made may go along, and nothing comes without a yes. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { lockFor } from "../../connect/contained.mjs";
import { gitOf } from "../../connect/folder.mjs";
import { Holds } from "../../connect/holds.mjs";
import { checkoutText } from "./git_text.mjs";
import { granted, newChat, question, tempDir, until } from "./helpers.mjs";

const git = (folder, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args], { cwd: folder, stdio: "pipe" }).toString().trim();
const DAY = 24 * 60 * 60_000;

/** A project in Git, and in it a chat with a worktree of its own. */
async function planted(t, options = {}) {
  const made = await granted(t, { letters: { settles: 0, again: 30 }, ...options }), { app, server, browser, folder, project } = made;
  fs.writeFileSync(path.join(project, "a.txt"), "one\n");
  git(project, "init", "-q", "-b", "main");
  // The app commits here itself, also on a machine whose Git knows no name.
  git(project, "config", "user.name", "T");
  git(project, "config", "user.email", "t@example.org");
  git(project, "add", ".");
  git(project, "commit", "-qm", "start");
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project: { id: folder, access: "all" }, ...more }));
  const chat = await newChat(server);
  await say(chat, "hello", { own_copy: true });
  const { twin } = app.store.get(chat);
  assert.ok(app.runs.projects.planted(twin.id));
  const rests = () => fs.readdirSync(app.runs.projects.copies.files).filter((name) => /saved files|gesicherte Dateien/.test(name)).map((name) => path.join(app.runs.projects.copies.files, name));
  return { ...made, say, chat, twin, rests, remove: () => server.ask("DELETE", `/chats/${chat}`), branches: () => git(project, "for-each-ref", "--format=%(refname:short)", "refs/heads") };
}

test("a worktree without anything of its own goes with its chat, and so does its branch", async (t) => {
  const { app, twin, remove, branches } = await planted(t);
  assert.deepEqual((await remove()).json, { status: "success", folder_kept: false });
  assert.deepEqual([fs.existsSync(twin.folder), branches(), app.runs.projects.copies.abandoned()], [false, "main", []]);
});

test("what was committed in it stays on its branch when the chat is deleted", async (t) => {
  const { twin, project, remove, branches } = await planted(t);
  const branch = git(twin.folder, "branch", "--show-current");
  fs.writeFileSync(path.join(twin.folder, "a.txt"), "two\n");
  git(twin.folder, "commit", "-qam", "two");
  assert.equal((await remove()).json.folder_kept, false);
  assert.deepEqual([fs.existsSync(twin.folder), branches(), git(project, "show", `${branch}:a.txt`)], [false, `${branch}\nmain`, "two"]);
});

test("what nobody has committed outlives the chat, and later the folder goes with these files put aside", async (t) => {
  const { app, twin, project, remove, rests, branches } = await planted(t);
  const { projects } = app.runs, later = (days) => projects.outdated(() => true, async () => {}, Date.now() + days * DAY);
  fs.writeFileSync(path.join(twin.folder, "new.txt"), "only here");
  fs.rmSync(path.join(twin.folder, "a.txt"));
  assert.equal((await remove()).json.folder_kept, true);
  assert.equal(fs.readFileSync(path.join(twin.folder, "new.txt"), "utf8"), "only here");
  // A start of the program takes nothing of it.
  await projects.tidy();
  await later(2);
  assert.ok(fs.existsSync(twin.folder));
  await later(4);
  assert.deepEqual([fs.existsSync(twin.folder), rests().length, branches(), git(project, "worktree", "list").split("\n").length], [false, 1, "main", 1]);
  assert.deepEqual([fs.readFileSync(path.join(rests()[0], "new.txt"), "utf8"), fs.readFileSync(path.join(rests()[0], "deleted-files.txt"), "utf8")], ["only here", "a.txt\n"]);
});

test("a worktree nobody has a chat for and whose folder somebody deleted leaves nothing in Git", async (t) => {
  const { app, twin, project, remove, branches } = await planted(t);
  fs.writeFileSync(path.join(twin.folder, "new.txt"), "only here");
  await remove();
  fs.rmSync(twin.folder, { recursive: true });
  await app.runs.projects.tidy();
  // Somebody can have moved it, and Git still has to know it then.
  assert.deepEqual([git(project, "worktree", "list").split("\n").length, fs.readdirSync(app.runs.projects.copies.dir).length], [2, 1]);
  await app.runs.projects.tidy(Date.now() + 31 * DAY);
  assert.deepEqual([git(project, "worktree", "list").split("\n").length, branches(), fs.readdirSync(app.runs.projects.copies.dir)], [1, "main", []]);
});

test("a chat whose worktree somebody deleted leaves nothing in Git", async (t) => {
  const { app, twin, project, remove, branches } = await planted(t);
  fs.rmSync(twin.folder, { recursive: true });
  assert.equal((await remove()).json.folder_kept, false);
  assert.deepEqual([git(project, "worktree", "list").split("\n").length, branches(), app.runs.projects.copies.abandoned()], [1, "main", []]);
});

test("what an answer beside others left open is found again although the worktree it began from is gone", async (t) => {
  const { app, chat, say, remove, project, rests } = await planted(t), { projects } = app.runs;
  await say(chat, "both", { models: ["plan:claude:opus", "plan:chatgpt:gpt-test"].map((model_id) => ({ model_id, reasoning_effort: "default" })) });
  const [first, second] = [...app.store.chats.values()].filter(({ copy }) => copy);
  fs.rmSync(path.join(second.folder, "ergebnis.csv"), { force: true });
  fs.writeFileSync(path.join(first.folder, "new.txt"), "only here");
  await remove();
  const [left] = projects.copies.abandoned();
  assert.deepEqual([left.id, projects.copies.get(left.id).project], [first.copy, project]);
  for (let day = 4; day < 12; day += 1) await projects.outdated(() => true, async () => {}, Date.now() + day * DAY);
  assert.deepEqual([projects.copies.abandoned(), fs.existsSync(first.folder)], [[], false]);
  assert.ok(rests().some((dir) => fs.existsSync(path.join(dir, "new.txt"))));
});

test("a file written while the chat is being deleted does not go with it", async (t) => {
  const { app, twin, remove } = await planted(t), { copies } = app.runs.projects, { setAside } = copies;
  copies.setAside = function (...args) {
    fs.writeFileSync(path.join(twin.folder, "late.txt"), "saved a moment ago");
    return setAside.apply(this, args);
  };
  assert.equal((await remove()).json.folder_kept, true);
  assert.equal(fs.readFileSync(path.join(twin.folder, "late.txt"), "utf8"), "saved a moment ago");
});

test("a chat whose deletion was cut off is deleted with the next start", async (t) => {
  const { app, chat, twin } = await planted(t), { projects } = app.runs;
  projects.parting(chat);
  assert.deepEqual([projects.cut, app.store.get(chat).leaving], [[chat], true]);
  await app.api.finishDeleting();
  assert.deepEqual([app.store.gone(chat), fs.existsSync(twin.folder), projects.cut], [true, false, []]);
});

test("the coordinating chat merges the branch of a task only with the person's yes", async (t) => {
  const one = await planted(t), { app, server, project, say } = one;
  const main = await newChat(server);
  await say(main, "coordinate", { coordinates: true, project: { id: one.folder, access: "all", follow_auto: true, consent: 2 } });
  await say(main, `use ${JSON.stringify([["start_chat", { title: "Task", task: "slow" }]])}`);
  const task = () => [...app.store.chats.values()].find((chat) => chat.started_by && chat.title === "Task");
  await until(() => task()?.twin && !app.runs.running.size && !app.coordination.bringing.size && !app.letters.waking.size);
  const { id, twin } = task(), branch = git(twin.folder, "branch", "--show-current");
  fs.writeFileSync(path.join(twin.folder, "a.txt"), "two\n");
  app.runs.setAuto(main, true, one.browser.id);
  const merge = async (action) => {
    const working = say(main, `use ${JSON.stringify([["merge_chat", { chat_id: id }]])}`);
    const run = await until(() => app.runs.running.get(main)?.holds.hold && app.runs.running.get(main)), { hold } = run.holds;
    assert.equal(app.runs.auto(main), true);
    assert.equal(hold.auto, undefined);
    assert.equal(app.runs.decide(main, run.request, hold.id, { action }), "");
    return { hold, text: (await working).frames.at(-1).data.response };
  };
  const no = await merge("deny");
  assert.equal(no.hold.access.target, "main");
  assert.equal(no.hold.access.command, `git merge ${branch}`);
  assert.match(no.hold.access.why, /0 commits into main, 1 open file is committed first/);
  assert.match(no.text, /REFUSED Nothing was merged: the person did not allow it/);
  assert.equal(fs.readFileSync(path.join(project, "a.txt"), "utf8"), "one\n");
  app.runs.known.value = { language: "de" };
  const yes = await merge("continue");
  assert.match(yes.hold.access.why, /1 offene Datei/);
  assert.match(yes.text, new RegExp(`${branch} is merged into main now`));
  assert.equal(fs.readFileSync(path.join(project, "a.txt"), "utf8"), checkoutText(project, "two\n"));
});

test("what was allowed for good in the worktree is asked for again in the project, and the other way round", () => {
  let where = "copy", kept = {};
  const holds = new Holds({ show: () => {}, remembered: () => kept, remember: (more) => { kept = { ...kept, ...more }; }, where: () => where });
  const ask = { command: "npm run deploy", folder: "" };
  kept = { commands: [{ ...ask, where: "copy" }, { command: "older", folder: "" }] };
  assert.equal(holds.known(ask), "continue");
  for (where of ["project", "back"]) assert.equal(holds.known(ask), "");
  where = "project";
  assert.equal(holds.known({ command: "older", folder: "" }), "continue", "one from before there was a difference was for the project");
});

test("a project that runs from a worktree reads its repository, but not what others have open there", { skip: process.platform !== "darwin" }, async (t) => {
  const { twin, project, app, chat } = await planted(t), tmp = fs.realpathSync(tempDir());
  const other = path.join(path.dirname(project), "other");
  git(project, "worktree", "add", "-q", other);
  const beside = app.runs.projects.gitBeside(chat), run = (...args) => {
    fs.writeFileSync(path.join(tmp, "lock.sb"), lockFor({ folder: fs.realpathSync(twin.folder), tmp, access: "all", search: process.env.PATH, beside }));
    return spawnSync("/usr/bin/sandbox-exec", ["-f", path.join(tmp, "lock.sb"), ...args], { cwd: twin.folder, encoding: "utf8" });
  };
  assert.equal(beside.common, gitOf(project).common);
  assert.equal(run("/bin/cat", path.join(beside.common, "config")).status, 0);
  assert.equal(run("/bin/cat", path.join(beside.git, "HEAD")).status, 0);
  assert.notEqual(run("/bin/cat", path.join(beside.common, "worktrees", "other", "HEAD")).status, 0);
  assert.notEqual(run("/usr/bin/touch", path.join(beside.common, "x")).status, 0);
});

test("a worktree the person chose is cleared away as well once it rested, and the next message has one again", async (t) => {
  const { app, server, chat, twin, project, say, branches } = await planted(t);
  const { projects } = app.runs, later = (days) => projects.outdated(() => true, async () => {}, Date.now() + days * DAY);
  const place = async () => (await server.ask("GET", `/agent/chats/${chat}/folder`)).json;
  assert.deepEqual([(await place()).clears, (await place()).tree], [true, true]);
  await later(2);
  assert.deepEqual([fs.existsSync(twin.folder), branches(), (await place()).resumes, (await place()).stands], [false, "main", true, undefined]);
  // Nobody has to ask for it once more: it was chosen for this chat.
  assert.equal((await say(chat, "hello again")).status, 200);
  const next = app.store.get(chat).twin;
  assert.ok(app.runs.projects.planted(next.id) && next.id !== twin.id && fs.existsSync(next.folder));
  assert.match(projects.news(chat, null), /was cleared away\. You work in a new worktree of the project now/);

  const branch = git(next.folder, "branch", "--show-current");
  fs.writeFileSync(path.join(next.folder, "a.txt"), "two\n");
  git(next.folder, "commit", "-qam", "two");
  await later(4);
  assert.deepEqual([fs.existsSync(next.folder), (await place()).resumes, (await place()).stands, branches()], [false, true, branch, `${branch}\nmain`]);
  await say(chat, "and again");
  const last = app.store.get(chat).twin;
  assert.deepEqual([git(last.folder, "branch", "--show-current"), fs.readFileSync(path.join(last.folder, "a.txt"), "utf8"), fs.readFileSync(path.join(project, "a.txt"), "utf8")], [branch, checkoutText(project, "two\n"), "one\n"]);
});

test("Connect explains a Git copy once and keeps the edits there", async (t) => {
  const { app, project, say, server } = await planted(t);
  app.runs.known.value.language = "de";
  app.runs.projects.copies.trees.add = async () => { throw new Error("unavailable"); };
  const chat = await newChat(server);
  const notes = async (text, more) => {
    const reply = await say(chat, text, more);
    return reply.frames.filter(({ type, data }) => type === "activity" && data.told).map(({ data }) => data.text);
  };
  const first = await notes('save {"a.txt":"new"}', { own_copy: true });
  assert.equal(first.length, 1);
  assert.deepEqual(app.store.turn(chat, 1).agent_activity.filter(item => item.told).map(item => item.text), first);
  assert.match(first[0], /eigenen Kopie.*„Details zum Chat“.*„Ins Projekt übernehmen“.*Git-Commits/s);
  const { twin } = app.store.get(chat);
  assert.equal(twin.tree, undefined);
  assert.deepEqual(await notes("next"), []);
  assert.equal(fs.readFileSync(path.join(twin.folder, "a.txt"), "utf8"), "new");
  assert.equal(fs.readFileSync(path.join(project, "a.txt"), "utf8"), "one\n");
});
