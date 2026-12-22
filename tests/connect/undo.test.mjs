/** Taking an answer's changes back: what comes back, what stays, and what is never touched. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { lineDiff, places } from "../../connect/diff.mjs";
import { Swap } from "../../connect/swap.mjs";
import { Undo } from "../../connect/undo.mjs";
import { Browser } from "./browser.mjs";
import { computer, fullDisk, granted, newChat, question, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const [CHAT, TURN, NEXT] = ["a", "b", "c"].map((letter) => letter.repeat(32));

/** A folder with files, and an answer that changes it. */
function place(files = { "a.txt": "one\ntwo\n", "old.txt": "old\n" }, options = {}) {
  const folder = tempDir();
  const dir = tempDir();
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), text); };
  for (const [name, text] of Object.entries(files)) write(name, text);
  const undo = new Undo({ dir, ...options });
  return {
    folder, dir, undo, write,
    at: (name) => path.join(folder, name),
    read: (name) => fs.readFileSync(path.join(folder, name), "utf8"),
    async answer(change, turn = TURN) {
      const job = await undo.begin({ chat: CHAT, turn, folder });
      await change();
      return undo.finish(job);
    },
  };
}
/** Back with everything, also what nothing proves to be the AI's. */
const back = (undo) => undo.apply(CHAT, TURN, false, undo.record(CHAT, TURN)?.files.map((file) => file.path.split(path.sep).join("/")));
const kinds = (changes) => Object.fromEntries(changes.files.map(({ path: name, kind, kept }) => [name, kept ? `${kind} ${kept}` : kind]));
const blobs = (dir) => fs.readdirSync(path.join(dir, "places")).flatMap((name) => fs.readdirSync(path.join(dir, "places", name))).filter((name) => name !== "last.json").length;

test("changed, new and deleted files come back, and forth again", async () => {
  const { folder, undo, write, at, read, answer } = place({ "a.txt": "one\ntwo\n", "old.txt": "old\n", "tool.sh": "#!/bin/sh\n" });
  fs.chmodSync(at("tool.sh"), 0o755);
  const changes = await answer(() => {
    write("a.txt", "one\n2\nthree\n");
    write("new/deep/b.txt", "new\n");
    fs.rmSync(at("old.txt"));
    fs.rmSync(at("tool.sh"));
  });
  assert.deepEqual(kinds(changes), { "a.txt": "changed", "new/deep/b.txt": "added", "old.txt": "deleted", "tool.sh": "deleted" });
  assert.deepEqual([changes.undo, changes.more, changes.files[0].added, changes.files[0].removed], ["ready", 0, 2, 1]);
  assert.deepEqual(undo.diff(CHAT, TURN, 0).lines, [[" ", "one"], ["-", "two"], ["+", "2"], ["+", "three"]]);
  assert.equal(back(undo).undo, "undone");
  assert.deepEqual([read("a.txt"), read("old.txt"), fs.existsSync(at("new"))], ["one\ntwo\n", "old\n", false]);
  if (process.platform !== "win32") assert.equal(fs.statSync(at("tool.sh")).mode & 0o777, 0o755);
  assert.equal(undo.apply(CHAT, TURN, true).undo, "ready");
  assert.deepEqual([read("a.txt"), read("new/deep/b.txt"), fs.existsSync(at("old.txt"))], ["one\n2\nthree\n", "new\n", false]);
  assert.equal(await answer(() => {}, NEXT), null, "an answer that changed nothing has no list");
  assert.ok(fs.existsSync(folder));
});

test("a file somebody changed since stays as it is, and a folder with something else in it too", async () => {
  const { undo, write, read, at, answer } = place();
  await answer(() => { write("a.txt", "answer\n"); write("new/b.txt", "answer\n"); fs.rmSync(at("old.txt")); });
  write("a.txt", "mine\n");
  write("new/mine.txt", "mine\n");
  write("old.txt", "mine too\n");
  assert.deepEqual(kinds(back(undo)), { "a.txt": "changed newer", "new/b.txt": "added", "old.txt": "deleted newer" });
  assert.deepEqual([read("a.txt"), read("old.txt"), read("new/mine.txt"), fs.existsSync(at("new/b.txt"))], ["mine\n", "mine too\n", "mine\n", false]);
});

test("neither a link nor an exchanged folder leads the way back out of the folder", posix, async () => {
  const outside = tempDir();
  fs.writeFileSync(path.join(outside, "a.txt"), "answer\n");
  fs.writeFileSync(path.join(outside, "secret"), "secret\n");
  const { undo, write, at, folder, answer } = place({ "a.txt": "one\n", "sub/a.txt": "one\n", "gone/a.txt": "one\n", "hard.txt": "one\n" });
  fs.symlinkSync(path.join(outside, "secret"), at("link"));
  fs.symlinkSync(outside, at("linked"));
  const changes = await answer(() => {
    for (const name of ["a.txt", "sub/a.txt", "hard.txt", "new/a.txt"]) write(name, "answer\n");
    fs.rmSync(at("gone"), { recursive: true });
  });
  assert.deepEqual(Object.keys(kinds(changes)), ["a.txt", "gone/a.txt", "hard.txt", "new/a.txt", "sub/a.txt"], "links are not followed");
  // Every way out now holds exactly what the answer had left there.
  fs.rmSync(at("a.txt"));
  fs.symlinkSync(path.join(outside, "a.txt"), at("a.txt"));
  for (const name of ["sub", "new"]) { fs.rmSync(at(name), { recursive: true }); fs.symlinkSync(outside, at(name)); }
  fs.symlinkSync(outside, at("gone"));
  fs.rmSync(at("hard.txt"));
  fs.linkSync(path.join(outside, "a.txt"), at("hard.txt"));
  assert.deepEqual([...new Set(back(undo).files.map(({ kept }) => kept))], ["newer"]);
  assert.deepEqual([fs.readFileSync(path.join(outside, "a.txt"), "utf8"), fs.readdirSync(outside).sort()], ["answer\n", ["a.txt", "secret"]]);

  fs.renameSync(folder, `${folder}-moved`);
  fs.symlinkSync(outside, folder);
  assert.equal(back(undo), null, "the folder itself is a link now");
  fs.rmSync(folder);
  fs.renameSync(`${folder}-moved`, folder);
});

test("a folder exchanged between the look and the write is not written into", posix, async (t) => {
  const outside = tempDir();
  fs.writeFileSync(path.join(outside, "a.txt"), "answer\n");
  const { undo, write, at, answer } = place({ "sub/a.txt": "one\n" });
  await answer(() => write("sub/a.txt", "answer\n"));
  const real = fs.openSync;
  t.after(() => { fs.openSync = real; });
  fs.openSync = (file, flags, ...rest) => {
    if (typeof flags === "number" && flags & fs.constants.O_WRONLY && !fs.lstatSync(at("sub")).isSymbolicLink()) {
      fs.renameSync(at("sub"), at("sub2"));
      fs.symlinkSync(outside, at("sub"));
    }
    return real(file, flags, ...rest);
  };
  assert.deepEqual(kinds(back(undo)), { "sub/a.txt": "changed newer" });
  fs.openSync = real;
  assert.deepEqual([fs.readFileSync(path.join(outside, "a.txt"), "utf8"), fs.readdirSync(outside)], ["answer\n", ["a.txt"]]);

  // Exchanged at the very last moment: then the real one gets it, wherever it lies by now.
  const last = place({ "sub/a.txt": "one\n" });
  await last.answer(() => last.write("sub/a.txt", "answer\n"));
  const rename = fs.renameSync;
  t.after(() => { fs.renameSync = rename; });
  fs.renameSync = (from, to) => {
    if (path.basename(from) === "a.txt" && !fs.lstatSync(last.at("sub")).isSymbolicLink()) {
      rename(last.at("sub"), last.at("sub2"));
      fs.symlinkSync(outside, last.at("sub"));
    }
    return rename(from, to);
  };
  back(last.undo);
  assert.equal(last.read("sub2/a.txt"), "one\n");
  assert.deepEqual([fs.readFileSync(path.join(outside, "a.txt"), "utf8"), fs.readdirSync(outside)], ["answer\n", ["a.txt"]]);
});

test("what is too large is named and left alone, and a folder that is too large has a list without a way back", async () => {
  const some = place({ "a.txt": "one\n", "film.bin": "x".repeat(200) }, { limits: { file: 100 } });
  const changes = await some.answer(() => { some.write("a.txt", "two\n"); some.write("film.bin", "y".repeat(200)); });
  assert.deepEqual([changes.undo, kinds(changes)], ["ready", { "a.txt": "changed", "film.bin": "changed large" }]);
  back(some.undo);
  assert.deepEqual([some.read("a.txt"), some.read("film.bin")[0]], ["one\n", "y"]);
  for (const limits of [{ all: 5 }, { files: 1 }, { depth: 0 }]) {
    const all = place({ "a.txt": "one\n", "b/c.txt": "two\n" }, { limits });
    const said = await all.answer(() => all.write("a.txt", "three\n"));
    assert.deepEqual([said.undo, said.note, said.files[0].lines], ["", "large", false], JSON.stringify(limits));
    assert.equal(back(all.undo), null);
  }
});

test("answers that worked in a folder at the same time have a list and no way back, a later one has it again", async () => {
  const { folder, undo, write, read, at, answer } = place({ "a.txt": "one\n", "sub/b.txt": "one\n" });
  const begin = (letter, where = folder) => undo.begin({ chat: letter.repeat(32), turn: TURN, folder: where });
  const shared = (changes) => { assert.deepEqual([changes.undo, changes.note, changes.files.some(({ lines }) => lines)], ["", "shared", false]); return Object.keys(kinds(changes)); };
  // One begins while the other works, and stays when the first has ended.
  const first = await begin("1");
  write("a.txt", "first\n");
  const second = await begin("2");
  write("sub/b.txt", "second\n");
  assert.deepEqual(shared(undo.finish(first)), ["a.txt", "sub/b.txt"]);
  // It met only the one that ended before it, and only the third that began after that.
  const third = await begin("3", at("sub"));
  write("sub/c.txt", "third\n");
  assert.deepEqual(shared(undo.finish(second)), ["sub/b.txt", "sub/c.txt"]);
  assert.deepEqual(shared(undo.finish(third)), ["c.txt"], "a folder in the folder counts as the same");
  // Both began before either had copied anything.
  const both = await Promise.all([begin("4", at("sub")), begin("5")]);
  write("sub/b.txt", "both\n");
  for (const job of both) shared(undo.finish(job));
  for (const letter of "12345") assert.equal(undo.apply(letter.repeat(32), TURN), null);

  const later = await answer(() => write("a.txt", "later\n"));
  assert.deepEqual([later.undo, later.note], ["ready", undefined]);
  back(undo);
  assert.deepEqual([read("a.txt"), read("sub/b.txt")], ["first\n", "both\n"]);
  // A folder beside it has nothing to do with it.
  const beside = place();
  const apart = [await begin("6"), await undo.begin({ chat: "7".repeat(32), turn: TURN, folder: beside.folder })];
  write("a.txt", "x\n");
  beside.write("a.txt", "x\n");
  assert.deepEqual(apart.map((job) => undo.finish(job).undo), ["ready", "ready"]);
});

test("two chats answer in one folder at the same time", async (t) => {
  const { server, app, browser, folder, project: real } = await granted(t);
  const project = { id: folder, access: "folder" };
  const open = async (text) => server.request("POST", "/agent", await browser.sign("POST /agent", question(await newChat(server), text, { project })));
  const slow = await open("edit hush");
  await until(() => fs.existsSync(path.join(real, "new/neu.txt")));
  const other = await (await open("edit")).finish();
  assert.deepEqual([other.status, other.frames.at(-1).data.turn.changes.note], [200, "shared"]);
  const [run] = app.runs.running.values();
  await app.runs.stop(run.chat, run.request);
  await slow.finish();
  assert.equal(app.store.shown(() => app.store.turn(run.chat, 1)).changes.note, "shared");
  const after = await (await open("edit")).finish();
  assert.equal(after.frames.at(-1).data.turn.changes.undo, "ready");
});

test("on a full disk the answer still comes, without a way back and without losing a file", async (t) => {
  const full = place();
  const free = fullDisk(t);
  const job = await full.undo.begin({ chat: CHAT, turn: TURN, folder: full.folder });
  free();
  full.write("a.txt", "two\n");
  const changes = full.undo.finish(job);
  assert.deepEqual([changes.undo, changes.note], ["", "space"]);
  const later = place();
  await later.answer(() => later.write("a.txt", "answer\n"));
  const again = fullDisk(t);
  assert.throws(() => back(later.undo), (error) => error.code === "undo_failed" && error.changes.undo === "ready");
  again();
  assert.equal(later.read("a.txt"), "answer\n");
  assert.equal(back(later.undo).undo, "undone");
});

test("a disk that fills up while files go back leaves every one of them whole, and says so", async (t) => {
  const { folder, undo, write, read, at, answer } = place({ "a.txt": "one before\n", "b.txt": "two before\n", "gone/c.txt": "three before\n" });
  await answer(() => { write("a.txt", "after\n"); write("b.txt", "after\n"); fs.rmSync(at("gone"), { recursive: true }); write("new.txt", "new\n"); });
  const real = fs.writeSync;
  t.after(() => { fs.writeSync = real; });
  let room = 2;
  fs.writeSync = (...args) => {
    room -= 1;
    if (room >= 0) return real(...args);
    throw Object.assign(new Error("no space"), { code: "ENOSPC" });
  };
  assert.throws(() => back(undo), ({ code, changes }) => {
    assert.deepEqual([code, changes.undo, changes.files.some(({ kept }) => kept)], ["undo_failed", "ready", false]);
    return true;
  });
  assert.deepEqual([read("a.txt"), read("b.txt"), read("new.txt"), fs.readdirSync(folder)], ["after\n", "after\n", "new\n", ["a.txt", "b.txt", "new.txt"]]);
  fs.writeSync = real;
  assert.equal(back(undo).undo, "undone");
  assert.deepEqual([read("a.txt"), read("b.txt"), read("gone/c.txt"), fs.existsSync(at("new.txt"))], ["one before\n", "two before\n", "three before\n", false]);
});

test("a file that cannot be written is named as such, and the same button tries again", async (t) => {
  const { undo, write, read, answer, at } = place({ "a.txt": "one\n", "b.txt": "two\n" });
  await answer(() => { write("a.txt", "after\n"); write("b.txt", "after\n"); });
  const real = fs.renameSync;
  t.after(() => { fs.renameSync = real; });
  fs.renameSync = (from, to) => { if (path.basename(from) === "b.txt") throw Object.assign(new Error("held"), { code: "EIO" }); return real(from, to); };
  assert.throws(() => back(undo), ({ code, changes }) => {
    assert.deepEqual([code, changes.undo, kinds(changes)], ["undo_failed", "ready", { "a.txt": "changed", "b.txt": "changed failed" }]);
    return true;
  });
  assert.deepEqual([read("a.txt"), read("b.txt")], ["one\n", "after\n"]);
  fs.renameSync = real;
  assert.deepEqual([back(undo).undo, read("b.txt")], ["undone", "two\n"]);
});

test("what nothing proves to be the AI's stays unless the person names it", async () => {
  const { undo, write, read, at, folder } = place({ "a.txt": "one\n", "both.txt": "one\n", "old.txt": "old\n" });
  const job = await undo.begin({ chat: CHAT, turn: TURN, folder });
  const wrote = (name, was, text) => { fs.rmSync(at(name), { force: true }); if (text !== null) write(name, text); undo.wrote(job, [{ path: at(name), was, text }]); };
  wrote("a.txt", "one\n", "two\n");
  wrote("new.txt", null, "new\n");
  wrote("old.txt", "old\n", null);
  wrote("both.txt", "one\n", "two\n");
  // The person saves one file of their own meanwhile, and one the AI has just written.
  write("mine.txt", "mine\n");
  write("both.txt", "two\nand mine\n");
  const changes = undo.finish(job);
  const unsure = ({ files }) => files.filter(({ sure }) => sure === false).map(({ path: name }) => name);
  assert.deepEqual([changes.files.length, unsure(changes)], [5, ["both.txt", "mine.txt"]]);
  const undone = undo.apply(CHAT, TURN);
  assert.deepEqual([undone.undo, kinds(undone)], ["undone", { "a.txt": "changed", "both.txt": "changed unsure", "mine.txt": "added unsure", "new.txt": "added", "old.txt": "deleted" }]);
  assert.deepEqual([read("a.txt"), read("mine.txt"), read("both.txt"), read("old.txt"), fs.existsSync(at("new.txt"))], ["one\n", "mine\n", "two\nand mine\n", "old\n", false]);
  // What stayed is not brought back over what somebody has made of it since.
  write("mine.txt", "mine, later\n");
  assert.deepEqual(kinds(undo.apply(CHAT, TURN, true)), { "a.txt": "changed", "both.txt": "changed", "mine.txt": "added", "new.txt": "added", "old.txt": "deleted" });
  assert.deepEqual([read("a.txt"), read("mine.txt")], ["two\n", "mine, later\n"]);
  undo.apply(CHAT, TURN, false, ["both.txt"]);
  assert.deepEqual([read("both.txt"), read("mine.txt")], ["one\n", "mine, later\n"]);
});

test("a folder nobody looked into before the answer is none of its work", posix, async (t) => {
  const { undo, write, read, at, answer } = place({ Makefile: "all:\n", "dist/keep": "mine\n", "lib/dist/keep": "mine\n", "closed/keep": "mine\n" });
  t.after(() => fs.chmodSync(at("closed"), 0o755));
  fs.chmodSync(at("closed"), 0);
  const changes = await answer(() => {
    fs.rmSync(at("Makefile"));
    fs.chmodSync(at("closed"), 0o755);
    write("dist/keep", "built\n");
    // And one that was looked into stays so, although something is built there now.
    write("lib/package.json", "{}\n");
    write("lib/dist/keep", "built\n");
  });
  assert.deepEqual(kinds(changes), { Makefile: "deleted", "lib/dist/keep": "changed", "lib/package.json": "added" });
  back(undo);
  assert.deepEqual([read("Makefile"), read("dist/keep"), read("lib/dist/keep"), read("closed/keep")], ["all:\n", "built\n", "mine\n", "mine\n"]);
});

test("a list that stopped at its limit is no proof that anything is gone", async () => {
  const { undo, write, read, answer } = place({ "a.txt": "one\n", "b.txt": "two\n" }, { limits: { files: 2 } });
  const changes = await answer(() => { write("a.txt", "changed\n"); write("a0.txt", "new\n"); });
  assert.deepEqual([changes.undo, changes.note, kinds(changes)], ["", "large", { "a.txt": "changed", "a0.txt": "added" }]);
  assert.equal(back(undo), null);
  assert.equal(read("b.txt"), "two\n");
});

test("a file of which only the rights changed is listed and gets them back", posix, async () => {
  const { undo, write, at, answer } = place({ "a.sh": "one\n", "b.sh": "two\n", "c.sh": "three\n" });
  const rights = () => ["a.sh", "b.sh", "c.sh"].map((name) => (fs.statSync(at(name)).mode & 0o777).toString(8));
  for (const name of ["a.sh", "b.sh", "c.sh"]) fs.chmodSync(at(name), 0o644);
  const changes = await answer(() => { fs.chmodSync(at("a.sh"), 0o755); fs.chmodSync(at("b.sh"), 0); write("c.sh", "3\n"); fs.chmodSync(at("c.sh"), 0o700); });
  assert.deepEqual(changes.files.map(({ path: name, kind, added, lines, rights: both, sure }) => [name, kind, added, lines, both, sure]), [
    ["a.sh", "changed", 0, false, ["644", "755"], false], ["b.sh", "changed", 0, false, ["644", "000"], false], ["c.sh", "changed", 1, true, ["644", "700"], false],
  ]);
  back(undo);
  assert.deepEqual(rights(), ["644", "644", "644"]);
  undo.apply(CHAT, TURN, true);
  assert.deepEqual(rights(), ["755", "0", "700"]);
  back(undo);
  // Whoever changed them again since keeps them.
  undo.apply(CHAT, TURN, true);
  fs.chmodSync(at("a.sh"), 0o600);
  assert.equal(kinds(back(undo))["a.sh"], "changed newer");
  assert.deepEqual(rights(), ["600", "644", "644"]);
});

test("a file that only got capital letters in its name does not go for good", async () => {
  const { undo, at, answer, folder, read } = place({ "Notes.txt": "mine\n" });
  await answer(() => fs.renameSync(at("Notes.txt"), at("notes.txt")));
  back(undo);
  assert.deepEqual([fs.readdirSync(folder), read("Notes.txt")], [["Notes.txt"], "mine\n"]);
  undo.apply(CHAT, TURN, true);
  assert.deepEqual([fs.readdirSync(folder), read("notes.txt")], [["notes.txt"], "mine\n"]);
});

test("only what changed is copied again, and old copies go", async () => {
  let now = Date.now();
  const { dir, undo, write, answer } = place({ "a.txt": "one\n", "b.txt": "two\n" }, { limits: { records: 2 }, clock: () => now });
  await answer(() => write("a.txt", "1\n"), "1".repeat(32));
  assert.equal(blobs(dir), 3);
  await answer(() => write("a.txt", "2\n"), "2".repeat(32));
  assert.equal(blobs(dir), 4, "b.txt was not copied a second time");
  await answer(() => write("a.txt", "3\n"), "3".repeat(32));
  assert.equal(undo.records().length, 2);
  undo.clean();
  assert.equal(blobs(dir), 4);
  now += 8 * 86_400_000;
  undo.clean();
  assert.deepEqual([undo.records(), fs.readdirSync(path.join(dir, "places"))], [[], []]);
});

test("a damaged or foreign record leads nowhere", async () => {
  const { dir, undo, write, answer } = place();
  await answer(() => write("a.txt", "two\n"));
  const file = undo.recordFile(CHAT, TURN);
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const wrong of ["{", "[]", JSON.stringify({ ...record, place: "../../x" }), JSON.stringify({ ...record, files: 1 })]) {
    fs.writeFileSync(file, wrong);
    assert.equal(back(undo), null);
    assert.equal(undo.diff(CHAT, TURN, 0), null);
  }
  assert.ok(fs.existsSync(dir));
});

test("over the line: the list, the lines and the way back, signed in a folder of the user's own", async (t) => {
  const { server, app, browser, folder, project: real, given } = await granted(t);
  const chat = await newChat(server);
  fs.writeFileSync(path.join(real, "notes.txt"), "mine\n");
  fs.writeFileSync(path.join(real, "alt.txt"), "old\n");
  const body = question(chat, "edit", { project: { id: folder, access: "folder" } });
  const { turn } = (await browser.send(server, "POST /agent", body)).frames.at(-1).data;
  assert.deepEqual(kinds(turn.changes), { "alt.txt": "deleted", "new/neu.txt": "added", "notes.txt": "changed" });
  const base = `/chats/${chat}/turns/${turn.id}`;
  const found = await server.ask("GET", `${base}/changes/2`);
  assert.deepEqual([found.json.path, found.json.kind, found.json.from], ["notes.txt", "changed", "1 1"]);
  for (const index of ["9", "-1", "x"]) assert.notEqual((await server.ask("GET", `${base}/changes/${index}`)).status, 200);
  assert.deepEqual([(await server.ask("POST", `${base}/undo`, {})).json.code], ["proof_required"]);
  assert.deepEqual([(await (await Browser.make()).send(server, `POST ${base}/undo`)).json.code], ["device_unknown"]);
  assert.equal(fs.readFileSync(path.join(real, "notes.txt"), "utf8"), "mine\nfrom the answer\n");

  // Somebody works in the folder right now.
  const other = await newChat(server);
  const slow = server.request("POST", "/agent", await browser.sign("POST /agent", question(other, "hush", { project: { id: folder, access: "folder" } })));
  await until(() => app.runs.worksIn(real));
  for (const name of [given, path.dirname(given), path.join(given, "new")]) assert.ok(app.runs.worksIn(name), name);
  if (process.platform !== "linux") assert.ok(app.runs.worksIn(given.toUpperCase()));
  assert.ok(!app.runs.worksIn(path.join(path.dirname(given), "sho")));
  assert.equal((await browser.send(server, `POST ${base}/undo`)).json.code, "busy");
  await app.runs.stop(other, [...app.runs.running.values()][0].request);
  await slow.finish();

  const undone = await browser.send(server, `POST ${base}/undo`);
  assert.equal(undone.json.changes.undo, "undone");
  assert.deepEqual([fs.readFileSync(path.join(real, "notes.txt"), "utf8"), fs.existsSync(path.join(real, "alt.txt")), fs.existsSync(path.join(real, "new"))], ["mine\n", true, false]);
  const stored = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns[0];
  assert.equal(stored.changes.undo, "undone");
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  assert.match(app.runs.drivers.claude.log.at(-1).text, /took back the file changes/);
  assert.equal((await browser.send(server, `POST ${base}/redo`)).json.changes.undo, "ready");
  assert.equal(fs.existsSync(path.join(real, "new/neu.txt")), true);

  // A turn that names another folder than its changes are from has no way back into that one.
  const before = app.store.findTurn(chat, turn.id);
  app.store.saveTurn({ ...before, agent_settings: { ...before.agent_settings, project: { id: "", name: "", access: "own" } } });
  assert.equal((await server.ask("POST", `${base}/undo`, {})).json.code, "undo_unavailable");
  app.store.saveTurn(before);

  // With the folder taken away nothing in it can be touched any more.
  app.access.removeFolder(folder);
  assert.equal((await browser.send(server, `POST ${base}/undo`)).status, 409);
  assert.equal(fs.readFileSync(path.join(real, "notes.txt"), "utf8"), "mine\nfrom the answer\n");
});

test("in the chat's own folder nobody signs, and with the chat the copies go", async (t) => {
  const { server, app, home } = await computer(t);
  const chat = await newChat(server);
  const { turn } = (await server.ask("POST", "/agent", question(chat, "edit"))).frames.at(-1).data;
  assert.equal(turn.changes.undo, "ready");
  const base = `/chats/${chat}/turns/${turn.id}`;
  const back = await server.ask("POST", `${base}/undo`, {});
  assert.equal(back.json.changes.undo, "undone");
  assert.equal(app.undo.records().length, 1);
  await server.ask("DELETE", `/chats/${chat}`);
  assert.equal(app.undo.records().length, 0);
  assert.ok(home === undefined || fs.existsSync(home));
});

test("files this program writes itself, outside of an answer, have the same way back", async () => {
  const { folder, dir, undo, write, read, at, answer } = place({ "a.txt": "one\n", "src/b.txt": "one\n", "c.txt": "one\n" });
  await answer(() => write("c.txt", "two\n"), NEXT);
  const kept = blobs(dir);
  const begin = (only, turn = TURN) => undo.begin({ chat: CHAT, turn, folder, only });
  const job = await begin(["a.txt", "src/b.txt", "new/deep/d.txt", "a.txt"]);
  write("a.txt", "two\n");
  fs.rmSync(at("src/b.txt"));
  write("new/deep/d.txt", "new\n");
  write("c.txt", "somebody else\n");
  const changes = undo.finish(job);
  assert.deepEqual([changes.undo, kinds(changes)], ["ready", { "a.txt": "changed", "new/deep/d.txt": "added", "src/b.txt": "deleted" }], "only what was named");
  back(undo);
  assert.deepEqual([read("a.txt"), read("src/b.txt"), read("c.txt"), fs.existsSync(at("new"))], ["one\n", "one\n", "somebody else\n", false]);
  undo.apply(CHAT, TURN, true);
  assert.deepEqual([read("a.txt"), read("new/deep/d.txt")], ["two\n", "new\n"]);
  assert.ok(blobs(dir) >= kept, "the copies of the other files are still known");
  const round = blobs(dir);
  back(undo);
  undo.apply(CHAT, TURN, true);
  assert.equal(blobs(dir), round, "going back and forth takes no more room each time");

  for (const wrong of ["../x", "/etc/hosts", "a/../../x", "", "."]) await assert.rejects(begin([wrong]), { code: "path" }, wrong);
  assert.equal(undo.besides(folder).length, 0);

  // Beside an answer both are shared, and the older way back of this turn is gone with it.
  const beside = await undo.begin({ chat: "d".repeat(32), turn: NEXT, folder });
  const second = await begin(["a.txt"]);
  write("a.txt", "three\n");
  assert.deepEqual([undo.finish(second).note, undo.finish(beside).note], ["shared", "shared"]);
  assert.equal(back(undo), null);
});

test("a folder that became a link is neither read nor written for such a file", posix, async () => {
  const outside = tempDir();
  fs.writeFileSync(path.join(outside, "b.txt"), "secret\n");
  const { folder, undo, write, at } = place({ "src/b.txt": "one\n" });
  fs.symlinkSync(outside, at("link"));
  const job = await undo.begin({ chat: CHAT, turn: TURN, folder, only: ["src/b.txt", "link/b.txt"] });
  assert.deepEqual([...job.before.files.keys()], ["src/b.txt"]);
  write("src/b.txt", "secret\n");
  undo.finish(job);
  fs.rmSync(at("src"), { recursive: true });
  fs.symlinkSync(outside, at("src"));
  assert.deepEqual(back(undo).files.map(({ kept }) => kept), ["newer"]);
  assert.equal(fs.readFileSync(path.join(outside, "b.txt"), "utf8"), "secret\n");
});

test("lines that belong together", () => {
  assert.deepEqual(lineDiff("a\nb\nc\n", "a\nx\nc\n").map(([sign, line]) => sign + line), [" a", "-b", "+x", " c"]);
  assert.deepEqual(lineDiff("a\r\nb\r\n", "a\nb\n").map(([sign]) => sign), [" ", " "], "other line ends are no change of the text");
});

test("what a crash cut off is brought to its end by the next start or the next click", async (t) => {
  const { undo, dir, folder, write, read, at, answer } = place({ "a.txt": "one\n", "b.txt": "two\n" });
  await answer(() => { write("a.txt", "after\n"); write("b.txt", "after\n"); });
  // The process ends after the first file.
  const real = Swap.prototype.settle;
  t.after(() => { Swap.prototype.settle = real; });
  let left = 1;
  Swap.prototype.settle = function settle(move) { left -= 1; if (left < 0) throw new Error("killed"); return real.call(this, move); };
  assert.throws(() => back(undo), /killed/);
  Swap.prototype.settle = real;
  assert.deepEqual([read("a.txt"), read("b.txt")], ["one\n", "after\n"]);
  assert.equal(fs.readdirSync(folder).length, 2, "nothing else lies in the project");
  const next = new Undo({ dir });
  next.resume(() => false);
  assert.equal(read("b.txt"), "after\n", "not where it is no longer allowed");
  next.resume(({ folder: where }, chat, turn) => where === folder && chat === CHAT && turn === TURN);
  assert.deepEqual([read("a.txt"), read("b.txt"), fs.readdirSync(folder)], ["one\n", "two\n", ["a.txt", "b.txt"]]);
  assert.deepEqual([next.record(CHAT, TURN).state, next.record(CHAT, TURN).intent], ["undone", null]);
  assert.ok(fs.existsSync(at("a.txt")));
});

test("a turn that could not be saved says how its files really stand", async (t) => {
  const { server, app, browser, folder, project: real } = await granted(t);
  const chat = await newChat(server);
  fs.writeFileSync(path.join(real, "notes.txt"), "mine\n");
  const { turn } = (await browser.send(server, "POST /agent", question(chat, "edit", { project: { id: folder, access: "folder" } }))).frames.at(-1).data;
  const base = `/chats/${chat}/turns/${turn.id}`;
  const write = app.store.write;
  app.store.write = () => { throw Object.assign(new Error("no"), { code: "EIO" }); };
  assert.equal((await browser.send(server, `POST ${base}/undo`)).json.changes.undo, "undone");
  // As after a restart, when only the disk knows.
  app.store.late.clear();
  app.store.write = write;
  const stored = async () => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns[0].changes.undo;
  assert.equal(await stored(), "undone");
  assert.equal((await browser.send(server, `POST ${base}/redo`)).json.changes.undo, "ready");
  assert.equal(fs.readFileSync(path.join(real, "notes.txt"), "utf8"), "mine\nfrom the answer\n", "ready means it is there again");
  assert.equal(await stored(), "ready");
});

test("over the line nobody is asked about what is proven, and the rest has to be named", async (t) => {
  const { server, browser, folder, project: real } = await granted(t);
  const project = { id: folder, access: "folder" };
  const undo = async (text, also) => {
    const chat = await newChat(server);
    const { turn } = (await browser.send(server, "POST /agent", question(chat, text, { project }))).frames.at(-1).data;
    return [turn.changes, await browser.send(server, `POST /chats/${chat}/turns/${turn.id}/undo`, also && { also })];
  };
  const [proven, done] = await undo("edit");
  assert.deepEqual([proven.files.some(({ sure }) => sure === false), fs.readdirSync(real)], [false, []]);
  assert.equal(done.json.changes.undo, "undone");
  const [changes, kept] = await undo("edit silent");
  assert.deepEqual(changes.files.map(({ sure }) => sure), [false, false]);
  assert.deepEqual([...new Set(kept.json.changes.files.map((file) => file.kept))], ["unsure"]);
  assert.equal(fs.readFileSync(path.join(real, "new/neu.txt"), "utf8"), "new\n");
  fs.rmSync(path.join(real, "new"), { recursive: true });
  assert.equal((await undo("edit silent", ["../../etc/hosts"]))[1].status, 422);
  fs.rmSync(path.join(real, "new"), { recursive: true });
  const [, named] = await undo("edit silent", ["new/neu.txt"]);
  assert.deepEqual(named.json.changes.files.map((file) => [file.path, file.kept]), [["new/neu.txt", undefined], ["notes.txt", "unsure"]]);
  assert.equal(fs.existsSync(path.join(real, "new")), false);
});

test("a Stop while the copy is made puts no attachment into the folder", async (t) => {
  const { server, app, browser, folder, project: real } = await granted(t);
  const chat = await newChat(server);
  const file = "d".repeat(32);
  await server.ask("PUT", `/files/${chat}/${file}?name=plan.txt`, Buffer.from("plan"), { type: "application/octet-stream" });
  const begin = app.undo.begin;
  let go;
  app.undo.begin = async (job) => { await new Promise((resolve) => { go = resolve; }); return begin.call(app.undo, job); };
  const body = question(chat, "hi", { project: { id: folder, access: "folder" }, file_ids: [file] });
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
  await until(() => go);
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
  go();
  assert.equal((await answer.finish()).frames.at(-1).data.code, "cancelled");
  assert.deepEqual([fs.readdirSync(real), app.undo.jobs.size, app.runs.idle], [[], 0, true]);
  app.undo.begin = begin;
  const { turn } = (await browser.send(server, "POST /agent", { ...body, client_request_id: "again" })).frames.at(-1).data;
  assert.deepEqual(turn.changes.files.filter(({ path: name }) => name.startsWith("plan")).map(({ kind, sure }) => [kind, sure]), [["added", undefined]], "proven, because this program put it there");
});
