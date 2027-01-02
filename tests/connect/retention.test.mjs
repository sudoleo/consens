import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { backup, backups, halted } from "./backups.mjs";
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

// Every stop has to leave a project that the next merge settles by itself:
// either as it was or with all of the branch, and the original somewhere.
for (const action of ["commit", "rollback"]) test("retention: a process exit at each operation of a merge settles by itself, " + action, { timeout: 300_000 }, async t => {
  const { dir, project } = await setup(t);
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  git(project, "switch", "-qc", "work");
  write(project, "incoming");
  write(project, "fresh", "b");
  fs.mkdirSync(path.join(project, "sub"));
  write(project, "deep", "sub/c");
  git(project, "add", ".");
  git(project, "commit", "-qm", "work");
  git(project, "switch", "-q", "main");
  const [head, commit] = ["main", "work"].map(name => git(project, "rev-parse", name));
  const code = `
    import fs from "node:fs";
    import path from "node:path";
    import { Trees } from "${new URL("../../connect/tree.mjs", import.meta.url)}";
    import { Repository } from "${new URL("../../connect/repository.mjs", import.meta.url)}";
    const [root, action, step, spec] = process.argv.slice(1);
    const recovery = path.join(path.dirname(root), "recovery");
    const trees = new Trees(new Repository({ tmp: () => path.dirname(root) }), () => recovery);
    if (action === "rollback") trees.moving = async (to, spec, work) => { await work(); throw new Error("stop"); };
    let left = Number(step);
    for (const name of ["mkdirSync", "writeFileSync", "linkSync", "unlinkSync", "renameSync", "copyFileSync"]) {
      const original = fs[name];
      fs[name] = (...args) => {
        const done = original(...args);
        if (!--left) process.exit(83);
        return done;
      };
    }
    await trees.merge(root, JSON.parse(spec)).catch(error => { if (action === "commit") throw error; });
  `;
  const spec = { branch: "work", commit, into: "main", head };
  const { Trees } = await import("../../connect/tree.mjs");
  const run = async step => {
    const place = path.join(dir, action + step), root = path.join(place, "Project"), recovery = path.join(place, "recovery");
    fs.mkdirSync(recovery, { recursive: true });
    fs.cpSync(project, root, { recursive: true });
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, root, action, String(step), JSON.stringify(spec)], { stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    child.stderr.on("data", part => { said += part; });
    const [status] = await once(child, "close");
    assert.ok([0, 83].includes(status), said);
    const common = path.join(root, ".git");
    // Its Git lets go of the branch as soon as it sees that nobody is there any more.
    for (let i = 0; i < 200 && ["HEAD.lock", "refs/heads/main.lock"].some(name => fs.existsSync(path.join(common, name))); i++) await new Promise(done => setTimeout(done, 25));
    assert.ok(has(place, "base"), step);
    const marked = fs.existsSync(path.join(common, "consens-merge"));
    const trees = new Trees(new Repository({ tmp: () => place }), () => recovery);
    await trees.mended(common);
    assert.ok(!fs.existsSync(path.join(common, "consens-merge")), step);
    assert.ok(has(place, "base"), step);
    // Before the marker nothing was moved, and only the lock of Git can be left.
    if (!marked) fs.rmSync(path.join(common, "index.lock"), { force: true });
    assert.ok(!fs.existsSync(path.join(common, "index.lock")), step);
    const there = git(root, "rev-parse", "main") === commit;
    assert.equal(git(root, "status", "--porcelain"), "", step);
    assert.equal(read(path.join(root, "a")), there ? "incoming" : "base", step);
    if (!there) assert.deepEqual(await trees.merge(root, spec), { commit, files: 3 });
    assert.equal(read(path.join(root, "sub", "c")), "deep");
    return status;
  };
  let count = 0;
  for (let step = 1; step < 120; step += 6) {
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => run(step + i)));
    count += all.filter(Boolean).length;
    if (all.includes(0)) break;
  }
  assert.ok(count >= 25 && count < 110, String(count));
  t.diagnostic(action + " stops: " + count);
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
  const saved = path.join(backup(copies.recovery(), "copy").files, "a");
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
  const dir = copies.recovery();
  const flush = await editor(t, path.join(backup(dir, "copy").files, "a"));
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
  const file = path.join(at(backup(saved, "copy").files), "index.js");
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

test("backups: shared bytes count once, and a folder somebody deleted is simply gone", async t => {
  const { copies, project } = await setup(t, true);
  const { look, open } = await import("../../connect/recovery.mjs");
  const { backupSlot } = await import("../../connect/workspace.mjs");
  const base = copies.recovery(), shared = path.join(project, "a");
  for (const title of ["one", "two"]) {
    const folder = path.join(backupSlot(base, { project, title, kind: "unfinished" }), "files");
    fs.mkdirSync(folder);
    write(folder, "abcd");
    fs.linkSync(shared, path.join(folder, "extra"));
  }
  const shown = await look(copies);
  assert.deepEqual([shown.count, shown.bytes, shown.partial, shown.places.length], [2, 12, false, 1]);
  assert.ok(!JSON.stringify(shown).includes(base));
  assert.equal((await look(copies, -1)).partial, true);
  // The person clears up by hand, down to the folder itself.
  fs.rmSync(backups(base)[0].slot, { recursive: true });
  assert.equal((await look(copies)).count, 1);
  const seen = [], [{ id }] = shown.places;
  assert.deepEqual(await open(copies, id, async dir => { seen.push(dir); }, true), { path: base, open: true });
  assert.deepEqual(await open(copies, id, async dir => { seen.push(dir); }, false), { path: base, open: false });
  assert.deepEqual(await open(copies, id, async () => { throw new Error("no window"); }, true), { path: base, open: false });
  assert.deepEqual(seen, [base]);
  assert.equal(await open(copies, "0".repeat(32), async () => assert.fail(), true), null);
  assert.equal((await look(copies)).count, 1, "the note for the person is no backup");
  fs.rmSync(base, { recursive: true });
  assert.deepEqual([(await look(copies)).count, (await look(copies)).bytes], [0, 0]);
});

// Another disk cannot take the files along without losing what an editor
// still writes to them, so there they stay with the project.
test("backups: on another volume a merge keeps its files with the project", async t => {
  const { project, folder, copies, save, merge } = await setup(t);
  const { look, open } = await import("../../connect/recovery.mjs");
  save(folder);
  const flush = await editor(t, path.join(project, "a"));
  const base = copies.recovery(), { renameSync } = fs;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to.startsWith(base + path.sep) && !from.startsWith(base)) throw Object.assign(new Error("other disk"), { code: "EXDEV" });
    return renameSync(from, to);
  });
  await merge();
  await flush();
  const house = path.join(project, ".git", "consens-backups");
  // There the open handle can hold the folder for now, and then it is found where it is.
  if (process.platform !== "win32") assert.equal(read(path.join(backup(house, "merge").files, "a")), "late");
  assert.deepEqual(backups(base), [], "nothing empty lies among the others");
  const { places, count } = await look(copies);
  assert.deepEqual([count, places.map(place => place.project)], [1, ["", "Project"]]);
  const shown = await open(copies, places[1].id, async () => {}, true);
  assert.ok(has(shown.path, "late"));
  assert.equal(git(project, "status", "--porcelain"), "");
  fs.rmSync(shown.path, { recursive: true });
  assert.equal((await look(copies)).places.length, 1);
});

test("backups: the files of one undo lie together, and two versions of a file keep apart", async t => {
  const { project, dir } = await setup(t, true);
  const { exchange } = await import("../../connect/exchange.mjs");
  fs.mkdirSync(path.join(project, "sub"));
  write(project, "other", "sub/b");
  write(project, "next", "c");
  const root = path.join(dir, "recovery"), recovery = { root, project: "Project", title: "Fix: the / login?", chat: "x", turn: "y" };
  fs.mkdirSync(root, { recursive: true });
  for (const name of ["a", "sub/b"]) assert.ok(exchange(project, name, look(project, name), look(project, "c"), { ...besides(), recovery }));
  write(project, "again");
  assert.ok(exchange(project, "a", look(project, "a"), look(project, "c"), { ...besides(), recovery }));
  const [{ files, name }, ...more] = backups(root);
  assert.deepEqual([more.length, read(path.join(files, "a")), read(path.join(files, "a (2)")), read(path.join(files, "sub", "b"))], [0, "base", "again", "other"]);
  assert.match(name, /^Project - \d{4}-\d\d-\d\d \d\d\.\d\d - Fix the login - [0-9a-f]{8}$/);
});

// Whichever write the full disk refuses, the merge is either there or taken
// back, and the next try goes on without anybody having to clean up.
for (const at of ["marker", "marker and restart", "index", "index and restart", "file"]) test("full disk: the project goes on once there is room, " + at, async t => {
  const { project, folder, id, copies, save, merge } = await setup(t);
  const other = await copies.make(project, "second");
  write(other.folder, "extra", "b");
  git(other.folder, "add", "b");
  git(other.folder, "commit", "-qm", "b");
  save(folder);
  const full = () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
  let on = true;
  const mocks = ["unlinkSync", "linkSync", "copyFileSync", "renameSync", "writeFileSync"].map(name => {
    const call = fs[name];
    return t.mock.method(fs, name, (...args) => {
      const names = args.slice(0, 2).filter(one => typeof one === "string").map(one => path.basename(one));
      if (on && at.startsWith("marker") && name === "unlinkSync" && names[0] === "consens-merge" && path.basename(path.dirname(args[0])) === ".git") full();
      if (on && at.startsWith("marker") && name === "writeFileSync" && names[0] === "complete") full();
      if (on && at.startsWith("index") && ["linkSync", "copyFileSync", "renameSync"].includes(name) && names[0] === "index.before") full();
      if (on && at === "file" && name === "linkSync" && /^(?:0|a)$/.test(names[0]) && names[1] === "a" && /old/.test(args[0])) full();
      return call(...args);
    });
  });
  const { moving } = copies.trees;
  if (!at.startsWith("marker")) copies.trees.moving = async (_to, _spec, work) => { await work(); throw new Error("full"); };
  const first = await merge().then(() => "merged", error => error.code);
  assert.equal(first, at.startsWith("marker") ? "merged" : "merge_full");
  on = false;
  for (const mock of mocks) mock.mock.restore();
  copies.trees.moving = moving;
  const now = at.endsWith("restart") ? new Copies(copies) : copies;
  if (!at.startsWith("marker")) {
    assert.equal((await now.unsaved(other.id)).git, false);
    assert.equal(read(path.join(project, "a")), "base");
    assert.equal(git(project, "status", "--porcelain"), "");
  }
  await now.trees.merge(project, { branch: other.tree.branch, commit: git(other.folder, "rev-parse", "HEAD"), head: git(project, "rev-parse", "HEAD"), into: "main" });
  write(folder, "again");
  await now.trees.commit(folder, "more");
  await now.unsaved(id);
  assert.deepEqual([read(path.join(project, "b")), git(project, "status", "--porcelain")], ["extra", ""]);
  assert.ok(!fs.existsSync(path.join(project, ".git", "consens-merge")));
});

test("full disk: a save on top of a halted merge stays, and the original is in the backup", async t => {
  const { project, folder, copies, save, merge } = await setup(t);
  save(folder);
  const { linkSync } = fs;
  const mock = t.mock.method(fs, "linkSync", (from, to) => {
    if (path.basename(from) === "index.before") throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return linkSync(from, to);
  });
  copies.trees.moving = async (_to, _spec, work) => {
    await work();
    fs.writeFileSync(path.join(project, "a"), "my edit");
    throw new Error("stop");
  };
  await assert.rejects(merge(), { code: "merge_full" });
  mock.mock.restore();
  await copies.trees.mended(path.join(project, ".git"));
  assert.ok(!fs.existsSync(path.join(project, ".git", "consens-merge")));
  assert.equal(read(path.join(project, "a")), "my edit");
  assert.equal(read(path.join(backup(copies.recovery(), "merge").files, "a")), "base");
  assert.equal(git(project, "diff", "--cached", "--name-only"), "");
});

for (const how of ["plan", "area", "switched", "planted"]) test("full disk: nothing stays locked and nothing is moved after somebody cleared up or went on, " + how, async t => {
  const { project, folder, copies, save, merge } = await setup(t);
  save(folder);
  copies.trees.settled = async () => "";
  copies.trees.moving = async (_to, _spec, work) => { await work(); throw new Error("stop"); };
  await assert.rejects(merge());
  delete copies.trees.settled;
  delete copies.trees.moving;
  const base = copies.recovery(), { file, record } = halted(base), marker = path.join(project, ".git", "consens-merge");
  if (how === "plan") fs.rmSync(file);
  if (how === "area") fs.rmSync(record.folder, { recursive: true });
  if (how === "switched") git(project, "switch", "-qc", "elsewhere");
  if (how === "planted") {
    // A plan that stands in the repository itself may be anybody's.
    fs.copyFileSync(file, path.join(record.folder, "plan.json"));
    fs.rmSync(file);
  }
  assert.ok(fs.existsSync(marker));
  await copies.trees.mended(path.join(project, ".git"));
  assert.ok(!fs.existsSync(marker));
  assert.equal(read(path.join(project, "a")), "new");
  if (how !== "area") assert.equal(read(path.join(backup(base, "merge").files, "a")), "base");
});

// The stopped one is another process, as it is for the person.
const stopped = ({ dir, project, copies, folder }) => {
  const at = name => JSON.stringify(new URL("../../connect/" + name, import.meta.url).href);
  const program = `
    import fs from "node:fs";
    import { Trees } from ${at("tree.mjs")};
    import { Repository } from ${at("repository.mjs")};
    const trees = new Trees(new Repository({ tmp: () => ${JSON.stringify(dir)} }), () => ${JSON.stringify(copies.recovery())});
    // The file is away and the new one not there yet.
    const { linkSync } = fs;
    fs.linkSync = (from, to) => { if (/^(?:0|a)$/.test(to.split(/[\\\\/]/).pop()) && /new/.test(from)) process.exit(83); return linkSync(from, to); };
    await trees.merge(${JSON.stringify(project)}, ${JSON.stringify({ branch: git(folder, "branch", "--show-current"), commit: git(folder, "rev-parse", "HEAD"), into: "main", head: git(project, "rev-parse", "HEAD") })});
  `;
  assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e", program], { stdio: "pipe" }), error => error.status === 83);
};

for (const what of ["each of them", "the folder itself"]) test("backups: cleared up during a halted merge, the project comes back and is free, " + what, async t => {
  const made = await setup(t), { project, folder, copies, save, merge } = made;
  save(folder);
  stopped(made);
  const common = path.join(project, ".git"), base = copies.recovery();
  assert.ok(!fs.existsSync(path.join(project, "a")) && fs.existsSync(path.join(common, "index.lock")));
  if (what === "the folder itself") fs.rmSync(base, { recursive: true });
  else for (const name of fs.readdirSync(base)) fs.rmSync(path.join(base, name), { recursive: true });
  const { look } = await import("../../connect/recovery.mjs");
  assert.deepEqual((await look(copies)).places.map(place => place.project), ["", "Project"], "what lies in the project is shown");
  await new Copies(copies).trees.mended(common);
  assert.deepEqual([read(path.join(project, "a")), git(project, "status", "--porcelain")], ["base", ""]);
  assert.deepEqual(fs.readdirSync(common).filter(name => /^consens-|lock$/.test(name)), []);
  assert.ok(await merge());
  assert.equal(read(path.join(project, "a")), "new");
});

test("backups: what an unknown merge left in the repository is shown and the project is free", async t => {
  const made = await setup(t), { project, folder, copies, save } = made;
  save(folder);
  stopped(made);
  const common = path.join(project, ".git"), base = copies.recovery();
  // Another account on this computer made it, or a version of this program from before.
  fs.rmSync(halted(base).file);
  await copies.trees.mended(common);
  assert.ok(!fs.existsSync(path.join(common, "consens-merge")));
  const { look } = await import("../../connect/recovery.mjs");
  assert.equal((await look(copies)).count, 1);
  assert.equal(read(path.join(backup(base, "merge").files, "a")), "base");
});

test("backups: a file with a second name stays, and the refusal says why", async t => {
  const { project, folder, dir, save, merge } = await setup(t);
  save(folder);
  fs.linkSync(path.join(project, "a"), path.join(dir, "second"));
  await assert.rejects(merge(), error => error.code === "merge_open" && error.linked === true && error.files.join() === "a");
  assert.equal(read(path.join(project, "a")), "base");
  fs.unlinkSync(path.join(dir, "second"));
  assert.ok(await merge());
});

test("backups: a merge that only brings new files leaves no entry", async t => {
  const { project, folder, copies, merge } = await setup(t);
  write(folder, "extra", "b");
  git(folder, "add", "b");
  git(folder, "commit", "-qm", "b");
  await merge();
  assert.equal(read(path.join(project, "b")), "extra");
  const { look } = await import("../../connect/recovery.mjs");
  assert.deepEqual([(await look(copies)).count, backups(copies.recovery())], [0, []]);
  assert.deepEqual(fs.readdirSync(path.join(project, ".git")).filter(name => name.startsWith("consens-")), []);
  assert.deepEqual(fs.readdirSync(path.join(copies.recovery(), "..", "backups")), []);
});

// A stop between two steps, or a virus scanner that holds the file both times.
for (const how of ["stop after the rename", "locked"]) test("full disk: a second interruption while taking back does not keep the new version, " + how, async t => {
  const { project, folder, copies, save, merge } = await setup(t);
  save(folder);
  const { linkSync, unlinkSync, renameSync } = fs, full = () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); };
  const staged = file => path.basename(file) === "a" && path.basename(path.dirname(file)) === "new";
  const { settled } = copies.trees;
  copies.trees.settled = async () => "";
  // The new file has its place, and its first name is still there.
  let mock = t.mock.method(fs, "unlinkSync", file => staged(file) ? full() : unlinkSync(file));
  await assert.rejects(merge());
  copies.trees.settled = settled;
  const common = path.join(project, ".git");
  if (how === "locked") {
    await copies.trees.mended(common);
    await copies.trees.mended(common);
  } else {
    mock.mock.restore();
    mock = t.mock.method(fs, "renameSync", (from, to) => { renameSync(from, to); if (path.basename(path.dirname(to)) === "undo") full(); });
    await copies.trees.mended(common);
  }
  mock.mock.restore();
  assert.equal(fs.linkSync, linkSync);
  await new Copies(copies).trees.mended(common);
  assert.deepEqual([read(path.join(project, "a")), git(project, "status", "--porcelain")], ["base", ""]);
  assert.ok(await merge());
});

test("full disk: a merge another process is at work with is left to it", async t => {
  const { project, folder, copies, save, merge } = await setup(t);
  save(folder);
  copies.trees.settled = async () => "";
  copies.trees.moving = async (_to, _spec, work) => { await work(); throw new Error("stop"); };
  await assert.rejects(merge());
  delete copies.trees.settled;
  delete copies.trees.moving;
  const marker = path.join(project, ".git", "consens-merge"), [name] = read(marker).split("\n");
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => child.kill());
  fs.writeFileSync(marker, [name, child.pid, Date.now()].join("\n"));
  await assert.rejects(merge(), { code: "merge_pending" });
  assert.ok(fs.existsSync(marker));
  fs.writeFileSync(marker, [name, child.pid, Date.now() - 2 * 60 * 60_000].join("\n"));
  assert.ok(await merge());
  assert.equal(read(path.join(project, "a")), "new");
});
