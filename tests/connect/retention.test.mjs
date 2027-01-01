import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { besides, exchange, look, mend } from "../../connect/exchange.mjs";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";
import { markOf } from "../../connect/workspace.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const read = file => fs.readFileSync(file, "utf8");
const write = (dir, text, name = "a") => fs.writeFileSync(path.join(dir, name), text);
const has = (dir, text) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .some(entry => entry.isFile() && read(path.join(entry.parentPath, entry.name)) === text);
const noLinks = () => { throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" }); };

async function setup(t, ordinary = false) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "retain-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(dir, "Project");
  fs.mkdirSync(project);
  write(project, "base");
  if (!ordinary) {
    git(project, "init", "-q", "-b", "main");
    git(project, "config", "user.name", "Test");
    git(project, "config", "user.email", "test@example.org");
    git(project, "add", "a");
    git(project, "commit", "-qm", "start");
  }
  const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), repository: new Repository({ tmp: () => dir }) });
  const twin = await copies.make(project, "first");
  const save = folder => {
    write(folder, "new");
    git(folder, "commit", "-qam", "answer");
  };
  const merge = (to = project, from = twin) => copies.trees.merge(to, {
    branch: from.tree.branch, commit: git(from.folder, "rev-parse", "HEAD"),
    head: git(to, "rev-parse", "HEAD"), into: git(to, "branch", "--show-current"),
  });
  return { dir, project, copies, save, merge, ...twin };
}

// The process owns the handle before Connect starts and confirms the bytes
// from that same handle after the caller has received its result.
async function editor(t, file) {
  const child = spawn(process.execPath, ["-e", `
    const fs = require("node:fs"), fd = fs.openSync(process.argv[1], "r+");
    process.stdout.write("ready");
    process.stdin.once("data", () => {
      fs.writeSync(fd, "late", 0);
      fs.fsyncSync(fd);
      const bytes = Buffer.alloc(4);
      fs.readSync(fd, bytes, 0, 4, 0);
      fs.closeSync(fd);
      process.stdout.write(bytes);
      process.exitCode = 0;
    });`, file], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  assert.equal(String((await once(child.stdout, "data"))[0]), "ready");
  return async () => {
    const saved = once(child.stdout, "data"), closed = once(child, "close");
    child.stdin.end("go");
    assert.equal(String((await saved)[0]), "late");
    assert.equal((await closed)[0], 0);
  };
}

for (const action of ["merge", "discard", "automatic", "folder"]) test("retention: delayed save through a second process after " + action, async t => {
  const { dir, project, folder, id, copies, save, merge } = await setup(t, action === "folder");
  const merging = action === "merge";
  if (merging) save(folder);
  const flush = await editor(t, path.join(merging ? project : folder, "a"));
  if (merging) await merge();
  else {
    const lost = await copies.unsaved(id, () => true, true, action === "automatic");
    assert.deepEqual([lost.files, lost.git], [0, false]);
    copies.prepareDiscard(id, lost.snapshot);
    if (action !== "automatic") {
      try { copies.park(id, lost); }
      catch (error) {
        assert.equal(process.platform, "win32");
        assert.ok(["EACCES", "EBUSY", "EPERM"].includes(error.code), error.code);
        copies.unpark(id);
        await flush();
        assert.equal(read(path.join(copies.get(id).folder, "a")), "late");
        const updated = await copies.unsaved(id, () => true, true);
        assert.equal(updated.files, 1);
        copies.prepareDiscard(id, updated.snapshot);
        copies.park(id, updated);
        await copies.drop(id, { checked: true });
        assert.ok(!fs.existsSync(folder));
        assert.ok(has(copies.recovery(), "late"));
        return;
      }
    }
    await copies.drop(id, { checked: true });
    if (fs.existsSync(folder)) {
      assert.equal(process.platform, "win32");
      assert.equal(action, "automatic");
      assert.equal(JSON.parse(read(copies.path(id, "copy.json"))).pending, "unreadable");
    }
  }
  await flush();
  await new Copies(copies).tidy(new Set());
  assert.ok(has(dir, "late"), action);
  assert.equal(read(path.join(project, "a")), merging ? "new" : "base");
});

test("retention: a replacement on a volume without hardlinks leaves the original name", async t => {
  const { project, folder, save, merge } = await setup(t);
  save(folder);
  t.mock.method(fs, "linkSync", noLinks);
  await assert.rejects(merge());
  assert.equal(read(path.join(project, "a")), "base");
  assert.equal(git(project, "show", ":a"), "base");
});

test("retention: restarting midway through an exchange keeps a changed temporary file", async t => {
  const { project } = await setup(t, true);
  write(project, "next", "b");
  const from = look(project, "a"), to = look(project, "b");
  for (const step of ["probe", "replacement", "unavailable"]) {
    const names = besides(), fresh = path.join(project, names.fresh);
    const target = path.join(project, "a");
    write(project, "base");
    if (step === "probe") {
      fs.linkSync(target, fresh);
      fs.renameSync(target, path.join(project, "previous"));
      write(project, "another");
      fs.unlinkSync(path.join(project, "previous"));
    } else write(project, "next", names.fresh);
    fs.writeFileSync(fresh, "edit-" + step);
    mend(project, "a", from, to, names);
    assert.ok(has(project, "edit-" + step), step);
  }
});

test("retention: an interrupted exchange can restore an absent name without hardlinks", async t => {
  const { project } = await setup(t, true), names = besides();
  const from = look(project, "a");
  write(project, "next", "b");
  fs.renameSync(path.join(project, "a"), path.join(project, names.aside));
  t.mock.method(fs, "linkSync", noLinks);
  assert.equal(mend(project, "a", from, look(project, "b"), names), false);
  assert.equal(read(path.join(project, "a")), "base");
});

test("retention: recovery survives removing the worktree record with Git", async t => {
  const { dir, project, folder, copies, save, merge } = await setup(t);
  const other = await copies.make(project, "second");
  save(other.folder);
  const flush = await editor(t, path.join(folder, "a"));
  await merge(folder, other);
  await flush();
  git(project, "worktree", "remove", "--force", folder);
  assert.ok(has(dir, "late"));
});

for (const automatic of [true, false]) test("retention: folder copy with legacy marks, automatic " + automatic, async t => {
  const { project, copies } = await setup(t, true);
  write(project, "original", ".env");
  const { id, folder } = await copies.make(project, "legacy");
  const copy = copies.get(id);
  for (const name of Object.keys(copy.marks)) copy.marks[name] = markOf(fs.statSync(path.join(folder, name)));
  copies.save(copy);
  write(project, "current", ".env");
  const lost = await copies.unsaved(id, () => true, true, automatic);
  assert.ok(lost.git || lost.rest.some(entry => entry.name === ".env"));
});

test("retention: keep unfinished work on restart", async t => {
  const { dir, copies, id, folder } = await setup(t, true);
  copies.save({ ...copies.get(id), ready: false });
  write(folder, "interrupted");
  await new Copies(copies).tidy(new Set());
  assert.ok(has(dir, "interrupted"));
});

test("retention: intent to add can be committed along with normal edits", async t => {
  const { copies, folder } = await setup(t);
  write(folder, "real", "added");
  git(folder, "add", "-N", "added");
  write(folder, "also");
  await copies.trees.commit(folder, "work");
  assert.equal(git(folder, "show", "HEAD:added"), "real");
  assert.equal(git(folder, "show", "HEAD:a"), "also");
});

test("retention: first worktree preview can run without reading every tracked file", async t => {
  const { copies, folder, id } = await setup(t);
  write(folder, "now", "b");
  const look = copies.look.bind(copies);
  copies.look = () => { throw new Error("full inventory"); };
  const preview = await copies.changes(id, () => true, false, { preview: true });
  assert.deepEqual(preview.files.map(file => file.path), ["b"]);
  copies.look = look;
  assert.equal((await copies.changes(id)).files.length, 1);
});

test("retention: installed packages can be put aside with the entire worktree", async t => {
  const { dir, id, folder, copies } = await setup(t);
  const pkg = path.join(folder, "node_modules", "pkg");
  fs.mkdirSync(pkg, { recursive: true });
  write(pkg, "only here", "index.js");
  fs.symlinkSync(pkg, path.join(folder, "node_modules", ".bin"), process.platform === "win32" ? "junction" : "dir");
  const lost = await copies.unsaved(id, () => true, true, true);
  assert.equal(lost.git, false);
  assert.ok(lost.dependencies);
  copies.prepareDiscard(id, lost.snapshot);
  await copies.drop(id, { checked: true });
  assert.equal(fs.existsSync(folder), false);
  assert.ok(has(dir, "only here"));
});

test("retention: a volume that refuses links is explained before adding a new file", async t => {
  const { project, folder, merge } = await setup(t);
  write(folder, "answer", "b");
  git(folder, "add", "b");
  git(folder, "commit", "-qm", "add");
  t.mock.method(fs, "linkSync", noLinks);
  await assert.rejects(merge(), { code: "merge_volume" });
  assert.ok(!fs.existsSync(path.join(project, "b")));
});
