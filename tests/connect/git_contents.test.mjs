import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { backup, backups } from "./backups.mjs";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const read = (dir, name = "a") => fs.readFileSync(path.join(dir, name), "utf8");
const write = (dir, text, name = "a") => fs.writeFileSync(path.join(dir, name), text);
const early = new Date(1700000000000);
const restoreTime = dir => fs.utimesSync(path.join(dir, "a"), early, early);

async function setup(t, attributes = "") {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "work-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(dir, "Shop");
  fs.mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@example.org"], ["core.autocrlf", "true"]]) git(project, "config", k, v);
  write(project, ".env\n", ".gitignore");
  if (attributes) write(project, attributes, ".gitattributes");
  write(project, attributes ? "one\ntwo\nthree\nfour\n" : "base");
  restoreTime(project);
  git(project, "add", ".");
  git(project, "commit", "-qm", "start");
  const repository = new Repository({ tmp: () => dir });
  const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), repository });
  const { id, folder, tree } = await copies.make(project, "work");
  assert.ok(tree);
  const head = () => git(project, "rev-parse", "HEAD");
  const merge = () => copies.trees.merge(project, { branch: tree.branch, commit: git(folder, "rev-parse", "HEAD"), head: head(), into: "main" });
  const save = (text, name = "a") => {
    write(folder, text, name);
    if (name === "a") restoreTime(folder);
    git(folder, "add", "-f", name);
    git(folder, "commit", "-qm", "work");
  };
  return { copies, repository, trees: copies.trees, project, id, folder, merge, head, save };
}

test("contents: a subsequent edit survives automatic removal and is in the discard preview", async t => {
  const { copies, id, folder, save } = await setup(t);
  save("old1");
  write(folder, "mine");
  restoreTime(folder);
  const warning = await copies.unsaved(id);
  const lost = await copies.unsaved(id, () => true, true, true);
  if (!lost.files && !lost.git) {
    copies.prepareDiscard(id, lost.snapshot, lost.grown?.branch);
    await copies.drop(id, { checked: true });
  }
  assert.ok(fs.existsSync(folder));
  assert.equal(read(folder), "mine");
  assert.deepEqual([warning.files, lost.files], [1, 1]);
});

test("contents: a later edit with the same metadata invalidates a discard", async t => {
  const { copies, id, folder, save } = await setup(t);
  save("old1");
  const lost = await copies.unsaved(id, () => true, true, true);
  copies.prepareDiscard(id, lost.snapshot, lost.grown?.branch);
  write(folder, "mine");
  restoreTime(folder);
  await copies.drop(id, { checked: true });
  assert.equal(read(folder), "mine");
});

test("contents: changes, commit and branch agree about a file saved in place", async t => {
  const { copies, id, folder, trees, save } = await setup(t);
  save("old1");
  write(folder, "mine");
  restoreTime(folder);
  const shown = await copies.stood(id);
  await trees.commit(folder, "work", { seen: shown.seen });
  assert.deepEqual([shown.open, git(folder, "show", "HEAD:a")], [1, "mine"]);
});

test("contents: another answer starts with the actual bytes of the project", async t => {
  const { copies, project } = await setup(t);
  write(project, "mine");
  restoreTime(project);
  const other = await copies.make(project, "answer", undefined, undefined, { carry: true });
  assert.equal(read(other.folder), "mine");
});

test("contents: a mixed commit retains the version that exists only in the index", async t => {
  const { trees, folder } = await setup(t);
  write(folder, "only staged");
  git(folder, "add", "a");
  write(folder, "base");
  write(folder, "another", "b");
  await assert.rejects(trees.commit(folder, "work"), { code: "merge_staged", files: ["a"] });
  assert.equal(git(folder, "show", ":a"), "only staged");
  assert.equal(read(folder), "base");
});

test("contents: saving in place with the original timestamp is visible before a merge", async t => {
  const { project, merge, save, head, trees } = await setup(t);
  save("theirs");
  const was = head();
  write(project, "mine");
  restoreTime(project);
  const open = await trees.open(project);
  await assert.rejects(merge(), { code: "merge_open" });
  assert.deepEqual([read(project), head(), open], ["mine", was, ["a"]]);
});

for (const name of [".env", "a"]) test("contents: an editor saves after the merge checks " + name, async t => {
  const { project, merge, save, head, trees } = await setup(t);
  save("theirs", name);
  const was = head(), covered = trees.covered.bind(trees);
  trees.covered = async (...args) => {
    const found = await covered(...args);
    write(project, "mine", name);
    if (name === "a") restoreTime(project);
    return found;
  };
  await assert.rejects(merge(), { code: "merge_open" });
  assert.deepEqual([read(project, name), head()], ["mine", was]);
});

test("contents: an interrupted merge leaves a short editor save intact", async t => {
  const { project, merge, save, head, trees } = await setup(t);
  save("theirs");
  const was = head(), holding = trees.holding.bind(trees);
  trees.holding = (to, work) => holding(to, ask => work(async (...args) => {
    const result = await ask(...args);
    if (args[0] === "read-tree") {
      write(project, "the");
      throw Object.assign(new Error("disk"), { code: "git", said: "disk" });
    }
    return result;
  }));
  await assert.rejects(merge());
  assert.deepEqual([read(project), head()], ["the", was]);
});

test("contents: explicit binary attributes preserve a deliberate change of line endings", async t => {
  const { copies, id, folder, project } = await setup(t, "a -text\n");
  write(folder, "mine\r\ntwo\r\nthree\r\nfour\r\n");
  write(project, "one\ntwo\nthree\ntheirs\n");
  const { found } = await copies.changed(copies.get(id));
  assert.equal(found[0].how, "clash");
});

test("boundary: an in-place save in the same second cannot be merged over", async t => {
  const { project, merge, save, head } = await setup(t);
  save("theirs");
  const was = head();
  // Git on some systems records ctime in whole seconds. Refresh the entry and
  // immediately write to the same inode while that second still lasts.
  write(project, "base");
  git(project, "add", "a");
  restoreTime(project);
  git(project, "update-index", "--refresh");
  write(project, "mine");
  restoreTime(project);
  const result = await merge().then(() => "merged", e => e.code);
  assert.deepEqual([result, read(project), head()], ["merge_open", "mine", was]);
});

test("boundary: an editor can create an ignored file just as Git prepares the new index", async t => {
  const { project, merge, save, head, trees } = await setup(t);
  save("branch", ".env");
  const was = head(), holding = trees.holding.bind(trees);
  trees.holding = (to, work) => holding(to, ask => work((...args) => {
    if (args[0] === "read-tree") write(project, "saved", ".env");
    return ask(...args);
  }));
  const result = await merge().then(() => "merged", e => e.code);
  assert.deepEqual([result, read(project, ".env"), head()], ["merge_open", "saved", was]);
});

test("boundary: unpublished merge work remains recoverable if updating the branch fails", async t => {
  const { project, merge, save, head, trees } = await setup(t);
  save("theirs");
  const was = head();
  trees.moving = async (_to, _spec, work) => {
    await work();
    throw new Error("interrupted");
  };
  await assert.rejects(merge());
  assert.equal(head(), was);
  assert.equal(read(project), "base");
  assert.equal(git(project, "show", ":a"), "base");
});

test("boundary: a hard stop between index and branch is taken back by the next look", async t => {
  const { copies, project, save, head, merge } = await setup(t);
  save("branch");
  const was = head(), recovery = copies.recovery();
  const program = `
    import { Trees } from "${new URL("../../connect/tree.mjs", import.meta.url)}";
    import { Repository } from "${new URL("../../connect/repository.mjs", import.meta.url)}";
    const trees = new Trees(new Repository({ tmp: () => ${JSON.stringify(path.dirname(project))} }), () => ${JSON.stringify(recovery)});
    trees.moving = async (_to, _spec, work) => { await work(); process.exit(83); };
    await trees.merge(${JSON.stringify(project)}, ${JSON.stringify({ branch: "consens/work", commit: git(project, "rev-parse", "consens/work"), into: "main", head: was })});
  `;
  assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e", program], { stdio: "pipe" }), error => error.status === 83);
  const { slot, record } = backup(recovery, "merge"), plan = JSON.parse(read(slot, "plan.json"));
  assert.deepEqual([head(), plan.head, read(record.folder, "old/a"), read(project)], [was, was, "base", "branch"]);
  await copies.trees.mended(path.join(project, ".git"));
  assert.deepEqual([head(), read(project), git(project, "status", "--porcelain")], [was, "base", ""]);
  await merge();
  assert.equal(read(project), "branch");
});

test("boundary: a staged version after the discard preview keeps the worktree", async t => {
  const { copies, folder, id } = await setup(t);
  const lost = await copies.unsaved(id, () => true, true, true);
  copies.prepareDiscard(id, lost.snapshot);
  const blob = git(folder, "rev-parse", "HEAD:.gitignore");
  git(folder, "update-index", "--cacheinfo", "100644", blob, "a");
  await copies.drop(id, { checked: true });
  assert.equal(git(folder, "show", ":a"), ".env");
});

test("guard: publishing a copy without hard links never overwrites a concurrent save", async t => {
  const { project } = await setup(t);
  const { besides, exchange, look } = await import("../../connect/exchange.mjs");
  const { renameSync } = fs;
  t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" }); });
  t.mock.method(fs, "renameSync", (from, to) => {
    if (path.basename(to) === "b") write(project, "mine", "b");
    return renameSync(from, to);
  });
  assert.throws(() => exchange(project, "b", null, look(project, "a"), besides()), { code: "ENOTSUP" });
  assert.ok(!fs.existsSync(path.join(project, "b")) || read(project, "b") === "mine");
});

test("guard: a skipped build directory is not proof that its contents exist elsewhere", async t => {
  const { copies, id, folder } = await setup(t);
  fs.mkdirSync(path.join(folder, "node_modules"));
  write(folder, "only here", "node_modules/draft");
  const lost = await copies.unsaved(id, () => true, true, true);
  assert.equal(lost.dependencies, true);
  copies.prepareDiscard(id, lost.snapshot);
  await copies.drop(id, { checked: true });
  assert.equal(read(backup(copies.recovery(), "copy").files, "node_modules/draft"), "only here");
});

test("guard: a staged file with a second version on disk cannot be discarded", async t => {
  const { copies, id, folder, trees } = await setup(t);
  write(folder, "only staged");
  git(folder, "add", "a");
  git(folder, "update-index", "--assume-unchanged", "a");
  write(folder, "saved");
  write(folder, "second", "b");
  assert.ok((await copies.unsaved(id)).git);
  await assert.rejects(trees.commit(folder, "commit"), { code: "merge_open" });
  assert.equal(git(folder, "show", ":a"), "only staged");
  assert.equal(read(folder), "saved");
});

test("guard: a staged deletion followed by a new file does not silently restage it", async t => {
  const { folder, trees } = await setup(t);
  git(folder, "rm", "--cached", "a");
  write(folder, "only on disk");
  write(folder, "second", "b");
  await assert.rejects(trees.commit(folder, "commit"), { code: "merge_staged" });
  assert.equal(git(folder, "ls-files", "a"), "");
  assert.equal(read(folder), "only on disk");
});

test("guard: even a staged version identical to the project can differ from the worktree", async t => {
  const { copies, id, folder, project } = await setup(t);
  write(folder, "only staged");
  git(folder, "add", "a");
  write(folder, "base");
  write(project, "only staged");
  assert.ok((await copies.unsaved(id)).git);
});

test("guard: an ignored file in an unchosen answer survives removal", async t => {
  const { copies, id, folder } = await setup(t);
  write(folder, "mine", ".env");
  await copies.drop(id);
  assert.equal(read(folder, ".env"), "mine");
});

test("guard: a late staging operation during removal keeps the index", async t => {
  const { copies, id, folder, project } = await setup(t);
  const lost = await copies.unsaved(id, () => true, true, true);
  copies.prepareDiscard(id, lost.snapshot);
  const { git: area } = copies.get(id).tree;
  const blob = git(project, "rev-parse", "HEAD:.gitignore");
  const { renameSync } = fs;
  let staged = false;
  t.mock.method(fs, "renameSync", (from, to) => {
    renameSync(from, to);
    if (!staged && from === folder) {
      staged = true;
      git(project, "--git-dir=" + area, "--work-tree=" + to, "update-index", "--cacheinfo", "100644", blob, "a");
    }
  });
  await copies.drop(id, { checked: true });
  assert.equal(staged, true);
  assert.equal(git(project, "--git-dir=" + area, "show", ":a"), ".env");
});

test("guard: a branch with normalized line endings is not a byte copy of an edited file", async t => {
  const { copies, id, folder, save } = await setup(t, "a text eol=lf\n");
  save("first\nsecond\n");
  write(folder, "first\r\nsecond\r\n");
  const lost = await copies.unsaved(id, () => true, true, true);
  assert.ok(lost.git || lost.rest.some(entry => entry.name === "a"));
});

test("guard: an unchosen folder copy keeps unique files", async t => {
  const { copies, project } = await setup(t);
  copies.worktrees = false;
  const { id, folder } = await copies.make(project, "another");
  write(folder, "mine", "draft");
  await copies.drop(id);
  assert.equal(read(folder, "draft"), "mine");
});

test("guard: the display and a parallel answer see an edit that the personal index skips", async t => {
  const { project, copies, trees } = await setup(t);
  git(project, "update-index", "--assume-unchanged", "a");
  write(project, "mine");
  restoreTime(project);
  const open = await trees.open(project);
  const other = await copies.make(project, "another", undefined, undefined, { carry: true });
  assert.equal(read(other.folder), "mine");
  assert.deepEqual(open, ["a"]);
  assert.equal(git(project, "ls-files", "-v", "a"), "h a");
});

test("guard: failure to publish an existing file leaves its old name and contents", async t => {
  const { project } = await setup(t);
  const { besides, exchange, look } = await import("../../connect/exchange.mjs");
  write(project, "other", "b");
  t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" }); });
  assert.throws(() => exchange(project, "a", look(project, "a"), look(project, "b"), besides()), { code: "ENOTSUP" });
  assert.equal(read(project), "base");
});

test("guard: deleting the chat does not authorize later additions to a folder copy", async t => {
  const { Projects } = await import("../../connect/projects.mjs");
  const { copies, project } = await setup(t);
  copies.worktrees = false;
  const { id, folder } = await copies.make(project, "another");
  const app = Object.assign(Object.create(Projects.prototype), {
    made: copies, store: { get: () => ({ twin: { id, folder } }) },
    there: () => true, permission: () => () => true, planted: () => false,
  });
  const drop = copies.drop.bind(copies);
  copies.drop = (...args) => {
    write(folder, "new work", "draft");
    return drop(...args);
  };
  const kept = await app.leave("test");
  assert.equal(read(folder, "draft"), "new work");
  assert.equal(kept, true);
});

test("guard: before a rename the recovery plan has the bytes Git converted", async t => {
  const { copies, project, save, merge } = await setup(t, "a text eol=crlf\n");
  const actual = "one\r\ntwo\r\nthree\r\nfour\r\n";
  write(project, actual);
  save("answer\n");
  const original = fs.renameSync;
  let protectedAtRename = false;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (path.basename(path.dirname(to)) === "old") {
      const area = path.dirname(path.dirname(to));
      const { files } = JSON.parse(read(backup(copies.recovery(), "merge").slot, "plan.json"));
      const saved = path.join(area, "original", files[0].slot);
      protectedAtRename = fs.existsSync(saved) && fs.readFileSync(saved, "utf8") === actual;
    }
    return original(from, to);
  });
  await merge();
  assert.ok(protectedAtRename);
  assert.equal(read(project), "answer\r\n");
});

test("guard: the last remaining copy of a draft can predate the chat", async t => {
  const { project, copies } = await setup(t);
  copies.worktrees = false;
  write(project, "mine", ".env");
  const { id, folder } = await copies.make(project, "another");
  write(project, "next", ".env");
  assert.equal(read(folder, ".env"), "mine");
  for (const automatic of [false, true]) {
    const lost = await copies.unsaved(id, () => true, true, automatic);
    assert.ok(lost.git || lost.rest.some(entry => entry.name === ".env"));
  }
});

test("guard: a matching worktree name does not prove that the copied index is safe", async t => {
  const { project, copies } = await setup(t);
  copies.worktrees = false;
  const { id, folder } = await copies.make(project, "another");
  const area = path.join(folder, ".git", "worktrees");
  const name = fs.readdirSync(area)[0];
  const file = path.join(area, name, "index");
  fs.writeFileSync(file, "mine");
  fs.utimesSync(file, early, early);
  for (const automatic of [true, false]) {
    assert.ok((await copies.unsaved(id, () => true, true, automatic)).git);
  }
});

test("guard: a saved draft must still match when the copy is released", async t => {
  const { Projects } = await import("../../connect/projects.mjs");
  const { copies, id, folder } = await setup(t);
  const projects = Object.assign(Object.create(Projects.prototype), { made: copies });
  write(folder, "mine", ".env");
  const setAside = copies.setAside.bind(copies);
  copies.setAside = async (...args) => {
    const result = await setAside(...args);
    write(result.folder, "next", ".env");
    return result;
  };
  const kept = await projects.readied(id, "work", () => true, { open: true });
  if (kept !== null) await copies.drop(id);
  assert.equal(read(folder, ".env"), "mine");
  assert.equal(kept, null);
});

test("guard: the exact bytes of a folder copy can differ from a pushed commit", async t => {
  const { project, copies } = await setup(t, "a text eol=lf\n");
  copies.worktrees = false;
  const { id, folder } = await copies.make(project, "another");
  git(folder, "switch", "-qc", "answer");
  write(folder, "first\nsecond\n");
  git(folder, "commit", "-qam", "answer");
  git(folder, "update-ref", "refs/remotes/origin/answer", "HEAD");
  write(folder, "first\r\nsecond\r\n");
  const lost = await copies.unsaved(id);
  assert.ok(lost.git || lost.rest.some(entry => entry.name === "a"));
});

test("guard: the project can lose its matching file after the discard check", async t => {
  const { Projects } = await import("../../connect/projects.mjs");
  const { copies, id, folder, project } = await setup(t);
  const projects = Object.assign(Object.create(Projects.prototype), { made: copies });
  write(folder, "mine", ".env");
  write(project, "mine", ".env");
  assert.equal(await projects.readied(id, "work", () => true, { open: true }), "");
  write(project, "next", ".env");
  await copies.drop(id);
  assert.equal(read(folder, ".env"), "mine");
  assert.equal(read(project, ".env"), "next");
});

test("guard: retiring a worktree keeps the original bytes from a merge into it", async t => {
  const { project, copies, id, folder, trees } = await setup(t, "a text eol=crlf\n");
  const other = await copies.make(project, "another");
  const before = read(folder), area = copies.get(id).tree.common;
  assert.ok(before.includes("\r\n"));
  write(other.folder, "changed\n");
  git(other.folder, "commit", "-qam", "answer");
  await trees.merge(folder, {
    branch: other.tree.branch, commit: git(other.folder, "rev-parse", "HEAD"),
    head: git(folder, "rev-parse", "HEAD"), into: git(folder, "branch", "--show-current"),
  });
  assert.ok(!fs.readdirSync(area).some(name => name.startsWith("consens-")));
  const old = path.join(backup(copies.recovery(), "merge").files, "a");
  assert.equal(fs.readFileSync(old, "utf8"), before);
  fs.renameSync(folder, path.join(path.dirname(project), "moved"));
  assert.equal(await copies.release(id), true);
  assert.equal(fs.readFileSync(old, "utf8"), before);
});

for (const change of ["clean", "crlf", "lf"]) {
  test("retention: the backup of a merge has the exact bytes under their own name, " + change, async t => {
    const { project, copies, save, merge } = await setup(t, change === "clean" ? "" : change === "lf" ? "a text eol=lf\n" : "a text eol=crlf\n");
    if (change !== "clean") write(project, "one\r\ntwo\r\nthree\r\nfour\r\n");
    const was = read(project);
    save("answer\n");
    await merge();
    await copies.make(project, "second");
    await new Copies(copies).tidy(new Set());
    const { files, name } = backup(copies.recovery(), "merge");
    assert.equal(read(files), was);
    assert.match(name, /^Shop - \d{4}-\d\d-\d\d \d\d\.\d\d - [0-9a-f]{8}$/);
    assert.equal(backups(copies.recovery(), "merge").length, 1);
  });
}

test("boundary: renaming a file to other capitals is no second staged version", async t => {
  const { folder, trees } = await setup(t);
  git(folder, "mv", "a", "A");
  write(folder, "also", "b");
  await trees.commit(folder, "work");
  assert.deepEqual(git(folder, "ls-tree", "--name-only", "HEAD").split("\n").filter(name => name !== ".gitignore"), ["A", "b"]);
  assert.equal(git(folder, "status", "--porcelain"), "");
});
