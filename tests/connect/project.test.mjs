/** Copies of a project: what somebody changed there and the project lacks, what an agent has to know of it, and that the project itself is only ever read. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { Writer } from "../../connect/frames.mjs";
import { ignoring } from "../../connect/ignored.mjs";
import { leftNote } from "../../connect/instructions.mjs";
import { Projects } from "../../connect/projects.mjs";
import { withoutWork } from "../../connect/resume.mjs";
import { Runs } from "../../connect/runs.mjs";
import { Copies, guarded } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";
import { tempDir } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const text = (count, name = "line") => Array.from({ length: count }, (_, i) => `${name} ${i + 1}\n`).join("");

function place(t, files = { "a.txt": text(20), "src/b.js": text(5, "b"), ".gitignore": "dist/\n*.log\n" }) {
  const dir = tempDir(t);
  const project = path.join(dir, "Projekt");
  const put = (root, given) => {
    for (const [name, content] of Object.entries(given)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), content);
    }
  };
  put(project, files);
  const copies = new Copies({ dir: path.join(dir, "own", "copies"), files: path.join(dir, "consens"), repository: new Repository({ tmp: () => dir }), worktrees: false });
  const read = (name, root = project) => (fs.existsSync(path.join(root, name)) ? fs.readFileSync(path.join(root, name), "utf8") : null);
  return { dir, project, copies, put, read };
}
/** The agent is known to have worked on every file. */
const all = () => true;
const names = (list) => list.map((one) => one.path);
const open = (list) => list.map(({ path: name, open: why }) => (why ? `${name} ${why}` : name));

/** Everything in a folder with its content and rights, to see that nobody wrote there. */
function whole(folder) {
  return fs.readdirSync(folder, { recursive: true }).sort().map((name) => {
    const file = path.join(folder, name);
    const stat = fs.lstatSync(file);
    return [name, stat.mode, stat.mtimeMs, stat.isFile() && stat.mode & 0o400 ? fs.readFileSync(file).toString("base64").slice(0, 100_000) : ""];
  });
}

test("a reused copy tells the model before tests about changes in the original, and the person nothing, without exposing names or touching either version", async t => {
  const { project, copies, put, read } = place(t);
  const { folder, id, made } = await copies.make(project, "work");
  const twin = { folder, id, at: made };
  const runs = Object.assign(Object.create(Runs.prototype), {
    projects: { copies, news: () => "", leftOut: () => null }, store: { get: () => ({ twin }) }, known: { value: { language: "de" } },
    early: new Map(), undo: { news: () => "" }, helpers: { standingWish: () => "" }, may: () => true, log() {}, hindered() {},
  });
  const asked = [];
  runs.projects.leftOut = (chat) => { asked.push(chat); return null; };
  const check = async (more = {}) => {
    const turn = { question: "Test", position: 1, agent_settings: {}, agent_activity: [] };
    const writer = new Writer({ turn, record() {} });
    const run = { chat: "one", provider: "chatgpt", place: { path: project }, writer, turn, named: [], halted: new Promise(() => {}), ...more };
    assert.equal(await runs.parted(run), "");
    assert.ok(withoutWork(turn));
    const notes = () => turn.agent_activity.filter(item => item.kind === "progress");
    const before = notes().map(item => item.text);
    let received;
    const session = { ask(question, emit) {
      received = question;
      assert.deepEqual(notes().map(item => item.text), before);
      emit({ k: "blocked", reason: "worktree" });
      return { k: "done" };
    } };
    runs.opened = () => ({ entry: { session }, missed: { recent: [], files: [], count: 0 } });
    await runs.ask(run, folder);
    assert.match(notes().at(-1).text, /consens schützt .*worktrees.*außerhalb/);
    assert.ok(notes().every(item => !item.from_user));
    assert.equal(turn.question, "Test");
    return [received.slice(turn.question.length), before];
  };
  put(folder, { "a.txt": "my pending work" });
  put(project, { "dist/cache.txt": "generated", "other.log": "ignored", ".claude/worktrees/dev/x": "private" });
  assert.deepEqual(await check(), ["", []]);
  await check({ parent: { one: { own: false }, run: { chat: "mother" } } });
  assert.deepEqual(asked, ["one", "mother"], "a helper works in the copy of the chat it helps");
  const old = read("src/b.js");
  put(project, { "src/b.js": old.replace("b 1", "x 1") });
  const before = [whole(project), whole(folder)];
  const [note, warnings] = await check();
  assert.match(note, /original project has changes.*Before testing.*only to the copy.*Do not refresh/);
  assert.deepEqual(warnings, []);
  assert.ok(!JSON.stringify([note, warnings]).includes("b.js") && !note.includes(project));
  assert.deepEqual([whole(project), whole(folder)], before);
  assert.deepEqual(names((await copies.changes(id)).files), ["a.txt"]);
  put(project, { "src/b.js": old });
  assert.deepEqual(await check(), ["", []], "a new timestamp alone is irrelevant");
  put(project, { "test/new.js": "added" });
  assert.match((await check())[0], /has changes/);
  put(folder, { "test/new.js": "added" });
  assert.deepEqual(await check(), ["", []], "both already have it");
  fs.unlinkSync(path.join(project, "src/b.js"));
  assert.match((await check())[0], /has changes/);
  if (process.platform !== "win32") {
    fs.symlinkSync(path.join(folder, "src/b.js"), path.join(project, "src/b.js"));
    assert.match((await check())[0], /could not be fully compared/, "no following a link in place of a file");
  }
  twin.at = "replaced";
  assert.match((await check())[0], /could not be fully compared/);
  twin.at = made;
  runs.may = () => false;
  const [unclear, messages] = await check();
  assert.match(unclear, /could not be fully compared/);
  assert.deepEqual(messages, []);
  assert.equal(read("a.txt", folder), "my pending work");
});

test("project checks respect the latest shared layer and stop on lost access", async t => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "work");
  const status = (may = all) => copies.projectChange(copies.get(id), may);
  assert.equal(await status(), "");
  put(project, { "a.txt": "in both" });
  put(folder, { "a.txt": "in both" });
  copies.layer(id, "take", new Map([["a.txt", await copies.version(folder, "a.txt")]]));
  copies.among(id, "take", new Set(["a.txt"]));
  put(folder, { "a.txt": "new private edit" });
  assert.equal(await status(), "");
  put(project, { "a.txt": "someone else" });
  assert.equal(await status(), "changed");
  let looks = 0;
  await assert.rejects(status(() => ++looks === 1), { code: "folder_gone" });
});

test("what a copy changed is listed, told line by line, and gone from the list once the project has it", async (t) => {
  const { project, copies, put, read } = place(t);
  const { id, folder } = await copies.make(project, "Teil 1");
  assert.deepEqual([await copies.changes(id), (await copies.missing(id)).state], [{ files: [], left: 0 }, "gone"]);
  put(folder, { "a.txt": read("a.txt").replace("line 3\n", "three\nand more\n"), "neu/c.txt": "c\n", "dist/x.js": "x", "run.log": "x" });
  fs.rmSync(path.join(folder, "src"), { recursive: true });
  const before = whole(project);
  const waits = await copies.changes(id);
  assert.deepEqual({ ...waits, files: waits.files.map(({ seen: _, ...one }) => one) }, {
    files: [{ path: "a.txt", kind: "changed", added: 2, removed: 1, lines: true }, { path: "neu/c.txt", kind: "added", added: 1, removed: 0, lines: true }, { path: "src/b.js", kind: "deleted", added: 0, removed: 5, lines: true }],
    left: 2,
  });
  assert.deepEqual((await copies.difference(id, "a.txt")).lines.map(([kind]) => kind).join(""), "  -++   ");
  const told = await copies.missing(id);
  assert.deepEqual([told.folder, told.left, told.files.map(({ path: name, kind, why }) => [name, kind, why])], [folder, 2, [["a.txt", "changed", ""], ["neu/c.txt", "added", ""], ["src/b.js", "deleted", ""]]]);
  assert.equal(told.files[0].text, "@@ 1 @@\n line 1\n line 2\n-line 3\n+three\n+and more\n line 4\n line 5\n line 6");
  assert.deepEqual(whole(project), before, "nothing of it is written into the project");
  put(project, { "a.txt": read("a.txt", folder), "neu/c.txt": "c\n" });
  assert.equal((await copies.arrived(id, told.were, all)).state, "open");
  assert.deepEqual(names((await copies.changes(id)).files), ["src/b.js"]);
  fs.rmSync(path.join(project, "src"), { recursive: true });
  put(project, { "dist/x.js": "x", "run.log": "x" });
  assert.equal((await copies.arrived(id, told.were, all)).state, "gone", "nobody needs it any more");
  await copies.drop(id);
  assert.ok(!fs.existsSync(folder));
  assert.deepEqual(fs.readdirSync(copies.dir), []);
});

const UNITY = { "Assets/a.cs": text(3), "ProjectSettings/v.txt": "6000\n", "Library/Artifacts/1": "x", "Library/index": "x" };

test("what a game engine makes is in the copy, and neither compared nor counted", async (t) => {
  const { project, copies, put, read } = place(t, UNITY);
  for (let i = 0; i < 41_000; i += 1) {
    if (i % 1000 === 0) fs.mkdirSync(path.join(project, "Library", `d${i / 1000}`));
    fs.writeFileSync(path.join(project, "Library", `d${Math.floor(i / 1000)}`, `${i}`), "");
  }
  const { id, folder } = await copies.make(project, "x");
  assert.equal(read("Library/index", folder), "x", "the engine does not begin from nothing");
  put(folder, { "Library/index": "y", "Library/new": "y", "Logs/a.log": "y", "Assets/a.cs": "new\n" });
  assert.deepEqual(names((await copies.changes(id)).files), ["Assets/a.cs"]);
  fs.rmSync(path.join(folder, "Logs"), { recursive: true });
  // Without what tells whose folder that is it stays what it was.
  fs.rmSync(path.join(folder, "ProjectSettings"), { recursive: true });
  assert.deepEqual(names((await copies.changes(id)).files), ["Assets/a.cs", "ProjectSettings/v.txt"]);
  put(folder, { "ProjectSettings/v.txt": "6000\n" });
  put(project, { "Assets/a.cs": "new\n" });
  assert.equal((await copies.missing(id)).state, "gone", "what the engine made keeps no copy");
});

test("a copy from before engines were known does not take their files for deleted", async (t) => {
  const { project, copies, put } = place(t, { ...UNITY, "Assets/a.cs": text(3) });
  const { id, folder } = await copies.make(project, "x");
  const copy = copies.get(id);
  delete copy.aside;
  copy.marks["Library/index"] = "0";
  copy.marks["Library/Artifacts/1"] = "0";
  put(folder, { "Assets/a.cs": "new\n" });
  const found = (await copies.changed(copy)).found;
  assert.deepEqual(found.filter(({ kind }) => kind === "deleted"), []);
  assert.ok(found.some(({ name }) => name === "Assets/a.cs"));
});

test("both changed a file: at different places the lines fit the project's, at the same one both are named", async (t) => {
  const { project, copies, put, read } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": read("a.txt").replace("line 15\n", "fifteen\n"), "src/b.js": read("src/b.js").replace("b 3\n", "three\n"), "new.txt": "two\n" });
  put(project, { "a.txt": `top\n${read("a.txt")}`, "src/b.js": read("src/b.js").replace("b 3\n", "drei\n"), "new.txt": "one\n", "mine.txt": "mine" });
  const told = await copies.missing(id);
  assert.deepEqual(told.files.map(({ path: name, why }) => `${name} ${why}`), ["a.txt join", "new.txt clash", "src/b.js clash"]);
  assert.equal(told.files[0].text, "@@ 13 @@\n line 12\n line 13\n line 14\n-line 15\n+fifteen\n line 16\n line 17\n line 18");
  // What would be lost is shown to the person, and the change itself to the agent.
  assert.deepEqual((await copies.difference(id, "new.txt")).lines, [["-", "one"], ["+", "two"]]);
  assert.match(told.files[2].text, /-b 3\n\+three/);
  put(project, { "a.txt": read("a.txt").replace("line 15\n", "fifteen\n"), "src/b.js": read("src/b.js").replace("drei\n", "three and drei\n") });
  assert.equal((await copies.arrived(id, told.were, all)).state, "open");
  assert.deepEqual(open((await copies.changes(id)).files), ["new.txt clash"], "one that the agent joined its own way counts, one nobody touched does not");
  put(project, { "new.txt": "both\n" });
  assert.equal((await copies.arrived(id, told.were, all)).state, "kept");
  assert.deepEqual((await copies.changes(id)).files, []);
  assert.ok(fs.existsSync(folder), "it has a version that is nowhere else");
});

test("an agent that broke off counts only for what the project has exactly", async (t) => {
  const { project, copies, put, read } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": read("a.txt").replace("line 2\n", "two\n").replace("line 15\n", "fifteen\n"), "src/b.js": "new\n" });
  const { were } = await copies.missing(id);
  put(project, { "a.txt": read("a.txt").replace("line 2\n", "two\n"), "src/b.js": "new\n" });
  assert.equal((await copies.arrived(id, were, null)).state, "open");
  assert.deepEqual((await copies.missing(id)).files.map(({ path: name, why, text: lines }) => [name, why, /two/.test(lines)]), [["a.txt", "join", false]]);
});

test("only what the agent did counts, and only by what is in the file", async (t) => {
  const { project, copies, put, read } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": read("a.txt").replace("line 2\n", "two\n"), "src/b.js": "new\n" });
  const { were } = await copies.missing(id);
  // Saved again as it was, and changed by the person while the agent did something else.
  fs.utimesSync(path.join(project, "a.txt"), new Date(), new Date());
  put(project, { "src/b.js": "the person\n" });
  assert.equal((await copies.arrived(id, were, (name) => name === "a.txt")).state, "open");
  assert.deepEqual(open((await copies.changes(id)).files), ["a.txt", "src/b.js clash"]);
  // A folder in its place is no version of it.
  fs.rmSync(path.join(project, "a.txt"));
  put(project, { "a.txt/x": "x" });
  await copies.arrived(id, were, all);
  assert.deepEqual(open((await copies.changes(id)).files), ["a.txt clash"]);
});

test("what the project lost again is missing again, and no copy goes before all of it is there", async (t) => {
  const { project, copies, put, read } = place(t);
  const { id, folder } = await copies.make(project, "x");
  const before = read("a.txt");
  put(folder, { "a.txt": "new\n", "src/b.js": "new\n" });
  const { were } = await copies.missing(id);
  put(project, { "a.txt": "new\n" });
  await copies.arrived(id, were, all);
  put(project, { "a.txt": before, "src/b.js": "new\n" });
  assert.equal((await copies.arrived(id, were, all)).state, "open");
  assert.deepEqual(names((await copies.changes(id)).files), ["a.txt"]);
  put(project, { "a.txt": "new\n" });
  const { state, now } = await copies.arrived(id, were, all);
  assert.deepEqual([state, await copies.untouched(copies.get(id), now), await copies.needless(id)], ["gone", true, true]);
  put(folder, { "late.txt": "late\n" });
  assert.deepEqual([await copies.untouched(copies.get(id), now), await copies.needless(id)], [false, false]);
});

test("a disk that fails while something is noted leaves everything as it was known before", async (t) => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": "copy\n" });
  const { were } = await copies.missing(id);
  put(project, { "a.txt": "another\n" });
  copies.save = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  await assert.rejects(copies.arrived(id, were, all), { code: "ENOSPC" });
  delete copies.save;
  assert.deepEqual(open((await copies.changes(id)).files), ["a.txt clash"]);
});

test("another folder at the place of the copy is neither read nor deleted", posix, async (t) => {
  const { project, copies, put, read } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": "copy\n" });
  fs.renameSync(folder, `${folder}-moved`);
  put(folder, { "a.txt": "somebody else's\n" });
  for (const ask of ["changes", "missing", "needless"]) await assert.rejects(copies[ask](id), { code: "copy_unknown" });
  await copies.drop(id);
  assert.deepEqual([read("a.txt", folder), read("a.txt", `${folder}-moved`)], ["somebody else's\n", "copy\n"]);
  assert.deepEqual(fs.readdirSync(copies.dir), [id]);
});

test("a folder that becomes a link while the copy is made leads to no file of the person's", posix, async (t) => {
  const { dir, project, copies, put, read } = place(t);
  put(dir, { "far/b.js": "the person's\n" });
  fs.linkSync(path.join(project, "src", "b.js"), path.join(dir, "second-name.js"));
  const real = fs.readdirSync;
  t.after(() => { fs.readdirSync = real; });
  fs.readdirSync = (at, ...rest) => {
    if (at === project) {
      fs.readdirSync = real;
      fs.renameSync(path.join(project, "src"), path.join(dir, "src-before"));
      fs.symlinkSync(path.join(dir, "far"), path.join(project, "src"));
    }
    return real(at, ...rest);
  };
  await copies.make(project, "x");
  assert.equal(read("far/b.js", dir), "the person's\n");
});

test("a new spelling of a name is missing also where the text is there already", { skip: !["darwin", "win32"].includes(process.platform) }, async (t) => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "x");
  fs.renameSync(path.join(folder, "a.txt"), path.join(folder, "A.txt"));
  for (const root of [folder, project]) put(root, { [root === folder ? "A.txt" : "a.txt"]: "new\n" });
  const { state, files } = await copies.missing(id);
  assert.deepEqual([state, files.map(({ path: name, was }) => [name, was])], ["open", [["A.txt", "a.txt"]]]);
});

test("lines are worked out only as far as a model gets them", async (t) => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`n${String(i).padStart(2, "0")}.txt`, "x".repeat(90)])));
  const told = async (most) => (await copies.missing(id, undefined, most)).files.map(({ text: lines }) => Boolean(lines));
  assert.equal((await told({ most: 10 })).filter(Boolean).length, 10);
  const few = await told({ room: 1000 });
  assert.ok(few.length === 30 && few.filter(Boolean).length < 11 && few[0]);
  let looked = 0;
  const { sides } = copies;
  copies.sides = (one) => { looked += 1; return sides(one); };
  await told({ most: 4 });
  assert.equal(looked, 4);
});

test("a deleted file takes no room from the lines of the others", async (t) => {
  const { project, copies, put } = place(t, { "a.txt": "x\n".repeat(900) });
  const { id, folder } = await copies.make(project, "x");
  fs.rmSync(path.join(folder, "a.txt"));
  put(folder, { "b.txt": "new\n" });
  const { files } = await copies.missing(id, undefined, { room: 1000 + "x\n".repeat(900).length });
  assert.deepEqual(files.map(({ path: name, kind, text }) => [name, kind, text.split("\n").at(-1)]), [["a.txt", "deleted", ""], ["b.txt", "added", "+new"]]);
});

test("a file .gitignore names is changed like any other if the project had it before", async (t) => {
  const { copies, put } = place(t, { ".gitignore": "*.log\n", "old.log": "old\n" });
  const { id, folder } = await copies.make(path.join(copies.files, "..", "Projekt"), "x");
  put(folder, { "old.log": "new\n", "new.log": "new\n" });
  const { files, left } = await copies.changes(id);
  assert.deepEqual([names(files), left], [["old.log"], 1]);
});

test("replaced test and build output stays in the copy without offering a bulk transfer", async (t) => {
  const { project, copies, put, read } = place(t, {
    ".gitignore": "ios/build/\n/test-results/\n*.log\n", "firebase.json": "{}",
    "ios/build/a": "", "ios/build/sub/b": "old", "test-results/run.txt": "before", "firestore-debug.log": "first",
  });
  const { id, folder } = await copies.make(project, "Output");
  fs.unlinkSync(path.join(folder, "ios/build/a"));
  put(folder, {
    "ios/build/sub/b": "rebuilt", "test-results/run.txt": "after", "firestore-debug.log": "more",
    ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`ios/build/generated-${i}`, ""])),
  });
  assert.deepEqual(await copies.changes(id), { files: [], left: 44 });
  assert.equal((await copies.missing(id)).state, "kept");
  assert.equal(await copies.needless(id), false);
  assert.equal((await copies.unsaved(id)).files, 44);
  assert.equal(read("ios/build/sub/b"), "old");
  assert.equal(read("ios/build/sub/b", folder), "rebuilt");
});

test("ordinary files, moves into ignored output and newly added ignore rules remain visible", async (t) => {
  const { project, copies, put } = place(t, {
    ".gitignore": "test-results/\n*.log\n", "build/code.js": "old", "build/old.log": "old",
    "firestore-debug.log": "ordinary", "source": "moved",
  });
  const { id, folder } = await copies.make(project, "Work");
  put(folder, {
    ".gitignore": "test-results/\n*.log\nbuild/\n", "build/code.js": "edited", "build/old.log": "edited",
    "firestore-debug.log": "edited", "test-results/kept": "moved",
  });
  fs.unlinkSync(path.join(folder, "source"));
  assert.deepEqual(names((await copies.changes(id)).files),
    [".gitignore", "build/code.js", "build/old.log", "firestore-debug.log", "source", "test-results/kept"]);
});

test("a copy nobody waits for any more is not made to its end, and leaves nothing", async (t) => {
  const { dir, project, copies } = place(t);
  for (const after of [0, 1, 2, 3]) {
    let asked = 0;
    await assert.rejects(copies.make(project, "x", () => (asked += 1) > after), { code: "cancelled" });
    for (const place of [copies.dir, path.join(dir, "consens")]) assert.deepEqual(fs.existsSync(place) ? fs.readdirSync(place) : [], []);
  }
});

test("cancelling while the base is copied stops further files and waits for those already started", async t => {
  const files = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${i}.txt`, "x"]));
  const { project, copies } = place(t, files);
  const { copyFile } = fs.promises;
  let started = 0, active = 0, atCleanup;
  t.mock.method(fs.promises, "copyFile", async (from, to, ...args) => {
    if (path.basename(path.dirname(to)) !== "base") return copyFile(from, to, ...args);
    started++;
    active++;
    try { return await copyFile(from, to, ...args); } finally { active--; }
  });
  const sweep = copies.sweep.bind(copies);
  t.mock.method(copies, "sweep", (...args) => {
    atCleanup = active;
    return sweep(...args);
  });
  await assert.rejects(copies.make(project, "x", () => started > 0), { code: "cancelled" });
  assert.ok(started > 0 && started < Object.keys(files).length);
  assert.equal(atCleanup, 0);
  assert.deepEqual(fs.readdirSync(copies.files), []);
  assert.deepEqual(fs.readdirSync(copies.dir), []);
});

test("what somebody else puts into a copy while it is made stays", async (t) => {
  const files = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`.claude/f${index}.txt`, "x"]));
  const { project, copies } = place(t, { ...files, ".claude/worktrees/w/a.txt": "x" });
  // Where the disk cannot take a folder over in one piece, each file is copied.
  copies.clone = async () => [];
  const { copyFile } = fs.promises;
  t.after(() => { fs.promises.copyFile = copyFile; });
  let folder = "", under = 0;
  // The first one is taken by somebody else, another fails before that shows, and the rest takes its time.
  fs.promises.copyFile = async (from, to, ...more) => {
    folder ||= path.dirname(path.dirname(to));
    if (to.endsWith("f1.txt")) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    under += 1;
    if (to.endsWith("f0.txt")) fs.writeFileSync(to, "mine");
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    try {
      return await copyFile(from, to, ...more);
    } finally {
      under -= 1;
    }
  };
  await assert.rejects(copies.make(project, "x"), { code: "EEXIST" });
  assert.equal(under, 0);
  assert.equal(fs.readFileSync(path.join(folder, ".claude", "f0.txt"), "utf8"), "mine");
  assert.deepEqual(fs.readdirSync(copies.dir), []);

  // Without proof that the folder went, a restart keeps the record too.
  folder = "";
  const { rm } = fs.promises;
  t.after(() => { fs.promises.rm = rm; });
  fs.promises.rm = async () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); };
  await assert.rejects(copies.make(project, "x"), { code: "EEXIST" });
  fs.promises.rm = rm;
  assert.equal(fs.readdirSync(copies.dir).length, 1);
  await copies.tidy(new Set());
  assert.equal(fs.readFileSync(path.join(folder, ".claude", "f0.txt"), "utf8"), "mine");
  assert.equal(fs.readdirSync(copies.dir).length, 1);

  // Nor can anything more be written down about it.
  folder = "";
  const { save } = copies;
  copies.save = function (copy) {
    if (folder) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    return save.call(this, copy);
  };
  await assert.rejects(copies.make(project, "x"), { code: "EEXIST" });
  await copies.tidy(new Set());
  assert.equal(fs.readFileSync(path.join(folder, ".claude", "f0.txt"), "utf8"), "mine");
  assert.equal(fs.readdirSync(copies.dir).length, 1);
});

/** Moves the folder away and puts `other` in its place. */
function swapped(folder, other) {
  fs.renameSync(folder, `${folder}-moved`);
  other(folder);
}
const link = (project) => (folder) => fs.symlinkSync(project, folder);

test("while a copy is made nothing is changed in a folder that came to its place", async (t) => {
  const outside = { "a.txt": text(3), "double.txt": "two names\n", ".git/HEAD": "ref: refs/heads/main\n", ".git/commondir": "/elsewhere/.git\n" };
  const seen = new Set();
  for (const way of ["link", "folder"]) {
    for (let after = 0; after < 40; after += 1) {
      const { dir, project, copies, put } = place(t, outside);
      fs.linkSync(path.join(project, "double.txt"), path.join(dir, "second"));
      const other = way === "link" ? link(project) : (folder) => { fs.mkdirSync(folder); put(folder, outside); };
      let asked = 0, folder = "";
      const root = copies.files;
      const made = await copies.make(project, "x", () => {
        asked += 1;
        if (!folder && asked > after && fs.existsSync(root) && fs.readdirSync(root).length) {
          folder = path.join(fs.realpathSync(root), fs.readdirSync(root)[0]);
          swapped(folder, other);
        }
        return false;
      }).then(() => "made", ({ code }) => code);
      if (!folder) break;
      seen.add(`${way} ${made}`);
      for (const name of Object.keys(outside)) assert.ok(fs.existsSync(path.join(folder, name)), `${way} ${after} ${name}`);
      assert.ok(fs.existsSync(path.join(project, ".git", "HEAD")));
    }
  }
  assert.deepEqual([...seen].sort(), ["folder folder_gone", "link folder_gone"]);
});

test("another folder in the place of a copy that is dropped stays, also when it comes in the last moment", async (t) => {
  for (const early of [true, false]) {
    const { project, copies, put, read } = place(t);
    const { id, folder } = await copies.make(project, "x");
    const other = (at) => { fs.mkdirSync(at); put(at, { "mine.txt": "mine\n" }); };
    if (early) swapped(folder, other);
    const pending = copies.drop(id, { checked: true });
    if (!early) other(folder);
    await pending;
    assert.equal(read("mine.txt", folder), "mine\n");
    assert.equal(fs.existsSync(`${folder}-moved`), early);
    assert.deepEqual(fs.readdirSync(copies.dir), [id]);
  }
});

test("a copy this program died over while it went is found again and goes", async (t) => {
  const { project, copies } = place(t);
  for (const moved of [true, false]) {
    const { id, folder } = await copies.make(project, "x");
    await copies.leaving(id);
    if (moved) fs.renameSync(folder, path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`));
    const restarted = new Copies(copies);
    await restarted.tidy(new Set());
    assert.deepEqual([fs.readdirSync(copies.files), fs.readdirSync(copies.dir)], [[], []]);
    assert.ok(!restarted.keptOther);
  }
});

const fixedTime = 1700000000;
async function interrupted(t, discard, linked = false) {
  const { project, copies, put } = place(t, { "a": "first", "src/b": "second", ".git/HEAD": "ref: refs/heads/main\n" });
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "answer": "work" });
  put(project, { answer: "work", ...(linked ? { "0-link": "second" } : {}) });
  if (linked) {
    fs.linkSync(path.join(folder, "src/b"), path.join(folder, "0-link"));
    fs.utimesSync(path.join(folder, "src/b"), fixedTime, fixedTime);
  }
  if (discard) copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
  const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { Copies } from "${new URL("../../connect/project.mjs", import.meta.url)}";
    const [dir, files, id, stop, checked] = process.argv.slice(1);
    const unlink = fs.unlinkSync;
    fs.unlinkSync = file => {
      unlink(file);
      if (file === stop) process.exit(37);
    };
    await new Copies({ dir, files }).drop(id, { checked: checked === "true" });
  `, copies.dir, copies.files, id, path.join(aside, linked ? "0-link" : ".git/HEAD"), String(discard)], { encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 37, result.stderr);
  assert.equal(fs.existsSync(path.join(aside, ".git/HEAD")), false);
  assert.ok(fs.existsSync(path.join(aside, "src/b")));
  return { copies, project, id, folder, aside, put };
}

for (const discard of [true, false]) {
  const kind = discard ? "a confirmed discard" : "an unchosen answer";
  test(`${kind} resumes after a process exit during removal`, async t => {
    const { copies, project, folder, aside } = await interrupted(t, discard);
    const before = whole(aside);
    fs.renameSync(project, project + "-away");
    await new Copies(copies).tidy(new Set());
    assert.deepEqual(whole(aside), before);
    fs.renameSync(project + "-away", project);
    fs.renameSync(aside, folder);
    await new Copies(copies).tidy(new Set());
    assert.deepEqual(whole(folder), before);
    fs.renameSync(folder, aside);
    await new Copies(copies).tidy(new Set());
    assert.deepEqual([fs.readdirSync(copies.files), fs.readdirSync(copies.dir)], [[], []]);
  });

  test(`${kind} still checks ctime on hardlinks before removal`, posix, async t => {
    const { copies, project } = place(t, { a: "first" });
    const { id, folder } = await copies.make(project, "x");
    const file = path.join(folder, "a");
    fs.linkSync(file, path.join(folder, "b"));
    if (discard) copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
    await copies.leaving(id);
    const before = fs.statSync(file, { bigint: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    fs.chmodSync(file, 0o400);
    fs.chmodSync(file, Number(before.mode & 0o777n));
    assert.notEqual(fs.statSync(file, { bigint: true }).ctimeNs, before.ctimeNs);
    await new Copies(copies).tidy(new Set());
    assert.equal(copies.get(id).pending, "changed");
    assert.equal(fs.statSync(file).nlink, 2);
  });

  test(`${kind} resumes between hardlinks only with unchanged work`, async t => {
    for (const change of ["none", "edited", "replaced", "new"]) {
      const { copies, aside, put } = await interrupted(t, discard, true);
      const file = path.join(aside, "src/b");
      assert.equal(fs.statSync(file).nlink, 1);
      if (change === "edited" || change === "replaced") {
        if (change === "replaced") fs.renameSync(file, aside + "-saved");
        put(aside, { "src/b": change === "edited" ? "edited" : "second" });
        fs.utimesSync(file, fixedTime, fixedTime);
      }
      if (change === "new") put(aside, { "src/new": "new" });
      const before = whole(aside);
      await new Copies(copies).tidy(new Set());
      if (change === "none") {
        assert.deepEqual([fs.readdirSync(copies.files), fs.readdirSync(copies.dir)], [[], []]);
      } else {
        assert.deepEqual(whole(aside), before);
        assert.equal(fs.readdirSync(copies.dir).length, 1);
      }
    }
  });

  test(`${kind} protects new and replaced work after a partial removal`, async t => {
    for (const change of ["new", "replaced", "edited", "folder", "unmarked"]) {
      const { copies, id, aside, put } = await interrupted(t, discard);
      if (change === "new") put(aside, { ".git/REVERT_HEAD": "pending" });
      if (change === "edited") put(aside, { "src/b": "edited" });
      if (change === "replaced") {
        fs.renameSync(path.join(aside, "src/b"), aside + "-saved");
        put(aside, { "src/b": "second" });
      }
      if (change === "folder") {
        fs.renameSync(aside, aside + "-saved");
        fs.mkdirSync(aside);
      }
      if (change === "unmarked") {
        const record = JSON.parse(fs.readFileSync(copies.path(id, "copy.json")));
        delete record.removing;
        copies.save(record);
      }
      const before = whole(aside);
      for (let i = 0; i < 2; i++) await new Copies(copies).tidy(new Set());
      assert.deepEqual(whole(aside), before, change);
      assert.ok(fs.existsSync(copies.path(id)), change);
    }
  });
}

test("editing the remaining hardlink during deletion is detected even with the same size and mtime", async t => {
  const { copies, project, read } = place(t, { a: "first" });
  const { id, folder } = await copies.make(project, "x");
  const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
  const last = path.join(aside, "b");
  fs.writeFileSync(path.join(project, "b"), "first");
  fs.linkSync(path.join(folder, "a"), path.join(folder, "b"));
  fs.utimesSync(path.join(folder, "a"), fixedTime, fixedTime);
  const unlink = fs.unlinkSync;
  t.mock.method(fs, "unlinkSync", file => {
    unlink(file);
    if (file === path.join(aside, "a")) {
      fs.writeFileSync(last, "other");
      fs.utimesSync(last, fixedTime, fixedTime);
    }
  });
  await copies.drop(id);
  assert.equal(read("b", aside), "other");
  await new Copies(copies).tidy(new Set());
  assert.equal(read("b", aside), "other");
});

for (const stage of ["preparation", "resume", "unlink"]) {
  test(`hardlink reads yield and recheck changes during ${stage}`, async t => {
    const { copies, project, put, read } = place(t, { z: "first" });
    const { id, folder } = await copies.make(project, "x");
    const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
    const file = path.join(folder, "a");
    fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024));
    fs.linkSync(file, path.join(folder, "b"));
    const { ino } = fs.statSync(file);
    copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
    const journal = () => JSON.parse(fs.readFileSync(copies.path(id, "copy.json"))).removing;
    if (stage === "resume") {
      const stop = t.mock.method(fs, "unlinkSync", () => { throw new Error("interrupted"); });
      await copies.drop(id, { checked: true });
      stop.mock.restore();
      assert.ok(journal());
    }

    const { openSync } = fs;
    let scheduled = false, changed = false;
    t.mock.method(fs, "openSync", (...args) => {
      const fd = openSync(...args);
      if (!scheduled && fs.fstatSync(fd).ino === ino && Boolean(journal()) === (stage !== "preparation")) {
        scheduled = true;
        // Two turns while the file is open, independent of the disk's speed.
        setImmediate(() => setImmediate(() => {
          if (!fs.existsSync(path.join(aside, "a"))) return;
          if (stage === "unlink") fs.renameSync(project, project + "-away");
          else put(aside, { z: "later" });
          changed = true;
        }));
      }
      return fd;
    });
    if (stage === "resume") await new Copies(copies).tidy(new Set());
    else await copies.drop(id, { checked: true });
    assert.ok(changed);
    assert.deepEqual(fs.readdirSync(aside).sort(), ["a", "b", "z"]);
    assert.equal(read("z", aside), stage === "unlink" ? "first" : "later");
    assert.equal(Boolean(journal()), stage !== "preparation");
  });
}

test("unreadable hardlinks keep the entire copy before and after restart", posix, async t => {
  const { copies, project } = place(t, { a: "first", z: "last" });
  const { id, folder } = await copies.make(project, "x");
  fs.linkSync(path.join(folder, "z"), path.join(folder, "b"));
  fs.chmodSync(path.join(folder, "z"), 0);
  await assert.rejects(copies.unsaved(id), /EACCES|unreadable/);
  await new Copies(copies).tidy(new Set([id]));
  assert.deepEqual(fs.readdirSync(folder).sort(), ["a", "b", "z"]);
  assert.ok(fs.existsSync(copies.path(id)));
});

test("hardlinked symlinks resume by link identity and target bytes without following them", posix, async t => {
  for (const replace of [false, true]) {
    const { copies, project, read } = place(t, { original: "keep" });
    const { id, folder } = await copies.make(project, "x");
    const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
    const target = path.join(project, "original");
    fs.symlinkSync(target, path.join(folder, "a"));
    // On macOS link(2) follows the symlink. ln -P links the symlink itself.
    const result = spawnSync("ln", ["-P", path.join(folder, "a"), path.join(folder, "b")], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.lstatSync(path.join(folder, "b")).nlink, 2);
    copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
    const { unlinkSync } = fs;
    const stop = t.mock.method(fs, "unlinkSync", file => {
      unlinkSync(file);
      if (file === path.join(aside, "a")) throw new Error("interrupted");
    });
    await copies.drop(id, { checked: true });
    stop.mock.restore();
    const last = path.join(aside, "b");
    assert.equal(fs.lstatSync(last).nlink, 1);
    if (replace) {
      fs.renameSync(last, aside + "-saved");
      fs.symlinkSync(target, last);
    }
    await new Copies(copies).tidy(new Set());
    assert.equal(fs.existsSync(aside), replace);
    if (replace) assert.equal(fs.readlinkSync(last), target);
    assert.equal(read("original"), "keep");
  }
});

test("a symlink substituted while checking a hardlink never supplies bytes for removal", posix, async t => {
  const { copies, project, aside } = await interrupted(t, true, true);
  const file = path.join(aside, "src/b");
  const target = path.join(project, "src/b");
  const { ino } = fs.statSync(target);
  let swapped = false, opened = false;
  const { lstatSync, openSync } = fs;
  t.mock.method(fs, "lstatSync", (name, options) => {
    const stat = lstatSync(name, options);
    if (!swapped && name === file && options?.bigint) {
      swapped = true;
      fs.unlinkSync(file);
      fs.symlinkSync(target, file);
    }
    return stat;
  });
  t.mock.method(fs, "openSync", (...args) => {
    const fd = openSync(...args);
    if (fs.fstatSync(fd).ino === ino) opened = true;
    return fd;
  });
  await new Copies(copies).tidy(new Set());
  assert.ok(swapped);
  assert.equal(opened, false);
  assert.equal(fs.readlinkSync(file), target);
});

test("the removal record follows the last check under the hidden name and precedes any deletion", async t => {
  for (const change of ["rename", "disk", "write"]) {
    const { copies, project, put, read } = place(t);
    const { id, folder } = await copies.make(project, "x");
    const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
    copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
    const rename = fs.renameSync;
    const hook = t.mock.method(fs, "renameSync", (from, to) => {
      rename(from, to);
      if (to === aside && change === "rename") put(aside, { "a.txt": "late" });
    });
    const save = copies.save.bind(copies);
    let attempted = false;
    copies.save = record => {
      if (record.removing && !attempted) {
        attempted = true;
        if (change === "disk") throw Object.assign(new Error("full"), { code: "ENOSPC" });
        if (change === "write") put(aside, { ".gitignore": "late" });
      }
      save(record);
    };
    await copies.drop(id, { checked: true });
    hook.mock.restore();
    assert.equal(attempted, change !== "rename");
    assert.equal(Boolean(JSON.parse(fs.readFileSync(copies.path(id, "copy.json"))).removing), change === "write");
    assert.equal(read("a.txt", aside), change === "rename" ? "late" : text(20));
    assert.equal(read(".gitignore", aside), change === "write" ? "late" : read(".gitignore"));
    assert.equal(read("src/b.js", aside), read("src/b.js"));
    await new Copies(copies).tidy(new Set());
    assert.equal(fs.existsSync(aside), change !== "disk");
  }
});

test("after a deletion was recorded, a restart spares a different folder at the same path and reports it once", async (t) => {
  for (const moved of [false, true]) {
    const { project, copies, put } = place(t);
    const { id, folder } = await copies.make(project, "x");
    await copies.leaving(id);
    const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
    fs.renameSync(folder, moved ? aside : `${folder}-moved`);
    const bytes = Buffer.from([255, 0, 1, 2]);
    put(folder, { "a.txt": bytes });
    const events = [];
    const restarted = new Copies({ ...copies, log: (...args) => events.push(args) });
    await restarted.tidy(new Set());
    await restarted.tidy(new Set());
    assert.deepEqual(fs.readFileSync(path.join(folder, "a.txt")), bytes);
    assert.equal(fs.existsSync(aside), false);
    assert.equal(fs.existsSync(`${folder}-moved`), !moved);
    assert.deepEqual(fs.readdirSync(copies.dir), [id]);
    assert.deepEqual(events, [["copy_folder_changed", { copy: id }]]);
    assert.equal(restarted.keptOther, true);
  }
});

test("an empty folder at the temporary name is never replaced by a deletion", async (t) => {
  const { project, copies } = place(t);
  const { id, folder } = await copies.make(project, "x");
  const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
  fs.mkdirSync(aside);
  await copies.drop(id);
  assert.deepEqual(fs.readdirSync(aside), []);
  assert.ok(fs.existsSync(folder));
  assert.ok(fs.existsSync(copies.path(id)));
  fs.rmdirSync(aside);
  await copies.tidy(new Set());
  assert.deepEqual([fs.readdirSync(copies.files), fs.readdirSync(copies.dir)], [[], []]);
});

test("a finished copy no chat knows of may hold somebody's work, so its folder stays", async (t) => {
  const { project, copies, put, read } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": "work\n" });
  await copies.tidy(new Set());
  assert.deepEqual([read("a.txt", folder), fs.readdirSync(copies.dir)], ["work\n", [id]]);
});

test("a commit or a branch that is only in the copy keeps it, also when all files are the project's", async (t) => {
  for (const [name, content] of [["refs/heads/main", "2".repeat(40)], ["refs/heads/feat/new", "1".repeat(40)], ["HEAD", "ref: refs/heads/other\n"], ["packed-refs", `${"3".repeat(40)} refs/heads/old\n`]]) {
    const { project, copies, put } = place(t, { "a.txt": "a\n", ".git/HEAD": "ref: refs/heads/main\n", ".git/refs/heads/main": "1".repeat(40), ".git/objects/x": "" });
    const { id, folder } = await copies.make(project, "x");
    assert.equal(await copies.needless(id), true);
    put(folder, { [`.git/${name}`]: content });
    assert.equal(await copies.needless(id), false, name);
  }
});

test("what git keeps apart from the files holds a copy as well: staged, committed and taken back, in a repository of its own", { skip: spawnSync("git", ["--version"]).status !== 0 }, async (t) => {
  const git = (dir, ...args) => assert.equal(spawnSync("git", ["-C", dir, "-c", "user.name=x", "-c", "user.email=x@example.com", "-c", "commit.gpgsign=false", "-c", "maintenance.auto=false", ...args], { encoding: "utf8" }).status, 0, args.join(" "));
  const { project, copies, put } = place(t, { "a.txt": "a\n" });
  git(project, "init", "-q");
  git(project, "add", ".");
  git(project, "commit", "-qm", "first");
  const ways = {
    looked: [true, (folder) => { fs.utimesSync(path.join(folder, "a.txt"), new Date(), new Date()); git(folder, "status"); put(folder, { "a.txt": "a\n" }); }],
    staged: [false, (folder) => { put(folder, { "a.txt": "b\n" }); git(folder, "add", "."); put(folder, { "a.txt": "a\n" }); }],
    "taken back": [false, (folder) => { put(folder, { "a.txt": "b\n" }); git(folder, "commit", "-qam", "second"); git(folder, "reset", "-q", "--hard", "HEAD~1"); }],
    "a branch with the name of the index": [false, (folder) => git(folder, "branch", "index")],
    "a hook": [false, (folder) => { fs.mkdirSync(path.join(folder, ".git", "hooks"), { recursive: true }); fs.writeFileSync(path.join(folder, ".git", "hooks", "pre-commit"), "#!/bin/sh\n"); }],
    nested: [false, (folder) => { fs.mkdirSync(path.join(folder, "sub")); git(path.join(folder, "sub"), "init", "-q"); git(path.join(folder, "sub"), "commit", "-qm", "x", "--allow-empty"); }],
  };
  for (const [name, [goes, work]] of Object.entries(ways)) {
    const { id, folder } = await copies.make(project, "x");
    work(folder);
    assert.equal(await copies.needless(id), goes, name);
  }
});

test("a hook that may run now, or a link that leads elsewhere, is a change as well", posix, async (t) => {
  const { project, copies, put } = place(t, { "a.txt": "a\n", ".git/HEAD": "ref: refs/heads/main\n", ".git/refs/heads/main": "1".repeat(40), ".git/objects/x": "", ".git/hooks/one": "#!/bin/sh\n", ".git/hooks/two": "#!/bin/sh\n" });
  fs.symlinkSync("one", path.join(project, ".git", "hooks", "pre-push"));
  for (const change of [
    (hooks) => fs.chmodSync(path.join(hooks, "one"), 0o755),
    (hooks) => { fs.rmSync(path.join(hooks, "pre-push")); fs.symlinkSync("two", path.join(hooks, "pre-push")); },
  ]) {
    const { id, folder } = await copies.make(project, "x");
    assert.equal(await copies.needless(id), true);
    change(path.join(folder, ".git", "hooks"));
    assert.equal(await copies.needless(id), false, String(change));
  }
});

test("a version that is in the project only together with somebody else's change keeps the copy", async (t) => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "x");
  const lines = text(20).split("\n");
  put(folder, { "a.txt": lines.with(1, "the answer").join("\n") });
  put(project, { "a.txt": lines.with(1, "the answer").with(15, "the person").join("\n") });
  assert.deepEqual([(await copies.missing(id)).state, await copies.needless(id)], ["gone", false]);
});

test("a file that is new on both sides is only the same under the same spelling", { skip: !["darwin", "win32"].includes(process.platform) }, async (t) => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "New.js": "new\n" });
  put(project, { "new.js": "new\n" });
  assert.deepEqual(names((await copies.changes(id)).files), ["New.js"]);
  assert.equal(await copies.needless(id), false);
});

test("a copy exchanged while it is compared tells nothing of what is there now", posix, async (t) => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": "new\n" });
  let done = false;
  await assert.rejects(copies.changes(id, () => {
    if (!done) swapped(folder, (at) => { fs.mkdirSync(at); put(at, { "secret.txt": "secret\n" }); });
    done = true;
    return true;
  }), { code: "copy_unknown" });
});

test("a version the project had and lost again is nowhere else, so the copy stays", async (t) => {
  for (const person of [null, "another one\n"]) {
    const { project, copies, put, read } = place(t);
    const { id, folder } = await copies.make(project, "x");
    put(folder, { "a.txt": "new\n", "b.txt": "b\n" });
    put(project, { "a.txt": "new\n" });
    const { were, state } = await copies.missing(id);
    assert.equal(state, "open");
    put(project, { "b.txt": "b\n" });
    if (person) put(project, { "a.txt": person });
    else fs.rmSync(path.join(project, "a.txt"));
    assert.equal(await copies.needless(id), false);
    assert.equal((await copies.arrived(id, were, all)).state, "kept");
    assert.deepEqual((await copies.changes(id)).files, [], "the person has seen it and decided");
    assert.equal(read("a.txt", folder), "new\n");
  }
});

test("without a look at the project no copy goes", async (t) => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": "new\n" });
  put(project, { "a.txt": "new\n" });
  await copies.missing(id);
  assert.deepEqual([await copies.needless(id, () => false), await copies.needless(id)], [false, true]);
});

test("a file written under its old spelling still waits for the new one", async (t) => {
  const { project, copies, put } = place(t);
  put(project, { probe: "" });
  if (!fs.existsSync(path.join(project, "PROBE"))) return t.skip("this disk tells the two apart");
  fs.rmSync(path.join(project, "probe"));
  const { id, folder } = await copies.make(project, "x");
  fs.renameSync(path.join(folder, "a.txt"), path.join(folder, "A.txt"));
  put(folder, { "A.txt": "new\n" });
  const { were } = await copies.missing(id);
  put(project, { "A.txt": "new\nand mine\n" });
  assert.equal((await copies.arrived(id, were, all)).state, "open");
  fs.renameSync(path.join(project, "a.txt"), path.join(project, "A.txt"));
  assert.equal((await copies.arrived(id, were, all)).state, "kept");
});

test("what the project has once stays known, whatever becomes of it there", async (t) => {
  const { project, copies, put, read } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "a.txt": read("a.txt").replace("line 2\n", "two\n"), "src/b.js": "new\n" });
  const { were } = await copies.missing(id);
  put(project, { "a.txt": read("a.txt", folder) });
  await copies.arrived(id, were, all);
  put(project, { "a.txt": "the person\n" });
  assert.deepEqual(open((await copies.changes(id)).files), ["src/b.js"]);
});

test("what decides over programs is the person's to take over", async (t) => {
  const { project, copies, put } = place(t, { "CLAUDE.md": "a\n", ".mcp.json": "{}", "x.txt": "x\n" });
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "CLAUDE.md": "b\n", ".claude/settings.json": "{}", "sub/Agents.md": "c\n", ".git/hooks/pre-commit": "evil", "x.txt": "y\n" });
  assert.deepEqual(open((await copies.changes(id)).files), [".claude/settings.json guarded", "CLAUDE.md guarded", "sub/Agents.md guarded", "x.txt"]);
  assert.deepEqual((await copies.missing(id)).files.map(({ why }) => why), ["guarded", "guarded", "guarded", ""]);
  for (const name of [".GIT/config", "a/.git\u200c/x", ".git./x", "git~1/x", "claude.md", ".Codex/x", "AGENTS.override.md", ".husky/pre-commit", ".githooks/x", "a/.vscode/tasks.json", ".gemini/config.json", "a/.agent/hooks.json", ".agents/x", "GEMINI.md"]) assert.ok(guarded(name), JSON.stringify(name));
  for (const name of ["git/x", "my.claude.md", ".github/workflows/x.yml", "agents/x.md"]) assert.ok(!guarded(name), name);
});

test("nothing outside the project is read", posix, async (t) => {
  const { dir, project, copies, put, read } = place(t);
  put(dir, { "secret/key.txt": "secret" });
  fs.linkSync(path.join(dir, "secret", "key.txt"), path.join(project, "second-name.txt"));
  const { id, folder } = await copies.make(project, "x");
  assert.equal(read("second-name.txt", folder), null);
  fs.symlinkSync(path.join(dir, "secret", "key.txt"), path.join(folder, "link.txt"));
  put(folder, { "src/key.txt": "changed", "a.txt": "changed" });
  // The project's folder leads out by now, and one of its files too.
  fs.renameSync(path.join(project, "src"), path.join(dir, "src-before"));
  fs.symlinkSync(path.join(dir, "secret"), path.join(project, "src"));
  fs.rmSync(path.join(project, "a.txt"));
  fs.symlinkSync(path.join(dir, "secret", "key.txt"), path.join(project, "a.txt"));
  const { files } = await copies.changes(id);
  assert.ok(files.length > 2);
  const shown = await Promise.all(files.map(({ path: name }) => copies.difference(id, name).catch(({ code }) => code)));
  assert.ok(!JSON.stringify([shown, (await copies.missing(id)).files]).includes("secret"));
});

test("programs keep what they need, a repository of the person's own is not shared", async (t) => {
  const { project, copies, put, read } = place(t, { "a.txt": "a\n", "node_modules/x/index.js": "x", ".claude/worktrees/other/big.txt": "big", ".claude/settings.json": "{}" });
  put(project, { ".git": "gitdir: /somewhere/else\n" });
  const { id, folder } = await copies.make(project, "x");
  assert.equal(read("node_modules/x/index.js", folder), "x");
  assert.equal(read(".claude/settings.json", folder), "{}");
  for (const name of [".git", ".claude/worktrees"]) assert.ok(!fs.existsSync(path.join(folder, name)), name);
  put(folder, { "node_modules/x/index.js": "y", "node_modules/new.js": "z" });
  assert.deepEqual(await copies.changes(id), { files: [], left: 0 });
});

test("files too large to compare line by line, pictures, and the right to run", posix, async (t) => {
  const { project, copies, put } = place(t, { "run.sh": "echo\n" });
  const big = Buffer.alloc(1024 * 1024 + 5, 97);
  put(project, { "big.bin": big, "other.bin": big, "p.png": Buffer.from([1, 0, 2]) });
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "big.bin": Buffer.alloc(3 * 1024 * 1024, 98), "other.bin": Buffer.alloc(1024 * 1024 + 9, 98), "p.png": Buffer.from([1, 0, 3]), "new.bin": big });
  fs.chmodSync(path.join(folder, "run.sh"), 0o755);
  put(project, { "other.bin": Buffer.alloc(1024 * 1024 + 5, 99) });
  const { files } = await copies.changes(id);
  assert.deepEqual(open(files), ["big.bin", "new.bin", "other.bin clash", "p.png", "run.sh"]);
  assert.ok(files.every(({ lines, path: name }) => lines === (name === "run.sh")));
  const told = await copies.missing(id);
  assert.deepEqual(told.files.map(({ path: name, program, text: lines }) => [name, program, lines]), [["big.bin", false, ""], ["new.bin", false, ""], ["other.bin", false, ""], ["p.png", false, ""], ["run.sh", true, "@@ 1 @@"]]);
  fs.copyFileSync(path.join(folder, "big.bin"), path.join(project, "big.bin"));
  await copies.arrived(id, told.were, all);
  assert.deepEqual(names((await copies.changes(id)).files), ["new.bin", "other.bin", "p.png", "run.sh"]);
});

test("a large file that went in the copy, and one the person changed meanwhile", async (t) => {
  const { project, copies, put } = place(t);
  const big = Buffer.alloc(1024 * 1024 + 5, 97);
  put(project, { "big.bin": big, "kept.bin": big });
  const { id, folder } = await copies.make(project, "x");
  for (const name of ["big.bin", "kept.bin"]) fs.rmSync(path.join(folder, name));
  put(project, { "kept.bin": Buffer.alloc(1024 * 1024 + 6, 98) });
  assert.deepEqual((await copies.changes(id)).files.map(({ path: name, kind, open: why }) => [name, kind, why]), [["big.bin", "deleted", undefined], ["kept.bin", "deleted", "clash"]]);
});

test("a repository inside the project stays with the copy or is none", async (t) => {
  const { project, copies, put, read } = place(t, { ".git/modules/lib/HEAD": "ref", "lib/.git": "gitdir: ../.git/modules/lib\n", "tree/.git": "gitdir: /somewhere/.git/worktrees/tree\n", "up/.git": "gitdir: ../../other/.git\n" });
  // git writes into the working folder that a repository names, wherever it is.
  put(project, { ".git/modules/lib/config": "[core]\n\tworktree = ../../../lib\n", "away/.git/config": `[core]\n\tworktree = ${path.join(project, "away")}\n`, "split/.git/config.worktree": "[core] worktree = ../../..\n" });
  const { folder } = await copies.make(project, "x");
  assert.deepEqual(["lib/.git", "tree/.git", "up/.git", "away/.git/config", "split/.git/config.worktree"].map((name) => read(name, folder) !== null), [true, false, false, false, false]);
  assert.ok(read("tree/.git"));
});

test("no repository of somebody else is within reach of a copy, however its name is written or where it lies", posix, async (t) => {
  const { dir, project, copies, put, read } = place(t, { "a.txt": "a\n", "tree/.git": "gitdir: ../link\n", "mod/.GIT": "gitdir: /somewhere/.git\n", "own/.git/HEAD": "ref", "shared/.git/commondir": "../../link\n" });
  put(dir, { "foreign/HEAD": "ref" });
  put(project, { "node_modules/lib/.git": `gitdir: ${path.join(dir, "foreign")}\n`, "node_modules/lib/index.js": "x" });
  fs.symlinkSync(path.join(dir, "foreign"), path.join(project, "link"));
  fs.mkdirSync(path.join(project, "straight"));
  fs.symlinkSync("../link", path.join(project, "straight", ".git"));
  const { id, folder } = await copies.make(project, "x");
  assert.deepEqual(["tree", "mod", "node_modules/lib", "own", "shared", "straight"].filter((name) => fs.readdirSync(path.join(folder, name)).some((entry) => /^\.git$/i.test(entry))), ["own"]);
  assert.equal(read("node_modules/lib/index.js", folder), "x");
  assert.deepEqual([read("foreign/HEAD", dir), await copies.changes(id)], ["ref", { files: [], left: 0 }]);
});

test("large files are told apart by what is in them", async (t) => {
  const { project, copies, put } = place(t);
  const big = (letter) => Buffer.alloc(1024 * 1024 + 5, letter);
  const then = new Date(1_700_000_000_000);
  const same = (root, name, content) => { put(root, { [name]: content }); fs.utimesSync(path.join(root, name), then, then); };
  for (const name of ["gone.bin", "both.bin", "open.bin"]) same(project, name, big("a"));
  const { id, folder } = await copies.make(project, "x");
  fs.rmSync(path.join(folder, "gone.bin"));
  const of = async (name) => (await copies.changes(id)).files.find((one) => one.path === name);
  const before = await of("gone.bin");
  same(project, "gone.bin", big("b"));
  assert.notEqual((await of("gone.bin")).seen, before.seen, "same size, same time, other content");
  assert.equal((await of("gone.bin")).open, "clash");
  for (const root of [project, folder]) put(root, { "both.bin": big("c") });
  assert.equal(await of("both.bin"), undefined, "both did the same");
  put(folder, { "open.bin": big("d") });
  put(project, { "open.bin": big("e") });
  assert.equal((await of("open.bin")).open, "clash");
});

test("a guarded file both changed says so and is shown against what the project has now", async (t) => {
  const { project, copies, put } = place(t, { "AGENTS.md": "base\n", "CLAUDE.md": "base\n" });
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "AGENTS.md": "copy\n", "CLAUDE.md": "copy\n" });
  put(project, { "AGENTS.md": "person\n" });
  const { files } = await copies.changes(id);
  assert.deepEqual(files.map(({ path: name, open, clash }) => [name, open, clash]), [["AGENTS.md", "guarded", true], ["CLAUDE.md", "guarded", undefined]]);
  assert.deepEqual((await copies.difference(id, "AGENTS.md")).lines, [["-", "person"], ["+", "copy"]]);
});

test("what cannot be read is named and not forgotten", { skip: process.platform === "win32" || process.getuid() === 0 }, async (t) => {
  const { project, copies, put } = place(t, { "a.txt": "a\n", "twice.txt": "a\n" });
  fs.linkSync(path.join(project, "twice.txt"), path.join(project, "twice-too.txt"));
  fs.symlinkSync("a.txt", path.join(project, "link"));
  const { id, folder } = await copies.make(project, "x");
  assert.deepEqual(await copies.changes(id), { files: [], left: 0 }, "second names the project had before");
  put(folder, { "one.txt": "only here\n", "shut/work.txt": "only here\n" });
  fs.linkSync(path.join(folder, "one.txt"), path.join(folder, "two.txt"));
  fs.symlinkSync("one.txt", path.join(folder, "new-link"));
  fs.rmSync(path.join(folder, "link"));
  fs.chmodSync(path.join(folder, "a.txt"), 0);
  fs.chmodSync(path.join(folder, "shut"), 0);
  try {
    assert.deepEqual(open((await copies.changes(id)).files), ["a.txt", "link", "new-link", "one.txt", "shut", "two.txt"].map((name) => `${name} unreadable`));
    const told = await copies.missing(id);
    assert.ok(told.files.every(({ why, text: lines }) => why === "unreadable" && !lines));
    fs.rmSync(path.join(project, "link"));
    assert.equal((await copies.arrived(id, told.were, all)).state, "open");
  } finally {
    fs.chmodSync(path.join(folder, "shut"), 0o700);
  }
});

test("a name that only changed between small and capital letters is a change", async (t) => {
  const { project, copies, put } = place(t, { "a.txt": "a\n", "b.txt": "b\n", "Src/x.js": "x\n", "Src/y.js": "y\n" });
  const { id, folder } = await copies.make(project, "x");
  fs.renameSync(path.join(folder, "a.txt"), path.join(folder, "A.txt"));
  fs.renameSync(path.join(folder, "Src"), path.join(folder, "src"));
  fs.renameSync(path.join(folder, "b.txt"), path.join(folder, "B.txt"));
  put(folder, { "src/x.js": "new\n", "B.txt": "copy\n" });
  put(project, { "b.txt": "person\n" });
  const told = await copies.missing(id);
  assert.ok(["A.txt", "src/x.js", "src/y.js"].every((name) => names(told.files).includes(name)));
  // Where a disk tells the two apart, B.txt is just a new file.
  assert.ok(told.files.some(({ path: name, why }) => /^b\.txt$/i.test(name) && why === "clash") || names(told.files).includes("b.txt"));
  fs.renameSync(path.join(project, "a.txt"), path.join(project, "A.txt"));
  await copies.arrived(id, told.were, all);
  assert.ok(!names((await copies.changes(id)).files).includes("A.txt"));
});

test("a file where a folder was, and a folder where a file was", async (t) => {
  const { project, copies, put } = place(t, { "a": "a\n", "d/x": "x\n", "other": "o\n" });
  const { id, folder } = await copies.make(project, "x");
  for (const name of ["a", "d"]) fs.rmSync(path.join(folder, name), { recursive: true });
  put(folder, { "a/b": "b\n", "d": "d\n", "other": "new\n" });
  assert.deepEqual(open((await copies.changes(id)).files), ["a clash", "a/b clash", "d clash", "d/x clash", "other"]);
  const { were } = await copies.missing(id);
  for (const name of ["a", "d"]) fs.rmSync(path.join(project, name), { recursive: true });
  put(project, { "a/b": "b\n", "d": "d\n", "other": "new\n" });
  assert.equal((await copies.arrived(id, were, all)).state, "gone");
});

test("a whole disk is no project", async (t) => {
  const { dir, copies } = place(t);
  await assert.rejects(copies.make(dir, "x"), { code: "project_large" });
  assert.deepEqual(fs.readdirSync(copies.dir), []);
});

test("file-by-file copies leave Git's transient maintenance lock with its owner", async (t) => {
  const lock = ".git/objects/maintenance.lock", nested = ".git/modules/lib/core/objects/maintenance.lock";
  const { project, copies, read } = place(t, {
    ".git/HEAD": "ref: refs/heads/main", [lock]: "busy", [nested]: "running", ".git/index.lock": "pending", "objects/maintenance.lock": "user file",
  });
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: "linux2" });
  let made;
  try { made = await copies.make(project, "x"); } finally { Object.defineProperty(process, "platform", { value: real }); }
  assert.equal(read(lock), "busy");
  assert.equal(read(lock, made.folder), null);
  assert.equal(read(nested), "running");
  assert.equal(read(nested, made.folder), null);
  assert.equal(read(".git/index.lock", made.folder), "pending");
  assert.equal(read("objects/maintenance.lock", made.folder), "user file");
});

test("without a way to clone whole folders the copy is the same", async (t) => {
  const { project, copies, put, read } = place(t);
  put(project, { "node_modules/a/b.js": "b", ".git/HEAD": "ref" });
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: "linux2" });
  let made;
  try { made = await copies.make(project, "x"); } finally { Object.defineProperty(process, "platform", { value: real }); }
  for (const name of ["a.txt", "src/b.js", ".gitignore", "node_modules/a/b.js", ".git/HEAD"]) assert.equal(read(name, made.folder), read(name));
  assert.deepEqual(await copies.changes(made.id), { files: [], left: 0 });
});

test("comparing a large copy checks every project file by content and skips dependencies", async (t) => {
  const files = {};
  for (let i = 0; i < 2500; i += 1) files[`d${i % 50}/f${i}.js`] = `file ${i}\n${text(20)}`;
  for (let i = 0; i < 4000; i += 1) files[`node_modules/p${i % 100}/f${i}.js`] = "x";
  const { project, copies, put } = place(t, files);
  const started = performance.now();
  const { id, folder } = await copies.make(project, "x");
  const made = performance.now();
  put(folder, { "d1/f1.js": "new\n" });
  const real = { openSync: fs.openSync, lstat: fs.promises.lstat };
  t.after(() => { fs.openSync = real.openSync; fs.promises.lstat = real.lstat; });
  const [opened, looked] = [new Set(), new Set()];
  fs.openSync = (file, ...rest) => { opened.add(path.basename(String(file))); return real.openSync(file, ...rest); };
  fs.promises.lstat = (file, ...rest) => { looked.add(String(file)); return real.lstat(file, ...rest); };
  await copies.missing(id);
  t.diagnostic(`copied in ${Math.round(made - started)} ms, compared in ${Math.round(performance.now() - made)} ms`);
  assert.equal([...opened].filter((name) => name.endsWith(".js")).length, 2500);
  assert.ok(looked.size >= 2500 && ![...looked].some((file) => file.includes("node_modules")));
});

test(".gitignore is read as git reads it", { skip: spawnSync("git", ["--version"]).status !== 0 }, (t) => {
  const { project, put, read } = place(t, {
    ".gitignore": "# x\n*.log\n!keep.log\n/root.txt\nbuild/\ndocs/*.pdf\n**/tmp\na/**/z\n\\#odd\n[ab].c\nspace \\ \nfoo/bar\n*.sw?\n[!x]y.t\nq/**\n",
    "sub/.gitignore": "!deep.log\n/only\n*.txt\n",
  });
  const all = ["a.log", "keep.log", "sub/a.log", "sub/deep.log", "root.txt", "sub/root.txt", "build/x", "sub/build/x.js", "build.js", "docs/a.pdf", "docs/x/a.pdf", "tmp/x", "k/tmp/y", "a/z", "a/b/c/z", "a/zz", "#odd", "a.c", "c.c", "foo/bar/x", "sub/foo/bar", "sub/only", "sub/k/only", "x.swp", "zy.t", "xy.t", "q/w", "q", "readme.md", "build/keep.log"];
  put(project, Object.fromEntries(all.filter((name) => !["q"].includes(name)).map((name) => [name, ""])));
  assert.equal(spawnSync("git", ["init", "-q", "."], { cwd: project }).status, 0);
  const wanted = spawnSync("git", ["check-ignore", "--stdin", "--no-index"], { cwd: project, input: all.join("\n"), encoding: "utf8" }).stdout.trim().split("\n").sort();
  const ignored = ignoring((name) => read(name) || "");
  assert.deepEqual(all.filter(ignored).sort(), wanted);
});

test("a rule with many stars says the same and is answered at once", () => {
  const says = (rule, name) => ignoring((file) => (file === ".gitignore" ? rule : ""))(name);
  for (const [rule, name, wanted] of [
    ["*a*b*c*d*", "xaxbxcxd", true], ["*a*b*c*d*", "xaxbxdxc", false], ["*a*b*c*d*.js", "abcd.js/x", true],
    ["a/**/b/**/c/**/d/*", "a/b/x/c/d/e", true], ["a/**/b/**/c/**/d/*", "a/b/x/c/e", false], ["/*?*?*?*[!x]", "abcx", false],
  ]) assert.equal(says(rule, name), wanted, `${rule} ${name}`);
  const started = performance.now();
  assert.equal(says("*a*a*a*a*a*a*a*b", "a".repeat(250)), false);
  assert.ok(performance.now() - started < 1000);
});

/** A disk that fails for what `hit` names, with nothing else wrong: `ways` are the calls that fail. */
function badDisk(t, hit, ways = ["readdir", "lstat"]) {
  const real = Object.fromEntries(ways.map((way) => [way, fs.promises[way]]));
  const well = () => Object.assign(fs.promises, real);
  t.after(well);
  for (const way of ways) {
    fs.promises[way] = async (at, ...rest) => {
      if (hit(String(at))) throw Object.assign(new Error("input/output"), { code: "EIO" });
      return real[way](at, ...rest);
    };
  }
  return well;
}

test("a folder or file the disk does not answer for is not one that is gone", async (t) => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "Teil 1");
  put(folder, { "a.txt": "new\n" });
  for (const [way, at] of [["readdir", "src"], ["lstat", path.join("src", "b.js")]]) {
    const well = badDisk(t, (asked) => asked === path.join(folder, at), [way]);
    await assert.rejects(copies.changes(id), { code: "EIO" });
    await assert.rejects(copies.arrived(id, new Map(), all), { code: "EIO" });
    well();
  }
  assert.deepEqual(names((await copies.changes(id)).files), ["a.txt"]);
});

test("no copy is made of a project the disk does not answer for, nor one that may still lead into its repository", async (t) => {
  const { dir, project, copies, put } = place(t);
  put(project, { "sub/.git": `gitdir: ${path.join(dir, "elsewhere")}\n` });
  for (const hit of [(at) => at === path.join(project, "src"), (at) => at.endsWith(`${path.sep}sub`) && !at.startsWith(project) && !at.startsWith(copies.dir)]) {
    const well = badDisk(t, hit);
    await assert.rejects(copies.make(project, "Teil 1"), { code: "EIO" });
    well();
  }
  assert.deepEqual(fs.readdirSync(copies.dir), []);
  const { folder } = await copies.make(project, "Teil 1");
  assert.ok(!fs.existsSync(path.join(folder, "sub", ".git")));
});

test("a file .gitignore names keeps its place in the project under a new name", async (t) => {
  const big = "x".repeat(3 * 1024 * 1024);
  const { project, copies, put } = place(t, { ".gitignore": "*.log\n", "old.log": "old\n", "big.log": big });
  const { id, folder } = await copies.make(project, "x");
  fs.renameSync(path.join(folder, "old.log"), path.join(folder, "new.log"));
  fs.renameSync(path.join(folder, "big.log"), path.join(folder, "large.log"));
  put(folder, { "run.log": "new\n" });
  const { files, left } = await copies.changes(id);
  assert.deepEqual([open(files), left], [["big.log", "large.log", "new.log", "old.log"], 1]);
});

/** Another folder comes to the place of the project. */
function exchange(project, content) {
  fs.renameSync(project, `${project}-old`);
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "a.txt"), content);
}

test("a folder that comes to the project's place while it is copied reaches nobody", posix, async (t) => {
  const { dir, project, copies } = place(t);
  const real = fs.promises.readdir;
  t.after(() => { fs.promises.readdir = real; });
  for (const at of [project, path.join(project, "src")]) {
    let done = false;
    fs.promises.readdir = async (asked, ...rest) => {
      const found = await real(asked, ...rest);
      if (asked === at && !done) { done = true; exchange(project, "secret\n"); }
      return found;
    };
    await assert.rejects(copies.make(project, "x"), { code: "folder_gone" });
    fs.promises.readdir = real;
    for (const place of [copies.dir, path.join(dir, "consens")]) assert.deepEqual(fs.existsSync(place) ? fs.readdirSync(place) : [], []);
    fs.rmSync(project, { recursive: true });
    fs.renameSync(`${project}-old`, project);
  }
});

test("a project taken away or exchanged while it is compared shows nothing of what is there", posix, async (t) => {
  for (const [end, after] of [["taken away", (state) => { state.may = false; }], ["exchanged", (state, project) => exchange(project, "secret\n")]]) {
    const { project, copies, put } = place(t);
    const { id, folder } = await copies.make(project, "x");
    put(folder, { "a.txt": "answer\n", "src/b.js": "answer\n" });
    put(project, { "a.txt": "secret\n" });
    const state = { may: true };
    const version = copies.version.bind(copies);
    copies.version = async (at, name) => {
      const file = await version(at, name);
      if (at === project && name === "src/b.js") after(state, project);
      return file;
    };
    const { lines } = await copies.difference(id, "a.txt", () => state.may);
    assert.ok(!JSON.stringify(lines).includes("secret"), end);
    assert.equal(lines.filter(([kind]) => kind === "-").length, 20, "against what the copy began with");
  }
});

test("restarted cleanup cannot assume a previously marked copy is safe with a missing project or pending Git work", async (t) => {
  for (const marker of ["", "MERGE_HEAD", "REVERT_HEAD", "rebase-apply", "sequencer", "BISECT_LOG", "index.lock"]) {
    const { project, copies, put, read } = place(t, { "a.txt": "a", ".git/HEAD": "ref: refs/heads/main\n", ".git/refs/heads/main": "1".repeat(40) });
    const { id, folder } = await copies.make(project, "x");
    await copies.leaving(id);
    if (!marker) fs.renameSync(project, project + "-away");
    else if (["rebase-apply", "sequencer"].includes(marker)) fs.mkdirSync(path.join(folder, ".git", marker));
    else put(folder, { [`.git/${marker}`]: "pending" });
    for (let i = 0; i < 2; i++) await new Copies(copies).tidy(new Set());
    assert.equal(read("a.txt", folder), "a", marker || "disconnected");
  }
});

const withGit = { skip: spawnSync("git", ["--version"]).status !== 0 };
function git(folder, ...args) {
  const result = spawnSync("git", ["-C", folder, "-c", "user.name=x", "-c", "user.email=x@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test("discard removes a local Git clone sharing objects with its source inside the copy", withGit, async t => {
  const { project, copies } = place(t, { a: "original" });
  git(project, "init", "-q");
  git(project, "add", ".");
  git(project, "commit", "-qm", "one");
  const { id, folder } = await copies.make(project, "x");
  git(folder, "clone", "--local", "-q", ".", "clone");
  const blob = git(folder, "rev-parse", "HEAD:a");
  const object = path.join(".git", "objects", blob.slice(0, 2), blob.slice(2));
  assert.ok(fs.statSync(path.join(folder, object)).nlink > 1);
  copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
  await copies.drop(id, { checked: true });
  assert.deepEqual([fs.readdirSync(copies.files), fs.readdirSync(copies.dir)], [[], []]);
  assert.equal(git(project, "show", "HEAD:a"), "original");
});

test("an unchosen answer inherits the index and Git operations even with no HEAD, unresolved refs, nested repositories or no Git", withGit, async t => {
  const { project, copies, put } = place(t, { "a.txt": "original" });
  git(project, "init", "-q");
  git(project, "add", ".");
  const check = async () => {
    const { id, folder } = await copies.make(project, "x");
    if (copies.repository.git) git(folder, "status", "--short");
    await copies.drop(id);
    assert.deepEqual([fs.existsSync(folder), fs.existsSync(copies.path(id))], [false, false]);
  };
  await check();
  git(project, "commit", "-qm", "one");
  put(project, { "a.txt": "staged" });
  git(project, "add", ".");
  await check();
  put(project, { ".git/refs/remotes/origin/HEAD": "ref: refs/remotes/origin/gone\n", ".git/MERGE_HEAD": git(project, "rev-parse", "HEAD") + "\n" });
  await check();
  put(project, { "deep/in/repo/x": "nested" });
  git(path.join(project, "deep/in/repo"), "init", "-q");
  await check();
  copies.repository.git = "";
  await check();
});

test("an inherited gitlink goes, work under its ignored directories does not", withGit, async t => {
  const { project, copies, put } = place(t, { "a.txt": "original" });
  git(project, "init", "-q");
  git(project, "add", ".");
  git(project, "commit", "-qm", "one");
  git(project, "update-index", "--add", "--cacheinfo", "160000", git(project, "rev-parse", "HEAD"), "vendor");
  fs.mkdirSync(path.join(project, "vendor"));
  for (const change of [false, true]) {
    const { id, folder } = await copies.make(project, "x");
    if (change) put(folder, { "vendor/.venv/work": "only here" });
    await copies.drop(id);
    assert.deepEqual([fs.existsSync(folder), fs.existsSync(copies.path(id))], [change, change]);
  }
});

test("new index entries, operations and commits survive even when no worktree files changed", withGit, async t => {
  const { project, copies, put } = place(t, { "a": "original", "b": "other" });
  git(project, "init", "-q");
  git(project, "add", ".");
  git(project, "commit", "-qm", "one");
  for (const change of [
    folder => git(folder, "update-index", "--cacheinfo", "100644", git(folder, "rev-parse", "HEAD:b"), "a"),
    folder => git(folder, "commit", "--allow-empty", "-qm", "private"),
    folder => fs.mkdirSync(path.join(folder, ".git", "sequencer")),
    folder => put(folder, { ".git/REVERT_HEAD": "pending" }),
  ]) {
    const { id, folder } = await copies.make(project, "x");
    change(folder);
    await copies.drop(id);
    await new Copies(copies).tidy(new Set());
    assert.equal(copies.get(id).pending, "changed");
  }
});

test("a restart finishes exactly the confirmed discard, including a commit, only once the project returns", withGit, async t => {
  const { project, copies, put } = place(t, { "a": "original" });
  git(project, "init", "-q");
  git(project, "add", ".");
  git(project, "commit", "-qm", "one");
  for (const change of ["", "file", "git", "ignored"]) {
    const { id, folder } = await copies.make(project, "x");
    // Keep Git's background maintenance out of this fixed discard snapshot.
    git(folder, "-c", "maintenance.auto=false", "-c", "gc.auto=0", "commit", "--allow-empty", "-qm", "only here");
    const lost = await copies.unsaved(id);
    assert.equal(lost.git, true);
    copies.prepareDiscard(id, lost.snapshot);
    fs.renameSync(project, project + "-away");
    await new Copies(copies).tidy(new Set(), new Set([id]));
    await new Copies(copies).tidy(new Set());
    assert.equal(copies.get(id).pending, "folder_gone");
    if (change === "file") put(folder, { a: "new work" });
    if (change === "ignored") put(folder, { "node_modules/a": "new work" });
    if (change === "git") git(folder, "commit", "--allow-empty", "-qm", "after confirmation");
    fs.renameSync(project + "-away", project);
    await new Copies(copies).tidy(new Set());
    assert.deepEqual([fs.existsSync(folder), fs.existsSync(copies.path(id))], [!!change, !!change]);
  }
});

test("a failed chat save cannot turn the prepared snapshot into permission", async t => {
  const { project, copies } = place(t);
  const { id, folder } = await copies.make(project, "x");
  copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
  await new Copies(copies).tidy(new Set([id]));
  await new Copies(copies).tidy(new Set());
  assert.equal(copies.get(id).pending, "unclaimed");
  assert.ok(fs.existsSync(folder));
});

test("a deferred answer is checked again on reconnection, including new work since the choice", async t => {
  const { project, copies, put } = place(t);
  for (const change of ["", "answer.txt", "node_modules/private/work.txt"]) {
    const { id, folder } = await copies.make(project, "x");
    put(folder, { "answer.txt": "unchosen" });
    put(project, { "answer.txt": "unchosen" });
    fs.renameSync(project, project + "-away");
    await copies.drop(id);
    assert.equal(copies.get(id).pending, "folder_gone");
    if (change) put(folder, { [change]: "new work" });
    fs.renameSync(project + "-away", project);
    await new Copies(copies).tidy(new Set());
    assert.deepEqual([fs.existsSync(folder), fs.existsSync(copies.path(id))], [!!change, !!change]);
  }
});

test("an initialized submodule with its own index is compared with the state it inherited", withGit, async t => {
  const { dir, project, copies, put, read } = place(t, { "a": "original" });
  const from = path.join(dir, "from");
  // Background maintenance can change the Git tree independently of either index.
  const run = (folder, ...args) => git(folder, "-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args);
  put(from, { "lib.txt": "original" });
  run(from, "init", "-q");
  run(from, "add", ".");
  run(from, "commit", "-qm", "module");
  run(project, "init", "-q");
  run(project, "add", "a");
  run(project, "-c", "protocol.file.allow=always", "submodule", "add", "-q", from, "lib");
  run(project, "commit", "-qm", "one");
  const errors = [];
  copies.log = (event, data) => { if (event === "sweep_failed") errors.push(data.error); };
  for (const change of ["status", "refresh", "work", "new", "index"]) {
    const { id, folder } = await copies.make(project, "x");
    const lib = path.join(folder, "lib");
    const { initial } = copies.get(id);
    assert.deepEqual(initial?.indexes, [path.join(".git", "index"), path.join(".git", "modules", "lib", "index")]);
    if (change === "status") {
      assert.equal(run(folder, "status", "--short"), "");
    } else {
      // Status may refresh neither, one or both indexes. Exercise both on every platform.
      const identity = file => {
        const { ino, mtimeNs } = fs.statSync(file, { bigint: true });
        return [ino, mtimeNs];
      };
      for (const [i, root] of [folder, lib].entries()) {
        const file = path.join(folder, initial.indexes[i]);
        const before = identity(file);
        run(root, "update-index", "--refresh", "--force-write-index");
        assert.notDeepEqual(identity(file), before, initial.indexes[i]);
      }
    }
    if (change === "new") put(folder, { "lib/.venv/only": "new work" });
    if (change === "work") put(folder, { "lib/lib.txt": "only here" });
    if (change === "index") run(lib, "update-index", "--skip-worktree", "lib.txt");
    await copies.drop(id);
    const kept = fs.existsSync(copies.path(id));
    const pending = kept && fs.existsSync(folder) ? copies.get(id).pending : "";
    const preserve = change !== "status" && change !== "refresh";
    assert.deepEqual([fs.existsSync(folder), kept, pending], [preserve, preserve, preserve ? "changed" : ""],
      `${change}: ${pending} ${errors.join(", ")}`);
    if (change === "new") assert.equal(read("lib/.venv/only", folder), "new work");
    if (change === "work") assert.equal(read("lib/lib.txt", folder), "only here");
    if (change === "index") assert.equal(run(lib, "ls-files", "-v", "lib.txt"), "S lib.txt");
  }
});

test("incomplete scans never authorize a discard and one damaged record does not block the rest", async t => {
  const { project, copies, put } = place(t);
  const { id, folder } = await copies.make(project, "x");
  put(folder, { "node_modules/private/x": "unreadable" });
  const read = fs.readdirSync;
  const fail = t.mock.method(fs, "readdirSync", (dir, ...args) => {
    if (dir === path.join(folder, "node_modules/private")) throw Object.assign(new Error("disk"), { code: "EIO" });
    return read(dir, ...args);
  });
  await assert.rejects(copies.unsaved(id, undefined, true), { code: "EIO" });
  fail.mock.restore();
  copies.prepareDiscard(id, (await copies.unsaved(id, undefined, true)).snapshot);
  fs.mkdirSync(copies.path("0".repeat(16)));
  fs.writeFileSync(copies.path("0".repeat(16), "copy.json"), "{");
  const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
  fs.renameSync(folder, aside);
  await new Copies(copies).tidy(new Set(), new Set([id]));
  assert.equal(fs.existsSync(aside), false);
  assert.ok(fs.existsSync(copies.path("0".repeat(16))));
});

test("a missing workspace drive cannot be mistaken for a completed removal", async t => {
  const { project, copies } = place(t);
  const { id, folder } = await copies.make(project, "x");
  await copies.leaving(id);
  fs.renameSync(copies.files, copies.files + "-away");
  fs.mkdirSync(copies.files);
  await new Copies(copies).tidy(new Set());
  assert.equal(fs.existsSync(copies.path(id)), true);
  fs.rmdirSync(copies.files);
  fs.renameSync(copies.files + "-away", copies.files);
  fs.rmSync(folder, { recursive: true });
  await new Copies(copies).tidy(new Set());
  assert.equal(fs.existsSync(copies.path(id)), false);
});

function repo(project) {
  git(project, "init", "-q");
  git(project, "add", ".");
  git(project, "commit", "-qm", "one");
}
const many = (dir, count = 250) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${dir}/${i}.txt`, "x"]));

test("a copy of a project with Git does without large ignored folders and has everything else", withGit, async t => {
  const { project, copies, put, read } = place(t, {
    ".gitignore": "/out/\nbuild/\nnode_modules/\nvendor/\n.env\n*.log\n/small/\n/clones/\n/own-env/\n.claude/\n.worktrees/\n",
    "a.txt": "a", "src/deep/b.txt": "b", "src/build/kept.txt": "tracked",
  });
  git(project, "init", "-q");
  git(project, "add", ".");
  git(project, "add", "-f", "src/build/kept.txt");
  git(project, "commit", "-qm", "one");
  put(project, {
    ...many("out"), ...many("src/deep/build"), ...many("src/build"), ...many("node_modules/x"), ...many("vendor/y"), ...many(".worktrees/z"), ...many("fresh"),
    ...many("own-env"), "own-env/pyvenv.cfg": "", ...many("clones/one"), ".env": "KEY=1", "small/notes.txt": "n", "run.log": "l", ".claude/settings.json": "{}", ".claude/worktrees/w/a.txt": "other", "src/deep/new.txt": "not committed",
  });
  git(path.join(project, "clones", "one"), "init", "-q");
  put(project, { ".worktrees/z/.git": "gitdir: /elsewhere\n" });
  const { id, folder } = await copies.make(project, "x");
  const has = (name) => fs.existsSync(path.join(folder, name));
  assert.deepEqual([...copies.get(id).left].sort(), [".worktrees", "out", "src/deep/build"]);
  for (const name of ["out", "src/deep/build", ".worktrees", ".claude/worktrees"]) assert.ok(!has(name), name);
  for (const name of [".git/HEAD", "a.txt", "src/deep/b.txt", "src/deep/new.txt", "src/build/kept.txt", "src/build/7.txt", "node_modules/x/7.txt", "vendor/y/7.txt", "own-env/7.txt", "clones/one/7.txt", "fresh/7.txt", ".env", "small/notes.txt", "run.log", ".claude/settings.json"]) assert.ok(has(name), name);
  assert.equal(git(folder, "status", "--porcelain"), git(project, "status", "--porcelain"));
  assert.deepEqual(await copies.changes(id), { files: [], left: 0 });
  assert.equal(await copies.projectChange(copies.get(id), all), "", "what stayed out is no difference");
  assert.equal((await copies.missing(id)).state, "gone");
  // What is made there anew stays behind, whatever the project has under that name.
  put(folder, { "out/7.txt": "mine", "out/new.txt": "mine", "a.txt": "changed" });
  const { files, left } = await copies.changes(id);
  assert.deepEqual([names(files), left], [["a.txt"], 2]);
  assert.equal(read("out/7.txt"), "x");
});

test("a folder no rule names is copied, also when all that lies in it now is ignored", withGit, async t => {
  const { project, copies, put } = place(t, { "a.txt": "a", ".gitignore": "*.png\n.claude/skills/\n.claude/worktrees/\n", ".claude/settings.json": "{}" });
  repo(project);
  put(project, { ...Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`art/${i}.png`, "x"])), ...many(".claude/skills"), ...many(".claude/worktrees/w") });
  const { id, folder } = await copies.make(project, "x");
  const has = (name) => fs.existsSync(path.join(folder, name));
  assert.deepEqual([copies.get(id).left, has("art/7.png"), has(".claude/skills/7.txt"), has(".claude/worktrees")], [[], true, true, false]);
  put(folder, { "art/README.md": "new" });
  assert.deepEqual(names((await copies.changes(id)).files), ["art/README.md"]);
});

test("nothing from outside comes along when a folder of the project becomes a link meanwhile", withGit, async t => {
  const { dir, project, copies, put } = place(t, { "a.txt": "a", "src/b.txt": "b", ".gitignore": "build/\n" });
  repo(project);
  put(project, many("src/build"));
  put(path.join(dir, "outside"), { "b.txt": "private" });
  const { clone } = copies;
  copies.clone = (...given) => {
    swapped(path.join(project, "src"), (folder) => fs.symlinkSync(path.join(dir, "outside"), folder));
    return clone(...given);
  };
  await assert.rejects(copies.make(project, "x"), { code: "folder_gone" });
  assert.deepEqual([fs.readdirSync(copies.files), fs.readdirSync(copies.dir)], [[], []]);
  assert.ok(fs.existsSync(path.join(dir, "outside", "b.txt")));
});

test("what a game engine made comes along although Git ignores it, what a build made does not", withGit, async t => {
  const { project, copies, put } = place(t, { ...UNITY, "tool/Cargo.toml": "", ".gitignore": "Library/\ntarget/\n" });
  fs.rmSync(path.join(project, "Library"), { recursive: true });
  repo(project);
  put(project, { ...many("Library"), ...many("tool/target") });
  const { id, folder } = await copies.make(project, "x");
  assert.deepEqual([copies.get(id).left, fs.existsSync(path.join(folder, "Library/7.txt"))], [["tool/target"], true]);
});

test("rules outside of the project's files count too, and a project without Git is copied whole", withGit, async t => {
  const { project, copies, put } = place(t, { "a.txt": "a", ".gitignore": "/out/\n" });
  put(project, { ...many("out"), ...many("mine") });
  const plain = await copies.make(project, "x");
  assert.deepEqual([copies.get(plain.id).left, fs.existsSync(path.join(plain.folder, "out/7.txt"))], [[], true]);
  git(project, "init", "-q");
  fs.mkdirSync(path.join(project, ".git", "info"), { recursive: true });
  fs.writeFileSync(path.join(project, ".git", "info", "exclude"), "/mine/\n");
  const { id, folder } = await copies.make(project, "y");
  assert.deepEqual([...copies.get(id).left].sort(), ["mine", "out"]);
  put(folder, { "mine/7.txt": "other" });
  assert.deepEqual(await copies.changes(id), { files: [], left: 1 });
});

test("a model that begins in a copy hears which folders it lacks", withGit, async t => {
  const { project, copies, put } = place(t, { "a.txt": "a", ".gitignore": "/out/\n" });
  repo(project);
  put(project, many("out"));
  const { id } = await copies.make(project, "x");
  const projects = new Projects({ copies, store: { get: (chat) => (chat === "c" ? { twin: { id } } : null) } });
  const note = leftNote(projects.leftOut("c"));
  const where = fs.realpathSync(project);
  assert.ok(note.includes(process.platform === "win32" ? JSON.stringify(where) : where) && note.includes("ignored folders: out."), note);
  assert.equal(leftNote(projects.leftOut("unknown")), "");
});
