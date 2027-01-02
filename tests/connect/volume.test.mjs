/**
 * Backups of a project on another disk: in one folder there, which the person
 * finds under "backups" and which nothing else of this program takes for a part
 * of the project.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { editor } from "./open_editor.mjs";
import { volume } from "./volume.mjs";
import { list } from "../../connect/changes.mjs";
import { besides, exchange, look } from "../../connect/exchange.mjs";
import { gitOf } from "../../connect/folder.mjs";
import { Copies } from "../../connect/project.mjs";
import { look as shown, open } from "../../connect/recovery.mjs";
import { Repository } from "../../connect/repository.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8");
const names = (dir) => fs.readdirSync(dir).sort();
/** All files below `dir` with this text. */
const holding = (dir, text) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && read(entry.parentPath, entry.name) === text).map((entry) => path.join(entry.parentPath, entry.name));

async function setup(t, { kind, base = volume(t) }) {
  if (!base) return null;
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "volume-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(base, "Project");
  fs.mkdirSync(path.join(project, "sub"), { recursive: true });
  fs.writeFileSync(path.join(project, "a"), "one");
  fs.writeFileSync(path.join(project, "sub", "b"), "two");
  if (kind === "git") {
    git(project, "init", "-q", "-b", "main");
    git(project, "config", "user.name", "Test");
    git(project, "config", "user.email", "test@example.org");
    git(project, "add", ".");
    git(project, "commit", "-qm", "start");
  }
  const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), repository: new Repository({ tmp: () => dir }) });
  const spare = path.join(dir, "spare");
  fs.mkdirSync(spare);
  /** What an undo of one answer does with these files, `{name: text}`. */
  const undo = (files) => {
    const recovery = { root: copies.recovery(), project, title: "Chat", chat: "c", turn: "t", git: (folder) => gitOf(folder, "")?.common || "" };
    return Object.entries(files).map(([name, text]) => {
      fs.writeFileSync(path.join(spare, "x"), text);
      const native = name.split("/").join(path.sep);
      fs.chmodSync(path.join(spare, "x"), fs.statSync(path.join(project, native)).mode & 0o777);
      return exchange(project, name, look(project, native), look(spare, "x"), { ...besides(), recovery });
    });
  };
  return { dir, project, copies, undo };
}
const none = "no second disk here";

for (const kind of ["git", "folder"]) test("another disk: an undo leaves nothing lying in the project, and its backup is shown, " + kind, async (t) => {
  const made = await setup(t, { kind });
  if (!made) return t.skip(none);
  const { project, copies, undo } = made, before = names(project);
  const flush = await editor(t, path.join(project, "a"));
  for (const round of ["1", "2", "3"]) assert.deepEqual(undo({ a: "a" + round, "sub/b": "b" + round }), [true, true]);
  await flush();
  const added = names(project).filter((name) => !before.includes(name));
  if (kind === "git") assert.deepEqual([added, git(project, "status", "--porcelain").split("\n").length], [[], 2]);
  else {
    assert.equal(added.length, 1, added.join());
    assert.match(added[0], /^\.consens-backups-[0-9a-f]{8}$/);
  }
  assert.deepEqual(names(path.join(project, "sub")), ["b"]);
  const { count, bytes, places } = await shown(copies);
  assert.deepEqual([count, places.map((place) => place.project)], [3, ["", "Project"]]);
  assert.equal(bytes, 4 + 3 + 4 * 2);
  const { path: house } = await open(copies, places[1].id, async () => {}, true);
  // What the editor wrote after the undo is in the version it had open.
  for (const text of ["late", "two", "a1", "b1", "a2", "b2"]) assert.equal(holding(house, text).length, 1, text);
  assert.deepEqual(names(copies.recovery()).filter((name) => name !== "Lies mich.txt" && name !== "Read me.txt"), []);
  // Cleared up by hand it is gone for good, and the next undo makes a new one.
  fs.rmSync(house, { recursive: true });
  assert.equal((await shown(copies)).places.length, 1);
  assert.deepEqual(undo({ a: "again" }), [true]);
  assert.equal((await shown(copies)).count, 1);
});

for (const kind of ["git", "folder"]) test("another disk: a copy and a comparison do without the backups, and not without a folder of the person, " + kind, async (t) => {
  const made = await setup(t, { kind });
  if (!made) return t.skip(none);
  const { project, copies, undo } = made;
  // Named almost or just like ours, but without our record.
  const own = [".consens-backups", ".consens-backups-0123abcd", "consens-backups"];
  for (const name of own) {
    fs.mkdirSync(path.join(project, name));
    fs.writeFileSync(path.join(project, name, "mine"), "mine");
  }
  undo({ a: "next", "sub/b": "next" });
  const ours = names(project).filter((name) => /^\.consens-backups-/.test(name) && !own.includes(name));
  assert.equal(ours.length, kind === "git" ? 0 : 1);
  if (kind === "git") git(project, "add", "."), git(project, "commit", "-qm", "more");
  const copy = await copies.make(project, "first");
  assert.deepEqual(holding(copy.folder, "one"), [], "no backup in the copy");
  for (const name of own) assert.equal(read(copy.folder, name, "mine"), "mine");
  const seen = [...list(project).files.keys()].map((name) => name.split(path.sep)[0]);
  assert.deepEqual(own.filter((name) => seen.includes(name)), own);
  assert.ok(!seen.some((name) => ours.includes(name)));
  // The same for what the copy brings back.
  fs.writeFileSync(path.join(copy.folder, "a"), "from the chat");
  const { files } = await copies.changes(copy.id);
  assert.deepEqual(files.map((file) => file.path), ["a"]);
});

test("another disk: a merge keeps its files in the repository, and a late save too", async (t) => {
  const made = await setup(t, { kind: "git" });
  if (!made) return t.skip(none);
  const { project, copies } = made, twin = await copies.make(project, "first");
  fs.writeFileSync(path.join(twin.folder, "a"), "new");
  git(twin.folder, "commit", "-qam", "answer");
  const flush = await editor(t, path.join(project, "a"));
  await copies.trees.merge(project, { branch: twin.tree.branch, commit: git(twin.folder, "rev-parse", "HEAD"), head: git(project, "rev-parse", "HEAD"), into: "main" });
  await flush();
  const { count, places } = await shown(copies);
  assert.deepEqual([count, places.map((place) => place.project)], [1, ["", "Project"]]);
  assert.deepEqual([read(project, "a"), git(project, "status", "--porcelain")], ["new", ""]);
  assert.equal(holding((await open(copies, places[1].id, async () => {}, true)).path, "late").length, 1);
  assert.deepEqual(fs.readdirSync(path.join(project, ".git")).filter((name) => name.startsWith("consens-")), ["consens-backups"]);
  assert.deepEqual(names(copies.recovery()).filter((name) => !name.endsWith(".txt")), []);
});

for (const kind of ["git", "folder"]) test("no room among the backups: nothing is left lying in the project, " + kind, async (t) => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "full-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const { project, copies, undo } = await setup(t, { kind, base }), root = copies.recovery(), { mkdirSync } = fs;
  const mock = t.mock.method(fs, "mkdirSync", (dir, ...more) => {
    if (String(dir).startsWith(root + path.sep)) throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return mkdirSync(dir, ...more);
  });
  assert.deepEqual(undo({ a: "next" }), [true]);
  mock.mock.restore();
  assert.deepEqual(names(project).filter((name) => /\.(?:old|new|probe)$/.test(name)), []);
  const { count, places } = await shown(copies);
  assert.deepEqual([count, places.length], [1, 2]);
  assert.equal(holding((await open(copies, places[1].id, async () => {}, true)).path, "one").length, 1);
});

test("no room anywhere: the file stays as it is, and nothing lies beside it", async (t) => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "full-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const { project, copies, undo } = await setup(t, { kind: "folder", base }), root = copies.recovery(), { mkdirSync } = fs, before = names(project);
  const mock = t.mock.method(fs, "mkdirSync", (dir, ...more) => {
    if (String(dir).startsWith(root + path.sep) || /consens-backups/.test(String(dir))) throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return mkdirSync(dir, ...more);
  });
  assert.throws(() => undo({ a: "next" }), { code: "ENOSPC" });
  mock.mock.restore();
  assert.deepEqual([names(project), read(project, "a")], [before, "one"]);
});
