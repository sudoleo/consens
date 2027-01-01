import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { editor } from "./open_editor.mjs";
import { besides, look, mend } from "../../connect/exchange.mjs";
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

for (const plain of [false, true]) test("retention: installed packages move with the " + (plain ? "folder" : "worktree"), async t => {
  const { dir, id, folder, copies } = await setup(t, plain);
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

test("retention: interrupted workspaces keep additions beside the chat", async t => {
  const { dir, copies } = await setup(t, true);
  const { createWorkspace, removeWorkspace } = await import("../../connect/workspace.mjs");
  const { identityOf } = await import("../../connect/identity.mjs");
  const folder = createWorkspace(copies.files, "interrupted");
  write(folder, "user draft");
  assert.ok(await removeWorkspace(copies.files, folder, identityOf(folder), copies.recovery()));
  assert.ok(!fs.existsSync(folder));
  assert.ok(has(dir, "user draft"));
});

test("retention: a process exit at each merge file operation leaves the original and the index", async t => {
  const { dir } = await setup(t, true);
  const { MergeFiles } = await import("../../connect/merge_files.mjs");
  const { spawnSync } = await import("node:child_process");
  const code = `
    import fs from "node:fs";
    import path from "node:path";
    import { MergeFiles } from "${new URL("../../connect/merge_files.mjs", import.meta.url)}";
    const [root, action, step] = process.argv.slice(1);
    const git = path.join(root, ".git");
    const files = new MergeFiles(root, git, [{ name: "a", slot: "0", blob: "0".repeat(40), put: true }]);
    await files.capture();
    let left = Number(step);
    for (const name of ["mkdirSync", "writeFileSync", "linkSync", "unlinkSync", "renameSync", "copyFileSync"]) {
      const original = fs[name];
      fs[name] = (...args) => {
        const done = original(...args);
        if (!--left) process.exit(83);
        return done;
      };
    }
    await files.prepare(async command => {
      if (command === "read-tree") fs.writeFileSync(files.index + ".lock", "new index");
      if (command === "checkout-index") fs.writeFileSync(path.join(files.stage, "a"), "incoming");
    }, "1".repeat(40), "2".repeat(40));
    await files.install();
    fs.renameSync(files.index + ".lock", files.index);
    await files.finish(action === "commit");
  `;
  for (const action of ["commit", "rollback"]) {
    let count = 0;
    for (let step = 1; step <= 60; step++) {
      const root = path.join(dir, action + step), git = path.join(root, ".git");
      fs.mkdirSync(git, { recursive: true });
      write(root, "author");
      write(git, "before index", "index");
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", code, root, action, String(step)], { timeout: 15000 });
      assert.ok([0, 83].includes(child.status), String(child.stderr));
      assert.ok(has(root, "author") && has(git, "before index"), action + step);
      if (fs.existsSync(path.join(git, "consens-merge"))) {
        assert.throws(() => new MergeFiles(root, git, []), { code: "merge_recover" });
      }
      if (!child.status) {
        assert.equal(read(path.join(root, "a")), action === "commit" ? "incoming" : "author");
        break;
      }
      count++;
    }
    assert.ok(count >= 15 && count < 60);
    t.diagnostic(action + " stops: " + count);
  }
});

for (const plain of [false, true]) test("retention: restart after moving a " + (plain ? "folder" : "worktree") + " before the chat was saved", async t => {
  const { project, id, folder, copies } = await setup(t, plain);
  const lost = await copies.unsaved(id, () => true, true);
  copies.prepareDiscard(id, lost.snapshot);
  copies.park(id, lost);
  assert.ok(!fs.existsSync(folder));
  const { removing } = JSON.parse(read(copies.path(id, "copy.json")));
  write(path.join(removing.slot, "files"), "late");
  const next = new Copies(copies);
  await next.tidy(new Set([id]));
  assert.equal(next.get(id).folder, folder);
  assert.equal(read(path.join(folder, "a")), "late");
  assert.equal(read(path.join(project, "a")), "base");
  if (!plain) assert.equal(git(folder, "rev-parse", "HEAD"), git(project, "rev-parse", "HEAD"));
});

test("retention: the deadline alone cannot release a file from this boot", async t => {
  const { copies, id, folder } = await setup(t, true);
  const flush = await editor(t, path.join(folder, "a"));
  const lost = await copies.unsaved(id, () => true, true);
  copies.prepareDiscard(id, lost.snapshot);
  await copies.drop(id, { checked: true });
  await new Copies(copies).tidy(new Set(), new Set(), Date.now() + 2 * 86400000);
  await flush();
  if (fs.existsSync(folder)) {
    assert.equal(process.platform, "win32");
    assert.equal(read(path.join(folder, "a")), "late");
  } else assert.ok(has(copies.recovery(), "late"));
});

function advance(t) {
  // A changed system clock is independent of the lifetime of an editor.
  const later = Date.now() + (os.uptime() + 172800) * 1000;
  t.mock.method(Date, "now", () => later);
}

for (const kind of ["worktree", "folder", "merge"]) {
  test("archive: an open file outlives a clock adjustment, " + kind, async t => {
    const { dir, copies, id, project, folder, tree, save, merge } = await setup(t, kind === "folder");
    if (kind === "merge") save(folder);
    const flush = await editor(t, path.join(kind === "merge" ? project : folder, "a"));
    if (kind === "merge") await merge();
    else {
      const lost = await copies.unsaved(id);
      copies.prepareDiscard(id, lost.snapshot);
      await copies.drop(id, { checked: true });
    }
    advance(t);
    const next = new Copies(copies);
    await next.tidy(new Set([id]));
    if (kind === "merge") await next.make(project, "another");
    await flush();
    assert.ok(has(dir, "late"));
    if (tree) assert.ok(fs.existsSync(tree.common));
  });
}

for (const change of ["saved", "project"]) test("archive: startup never unlinks a copy during a save in " + change, async t => {
  const { copies, id, project } = await setup(t, true);
  copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
  await copies.drop(id, { checked: true });
  const dir = copies.recovery(), slot = path.join(dir, fs.readdirSync(dir).find(n => n.startsWith("copy-")));
  const saved = path.join(slot, "files", "a");
  advance(t);
  const original = fs.unlinkSync;
  t.mock.method(fs, "unlinkSync", file => {
    if (file === saved) {
      if (change === "project") write(project, "next");
      else fs.writeFileSync(file, "late");
    }
    original(file);
  });
  await new Copies(copies).tidy(new Set());
  assert.equal(read(saved), "base");
});

test("archive: a carried draft does not replace a concurrent save in a new answer", async t => {
  const { copies, project, dir } = await setup(t);
  write(project, "mine");
  const carry = copies.carry.bind(copies);
  let written = false;
  t.mock.method(copies, "carry", async (source, target, name) => {
    if (name === "a") {
      execFileSync(process.execPath, ["-e", 'require("node:fs").writeFileSync(process.argv[1],"edit")', path.join(target, name)]);
      written = true;
    }
    return carry(source, target, name);
  });
  const next = await copies.make(project, "parallel", undefined, undefined, { carry: true });
  assert.ok(written);
  assert.equal(read(path.join(next.folder, "a")), "mine");
  assert.ok(has(dir, "edit"));
});

for (const at of ["write", "mkdir"]) test("archive: a full disk before preparation permits another merge, " + at, async t => {
  const { project, folder, save, merge } = await setup(t);
  save(folder);
  const method = at === "write" ? "writeFileSync" : "mkdirSync", call = fs[method];
  let hit = false;
  const fail = t.mock.method(fs, method, (file, ...args) => {
    const name = typeof file === "string" && path.basename(file);
    if (!hit && (at === "write" ? name === "consens-merge" : /^consens-saved-/.test(name))) {
      hit = true;
      if (at === "write") call(file, "", args[1]);
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
    }
    return call(file, ...args);
  });
  await assert.rejects(merge());
  assert.ok(hit);
  assert.equal(read(path.join(project, "a")), "base");
  fail.mock.restore();
  await merge();
  assert.equal(read(path.join(project, "a")), "new");
});

for (const ignored of ["__pycache__", ".pytest_cache", ".venv", ".next", ".cache", ".gradle", "Pods", "dist"]) {
  test("archive: release an ignored directory intact, " + ignored, async t => {
    const { copies, project } = await setup(t);
    write(project, ignored + "/\n.env\n", ".gitignore");
    git(project, "add", ".gitignore");
    git(project, "commit", "-qm", "ignore");
    const { id, folder } = await copies.make(project, "cache");
    fs.mkdirSync(path.join(folder, ignored));
    write(folder, "author", ignored + "/draft.pyc");
    assert.equal(git(folder, "status", "--porcelain"), "");
    for (const automatic of [true, false]) {
      const lost = await copies.unsaved(id, () => true, true, automatic);
      assert.equal(lost.git, false);
      if (automatic) continue;
      copies.prepareDiscard(id, lost.snapshot);
      copies.park(id, lost);
    }
    await copies.drop(id, { checked: true });
    assert.ok(!fs.existsSync(folder));
    assert.ok(has(copies.recovery(), "author"));
  });
}

test("archive: a file opened in the saved folder is unaffected by startup", async t => {
  const { copies, id } = await setup(t, true);
  copies.prepareDiscard(id, (await copies.unsaved(id)).snapshot);
  await copies.drop(id, { checked: true });
  const dir = copies.recovery(), slot = path.join(dir, fs.readdirSync(dir).find(n => n.startsWith("copy-")));
  const flush = await editor(t, path.join(slot, "files", "a"));
  advance(t);
  await new Copies(copies).tidy(new Set());
  await flush();
  assert.ok(has(dir, "late"));
});

test("storage: private files and shared package names stay together", async t => {
  const { project, copies } = await setup(t);
  write(project, "node_modules/\n.env\n", ".gitignore");
  git(project, "add", ".gitignore");
  git(project, "commit", "-qm", "ignore");
  const { id, folder } = await copies.make(project, "packages");
  const at = root => path.join(root, "node_modules", "pkg");
  for (const root of [project, folder]) fs.mkdirSync(at(root), { recursive: true });
  write(at(project), "installed", "index.js");
  fs.linkSync(path.join(at(project), "index.js"), path.join(at(folder), "index.js"));
  write(at(folder), "personal", ".env");
  write(at(folder), "authored", "extra.js");
  const lost = await copies.unsaved(id, () => true, true, true);
  assert.equal(lost.git, false);
  copies.prepareDiscard(id, lost.snapshot);
  await copies.drop(id, { checked: true });
  const saved = copies.recovery();
  assert.ok(has(saved, "personal") && has(saved, "authored"));
  const slot = fs.readdirSync(saved).find(name => name.startsWith("copy-"));
  const file = path.join(at(path.join(saved, slot, "files")), "index.js");
  assert.equal(fs.statSync(file, { bigint: true }).ino, fs.statSync(path.join(at(project), "index.js"), { bigint: true }).ino);
  assert.equal(read(file), "installed");
  assert.equal(read(path.join(at(project), "index.js")), "installed");
});

for (const [kind, diff] of [
  ["link", ":120000 120000 a b M\0link\0"],
  ["submodule", ":160000 160000 a b M\0lib\0"],
  ["case", ":100644 000000 a b D\0name\0:000000 100644 a b A\0Name\0"],
  ["directory", ":100644 000000 a b D\0a/b\0:000000 100644 a b A\0a\0"],
]) test("storage: explain a change of " + kind, async () => {
  const { records } = await import("../../connect/merge_files.mjs");
  assert.throws(() => records(diff), { code: "merge_structure" });
});

test("packages: an editor keeps the shared version while packages are updated", async t => {
  const { dir, project, copies } = await setup(t);
  write(project, "node_modules/\n", ".gitignore");
  git(project, "add", ".gitignore");
  git(project, "commit", "-qm", "ignore");
  const { id, folder } = await copies.make(project, "shared");
  const at = root => path.join(root, "node_modules", "pkg", "file.js");
  for (const root of [project, folder]) fs.mkdirSync(path.dirname(at(root)), { recursive: true });
  fs.writeFileSync(at(project), "base");
  fs.linkSync(at(project), at(folder));
  const flush = await editor(t, at(project));
  const lost = await copies.unsaved(id, () => true, true, true);
  copies.prepareDiscard(id, lost.snapshot);
  copies.park(id, lost);
  await copies.drop(id, { checked: true });
  assert.ok(!fs.existsSync(folder));
  fs.unlinkSync(at(project));
  fs.writeFileSync(at(project), "next");
  await flush();
  assert.equal(read(at(project)), "next");
  assert.ok(has(dir, "late"));
});

test("packages: count shared bytes once across backups and release the confirmed set", async t => {
  const { copies, project } = await setup(t, true);
  const { Recovery } = await import("../../connect/recovery.mjs");
  const review = new Recovery(), base = copies.recovery();
  const names = [1, 2].map(n => {
    const folder = path.join(fs.mkdtempSync(path.join(base, "unfinished-")), "files");
    fs.mkdirSync(folder);
    write(folder, "abcd");
    return path.join(folder, "extra");
  });
  const shared = path.join(project, "a");
  for (const file of names) fs.linkSync(shared, file);
  const shown = await review.review(copies, "device");
  assert.equal(shown.bytes, 8);
  fs.unlinkSync(shared);
  assert.equal(await review.review(copies, "device", shown.ticket), null);
  const next = await review.review(copies, "device");
  assert.equal(next.bytes, 12);
  assert.deepEqual(await review.review(copies, "device", next.ticket), { released: 12 });
  assert.deepEqual(fs.readdirSync(base), []);
});
