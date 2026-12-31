/** Worktrees: a chat's folder of a project with Git stands on a branch in the project's own repository, and goes once everything there is committed or in the project. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { gitOf } from "../../connect/folder.mjs";
import { leftNote } from "../../connect/instructions.mjs";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";
import { slug } from "../../connect/tree.mjs";
import { tempDir } from "./helpers.mjs";

const withGit = { skip: spawnSync("git", ["--version"]).status !== 0 };
const posix = { skip: withGit.skip || process.platform === "win32" };
const git = (folder, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args], { cwd: folder, stdio: "pipe" }).toString().trim();
const put = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
};
const read = (root, name) => { try { return fs.readFileSync(path.join(root, name), "utf8"); } catch { return null; } };
const many = (dir, count = 250) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${dir}/${i}.txt`, "x"]));

function place(t, files = {}, prepare = () => {}) {
  const dir = tempDir(t), project = path.join(dir, "Shop"), log = [];
  put(project, { "a.txt": "a\n", "src/b.txt": "b\n", ".gitignore": "dist/\n.env\nnode_modules/\n", ...files });
  git(project, "init", "-q", "-b", "main");
  git(project, "add", ".");
  git(project, "commit", "-qm", "one");
  prepare(project);
  const given = { dir: path.join(dir, "own", "copies"), files: path.join(dir, "consens"), repository: new Repository({ tmp: () => dir }), log: (...said) => log.push(said) };
  const copies = new Copies(given);
  const lost = (id) => copies.unsaved(id, () => true, false, true);
  /** As the program does it: only what is lost nowhere goes. */
  const clear = async (id) => {
    const { files: open, git: only, snapshot, grown } = await lost(id);
    if (open || only) return { open, only };
    copies.prepareDiscard(id, snapshot, grown?.branch);
    await copies.drop(id, { checked: true });
    return { gone: true, grown };
  };
  const branches = () => git(project, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
  const trees = () => git(project, "worktree", "list", "--porcelain").split("\n\n").filter(Boolean).length;
  return { dir, project, copies, given, log, lost, clear, branches, trees };
}

test("a chat gets a worktree on a branch of its own, and the project stays as it is", withGit, async (t) => {
  const { dir, project, copies, branches, trees } = place(t);
  put(project, { "a.txt": "not committed\n", "new.txt": "nobody knows it\n", ".env": "SECRET=1", ...many("node_modules/x") });
  const before = git(project, "status", "--porcelain"), head = git(project, "rev-parse", "HEAD");
  const { id, folder } = await copies.make(project, "Größe der Knöpfe ändern!");
  assert.match(path.relative(path.join(dir, "consens"), folder), /^worktrees[/\\]Shop[/\\]groesse-der-knoepfe-aendern-[0-9a-f]{8}$/);
  assert.deepEqual([git(folder, "branch", "--show-current"), git(folder, "rev-parse", "HEAD"), git(folder, "status", "--porcelain")], ["consens/groesse-der-knoepfe-aendern", head, ""]);
  assert.equal(gitOf(folder).common, path.join(project, ".git"));
  // As with any worktree, what is not committed and what Git ignores stays behind.
  assert.deepEqual(["a.txt", "new.txt", ".env", "node_modules"].map((name) => read(folder, name) ?? fs.existsSync(path.join(folder, name))), ["a\n", false, false, false]);
  assert.deepEqual([git(project, "status", "--porcelain"), git(project, "rev-parse", "HEAD"), git(project, "branch", "--show-current")], [before, head, "main"]);
  assert.deepEqual((await copies.changes(id)).files, []);
  assert.deepEqual([branches(), trees()], [["consens/groesse-der-knoepfe-aendern", "main"], 2]);
  // Two with the same words do not share a branch.
  const other = await copies.make(project, "Größe der Knöpfe ändern!");
  assert.equal(git(other.folder, "branch", "--show-current"), "consens/groesse-der-knoepfe-aendern-2");
});

test("a commit made there is in the project's Git and outlives the folder, an empty branch goes with it", withGit, async (t) => {
  const { project, copies, clear, branches, trees } = place(t);
  const one = await copies.make(project, "work"), two = await copies.make(project, "nothing");
  put(one.folder, { "a.txt": "changed\n", "new.txt": "new\n" });
  assert.deepEqual(await clear(one.id), { open: 2, only: false }, "what is not committed is only there");
  git(one.folder, "add", "-A");
  git(one.folder, "commit", "-qm", "two");
  const tip = git(one.folder, "rev-parse", "HEAD");
  assert.deepEqual(await copies.tree(one.id), { branch: "consens/work", commits: 1 });
  assert.deepEqual((await copies.changes(one.id)).files.map(({ path: name }) => name), ["a.txt", "new.txt"], "the project's files have none of it");
  assert.deepEqual(await clear(one.id), { gone: true, grown: { branch: "consens/work", commit: tip, name: path.basename(one.folder), made: true, open: true } });
  assert.deepEqual(await clear(two.id), { gone: true, grown: undefined });
  assert.deepEqual([fs.existsSync(one.folder), fs.existsSync(path.dirname(one.folder)), trees(), branches()], [false, false, 1, ["consens/work", "main"]]);
  assert.equal(git(project, "show", "consens/work:new.txt"), "new");
  assert.equal(git(project, "status", "--porcelain"), "");
});

test("a chat goes on where its worktree stood, in the same place", withGit, async (t) => {
  const { project, copies, clear, branches } = place(t);
  const first = await copies.make(project, "work");
  put(first.folder, { "a.txt": "changed\n" });
  git(first.folder, "commit", "-qam", "two");
  const { grown } = await clear(first.id);
  const again = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.equal(again.folder, first.folder);
  assert.deepEqual([read(again.folder, "a.txt"), git(again.folder, "branch", "--show-current"), branches().length], ["changed\n", "consens/work", 2]);
  assert.deepEqual((await copies.changes(again.id)).files, [], "from here on only what is new counts");
  // Somebody has the branch checked out: it goes on from the same commit on another one.
  const beside = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.deepEqual([read(beside.folder, "a.txt"), git(beside.folder, "branch", "--show-current")], ["changed\n", "consens/work-2"]);
  await copies.drop(beside.id, { checked: true });
  await clear(again.id);
  // The branch is in the project by now, which has gone on.
  git(project, "merge", "-q", "consens/work");
  put(project, { "later.txt": "later\n" });
  git(project, "add", ".");
  git(project, "commit", "-qm", "three");
  const last = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.deepEqual([read(last.folder, "later.txt"), git(last.folder, "branch", "--show-current")], ["later\n", "consens/work"]);
  assert.deepEqual([(await clear(last.id)).gone, branches()], [true, ["main"]]);
});

test("nothing that only a worktree has goes without a word", withGit, async (t) => {
  const { project, copies, clear } = place(t, { "Pods/lib.txt": "lib\n" });
  const { id, folder } = await copies.make(project, "work");
  const holds = async (why, make, undo) => {
    make();
    const { gone } = await clear(id);
    assert.equal(gone, undefined, why);
    undo();
  };
  const back = () => git(folder, "reset", "-q", "--hard");
  await holds("a staged version no file has", () => { put(folder, { "a.txt": "staged\n" }); git(folder, "add", "."); put(folder, { "a.txt": "a\n" }); }, back);
  await holds("a change where nobody compares", () => put(folder, { "Pods/lib.txt": "changed\n" }), back);
  await holds("one Git was told to overlook", () => { git(folder, "update-index", "--skip-worktree", "a.txt"); put(folder, { "a.txt": "quiet\n" }); }, () => { git(folder, "update-index", "--no-skip-worktree", "a.txt"); back(); });
  await holds("a merge that is not over", () => fs.writeFileSync(path.join(gitOf(folder).git, "MERGE_HEAD"), git(project, "rev-parse", "HEAD")), () => fs.unlinkSync(path.join(gitOf(folder).git, "MERGE_HEAD")));
  await holds("a repository in it", () => { fs.mkdirSync(path.join(folder, "inner")); git(path.join(folder, "inner"), "init", "-q"); }, () => fs.rmSync(path.join(folder, "inner"), { recursive: true }));
  await holds("a worktree in it", () => put(folder, { ".claude/worktrees/x/open.txt": "open" }), () => fs.rmSync(path.join(folder, ".claude"), { recursive: true }));
  await holds("one Git was told to keep", () => git(project, "worktree", "lock", folder), () => git(project, "worktree", "unlock", folder));
  await holds("a deleted file", () => fs.unlinkSync(path.join(folder, "a.txt")), back);
  git(folder, "checkout", "-q", "--detach");
  git(folder, "commit", "-q", "--allow-empty", "-m", "on no branch");
  await holds("a commit on no branch", () => {}, () => {});
  const lost = git(folder, "rev-parse", "HEAD");
  git(folder, "checkout", "-q", "consens/work");
  await holds("one that was left behind", () => {}, () => {});
  git(project, "branch", "found", lost);
  assert.equal((await clear(id)).gone, true);
});

test("a commit taken back on its branch keeps the branch and not the folder", withGit, async (t) => {
  const { project, copies, clear, branches } = place(t);
  const { id, folder } = await copies.make(project, "work");
  put(folder, { "a.txt": "first try\n" });
  git(folder, "commit", "-qam", "first try");
  git(folder, "reset", "-q", "--hard", "HEAD~1");
  assert.equal((await clear(id)).gone, true);
  assert.equal(git(project, "show", "consens/work@{1}:a.txt"), "first try");
  assert.deepEqual(branches(), ["consens/work", "main"]);
});

test("commits left on no branch get one, and then the worktree can go", withGit, async (t) => {
  const { project, copies, clear, branches } = place(t);
  const { id, folder } = await copies.make(project, "work");
  put(folder, { "a.txt": "changed\n" });
  git(folder, "commit", "-qam", "two");
  const commit = git(folder, "rev-parse", "HEAD");
  assert.equal(await copies.pin(id), "", "its own branch has it");
  // As after a squash: the project has the content, and the branch is deleted.
  git(project, "merge", "-q", "--squash", "consens/work");
  git(project, "commit", "-qm", "squashed");
  git(folder, "checkout", "-q", "--detach", "main");
  git(project, "branch", "-q", "-D", "consens/work");
  assert.equal((await clear(id)).gone, undefined);
  assert.equal(await copies.pin(id), "consens/work-kept");
  assert.equal(await copies.pin(id), "consens/work-kept", "the same name, should it not go right away");
  assert.equal(git(project, "rev-parse", "consens/work-kept"), commit);
  assert.deepEqual([(await clear(id)).gone, branches()], [true, ["consens/work-kept", "main"]]);
});

test("a worktree goes also when the project it was made from was one itself and is gone", withGit, async (t) => {
  const { dir, project, copies, branches, trees } = place(t);
  const root = path.join(dir, "Beside");
  git(project, "worktree", "add", "-q", "-b", "beside", root);
  const { id, folder } = await copies.make(root, "work"), { snapshot } = await copies.unsaved(id, () => true, false, true);
  copies.prepareDiscard(id, snapshot);
  git(project, "worktree", "remove", "--force", root);
  await copies.drop(id, { checked: true });
  assert.deepEqual([fs.existsSync(folder), trees(), branches()], [false, 1, ["beside", "main"]]);
});

test("what was built there holds no worktree, any other ignored file does", withGit, async (t) => {
  const { project, copies, clear, lost } = place(t, { ".gitignore": "dist/\n.env\nnode_modules/\nrenders/\nclones/\n" });
  const { id, folder } = await copies.make(project, "work");
  put(folder, { ...many("node_modules/x"), ...many("dist"), ".env": "TOKEN=1" });
  assert.deepEqual((await lost(id)).rest, [{ name: ".env", gone: false, bytes: 7 }]);
  put(folder, many("renders"));
  assert.equal((await lost(id)).files, 251, "it can have taken hours");
  fs.rmSync(path.join(folder, "renders"), { recursive: true });
  put(folder, many("clones/a/b"));
  git(path.join(folder, "clones", "a", "b"), "init", "-q");
  assert.equal((await lost(id)).git, true, "a repository, however deep");
  put(folder, many("dist/deep/lib"));
  git(path.join(folder, "dist", "deep", "lib"), "init", "-q");
  fs.rmSync(path.join(folder, "clones"), { recursive: true });
  assert.equal((await lost(id)).git, true, "also in a folder a build fills");
  fs.rmSync(path.join(folder, "dist", "deep"), { recursive: true });
  put(folder, many("clones/a"));
  fs.rmSync(path.join(folder, "clones"), { recursive: true });
  fs.unlinkSync(path.join(folder, ".env"));
  put(folder, { ".gitignore": "dist/\nnode_modules/\ntest-results/\n", "test-results/draft.png": "a draft" });
  assert.deepEqual((await lost(id)).rest.map(({ name }) => name).filter((name) => name !== ".gitignore"), ["test-results/draft.png"], "somebody may still want to see it");
  fs.rmSync(path.join(folder, "test-results"), { recursive: true });
  put(folder, { "test-results/.last-run.json": "{}" });
  assert.deepEqual((await lost(id)).rest.map(({ name }) => name), [".gitignore"]);
  git(folder, "checkout", "-q", ".gitignore");
  fs.rmSync(path.join(folder, "test-results"), { recursive: true });
  assert.equal((await clear(id)).gone, true);
});

test("its files go into the project like those of any copy, beside changes nobody committed", withGit, async (t) => {
  const lines = (changed = {}) => Array.from({ length: 20 }, (_, i) => `${changed[i + 1] || `line ${i + 1}`}\n`).join("");
  const { project, copies } = place(t, { "a.txt": lines() });
  put(project, { "a.txt": lines({ 2: "mine" }), "src/b.txt": "mine as well\n" });
  const { id, folder } = await copies.make(project, "work");
  put(folder, { "a.txt": lines({ 18: "theirs" }), "src/b.txt": "theirs\n", "new.txt": "new\n" });
  const { found } = await copies.changed(copies.get(id));
  assert.deepEqual(found.map(({ name, how }) => [name, how]), [["a.txt", "join"], ["new.txt", "take"], ["src/b.txt", "clash"]]);
  assert.equal(found[0].joined, lines({ 2: "mine", 18: "theirs" }));
});

test("a large file is only taken for the same where it is", withGit, async (t) => {
  const large = (letter) => letter.repeat(3 * 1024 * 1024);
  const { project, copies } = place(t, { "same.bin": large("a"), "mine.bin": large("b") });
  put(project, { "mine.bin": large("c") });
  const { id, folder } = await copies.make(project, "work");
  put(folder, { "same.bin": large("d"), "mine.bin": large("e") });
  assert.deepEqual((await copies.changed(copies.get(id))).found.map(({ name, how }) => [name, how]), [["mine.bin", "clash"], ["same.bin", "take"]]);
});

test("only what the project got since counts as a change of it", withGit, async (t) => {
  const { project, copies } = place(t);
  put(project, { "open.txt": "was there\n", "a.txt": "open\n" });
  const { id, folder } = await copies.make(project, "work"), status = () => copies.projectChange(copies.get(id), () => true);
  assert.equal(await status(), "");
  put(project, { "open.txt": "more\n" });
  assert.equal(await status(), "changed");
  put(project, { "open.txt": "was there\n" });
  put(project, { "src/b.txt": "committed\n" });
  git(project, "commit", "-qm", "two", "src/b.txt");
  assert.equal(await status(), "changed");
  put(folder, { "src/b.txt": "committed\n", "open.txt": "was there\n" });
  assert.equal(await status(), "", "both have it");
});

test("a model that begins there hears where it is and what it lacks", withGit, async (t) => {
  const { project, copies } = place(t);
  put(project, { "open.txt": "x" });
  const { id } = await copies.make(project, "work"), { tree, behind } = copies.get(id);
  const note = leftNote({ project, branch: tree.branch, commit: tree.commit, left: Object.keys(behind) });
  assert.match(note, /Git worktree of the project .*Shop.* on the branch .*consens\/work.*changes nobody has committed.*open\.txt/);
  assert.doesNotMatch(leftNote({ project, branch: tree.branch, commit: tree.commit, left: [] }), /nobody has committed/);
});

test("nothing the repository names runs while a worktree is made or goes", posix, async (t) => {
  const { dir, project, copies, clear, log } = place(t);
  const mark = path.join(dir, "ran"), program = path.join(dir, "run.sh");
  fs.writeFileSync(program, `#!/bin/sh\ntouch "${mark}"\ncat\n`, { mode: 0o755 });
  for (const hook of ["post-checkout", "reference-transaction", "post-index-change"]) fs.copyFileSync(program, path.join(project, ".git", "hooks", hook));
  git(project, "config", "core.fsmonitor", program);
  const { id } = await copies.make(project, "work");
  assert.ok(copies.get(id).tree);
  assert.equal((await clear(id)).gone, true);
  assert.equal(fs.existsSync(mark), false);
  // A filter of its own would write other files than the commit has. It gets a copy, where they are as in the project.
  put(project, { ".gitattributes": "*.txt filter=own\n" });
  git(project, "config", "filter.own.smudge", program);
  const plain = await copies.make(project, "work");
  assert.deepEqual([copies.get(plain.id).tree, read(plain.folder, "a.txt"), fs.existsSync(mark), log], [undefined, "a\n", false, []]);
});

test("a project that can have no worktree gets a copy as before", withGit, async (t) => {
  const bare = tempDir(t), copied = async ({ copies }, project) => { const { id } = await copies.make(project, "work"); return !copies.get(id).tree; };
  const none = place(t);
  put(path.join(bare, "Plain"), { "a.txt": "a" });
  assert.ok(await copied(none, path.join(bare, "Plain")), "without Git");
  git(path.join(bare, "Plain"), "init", "-q");
  assert.ok(await copied(none, path.join(bare, "Plain")), "without a commit");
  assert.ok(await copied(none, path.join(none.project, "src")), "a folder within one");
  const module = place(t, {}, (project) => {
    git(project, "update-index", "--add", "--cacheinfo", "160000", git(project, "rev-parse", "HEAD"), "vendor");
    git(project, "commit", "-qm", "module");
  });
  assert.ok(await copied(module, module.project), "with another project in it");
  const sparse = place(t, {}, (project) => git(project, "config", "core.sparseCheckout", "true"));
  assert.ok(await copied(sparse, sparse.project), "only partly checked out");
  // A worktree of the person's is a project like any other.
  git(none.project, "worktree", "add", "-q", "-b", "side", path.join(bare, "Side"));
  const { id } = await none.copies.make(path.join(bare, "Side"), "work");
  assert.equal(none.copies.get(id).tree.common, path.join(none.project, ".git"));
});

test("a branch that stands in the way does not stop it", withGit, async (t) => {
  const { project, copies } = place(t, {}, (root) => git(root, "branch", "consens"));
  const { folder } = await copies.make(project, "work");
  assert.equal(git(folder, "branch", "--show-current"), "consens-work");
});

test("one nobody waits for leaves neither a folder nor a branch nor a record", withGit, async (t) => {
  const { dir, project, copies, given, branches, trees } = place(t);
  for (const at of [1, 4, 7]) {
    let asked = 0;
    await assert.rejects(copies.make(project, "work", () => (asked += 1) > at), { code: "cancelled" });
  }
  // This program dies while Git is at it, and the next start clears it away.
  const { add } = copies.trees;
  copies.trees.add = async function (...args) { await add.apply(this, args); throw Object.assign(new Error("x"), { code: "folder_gone" }); };
  const { sweep } = copies;
  copies.sweep = async () => {};
  await assert.rejects(copies.make(project, "work"), { code: "folder_gone" });
  copies.sweep = sweep;
  assert.equal(trees(), 2);
  await new Copies(given).tidy(new Set());
  assert.deepEqual([branches(), trees(), fs.readdirSync(path.join(dir, "own", "copies")), fs.readdirSync(path.join(dir, "consens", "worktrees"))], [["main"], 1, [], []]);
});

test("a removal cut off in between is finished by the next start, and a folder that came to its place stays", withGit, async (t) => {
  const { project, copies, given, trees, branches } = place(t);
  const { id, folder } = await copies.make(project, "work"), { forget } = copies.trees;
  copies.trees.forget = async () => { throw new Error("cut off"); };
  await copies.drop(id, { checked: true });
  copies.trees.forget = forget;
  assert.deepEqual([fs.existsSync(folder), trees()], [false, 2]);
  put(folder, { "other.txt": "somebody's" });
  await new Copies(given).tidy(new Set());
  assert.equal(read(folder, "other.txt"), "somebody's");
  fs.rmSync(folder, { recursive: true });
  await new Copies(given).tidy(new Set());
  assert.deepEqual([trees(), branches()], [1, ["main"]]);
});

test("an answer nobody chose goes with its edits, and its commits stay", withGit, async (t) => {
  const { project, copies, branches } = place(t);
  const [edits, commits] = [await copies.make(project, "edits"), await copies.make(project, "commits")];
  put(edits.folder, { "a.txt": "changed\n" });
  git(edits.folder, "add", ".");
  put(commits.folder, { "a.txt": "changed\n" });
  git(commits.folder, "commit", "-qam", "two");
  for (const { id, folder } of [edits, commits]) {
    await copies.drop(id);
    assert.equal(fs.existsSync(folder), false);
  }
  assert.deepEqual(branches(), ["consens/commits", "main"]);
});

test("a branch of the person's own is gone on with, and neither moved nor deleted", withGit, async (t) => {
  const { project, copies, clear } = place(t, {}, (root) => git(root, "branch", "release"));
  const first = await copies.make(project, "work");
  git(first.folder, "switch", "-q", "release");
  put(first.folder, { "a.txt": "fixed\n" });
  git(first.folder, "commit", "-qam", "fix");
  const tip = git(project, "rev-parse", "release"), { grown } = await clear(first.id);
  assert.deepEqual([grown.branch, grown.made], ["release", false]);
  const again = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.deepEqual([git(again.folder, "branch", "--show-current"), read(again.folder, "a.txt")], ["release", "fixed\n"]);
  git(project, "tag", "v1", "release");
  assert.equal((await clear(again.id)).gone, true);
  assert.equal(git(project, "rev-parse", "release"), tip);
  // The project has it and went on: the person's branch still stays where it is.
  git(project, "merge", "-q", "release");
  git(project, "commit", "-q", "--allow-empty", "-m", "later");
  const last = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.match(git(last.folder, "branch", "--show-current"), /^consens\/work/);
  assert.deepEqual([git(last.folder, "rev-parse", "HEAD"), git(project, "rev-parse", "release")], [git(project, "rev-parse", "HEAD"), tip]);
  assert.equal((await clear(last.id)).gone, true);
  assert.equal(git(project, "rev-parse", "release"), tip);
});

test("a pushed branch stays here as well, and one that was merged and deleted is not gone back to", withGit, async (t) => {
  const far = tempDir(t);
  const { project, copies, clear, branches } = place(t, {}, (root) => { git(far, "init", "-q", "--bare"); git(root, "remote", "add", "origin", far); });
  const one = await copies.make(project, "work");
  put(one.folder, { "a.txt": "pushed\n" });
  git(one.folder, "commit", "-qam", "two");
  git(one.folder, "push", "-q", "-u", "origin", "HEAD");
  const { grown } = await clear(one.id);
  assert.deepEqual([grown.open, branches()], [false, ["consens/work", "main"]]);
  git(project, "merge", "-q", "--no-ff", "consens/work");
  git(project, "branch", "-q", "-D", "consens/work");
  const again = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.deepEqual([git(again.folder, "rev-parse", "HEAD"), git(again.folder, "branch", "--show-current")], [git(project, "rev-parse", "HEAD"), "consens/work"]);
});

test("an answer beside others begins with all the chat has, committed or not", posix, async (t) => {
  const { project, copies } = place(t, { "gone.txt": "x\n", "run.sh": "x\n" });
  put(project, { "a.txt": "open\n", "deep/new.txt": "new\n" });
  fs.unlinkSync(path.join(project, "gone.txt"));
  fs.chmodSync(path.join(project, "run.sh"), 0o755);
  fs.symlinkSync("a.txt", path.join(project, "link"));
  const { id, folder } = await copies.make(project, "work", undefined, undefined, { carry: true });
  assert.ok(copies.get(id).tree);
  assert.equal(git(folder, "status", "--porcelain", "-uall"), git(project, "status", "--porcelain", "-uall"));
  assert.deepEqual([read(folder, "a.txt"), read(folder, "deep/new.txt"), fs.readlinkSync(path.join(folder, "link"))], ["open\n", "new\n", "a.txt"]);
  assert.deepEqual([(await copies.changes(id)).files, await copies.projectChange(copies.get(id), () => true)], [[], ""]);
  // A chat in a worktree can ask several as well.
  const beside = await copies.make(folder, "beside", undefined, undefined, { carry: true });
  assert.deepEqual([read(beside.folder, "a.txt"), gitOf(beside.folder).common], ["open\n", path.join(project, ".git")]);
});

test("one that goes on hears of open files only, and of what the project got since when it asks", withGit, async (t) => {
  const { project, copies, clear } = place(t);
  const first = await copies.make(project, "work");
  put(first.folder, { "a.txt": "changed\n" });
  git(first.folder, "commit", "-qam", "two");
  const { grown } = await clear(first.id);
  put(project, { "src/b.txt": "committed since\n" });
  git(project, "commit", "-qam", "three");
  put(project, { "open.txt": "open\n" });
  const copy = copies.get((await copies.make(project, "work", undefined, undefined, { resume: grown })).id);
  assert.deepEqual(Object.keys(copy.behind), ["open.txt"]);
  assert.equal(await copies.projectChange(copy, () => true), "changed");
});

test("a repository in the project makes an answer beside others begin with a copy", withGit, async (t) => {
  const { project, copies } = place(t);
  put(project, { "inner/x.txt": "x" });
  git(path.join(project, "inner"), "init", "-q");
  const { id, folder } = await copies.make(project, "work", undefined, undefined, { carry: true });
  assert.deepEqual([copies.get(id).tree, read(folder, "inner/x.txt")], [undefined, "x"]);
});

test("nothing is written through a link when open files are carried over", posix, async (t) => {
  const outside = tempDir(t);
  const { project, copies } = place(t, {}, (root) => { fs.symlinkSync(outside, path.join(root, "dir")); git(root, "add", "."); git(root, "commit", "-qm", "link"); });
  fs.unlinkSync(path.join(project, "dir"));
  put(project, { "dir/new.txt": "new" });
  const { id, folder } = await copies.make(project, "work", undefined, undefined, { carry: true });
  assert.deepEqual([fs.readdirSync(outside), copies.get(id).tree, read(folder, "dir/new.txt")], [[], undefined, "new"]);
});

test("one that Git was cut off in is cleared away, also while Git still holds it locked", posix, async (t) => {
  const { dir, project, copies, given, branches, trees } = place(t, many("src/large", 3000));
  const { id, folder } = await copies.make(project, "work");
  fs.writeFileSync(path.join(gitOf(folder).git, "locked"), "initializing");
  copies.prepareDiscard(id, (await copies.unsaved(id, () => true, false, true)).snapshot);
  await copies.drop(id, { checked: true });
  assert.deepEqual([trees(), branches()], [1, ["main"]]);
  // Stopped while it writes: nothing goes on writing once it is over.
  const { git: ask } = copies.trees;
  let stop = false;
  copies.trees.git = function (common, args, more) { if (args[1] === "add") stop = true; return ask.call(this, common, args, more); };
  await assert.rejects(copies.make(project, "work", () => stop), { code: "cancelled" });
  copies.trees.git = ask;
  assert.deepEqual([trees(), branches(), fs.readdirSync(path.join(dir, "consens", "worktrees")), fs.readdirSync(given.dir)], [1, ["main"], [], []]);
});

test("a worktree that is only missing stays known to Git, because it can come back", withGit, async (t) => {
  const { project, copies, given, trees } = place(t);
  const { folder } = await copies.make(project, "work");
  fs.renameSync(folder, `${folder}-trash`);
  await new Copies(given).tidy(new Set());
  assert.equal(trees(), 2);
  fs.renameSync(`${folder}-trash`, folder);
  assert.equal(git(folder, "branch", "--show-current"), "consens/work");
});

test("where a worktree stood is known although Git and the disk forgot it", withGit, async (t) => {
  const { project, copies } = place(t);
  const { id, folder } = await copies.make(project, "work");
  put(folder, { "a.txt": "changed\n" });
  git(folder, "commit", "-qam", "two");
  const commit = git(folder, "rev-parse", "HEAD");
  git(project, "worktree", "remove", "--force", folder);
  assert.deepEqual(copies.went(id), { branch: "consens/work", commit, made: true });
});

test("names of branches come from any words", () => {
  assert.deepEqual(["Füge “Ça va?” hinzu", "日本語", "", "../../x", "-a--b-", "x".repeat(60)].map(slug), ["fuege-ca-va-hinzu", "chat", "chat", "x", "a-b", "x".repeat(40)]);
});
