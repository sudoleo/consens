/** What the list under an answer shows, and that looking at a folder never changes anything in it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";

import { EventEmitter } from "node:events";

import { Changes, LIMITS, clean, compare, copy, entryOf, list, tidy } from "../../connect/changes.mjs";
import { count, lineDiff } from "../../connect/diff.mjs";
import { bundle } from "../../scripts/build_connect.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { computer, fullDisk, granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const [CHAT, TURN, NEXT] = ["a", "b", "c"].map((letter) => letter.repeat(32));

/** Time enough for every thread: a busy computer must not decide what a test sees. */
const PATIENT = { before: 30_000, after: 30_000 };

function place(files, limits) {
  const [folder, dir, chat] = ["project", "changes", "chat"].map((name) => path.join(tempDir(), name));
  for (const made of [folder, chat]) fs.mkdirSync(made);
  const at = (name) => path.join(folder, name);
  const stamp = (name) => { const stat = fs.lstatSync(at(name), { throwIfNoEntry: false }); return stat && entryOf(stat).stamp; };
  // The clock of a disk on Windows stands still for up to 16 ms, and a file of the same size written twice in that time looks untouched.
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    const before = stamp(name);
    do fs.writeFileSync(at(name), text); while (before && stamp(name) === before);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  const logged = [];
  const changes = new Changes({ dir, limits: { ...PATIENT, ...limits }, kept: () => path.join(chat, "changes"), log: (_event, { error }) => logged.push(error) });
  return {
    folder, dir, chat, changes, at, write, logged,
    async answer(change, turn = TURN) {
      const job = changes.begin({ chat: CHAT, turn, folder });
      await job.ready;
      await change(job);
      return changes.finish(job);
    },
    lines: (index, turn = TURN) => changes.lines(CHAT, turn, index),
  };
}
/** The same without a thread, for what has to happen in between. */
function byHand({ folder, dir, chat }, more = {}) {
  const limits = { ...LIMITS, ...more };
  const errors = [];
  const job = { folder, at: identityOf(folder), place: path.join(dir, "0".repeat(32)), begun: Date.now(), shown: path.join(chat, "changes", `${TURN}.json`), log: ({ code }) => errors.push(code) };
  job.before = list(folder, { limits });
  return { job, errors, copy: () => copy(job, { limits }), finish: (over) => compare(job, { limits, over }) };
}
const kinds = (changes) => Object.fromEntries(changes.files.map(({ path: name, kind, lines }) => [name, lines ? kind : `${kind}, no lines`]));

/** Every file and folder with what would tell that somebody touched it, except the time it was last read. */
function everything(folder) {
  return fs.readdirSync(folder, { recursive: true }).sort().map((name) => {
    const { ino, size, mode, mtimeMs, ctimeMs, nlink } = fs.lstatSync(path.join(folder, name));
    return [name, ino, size, mode, mtimeMs, ctimeMs, nlink];
  });
}

test("changed, new and deleted files are listed with their lines, and nothing in the folder is touched for it", async () => {
  const { answer, write, at, lines, folder, dir, chat } = place({ "a.txt": "one\ntwo\n", "old.txt": "old\n", "same.txt": "x", "pic.png": "\0\u0001", "src/deep/b.js": "1\n" });
  let after;
  const begun = everything(folder);
  const changes = await answer(() => {
    assert.deepEqual(everything(folder), begun, "before the answer");
    write("a.txt", "one\nzwei\n");
    write("new/n.txt", "new\n");
    write("same.txt", "x");
    write("pic.png", "\0\u0002\u0003");
    fs.rmSync(at("old.txt"));
    after = everything(folder);
  });
  assert.deepEqual(everything(folder), after, "after the answer");
  assert.deepEqual(kinds(changes), { "a.txt": "changed", "new/n.txt": "added", "old.txt": "deleted", "pic.png": "changed, no lines" });
  assert.deepEqual([Object.keys(changes), changes.project], [["files", "more", "project"], false]);
  assert.deepEqual(changes.files[0], { path: "a.txt", kind: "changed", added: 1, removed: 1, lines: true });
  assert.deepEqual(lines(0), { path: "a.txt", kind: "changed", lines: [[" ", "one"], ["-", "two"], ["+", "zwei"]], from: "1 1", cut: false });
  assert.deepEqual([lines(1).lines, lines(2).lines, lines(3), lines(9), lines(0, NEXT)], [[["+", "new"]], [["-", "old"]], null, null, null]);
  if (process.platform !== "win32") for (const file of [path.join(chat, "changes", `${TURN}.json`), ...fs.readdirSync(dir, { recursive: true }).map((name) => path.join(dir, name))]) assert.equal(fs.statSync(file).mode & 0o077, 0, file);
  assert.equal(await answer(() => {}, NEXT), null);
});

test("the list says whether a changed file lies in a project with git", async () => {
  const { answer, write, at } = place({ "report.md": "one\n", "shop/.git/HEAD": "ref\n", "shop/src/a.js": "1\n", "side/.git": "gitdir: elsewhere\n" });
  assert.equal((await answer(() => { write("report.md", "two\n"); write("made/chart.py", "1\n"); })).project, false, "one that lies beside them does not count");
  assert.equal((await answer(() => { write("report.md", "three\n"); write("shop/src/a.js", "2\n"); }, NEXT)).project, true);
  assert.equal((await answer(() => write("side/b.js", "1\n"), "c".repeat(32))).project, true, "a worktree has a file there");
  fs.mkdirSync(at(".git"));
  assert.equal((await answer(() => write("made/chart.py", "2\n"), "d".repeat(32))).project, true);
});

test("a file with a second name is listed and its content is neither copied nor shown", posix, async () => {
  const { answer, folder, at, write, dir } = place({ "a.txt": "x\n" });
  const elsewhere = path.join(tempDir(), "secret");
  fs.writeFileSync(elsewhere, "secret\n");
  fs.linkSync(elsewhere, at("hard.txt"));
  fs.symlinkSync(elsewhere, at("soft.txt"));
  const changes = await answer(() => { fs.appendFileSync(at("hard.txt"), "more\n"); fs.linkSync(elsewhere, at("second.txt")); write("a.txt", "y\n"); });
  assert.deepEqual(kinds(changes), { "a.txt": "changed", "hard.txt": "changed, no lines", "second.txt": "added, no lines" });
  assert.ok(!fs.readdirSync(dir, { recursive: true }).some((name) => { const file = path.join(dir, name); return fs.statSync(file).isFile() && fs.readFileSync(file, "utf8").includes("secret"); }));
  assert.ok(folder);
});

test("only new rights are listed as such, and a file nobody may read any more has not changed", posix, async () => {
  const { answer, at } = place({ "a.sh": "x\n", "b.txt": "y\n" });
  const changes = await answer(() => { fs.chmodSync(at("a.sh"), 0o755); fs.chmodSync(at("b.txt"), 0o000); });
  fs.chmodSync(at("b.txt"), 0o644);
  assert.deepEqual(changes.files, [
    { path: "a.sh", kind: "changed", added: 0, removed: 0, lines: false, rights: ["644", "755"] },
    { path: "b.txt", kind: "changed", added: 0, removed: 0, lines: false, rights: ["644", "000"] },
  ]);
});

test("empty folders and what programs keep for themselves are no change", async () => {
  const { answer, write, at } = place({ "package.json": "{}", "dist/old.js": "1" });
  assert.equal(await answer(() => {
    fs.mkdirSync(at(".claude/.cc-writes"), { recursive: true });
    write("node_modules/x/index.js", "1");
    write(".git/index", "1");
    write("dist/new.js", "2");
    // Without it `dist` is a folder like any other, but nobody looked into it before.
  }), null);
  const changes = await answer(() => { fs.rmSync(at("package.json")); });
  assert.deepEqual(kinds(changes), { "package.json": "deleted" });
});

test("what a game engine makes for itself is no change, what the person made is", async () => {
  const { answer, write } = place({ "ProjectSettings/ProjectVersion.txt": "6000", "Assets/a.cs": "1\n", "Assets/Library/b.cs": "1\n" });
  const changes = await answer(() => {
    for (let i = 0; i < 300; i += 1) write(`Library/Artifacts/${i}`, "x");
    write("Builds/game.bin", "x");
    write("Assets/a.cs", "2\n");
    write("Assets/Library/b.cs", "2\n");
  });
  assert.deepEqual(kinds(changes), { "Assets/Library/b.cs": "changed", "Assets/a.cs": "changed" });
});

test("what is too large, too much or takes too long costs lines, never the answer", async () => {
  const large = place({ "big.txt": "x\n".repeat(50), "a.txt": "1\n" }, { file: 20 });
  assert.deepEqual(kinds(await large.answer(() => { large.write("big.txt", "y\n"); large.write("a.txt", "2\n"); })), { "a.txt": "changed", "big.txt": "changed, no lines" });
  // Those last worked on come first when there is no room for all of them.
  const full = place({ "new.txt": "12345\n", "old.txt": "12345\n" }, { copies: 6 });
  fs.utimesSync(full.at("old.txt"), 1, 1);
  assert.deepEqual(kinds(await full.answer(() => { full.write("new.txt", "a\n"); full.write("old.txt", "a\n"); })), { "new.txt": "changed", "old.txt": "changed, no lines" });
  // A list that stopped says nothing about what is not in it.
  const many = place({ "a.txt": "1", "b.txt": "1", "c.txt": "1", "d.txt": "1" }, { files: 2 });
  await sleep(20);
  const changes = await many.answer(() => { fs.rmSync(many.at("a.txt")); many.write("b.txt", "22"); });
  assert.deepEqual(kinds(changes), { "b.txt": "changed" });
  const late = place({ "a.txt": "1", "b.txt": "1" });
  const slow = byHand(late);
  slow.copy();
  late.write("a.txt", "2");
  assert.equal(slow.finish(() => true), null, "nothing was looked at any more");
  let looks = 0;
  assert.deepEqual(kinds(slow.finish(() => { looks += 1; return looks > 2; })), { "a.txt": "changed, no lines" });
  const shown = place({ "a.txt": "1\n", "b.txt": "1\n" }, { shown: 3 });
  assert.deepEqual(kinds(await shown.answer(() => { shown.write("a.txt", "2\n"); shown.write("b.txt", "2\n"); })), { "a.txt": "changed", "b.txt": "changed, no lines" });
  const lots = place({});
  const listed = await lots.answer(() => { for (let i = 0; i < 205; i += 1) lots.write(`${i}.txt`, "x\n"); });
  assert.deepEqual([listed.files.length, listed.more], [200, 5]);
});

test("a same-size replacement between listing and reading never becomes the version undo removes", (t) => {
  const setup = place({ "a.txt": "before" });
  const { job, copy, finish } = byHand(setup);
  job.undo = path.join(setup.chat, "undo");
  copy();
  setup.write("a.txt", "agent");
  const read = fs.readFileSync;
  let swapped = false;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (!swapped && typeof file === "string" && file.startsWith(job.place)) {
      swapped = true;
      setup.write("tmp", "other");
      fs.renameSync(setup.at("tmp"), setup.at("a.txt"));
    }
    return read(file, ...args);
  });
  const [file] = finish().files;
  assert.deepEqual([swapped, file.lines, file.undo], [true, false, undefined]);
  assert.equal(read(setup.at("a.txt"), "utf8"), "other");
});

test("a file that changed before it was copied has no lines from before", () => {
  const here = place({ "a.txt": "1\n" });
  const early = byHand(here);
  fs.appendFileSync(here.at("a.txt"), "the answer\n");
  early.copy();
  assert.deepEqual(kinds(early.finish()), { "a.txt": "changed, no lines" });
  // Nor one the disk took only half of.
  const half = byHand(here);
  half.copy();
  for (const name of fs.readdirSync(half.job.place)) fs.truncateSync(path.join(half.job.place, name), 1);
  here.write("a.txt", "2\n");
  assert.deepEqual(kinds(half.finish()), { "a.txt": "changed, no lines" });
});

test("copies are made once, go with the file and the day, and only the last folders have any", async () => {
  const { answer, changes, write, dir } = place({ "a.txt": "1\n", "b.txt": "1\n" });
  const [home] = await answer(() => fs.readdirSync(dir)).then(() => fs.readdirSync(dir));
  const copies = () => fs.readdirSync(path.join(dir, home));
  const before = copies();
  await answer(() => write("a.txt", "2\n"), NEXT);
  assert.deepEqual(copies().sort(), before.sort(), "nothing had changed since");
  await answer(() => {}, NEXT);
  await until(() => copies().length === 2);
  assert.equal(copies().filter((name) => before.includes(name)).length, 1);
  for (let i = 0; i < 4; i += 1) {
    const job = changes.begin({ chat: CHAT, turn: NEXT, folder: tempDir() });
    await job.ready;
    await changes.finish(job);
  }
  changes.clean();
  await until(() => fs.readdirSync(dir).length === 3);
  for (const name of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, name), 1, 1);
  changes.clean();
  await until(() => !fs.readdirSync(dir).length);
});

test("only our own copies are cleaned away, and nothing that goes wrong there gets out", posix, async (t) => {
  const { changes, dir } = place({});
  const [old, link] = ["1", "2"].map((letter) => path.join(dir, letter.repeat(32)));
  const [notes, elsewhere] = [path.join(dir, "Notes"), tempDir()];
  for (const made of [old, notes]) fs.mkdirSync(made, { recursive: true });
  const mine = path.join(old, "3".repeat(32));
  for (const file of [mine, path.join(old, "mine.txt"), path.join(notes, "a.txt"), path.join(elsewhere, "4".repeat(32))]) fs.writeFileSync(file, "x");
  fs.symlinkSync(elsewhere, link);
  fs.chmodSync(elsewhere, 0o755);
  for (const made of [old, notes, elsewhere]) fs.utimesSync(made, 1, 1);
  changes.clean();
  await until(() => !fs.existsSync(mine));
  tidy(link);
  assert.deepEqual([fs.readdirSync(old), fs.readdirSync(notes), fs.readdirSync(elsewhere)], [["mine.txt"], ["a.txt"], ["4".repeat(32)]]);
  // The whole place is a link: nothing is cleaned and nothing copied there.
  const far = place({ "a.txt": "1\n" });
  fs.symlinkSync(elsewhere, far.dir);
  assert.deepEqual(kinds(await far.answer(() => far.write("a.txt", "2\n"))), { "a.txt": "changed, no lines" });
  clean(far.dir, []);
  assert.deepEqual([fs.readdirSync(elsewhere), fs.statSync(elsewhere).mode & 0o777], [["4".repeat(32)], 0o755]);
  // Nor is anything written through a link in the place of one copy, nor read through it.
  const one = place({ "a.txt": "1\n" });
  const first = byHand(one);
  first.copy();
  const [name] = fs.readdirSync(first.job.place);
  const target = path.join(tempDir(), "target");
  for (const text of ["other text\n", "2\n"]) {
    fs.writeFileSync(target, text);
    fs.rmSync(path.join(first.job.place, name));
    fs.symlinkSync(target, path.join(first.job.place, name));
    first.copy();
    assert.equal(fs.readFileSync(target, "utf8"), text);
  }
  one.write("a.txt", "new\n");
  assert.deepEqual(kinds(first.finish()), { "a.txt": "changed, no lines" });
  // The disk is asked in the thread alone, and what it refuses is only noted.
  const real = { lstatSync: fs.lstatSync, readdirSync: fs.readdirSync };
  t.after(() => Object.assign(fs, real));
  for (const call of Object.keys(real)) fs[call] = () => assert.fail("asked here");
  changes.clean();
  Object.assign(fs, real);
  // A place of its own: the threads from above may still be at theirs.
  const shut = place({});
  fs.mkdirSync(shut.dir, { recursive: true });
  fs.chmodSync(shut.dir, 0o000);
  shut.changes.clean();
  await until(() => shut.logged.length);
  fs.chmodSync(shut.dir, 0o700);
  assert.deepEqual([shut.logged, fs.existsSync(shut.chat)], [["EACCES"], true]);
});

test("20,000 files hold up nothing else here, and a thread that does not answer costs only the list", async () => {
  const many = place({}, LIMITS);
  for (let i = 0; i < 20; i += 1) fs.mkdirSync(many.at(`${i}`));
  for (let i = 0; i < 20_000; i += 1) fs.writeFileSync(many.at(`${i % 20}/${i}.txt`), `${i}\n`);
  let [last, longest] = [performance.now(), 0];
  const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 1);
  const took = {};
  const timed = async (name, work) => { const begun = performance.now(); const result = await work(); took[name] = Math.round(performance.now() - begun); return result; };
  const job = many.changes.begin({ chat: CHAT, turn: TURN, folder: many.folder });
  await timed("before", () => job.ready);
  many.write("0/0.txt", "new\n");
  const changes = await timed("after", () => many.changes.finish(job));
  clearInterval(beat);
  console.log(`20,000 files: ${JSON.stringify({ ...took, longest: Math.round(longest) })} ms`);
  assert.ok(took.before < LIMITS.before + 500 && took.after < LIMITS.after + 500, JSON.stringify(took));
  // On a slow computer of the CI the list may be missing, but nothing wrong is in it.
  if (changes) assert.deepEqual(changes.files.map((file) => file.path), ["0/0.txt"]);
  const deaf = () => Object.assign(new EventEmitter(), { postMessage() {}, unref() {}, terminate() {} });
  const silent = new Changes({ dir: tempDir(), kept: () => tempDir(), limits: { before: 30, after: 20 }, start: deaf });
  const waiting = silent.begin({ chat: CHAT, turn: TURN, folder: tempDir() });
  assert.deepEqual([await waiting.ready, await silent.finish(waiting), await silent.finish(waiting)], [null, null, null]);
  const none = new Changes({ dir: tempDir(), kept: () => tempDir(), start: () => { throw new Error("no thread"); } });
  assert.equal(await none.finish(none.begin({ chat: CHAT, turn: TURN, folder: tempDir() })), null);
});

test("on a full disk and in a folder that is another one by then there is no list, and no error", async (t) => {
  const here = place({ "a.txt": "1\n" });
  const { answer, write, folder, chat } = here;
  const full = byHand(here);
  full.copy();
  write("a.txt", "2\n");
  const free = fullDisk(t);
  const changes = full.finish();
  free();
  assert.deepEqual([kinds(changes), full.errors], [{ "a.txt": "changed, no lines" }, ["ENOSPC"]]);
  assert.equal(await answer(() => { fs.renameSync(folder, `${folder}-old`); fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, "other"), "x"); }), null);
  // The chat was deleted meanwhile, and nothing of it comes back.
  const gone = place({ "a.txt": "1\n" });
  assert.deepEqual(kinds(await gone.answer(() => { gone.write("a.txt", "2\n"); fs.rmSync(gone.chat, { recursive: true }); })), { "a.txt": "changed, no lines" });
  assert.ok(!fs.existsSync(gone.chat) && fs.existsSync(chat));
});

test("a folder or a chat that goes in the middle of it leaves neither a list nor a trace", (t) => {
  const here = place({ "a.txt": "1\n" });
  const swapped = byHand(here);
  const { readdirSync, writeFileSync } = fs;
  t.after(() => Object.assign(fs, { readdirSync, writeFileSync }));
  fs.readdirSync = (dir, ...more) => {
    if (dir === here.folder) { fs.readdirSync = readdirSync; fs.renameSync(dir, `${dir}-old`); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, "foreign"), "x"); }
    return readdirSync(dir, ...more);
  };
  assert.equal(swapped.finish(), null);
  assert.ok(!fs.existsSync(swapped.job.shown));

  const gone = place({ "a.txt": "1\n" });
  const deleted = byHand(gone);
  gone.write("b.txt", "2\n");
  fs.writeFileSync = (file, ...more) => { fs.writeFileSync = writeFileSync; fs.rmSync(gone.chat, { recursive: true }); return writeFileSync(file, ...more); };
  assert.deepEqual([kinds(deleted.finish()), deleted.errors], [{ "b.txt": "added, no lines" }, ["ENOENT"]]);
  assert.ok(!fs.existsSync(gone.chat));
});

test("lines that belong together", () => {
  assert.deepEqual(lineDiff("a\nb\nc\n", "a\nx\nc\n").map(([sign, line]) => sign + line), [" a", "-b", "+x", " c"]);
  assert.deepEqual(lineDiff("a\r\nb\r\n", "a\nb\n").map(([sign]) => sign), [" ", " "], "other line ends are no change of the text");
});

test("thousands of changed lines all over a file are counted as what they are", () => {
  const before = Array.from({ length: 24_000 }, (_, i) => `line ${i}\n`);
  const after = before.map((line, i) => (i % 8 === 3 ? `new ${i}\n` : line));
  const lines = lineDiff(before.join(""), after.join(""));
  assert.deepEqual(count(lines), { added: 3000, removed: 3000 });
  assert.ok(lineDiff(before.join(""), after.join(""), { exact: true }) === null);
  // Whatever way through it is found, it leads from the one text to the other.
  const side = (left) => lines.filter(([sign]) => sign !== left).map(([, line]) => `${line}\n`).join("");
  assert.deepEqual([side("+") === before.join(""), side("-") === after.join("")], [true, true]);
  // Where the two have next to nothing in common it does not look for long.
  const [one, other] = ["a", "b"].map((name) => Array.from({ length: 200_000 }, (_, i) => (i % 1500 ? `${name}${i % 7}\n` : `same ${i}\n`)).join(""));
  // This is a synchronous work budget. Time spent descheduled behind
  // other tests says nothing about how much work the diff did.
  const begun = process.cpuUsage();
  const result = lineDiff(one, other);
  const { user, system } = process.cpuUsage(begun);
  assert.ok(user + system < 1_500_000, `diff used ${user + system} µs of CPU time`);
  const changed = 200_000 - Math.ceil(200_000 / 1500);
  assert.deepEqual(count(result), { added: changed, removed: changed });
});

test("answers that begin together in one folder do not get in each other's way", (t) => {
  const here = place(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`${i}.txt`, `${i}\n`])));
  const [one, other] = [byHand(here), byHand(here)];
  const { writeFileSync } = fs;
  t.after(() => { fs.writeFileSync = writeFileSync; });
  // The other one is a moment earlier.
  let first = true;
  fs.writeFileSync = (file, bytes, options) => {
    if (first && options?.flag === "wx") { first = false; writeFileSync(file, bytes, options); }
    return writeFileSync(file, bytes, options);
  };
  try { one.copy(); } catch (error) { one.errors.push(error.code); }
  fs.writeFileSync = writeFileSync;
  for (let i = 0; i < 6; i += 1) here.write(`${i}.txt`, "new\n");
  assert.deepEqual([one.finish().files.filter(({ lines }) => lines).length, one.errors], [6, []]);
  assert.equal(other.finish().files.filter(({ lines }) => lines).length, 6);
});

test("a folder too large to be looked at whole says so, and names what the AI says it edited", async () => {
  const many = place({ "a.txt": "1\n", "b.txt": "1\n", "c.txt": "1\n", "d.txt": "1\n", "node_modules/x.js": "1\n" }, { files: 2 });
  await sleep(20);
  const job = many.changes.begin({ chat: CHAT, turn: TURN, folder: many.folder });
  await job.ready;
  for (const name of ["a.txt", "c.txt", "d.txt", "node_modules/x.js"]) many.write(name, "2\n");
  fs.writeFileSync(path.join(many.folder, "..", "outside.txt"), "2\n");
  const changes = await many.changes.finish(job, ["c.txt", "a.txt", "../outside.txt", path.join(many.folder, "d.txt"), "gone.txt", "node_modules/x.js"]);
  assert.deepEqual([kinds(changes), changes.partial], [{ "a.txt": "changed", "c.txt": "changed, no lines" }, true]);
  const whole = place({ "a.txt": "1\n" });
  assert.equal((await whole.answer(() => whole.write("a.txt", "2\n"))).partial, undefined);
});

test("a link is listed as what it is, and nobody looks where it leads", posix, async () => {
  const { answer, at, write } = place({ "a.txt": "x\n", "plain.txt": "x\n" });
  const elsewhere = path.join(tempDir(), "secret");
  fs.writeFileSync(elsewhere, "secret\n");
  for (const name of ["same", "other", "old"]) fs.symlinkSync(elsewhere, at(name));
  const changes = await answer(() => {
    for (const name of ["other", "old", "plain.txt"]) fs.rmSync(at(name));
    for (const name of ["other", "plain.txt"]) fs.symlinkSync("a.txt", at(name));
    fs.symlinkSync(path.dirname(elsewhere), at("dir"));
    fs.writeFileSync(elsewhere, "changed\n");
    write("a.txt", "y\n");
  });
  assert.deepEqual(kinds(changes), { "a.txt": "changed", dir: "added, no lines", old: "deleted, no lines", other: "changed, no lines", "plain.txt": "changed, no lines" });
  assert.ok(changes.files.every((file) => !file.rights));
});

test("a file whose line ends alone are different says so", async () => {
  const { answer, write } = place({ "a.txt": "1\r\n2\r\n", "b.txt": "1\r\n" });
  const changes = await answer(() => { write("a.txt", "1\n2\n"); write("b.txt", "2\n"); });
  assert.deepEqual(changes.files, [{ path: "a.txt", kind: "changed", added: 0, removed: 0, lines: false, ends: true }, { path: "b.txt", kind: "changed", added: 1, removed: 1, lines: true }]);
});

test("what a run leaves in folders the project ignores is no change, what the AI itself wrote there is", async () => {
  const { answer, write, at, folder, changes } = place({ ".gitignore": "coverage/\n/data\n*.log\n", ".env": "A=1\n", "src/a.js": "1\n", "data/old.csv": "1\n", "sub/.gitignore": "tmp/\n" });
  const listed = await answer(() => {
    write("src/a.js", "2\n");
    for (let i = 0; i < 230; i += 1) write(`coverage/${i}.html`, "x\n");
    write("data/old.csv", "2\n");
    write("sub/tmp/x.txt", "x\n");
    write("sub/data/seen.csv", "1\n");
    write("run.log", "x\n");
  });
  assert.deepEqual([kinds(listed), listed.more, listed.partial], [{ "run.log": "added", "src/a.js": "changed", "sub/data/seen.csv": "added" }, 0, undefined]);
  const job = changes.begin({ chat: CHAT, turn: NEXT, folder });
  await job.ready;
  // Its rules are those from before the answer: nothing is gone because it is ignored from now on.
  write(".gitignore", "coverage/\n/data\n*.log\nsrc/\n");
  write("data/new.csv", "x\n");
  write("data/old.csv", "3\n");
  assert.deepEqual(kinds(await changes.finish(job, ["data/new.csv", "data/old.csv"])), { ".gitignore": "changed", "data/new.csv": "added", "data/old.csv": "changed, no lines" });
  assert.ok(fs.existsSync(at("coverage/1.html")));
});

test("the rules of a repository above count, those of the person's home do not", async () => {
  const home = tempDir();
  const folder = path.join(home, "work", "shop", "app");
  fs.mkdirSync(path.join(home, "work", "shop", ".git"), { recursive: true });
  fs.mkdirSync(folder);
  fs.mkdirSync(path.join(home, ".git"));
  fs.writeFileSync(path.join(home, ".gitignore"), "*\n");
  fs.writeFileSync(path.join(home, "work", "shop", ".gitignore"), "out-*/\n");
  const changes = new Changes({ dir: path.join(home, "changes"), limits: PATIENT, home, kept: () => path.join(home, "shown") });
  const answer = async (where, put) => {
    const job = changes.begin({ chat: CHAT, turn: TURN, folder: where });
    await job.ready;
    put();
    return kinds(await changes.finish(job));
  };
  const write = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "x\n"); };
  assert.deepEqual(await answer(folder, () => { write(path.join(folder, "out-1", "a.txt")); write(path.join(folder, "b.txt")); }), { "b.txt": "added" });
  const loose = path.join(home, "loose");
  fs.mkdirSync(loose);
  assert.deepEqual(await answer(loose, () => write(path.join(loose, "dir", "c.txt"))), { "dir/c.txt": "added" });
});

test("over the line: the list with the answer, the lines on request, and nothing that changes a file", async (t) => {
  const { server, browser, folder, project, app, home } = await granted(t);
  for (const name of ["notes.txt", "alt.txt"]) fs.writeFileSync(path.join(project, name), "mine\n");
  const chat = await newChat(server);
  const { turn } = (await browser.send(server, "POST /agent", question(chat, "edit", { project: { id: folder, access: "folder" } }))).frames.at(-1).data;
  assert.deepEqual(kinds(turn.changes), { "alt.txt": "deleted", "new/neu.txt": "added", "notes.txt": "changed" });
  const lines = (index) => server.ask("GET", `/chats/${chat}/turns/${turn.id}/changes/${index}`);
  assert.deepEqual((await lines(2)).json, { path: "notes.txt", kind: "changed", lines: [[" ", "mine"], ["+", "from the answer"]], from: "1 1", cut: false });
  assert.deepEqual((await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns[0].changes, turn.changes);
  const before = everything(project);
  for (const way of ["undo", "redo"]) assert.equal((await browser.send(server, `POST /chats/${chat}/turns/${turn.id}/${way}`)).status, 404);
  assert.deepEqual(everything(project), before);
  const gone = await lines(7);
  assert.deepEqual([gone.status, gone.json.code], [404, "changes_gone"]);
  const kept = path.join(app.store.path(chat), "changes", `${turn.id}.json`);
  fs.writeFileSync(kept, "{");
  assert.equal((await lines(2)).json.code, "changes_gone");
  await server.ask("DELETE", `/chats/${chat}`);
  assert.ok(!fs.existsSync(kept) && fs.existsSync(path.join(home, "changes")));
  assert.deepEqual(everything(project), before);
});

test("an answer that is stopped has its list as well, and Stop waits for it only so long", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  fs.writeFileSync(path.join(app.store.get(chat).folder, "alt.txt"), "x\n");
  // Its thread hears of the end and says nothing.
  const { start } = app.changes;
  let deaf = false;
  app.changes.start = (data) => { const worker = start(data); const { postMessage } = worker; worker.postMessage = (message) => { if (!deaf) postMessage.call(worker, message); }; return worker; };
  const asked = question(chat, "edit slow");
  const answer = server.request("POST", "/agent", asked);
  await until(() => answer.text().includes("event: delta"));
  await server.ask("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/stop`, {});
  assert.equal((await answer.finish()).frames.at(-1).data.code, "cancelled");
  const { turns } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
  assert.deepEqual(kinds(turns[1].changes), { "alt.txt": "deleted", "new/neu.txt": "added", "notes.txt": "added" });
  deaf = true;
  app.changes.limits.after = LIMITS.after;
  const again = question(chat, "slow");
  const second = server.request("POST", "/agent", again);
  await until(() => second.text().includes("event: delta"));
  const begun = Date.now();
  await server.ask("POST", `/agent/chats/${chat}/requests/${again.client_request_id}/stop`, {});
  assert.equal((await second.finish()).frames.at(-1).data.code, "cancelled");
  assert.ok(Date.now() - begun < 2000);
});

test("a list that comes too late for its answer is put to it afterwards, and the answer does not wait", async (t) => {
  for (const since of [false, true]) {
    const { server, app } = await computer(t);
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "hi"));
    const { folder } = app.store.get(chat);
    fs.writeFileSync(path.join(folder, "alt.txt"), "x\n");
    // A busy computer gives the thread its turn only after the answer is over.
    const { start } = app.changes, waiting = [];
    app.changes.start = (data) => { const worker = start(data); const { postMessage } = worker; worker.postMessage = (message) => waiting.push(() => postMessage.call(worker, message)); return worker; };
    app.changes.limits.after = LIMITS.after;
    await server.ask("POST", "/agent", question(chat, "edit"));
    const last = async () => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.at(-1);
    assert.equal((await last()).changes, undefined, "the answer is there without it");
    if (since) fs.writeFileSync(path.join(folder, "notes.txt"), "mine\n");
    for (const go of waiting) go();
    const { changes } = await until(async () => { const turn = await last(); return turn.changes && turn; });
    assert.deepEqual(changes.files.map(({ path: name, kind, other, unsure }) => [name, kind, Boolean(other || unsure)]), [["alt.txt", "deleted", false], ["new/neu.txt", "added", false], ["notes.txt", "added", since]], "what somebody wrote since is not the answer's to take back");
  }
});

test("in a late list the work of the edit tool stays its own only where the clock of the disk tells a later save from it", async () => {
  const { at, write, changes, folder } = place({ "fine.txt": "1", "coarse.txt": "1", "command.txt": "1", "gone.txt": "1" });
  const { start } = changes, waiting = [];
  changes.start = (data) => { const worker = start(data); const { postMessage } = worker; worker.postMessage = (message) => waiting.push(() => postMessage.call(worker, message)); return worker; };
  const edited = ["fine.txt", "coarse.txt", "gone.txt"], run = async (late) => {
    const job = changes.begin({ chat: CHAT, turn: TURN, folder });
    await job.ready;
    const from = Date.now();
    for (const name of ["fine.txt", "coarse.txt", "command.txt"]) write(name, late ? "late" : "soon");
    // Never a whole second by chance.
    fs.utimesSync(at("fine.txt"), 1_700_000_000.5, 1_700_000_000.5);
    fs.utimesSync(at("coarse.txt"), 1_700_000_000, 1_700_000_000);
    fs.rmSync(at("gone.txt"), { force: true });
    changes.written(job, edited);
    changes.limits.after = late ? 20 : PATIENT.after;
    const list = new Promise((resolve) => {
      const given = changes.finish(job, edited, { shared: new Set(), commands: [{ text: "./make command.txt", from, to: Date.now(), folder }] }, new Map(), resolve);
      if (!late) given.then(resolve);
      else given.then(() => { for (const go of waiting.splice(0)) go(); });
    });
    if (!late) for (const go of waiting.splice(0)) go();
    return Object.fromEntries((await list).files.map(({ path: name, unsure }) => [name, unsure ? "unsure" : "own"]));
  };
  assert.deepEqual(await run(false), { "coarse.txt": "own", "command.txt": "own", "fine.txt": "own", "gone.txt": "own" });
  write("gone.txt", "1");
  assert.deepEqual(await run(true), { "coarse.txt": "unsure", "command.txt": "unsure", "fine.txt": "own", "gone.txt": "own" });
});

test("once the answer is out, a file with a time in whole seconds is unclear, also when only a command named it", () => {
  const setup = place({ "coarse.txt": "1", "fine.txt": "1", "tool.txt": "1" }), { job } = byHand(setup), { at, write } = setup;
  const from = Date.now(), second = Math.floor(from / 1000) + 1;
  for (const name of ["coarse.txt", "fine.txt", "tool.txt"]) write(name, "2");
  for (const [name, time] of [["coarse.txt", second], ["fine.txt", second + 0.5], ["tool.txt", second]]) fs.utimesSync(at(name), time, time);
  Object.assign(job, { head: "", edited: ["tool.txt"], shared: new Set(), commands: [{ text: "./make coarse.txt fine.txt", from, to: from + 5000, folder: setup.folder }] });
  // The files were listed in time. The answer goes out before they are read.
  const own = (after) => { let asked = 0; return Object.fromEntries(compare(job, { late: () => after && ++asked > 1 }).files.map(({ path: name, unsure }) => [name, !unsure])); };
  assert.deepEqual(own(false), { "coarse.txt": true, "fine.txt": true, "tool.txt": true });
  assert.deepEqual(own(true), { "coarse.txt": false, "fine.txt": true, "tool.txt": false });
});

test("a question goes out while its folder is still being looked at, where the program asks before each step", async (t) => {
  for (const asks of [true, false]) {
    const { server, app, drivers } = await computer(t);
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "hi"));
    fs.writeFileSync(path.join(app.store.get(chat).folder, "alt.txt"), "x\n");
    const { claude } = drivers, open = claude.open.bind(claude), begin = app.changes.begin.bind(app.changes);
    const looked = Promise.withResolvers();
    let noted;
    claude.open = async (options) => {
      const session = await open(options), ask = session.ask.bind(session);
      session.asksBeforeSteps = asks;
      session.ask = (text, emit, more) => { noted = more.noted; return ask(text, emit, more); };
      return session;
    };
    for (const entry of app.runs.ready.values()) app.runs.closeWarm(entry.chat);
    app.changes.begin = (given) => { const job = begin(given); job.ready = looked.promise.then(() => true); return job; };
    const answer = server.request("POST", "/agent", question(chat, "again"));
    if (asks) await until(() => noted);
    else {
      await until(() => app.runs.running.get(chat)?.changing);
      await sleep(50);
      assert.equal(noted, undefined, "Codex would begin to write unasked");
    }
    let free = false;
    const waiting = asks && noted().then(() => { free = true; });
    await sleep(5);
    assert.equal(free, false, "the first step waits instead");
    looked.resolve();
    await waiting;
    assert.equal((await answer.finish()).frames.at(-1).data.turn.status, "completed");
  }
});

test("an answer that is over before its folder was looked at has changed nothing", async () => {
  const { changes, folder } = place({ "a.txt": "1\n" });
  const job = changes.begin({ chat: CHAT, turn: TURN, folder });
  assert.equal(await changes.finish(job), null);
  assert.equal(changes.jobs.size, 0);
});

test("built into one file, the thread does its work and nothing else of the program begins in it", async () => {
  const { folder, dir, chat, at } = place({ "a.txt": "1\n" });
  const file = path.join(tempDir(), "consens connect.mjs");
  fs.writeFileSync(file, await bundle());
  const changes = new Changes({ dir, kept: () => path.join(chat, "changes"), limits: PATIENT, start: (workerData) => new Worker(file, { workerData }) });
  const job = changes.begin({ chat: CHAT, turn: TURN, folder });
  assert.equal(await job.ready, true);
  fs.writeFileSync(at("a.txt"), "2\n");
  assert.deepEqual(kinds(await changes.finish(job)), { "a.txt": "changed" });
});

test("an empty chat folder needs no worker reply before the first write, even if the worker starts later", async () => {
  const { changes, folder, write } = place({});
  const { start } = changes;
  changes.start = (data) => {
    write("first.txt", "from the answer\n");
    return start(data);
  };
  const job = changes.begin({ chat: CHAT, turn: TURN, folder, workspace: true });
  assert.equal(await Promise.race([job.ready, Promise.resolve(false)]), true);
  assert.deepEqual(kinds(await changes.finish(job)), { "first.txt": "added" });
});

test("a short answer in an empty chat folder keeps its list though the thread starts later than its end", async () => {
  const { chat, changes, folder, write } = place({}, { after: LIMITS.after });
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const module = new URL("../../connect/changes.mjs", import.meta.url).href;
  changes.undo = () => path.join(chat, "undo");
  changes.start = (data) => new Worker(`Atomics.wait(require("node:worker_threads").workerData.gate, 0, 0); import(${JSON.stringify(module)});`, { eval: true, workerData: { ...data, gate } });
  const job = changes.begin({ chat: CHAT, turn: TURN, folder, workspace: true });
  await job.ready;
  write("first.txt", "from the answer\n");
  const found = changes.finish(job);
  await sleep(LIMITS.after + 200);
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  assert.deepEqual((await found)?.files.map(({ path: name, kind, undo }) => [name, kind, undo]), [["first.txt", "added", true]]);
});

test("even one hidden file in a chat folder needs the full comparison", async () => {
  const { changes, folder, write } = place({ ".hidden": "before\n" });
  const job = changes.begin({ chat: CHAT, turn: TURN, folder, workspace: true });
  assert.equal(await Promise.race([job.ready, Promise.resolve(false)]), false);
  await job.ready;
  write(".hidden", "after\n");
  assert.deepEqual(kinds(await changes.finish(job)), { ".hidden": "changed" });
});

test("the list resolves the common path once per directory, even with many siblings", (t) => {
  const { folder } = place({ "a b/one.ts": "1", "a b/two.ts": "2", "a b/nested/three.ts": "3", "four.ts": "4" });
  const relative = t.mock.method(path, "relative");
  const { files, dirs } = list(folder);
  const resolved = relative.mock.calls.filter(({ arguments: [root] }) => root === folder);
  assert.deepEqual([...files.keys()].sort(), ["a b/nested/three.ts", "a b/one.ts", "a b/two.ts", "four.ts"].map((file) => path.normalize(file)));
  assert.ok(resolved.length <= dirs.size + 1);
});
