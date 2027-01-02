/** Worktrees: a chat's folder of a project with Git stands on a branch in the project's own repository, and goes once everything there is committed or in the project. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { gitOf } from "../../connect/folder.mjs";
import { leftNote } from "../../connect/instructions.mjs";
import { ended } from "../../connect/process.mjs";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";
import { slug } from "../../connect/tree.mjs";
import { checkoutText } from "./git_text.mjs";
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
  assert.equal(gitOf(folder).common, fs.realpathSync.native(path.join(project, ".git")));
  // As with any worktree, what is not committed and what Git ignores stays behind.
  assert.deepEqual(["a.txt", "new.txt", ".env", "node_modules"].map((name) => read(folder, name) ?? fs.existsSync(path.join(folder, name))), [checkoutText(project, "a\n"), false, false, false]);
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
  assert.deepEqual(await copies.tree(one.id), { branch: "consens/work", commits: 1, into: "main" });
  assert.deepEqual((await copies.changes(one.id)).files.map(({ path: name }) => name), ["a.txt", "new.txt"], "the project's files have none of it");
  assert.deepEqual(await clear(one.id), { gone: true, grown: { branch: "consens/work", commit: tip, name: path.basename(one.folder), made: true, by: one.id, start: git(project, "rev-parse", "main"), there: git(project, "rev-parse", "main"), from: { ref: "refs/heads/main", name: "main" }, open: true } });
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
  assert.deepEqual([read(again.folder, "a.txt"), git(again.folder, "branch", "--show-current"), branches().length], [checkoutText(project, "changed\n"), "consens/work", 2]);
  assert.deepEqual((await copies.changes(again.id)).files, [], "from here on only what is new counts");
  // Somebody has the branch checked out: it goes on from the same commit on another one.
  const beside = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.deepEqual([read(beside.folder, "a.txt"), git(beside.folder, "branch", "--show-current")], [checkoutText(project, "changed\n"), "consens/work-2"]);
  await copies.drop(beside.id, { checked: true });
  await clear(again.id);
  // The branch is in the project by now, which has gone on.
  git(project, "merge", "-q", "consens/work");
  put(project, { "later.txt": "later\n" });
  git(project, "add", ".");
  git(project, "commit", "-qm", "three");
  const last = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.deepEqual([read(last.folder, "later.txt"), git(last.folder, "branch", "--show-current")], [checkoutText(project, "later\n"), "consens/work"]);
  assert.deepEqual([(await clear(last.id)).gone, branches()], [true, ["consens/work", "main"]], "somebody worked on it, so its name stays");
});

test("nothing that only a worktree has goes without a word", withGit, async (t) => {
  const { project, copies, clear } = place(t, { "Pods/lib.txt": "lib\n" });
  // The skipped file also has a byte copy in the project, even with autocrlf.
  put(project, { "Pods/lib.txt": checkoutText(project, "lib\n") });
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
  await holds("a file that is only taken out of Git", () => git(folder, "rm", "-q", "--cached", "a.txt"), back);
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

test("a commit whose change was taken back and not committed holds the worktree, and one taken back by another commit goes on in words", withGit, async (t) => {
  const { project, copies, lost, clear, branches } = place(t);
  const { id, folder } = await copies.make(project, "work");
  put(folder, { "a.txt": "tried\n" });
  git(folder, "commit", "-qam", "tried");
  put(folder, { "a.txt": "a\n" });
  const { rest, grown } = await lost(id);
  assert.deepEqual([rest, grown.branch, (await clear(id)).gone], [[{ name: "a.txt", gone: false, bytes: 2 }], "consens/work", undefined]);
  git(folder, "commit", "-qam", "back again");
  assert.equal((await lost(id)).stands, "consens/work");
  assert.deepEqual([(await clear(id)).gone, branches()], [true, ["consens/work", "main"]]);
});

test("a repository in a folder nobody compares keeps a worktree, whatever it is", withGit, async (t) => {
  const { project, copies, lost, clear } = place(t, { ".gitignore": "dist/\n.build/\nnode_modules/\n" });
  const { id, folder } = await copies.make(project, "work");
  put(folder, many("dist"));
  assert.equal((await lost(id)).git, false, "ignored build outputs move with the folder");
  fs.rmSync(path.join(folder, "dist"), { recursive: true });
  for (const [dir, ...how] of [["node_modules/lib", "clone", "-q", project], [".build/repositories/Lib-1a2b", "clone", "-q", "--mirror", project], ["dist/store.git", "init", "-q", "--bare"]]) {
    git(folder, ...how, path.join(folder, dir));
    assert.equal((await lost(id)).git, true, dir);
    fs.rmSync(path.join(folder, dir), { recursive: true });
  }
  assert.equal((await clear(id)).gone, true);
});

test("a branch is only deleted as it was looked at, and never one of the same name that somebody else made", withGit, async (t) => {
  const { project, copies, clear, branches } = place(t), { trees } = copies;
  const one = await copies.make(project, "work"), { git: ask } = trees;
  trees.git = function (common, args, more) {
    // Somebody commits right before it goes.
    if (args[0] === "update-ref" && args[1] === "-d") {
      trees.git = ask;
      execFileSync("git", ["update-ref", args[2], git(project, "-c", "user.name=T", "commit-tree", "-m", "late", "-p", "HEAD", "HEAD^{tree}")], { cwd: project });
    }
    return ask.call(this, common, args, more);
  };
  assert.equal((await clear(one.id)).gone, true);
  assert.deepEqual([branches(), git(project, "log", "-1", "--format=%s", "consens/work")], [["consens/work", "main"], "late"]);
  const two = await copies.make(project, "other");
  git(two.folder, "checkout", "-q", "--detach");
  git(project, "branch", "-D", "consens/other");
  git(project, "branch", "consens/other");
  git(two.folder, "checkout", "-q", "consens/other");
  assert.equal((await clear(two.id)).gone, true);
  assert.ok(branches().includes("consens/other"));
});

test("a branch deleted and made anew elsewhere is not taken for the one a chat worked on", withGit, async (t) => {
  const { project, copies, clear } = place(t);
  const first = await copies.make(project, "work");
  put(first.folder, { "a.txt": "mine\n" });
  git(first.folder, "commit", "-qam", "mine");
  const { grown } = await clear(first.id);
  git(project, "branch", "-D", "consens/work");
  git(project, "branch", "consens/work");
  const next = await copies.make(project, "work", undefined, undefined, { resume: grown });
  assert.deepEqual([read(next.folder, "a.txt"), git(next.folder, "branch", "--show-current"), git(project, "rev-parse", "consens/work")], [checkoutText(project, "mine\n"), "consens/work-2", git(project, "rev-parse", "main")]);
});

test("asking the server ends with whoever it asked for a login", { ...posix, timeout: 30_000 }, async (t) => {
  const { dir, project, copies } = place(t), bin = path.join(dir, "bin"), seen = path.join(dir, "pid"), { PATH } = process.env;
  let over = false;
  fs.mkdirSync(bin);
  // It keeps the line to Git open: once that is closed, newer versions of Git give up by themselves before anybody has to end them.
  fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\ntrap "" TERM\nexec 2>/dev/null\necho "$$ $*" > ${seen}\nwhile :; do sleep 0.2; done\n`, { mode: 0o755 });
  git(project, "remote", "add", "origin", "ssh://nobody@example.invalid/x.git");
  process.env.PATH = `${bin}:${PATH}`;
  t.after(() => {
    process.env.PATH = PATH;
    // Where nobody ended it, Git would wait for it for ever, and it would outlive this run.
    if (!over && fs.existsSync(seen)) try { process.kill(parseInt(read(dir, "pid")), "SIGKILL"); } catch { /* gone */ }
  });
  await assert.rejects(copies.make(project, "work", () => fs.existsSync(seen) && read(dir, "pid").endsWith("\n")), { code: "cancelled" });
  const [pid] = read(dir, "pid").split(" ");
  assert.match(read(dir, "pid"), /BatchMode=yes/);
  await ended([Number(pid)], 5000);
  assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
  over = true;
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

test("ignored build outputs can be moved while personal files still count separately", withGit, async (t) => {
  const { project, copies, clear, lost } = place(t, { ".gitignore": "dist/\n.env\nnode_modules/\nrenders/\nclones/\n" });
  const { id, folder } = await copies.make(project, "work");
  put(folder, { ...many("node_modules/x"), ...many("dist"), ".env": "TOKEN=1" });
  assert.deepEqual(await clear(id), { only: false, open: 1 });
  assert.equal(read(folder, ".env"), "TOKEN=1");
  for (const dir of ["node_modules", "dist"]) fs.rmSync(path.join(folder, dir), { recursive: true });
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
  assert.equal(none.copies.get(id).tree.common, fs.realpathSync.native(path.join(none.project, ".git")));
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

test("an answer nobody chose keeps open edits and its commits stay", withGit, async (t) => {
  const { project, copies, branches } = place(t);
  const [edits, commits] = [await copies.make(project, "edits"), await copies.make(project, "commits")];
  put(edits.folder, { "a.txt": "changed\n" });
  git(edits.folder, "add", ".");
  put(commits.folder, { "a.txt": "changed\n" });
  git(commits.folder, "commit", "-qam", "two");
  for (const { id, folder } of [edits, commits]) {
    await copies.drop(id);
    assert.equal(fs.existsSync(folder), id === edits.id);
  }
  assert.equal(read(edits.folder, "a.txt"), "changed\n");
  assert.deepEqual(branches(), ["consens/commits", "consens/edits", "main"]);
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
  assert.deepEqual([git(again.folder, "branch", "--show-current"), read(again.folder, "a.txt")], ["release", checkoutText(project, "fixed\n")]);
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
  const { id, folder } = await copies.make(project, "work"), start = git(folder, "rev-parse", "HEAD");
  put(folder, { "a.txt": "changed\n" });
  git(folder, "commit", "-qam", "two");
  const commit = git(folder, "rev-parse", "HEAD");
  git(project, "worktree", "remove", "--force", folder);
  assert.deepEqual(copies.went(id), { branch: "consens/work", commit, name: path.basename(folder), made: true, by: id, start, there: start, from: { ref: "refs/heads/main", name: "main" } });
});

test("a branch somebody made in the same moment is neither taken nor deleted", withGit, async (t) => {
  const { project, copies, clear, branches } = place(t), { git: ask } = copies.trees, commit = git(project, "commit-tree", "HEAD^{tree}", "-m", "theirs");
  copies.trees.git = function (common, args, more) {
    if (args[0] === "update-ref" && !branches().includes("consens/work")) git(project, "branch", "consens/work", commit);
    return ask.call(this, common, args, more);
  };
  const { id, folder } = await copies.make(project, "work");
  copies.trees.git = ask;
  assert.equal(git(folder, "branch", "--show-current"), "consens/work-2");
  assert.equal((await clear(id)).gone, true);
  assert.deepEqual([branches(), git(project, "rev-parse", "consens/work")], [["consens/work", "main"], commit]);
});

test("a branch made right before this program ended goes with the next start", withGit, async (t) => {
  const { project, copies, given, branches } = place(t), { save, sweep } = copies;
  copies.sweep = async () => {};
  copies.save = function (copy) { if (copy.tree?.made) throw new Error("ended"); save.call(this, copy); };
  await copies.make(project, "work").catch(() => {});
  Object.assign(copies, { save, sweep });
  assert.ok(branches().includes("consens/work"));
  await new Copies(given).tidy(new Set());
  assert.deepEqual(branches(), ["main"]);
});

test("names below or above one another are kept apart, also once Git has packed them", withGit, async (t) => {
  const { project, copies } = place(t, {}, (root) => { git(root, "branch", "consens/test/sub"); git(root, "branch", "consens/Other"); git(root, "pack-refs", "--all"); });
  const names = [];
  for (const title of ["test", "other"]) names.push(git((await copies.make(project, title)).folder, "branch", "--show-current"));
  assert.deepEqual(names, ["consens/test-2", "consens/other-2"]);
});

test("no hook from Git's settings runs, and a filter of the person's keeps the project a copy", posix, async (t) => {
  const { dir, project, copies, clear } = place(t), mark = path.join(dir, "ran"), config = path.join(dir, "global");
  fs.writeFileSync(config, "");
  const before = process.env.GIT_CONFIG_GLOBAL, home = process.env.HOME;
  t.after(() => { process.env.HOME = home; if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = before; });
  for (const event of ["post-checkout", "reference-transaction"]) {
    git(project, "config", `hook.a=b ${event}.command`, `touch "${mark}"; true`);
    git(project, "config", `hook.a=b ${event}.event`, event);
  }
  const { id } = await copies.make(project, "work");
  assert.ok(copies.get(id).tree);
  assert.equal((await clear(id)).gone, true);
  assert.equal(fs.existsSync(mark), false);
  process.env.HOME = path.join(dir, "home");
  put(process.env.HOME, { ".gitconfig": '[filter "loud"]\n\tsmudge = tr a-z A-Z\n' });
  const used = async () => Boolean(copies.get((await copies.make(project, "work")).id).tree);
  assert.equal(await used(), true, "nothing here goes through it");
  put(project, { ".gitattributes": "a.txt filter=loud\n" });
  assert.equal(await used(), false);
});

test("a project whose index lost another one still gets a copy", withGit, async (t) => {
  const { project, copies } = place(t, {}, (root) => {
    git(root, "update-index", "--add", "--cacheinfo", "160000", git(root, "rev-parse", "HEAD"), "inner");
    git(root, "commit", "-qm", "module");
    git(root, "rm", "-q", "--cached", "inner");
  });
  assert.equal(copies.get((await copies.make(project, "work")).id).tree, undefined);
});

test("what nobody compares still holds a worktree", withGit, async (t) => {
  const { project, copies, lost, clear } = place(t), { id, folder } = await copies.make(project, "work");
  put(folder, { "Pods/manual.txt": "mine" });
  assert.equal((await lost(id)).git, true, "nobody ignores it");
  fs.rmSync(path.join(folder, "Pods"), { recursive: true });
  assert.equal((await clear(id)).gone, true);
});

test("one that has commits goes on there, also when their file was changed again", withGit, async (t) => {
  const { project, copies, lost } = place(t), { id, folder } = await copies.make(project, "work");
  put(folder, { "a.txt": "changed\n" });
  git(folder, "commit", "-qam", "two");
  put(folder, { "a.txt": "again\n" });
  const { files, grown } = await lost(id);
  assert.deepEqual([files, grown?.branch], [1, "consens/work"]);
});

test("a list of what was only deleted there stands beside the files that are kept", withGit, async (t) => {
  const { project, copies, lost } = place(t), { id, folder } = await copies.make(project, "work");
  fs.unlinkSync(path.join(folder, "a.txt"));
  put(project, { "a.txt": "changed since\n" });
  put(folder, { "deleted-files.txt": "mine\n" });
  const kept = await copies.setAside(id, (await lost(id)).rest, "work Rest");
  assert.deepEqual([read(kept.folder, "deleted-files.txt"), read(kept.folder, "deleted-files-2.txt")], ["mine\n", "a.txt\n"]);
});

test("a worktree begins with what the server has, and with what is here where nobody answers", withGit, async (t) => {
  const far = tempDir(t), other = path.join(tempDir(t), "other");
  const { project, copies } = place(t, {}, (root) => { git(far, "init", "-q", "--bare", "-b", "main"); git(root, "remote", "add", "origin", far); git(root, "push", "-q", "-u", "origin", "main"); git(root, "branch", "-q", "old"); });
  git(project, "clone", "-q", far, other);
  const push = (text, branch = "main") => { put(other, { "a.txt": text }); git(other, "commit", "-qam", text); git(other, "push", "-q", "origin", `HEAD:${branch}`); return git(other, "rev-parse", "HEAD"); };
  const make = async (more) => { const { id, folder } = await copies.make(project, "work", undefined, undefined, more); return { id, folder, tree: copies.get(id).tree, at: git(folder, "rev-parse", "HEAD") }; };
  const second = push("two\n"), one = await make();
  assert.deepEqual([one.at, one.tree.from, await copies.tree(one.id)], [second, { ref: "refs/remotes/origin/main", name: "main" }, { branch: "consens/work", commits: 0, into: "main" }]);
  assert.notEqual(git(project, "rev-parse", "main"), second, "the project itself stays where it is");
  assert.equal(await copies.projectChange(copies.get(one.id), () => true), "", "that the project is behind is no change of it");
  // The person has commits nobody pushed: with all of the server's in them they are the newest there is.
  git(project, "merge", "-q", "--ff-only", "origin/main");
  put(project, { "own.txt": "mine" });
  git(project, "add", ".");
  git(project, "commit", "-qm", "mine");
  assert.equal((await make()).at, git(project, "rev-parse", "main"));
  const third = push("three\n"), apart = await make();
  assert.deepEqual([apart.at, apart.tree.from.lacks], [third, 1]);
  // Another branch, one only the server has, and one that is none.
  const side = push("side\n", "side");
  assert.deepEqual([(await make({ base: "old" })).tree.from.name, (await make({ base: "origin/side" })).at], ["old", side]);
  await assert.rejects(make({ base: "nowhere" }), { code: "base_gone" }, "one that was chosen just now");
  const nowhere = await make({ resume: { from: { base: "nowhere" } } });
  assert.deepEqual([nowhere.at, nowhere.tree.from.name], [third, "main"], "a branch deleted after its merge is no reason not to begin");
  const listed = await copies.branches(project);
  assert.deepEqual([listed.current, listed.names.includes("old"), listed.names.includes("origin/side"), listed.names.includes("origin/main")], ["main", true, true, false]);
  // Without a server it is what stands here, and nothing the repository names runs for it.
  git(project, "config", "remote.origin.uploadpack", "false");
  assert.equal((await make()).at, git(project, "rev-parse", "main"));
  git(project, "config", "--unset", "remote.origin.uploadpack");
  git(project, "remote", "set-url", "origin", path.join(far, "gone"));
  assert.equal((await make()).at, git(project, "rev-parse", "main"));
});

test("names of branches come from any words", () => {
  assert.deepEqual(["Füge “Ça va?” hinzu", "日本語", "", "../../x", "-a--b-", "x".repeat(60)].map(slug), ["fuege-ca-va-hinzu", "chat", "chat", "x", "a-b", "x".repeat(40)]);
});

/** One worktree with a commit, and how the program merges it. */
async function finished(t, files = {}) {
  const one = place(t, files), { copies, project } = one, { id, folder } = await copies.make(project, "work");
  const head = () => git(project, "rev-parse", "HEAD");
  const merge = (more = {}) => copies.trees.merge(project, { branch: "consens/work", commit: git(project, "rev-parse", "consens/work"), into: "main", head: head(), ...more });
  const commit = (text) => { put(folder, { "a.txt": text }); git(folder, "commit", "-qam", text.trim()); };
  git(project, "config", "user.name", "T");
  git(project, "config", "user.email", "t@example.org");
  return { ...one, id, folder, head, merge, commit };
}

test("a branch is merged into the project beside what is open there, and an overlap leaves everything as it was", withGit, async (t) => {
  const { project, copies, folder, head, merge, commit } = await finished(t);
  commit("changed\n");
  put(project, { "src/b.txt": "open\n", "new.txt": "new\n" });
  const { files } = await merge();
  assert.deepEqual([files, read(project, "a.txt"), read(project, "src/b.txt"), git(project, "status", "--porcelain")], [1, checkoutText(project, "changed\n"), "open\n", "M src/b.txt\n?? new.txt"]);
  assert.deepEqual(await merge(), { commit: head(), files: 0 }, "once is enough");
  // The same file is open in the project.
  commit("again\n");
  put(project, { "a.txt": "mine\n" });
  const before = [head(), git(project, "status", "--porcelain")];
  await assert.rejects(merge(), { code: "merge_open", files: ["a.txt"] });
  // Committed there it is a conflict, and nothing of it stays behind.
  git(project, "commit", "-qm", "mine", "a.txt");
  const now = head();
  await assert.rejects(merge(), { code: "merge_conflict", files: ["a.txt"] });
  assert.deepEqual([head(), read(project, "a.txt"), fs.existsSync(path.join(project, ".git", "MERGE_HEAD")), before[1].includes("src/b.txt")], [now, "mine\n", false, true]);
  assert.equal(git(folder, "status", "--porcelain"), "");
});

test("a merge replaces no file that lies in the project without Git knowing it", withGit, async (t) => {
  const { project, folder, head, merge } = await finished(t, { ".gitignore": ".env\ndata/\nlogs\n", "Read.txt": "x\n" });
  put(folder, { ".env": "the chat's", data: "a file now", "logs/x.txt": "x", "read.txt": "x\n" });
  git(folder, "add", "-f", ".env");
  git(folder, "commit", "-qm", "env");
  put(project, { ".env": "mine" });
  // Straight ahead and as a real merge.
  for (const apart of [false, true]) {
    if (apart) {
      put(project, { "own.txt": "mine" });
      git(project, "add", "own.txt");
      git(project, "commit", "-qm", "own");
    }
    const was = head();
    await assert.rejects(merge(), { code: "merge_open", files: [".env"] });
    assert.deepEqual([read(project, ".env"), head(), git(project, "status", "--porcelain")], ["mine", was, ""]);
  }
  fs.unlinkSync(path.join(project, ".env"));
  await merge();
  assert.equal(read(project, ".env"), "the chat's");
  // A folder with something in it where the branch has a file, and a file where it has a folder.
  git(folder, "add", "-f", "data", "logs/x.txt");
  git(folder, "commit", "-qm", "both");
  put(project, { "data/mine.txt": "mine", logs: "mine" });
  await assert.rejects(merge(), { code: "merge_open", files: ["data/mine.txt", "logs"] });
  assert.deepEqual([read(project, "data/mine.txt"), read(project, "logs")], ["mine", "mine"]);
});

test("a merge that cannot end leaves the project as it was, also what is staged there", withGit, async (t) => {
  const { project, folder, copies, head, merge, commit } = await finished(t, { "c.txt": "x\n" });
  commit("changed\n");
  put(project, { "own.txt": "mine" });
  git(project, "add", "own.txt");
  const now = () => [head(), read(project, "a.txt"), git(project, "status", "--porcelain")], was = now(), inGit = (name) => path.join(project, ".git", name);
  for (const lock of ["refs/heads/main.lock", "index.lock"]) {
    fs.writeFileSync(inGit(lock), "");
    await assert.rejects(merge(), ({ code }) => ["merge_unable", "merge_pending"].includes(code), lock);
    fs.unlinkSync(inGit(lock));
    assert.deepEqual(now(), was, lock);
  }
  // Somebody switches the branch in the last moment: Git does not let them, or it is no longer the one shown.
  const { open } = copies.trees;
  copies.trees.open = async function (...args) {
    assert.throws(() => git(project, "switch", "-qc", "elsewhere"), /\.lock/);
    return open.apply(this, args);
  };
  const { commit: next } = await merge();
  copies.trees.open = open;
  assert.deepEqual([head(), read(project, "a.txt"), git(project, "status", "--porcelain")], [next, checkoutText(project, "changed\n"), "A  own.txt"]);
  assert.equal(git(project, "fsck", "--no-dangling"), "");
  // Git stopped halfway, as on a full disk.
  put(folder, { "neu.txt": "neu\n" });
  git(folder, "add", "neu.txt");
  commit("again\n");
  const { holding } = copies.trees, before = now();
  let halfway = {};
  copies.trees.holding = function (to, work) {
    return holding.call(this, to, (ask) => work(async (...args) => {
      const said = await ask(...args);
      if (args[0] === "read-tree") put(project, halfway);
      if (args[0] === "read-tree") throw Object.assign(new Error("git"), { code: "git", exit: 128, said: "No space left on device" });
      return said;
    }));
  };
  await assert.rejects(merge(), { code: "merge_full" });
  assert.deepEqual(now(), before);
  // Even an empty save or a prefix of the expected text can be someone else’s work.
  halfway = { "a.txt": "aga", "neu.txt": "" };
  await assert.rejects(merge(), { code: "merge_full" });
  assert.deepEqual([head(), read(project, "a.txt"), read(project, "neu.txt")], [before[0], "aga", ""]);
  git(project, "checkout", "--", "a.txt");
  fs.unlinkSync(path.join(project, "neu.txt"));
  halfway = { "neu.txt": "somebody's" };
  await assert.rejects(merge(), { code: "merge_full" });
  assert.deepEqual([read(project, "a.txt"), read(project, "neu.txt")], [checkoutText(project, "changed\n"), "somebody's"]);
});

test("a rebase or a revert that is over is in nobody's way, although Git leaves a trace of it", withGit, async (t) => {
  const { project, folder, merge, commit } = await finished(t);
  commit("changed\n");
  for (const name of ["REBASE_HEAD", "AUTO_MERGE"]) for (const dir of [project, folder]) fs.writeFileSync(path.join(gitOf(dir).git, name), git(project, "rev-parse", "HEAD"));
  assert.equal((await merge()).files, 1);
});

test("nothing is merged into a project that moved on, is in the middle of something or names a program", withGit, async (t) => {
  const { dir, project, folder, head, merge, commit } = await finished(t), mark = path.join(dir, "ran");
  commit("changed\n");
  const was = head();
  await assert.rejects(merge({ into: "other" }), { code: "merge_moved" });
  await assert.rejects(merge({ commit: was }), { code: "merge_moved" });
  fs.writeFileSync(path.join(project, ".git", "MERGE_HEAD"), was);
  await assert.rejects(merge(), { code: "merge_pending" });
  fs.unlinkSync(path.join(project, ".git", "MERGE_HEAD"));
  for (const key of ["merge.own.driver", "gpg.program", "filter.own.smudge"]) {
    git(project, "config", key, `touch "${mark}"`);
    await assert.rejects(merge(), { code: "merge_unable" }, key);
    git(project, "config", "--unset", key);
  }
  git(project, "config", "pull.rebase", "true");
  for (const hook of ["pre-merge-commit", "post-merge", "commit-msg", "post-checkout"]) fs.writeFileSync(path.join(project, ".git", "hooks", hook), `#!/bin/sh\ntouch "${mark}"\n`, { mode: 0o755 });
  put(project, { "own.txt": "mine" });
  git(project, "-c", "core.hooksPath=/dev/null", "add", "own.txt");
  git(project, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "mine");
  await merge();
  assert.deepEqual([read(project, "a.txt"), git(project, "log", "-1", "--format=%s"), fs.existsSync(mark), read(folder, "a.txt")], [checkoutText(project, "changed\n"), "Merge branch 'consens/work' into main", false, "changed\n"]);
});

test("what is open in a worktree is committed as it is, but for what an install filled", withGit, async (t) => {
  const { project, copies, folder } = await finished(t, { "gone.txt": "x", ".gitignore": "*.log\n" });
  put(folder, { "a.txt": "changed\n", "-odd [name].txt": "new", "node_modules/x.js": "x", "own.log": "x" });
  fs.unlinkSync(path.join(folder, "gone.txt"));
  const commit = await copies.trees.commit(folder, "What the chat is about");
  assert.deepEqual([git(folder, "rev-parse", "HEAD"), git(folder, "log", "-1", "--format=%s"), git(folder, "show", "--name-only", "--format=", "HEAD").split("\n").sort()], [commit, "What the chat is about", ["-odd [name].txt", "a.txt", "gone.txt"]]);
  assert.deepEqual([git(folder, "status", "--porcelain"), git(project, "status", "--porcelain")], ["?? node_modules/", ""]);
  put(folder, { "inner/x.txt": "x" });
  git(path.join(folder, "inner"), "init", "-q");
  await assert.rejects(copies.trees.commit(folder, "x"), { code: "merge_unable" });
});

test("what is staged in a worktree goes along, and stays staged where the commit does not work out", withGit, async (t) => {
  const { project, copies, folder } = await finished(t, { "gone.txt": "x", "old.txt": "moved\n" }), status = () => git(folder, "status", "--porcelain", "--no-renames");
  git(folder, "rm", "-q", "gone.txt");
  git(folder, "mv", "old.txt", "new.txt");
  put(folder, { "a.txt": "staged\n" });
  git(folder, "add", "a.txt");
  put(folder, { "a.txt": "later\n" });
  const was = [status(), git(folder, "show", ":a.txt"), git(folder, "rev-parse", "HEAD")];
  git(project, "config", "commit.gpgsign", "true");
  git(project, "config", "user.signingkey", "nobody@example.invalid");
  await assert.rejects(copies.trees.commit(folder, "x"));
  git(project, "config", "--unset", "commit.gpgsign");
  // A project with checks of its own for a commit: they are not run from here, and not passed over either.
  const hook = path.join(project, ".git", "hooks", "pre-commit");
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await assert.rejects(copies.trees.commit(folder, "x"), { code: "merge_checks" });
  fs.unlinkSync(hook);
  const seen = copies.trees.stamp(folder, await copies.trees.changes(folder));
  put(folder, { "a.txt": "other\n" });
  await assert.rejects(copies.trees.commit(folder, "x", { seen }), { code: "merge_moved" });
  put(folder, { "a.txt": "later\n" });
  assert.deepEqual([status(), git(folder, "show", ":a.txt"), git(folder, "rev-parse", "HEAD")], was);
  await assert.rejects(copies.trees.commit(folder, "x", { seen }), { code: "merge_staged" });
  assert.deepEqual([status(), git(folder, "show", ":a.txt"), read(folder, "a.txt")], [was[0], "staged", "later\n"]);
  git(folder, "add", "a.txt");
  await copies.trees.commit(folder, "x");
  assert.deepEqual([status(), git(folder, "show", "HEAD:a.txt"), git(folder, "ls-tree", "--name-only", "HEAD").split("\n").filter((name) => /gone|old|new/.test(name))], ["", "later", ["new.txt"]]);
});

test("a merge writes over nothing somebody saved, and one that was refused takes nothing back", posix, async (t) => {
  const { project, folder, copies, head, merge, commit } = await finished(t), a = path.join(project, "a.txt");
  // Saved again just as it was: no change, whatever its time says.
  commit("one\n");
  fs.utimesSync(a, new Date(), new Date(Date.now() + 5000));
  assert.equal((await merge()).files, 1);
  const kept = async (why) => {
    const was = [head(), git(project, "ls-files", "--stage")];
    await assert.rejects(merge(), { code: "merge_open" }, why);
    assert.deepEqual([[head(), git(project, "ls-files", "--stage")], read(project, "a.txt")], [was, "own\n"], why);
  };
  commit("two\n");
  // Another version of the same size and time, and one Git was told to overlook.
  const { atime, mtime } = fs.statSync(a);
  fs.writeFileSync(path.join(project, "next"), "own\n");
  fs.utimesSync(path.join(project, "next"), atime, mtime);
  fs.renameSync(path.join(project, "next"), a);
  await kept("same size and time");
  git(project, "update-index", "--assume-unchanged", "a.txt");
  await kept("overlooked");
  git(project, "update-index", "--no-assume-unchanged", "a.txt");
  git(project, "checkout", "--", "a.txt");
  // Saved after everything was looked at.
  const { covered } = copies.trees;
  put(folder, { "new.txt": "theirs\n" });
  git(folder, "add", ".");
  git(folder, "commit", "-qm", "three");
  copies.trees.covered = async function (...args) { const found = await covered.apply(this, args); put(project, { "a.txt": "own\n", "new.txt": "mine\n" }); return found; };
  await kept("in the last moment");
  assert.equal(read(project, "new.txt"), "mine\n");
  copies.trees.covered = covered;
  fs.unlinkSync(path.join(project, "new.txt"));
  git(project, "checkout", "--", "a.txt");
  // A file where the branch has a folder.
  fs.unlinkSync(path.join(folder, "a.txt"));
  put(folder, { "a.txt/inside": "x" });
  await copies.trees.commit(folder, "a folder");
  await merge();
  assert.deepEqual([read(project, "a.txt/inside"), git(project, "status", "--porcelain")], ["x", ""]);
});

test("what is only staged is no commit and stays, and nothing saved meanwhile goes into one unseen", withGit, async (t) => {
  const { project, folder, copies, id } = await finished(t), { trees } = copies, tip = () => git(folder, "rev-parse", "HEAD"), was = tip();
  put(folder, { "a.txt": "staged\n" });
  git(folder, "add", "a.txt");
  put(folder, { "a.txt": "a\n" });
  await assert.rejects(trees.commit(folder, "x"), { code: "merge_staged" });
  assert.deepEqual([tip(), git(folder, "show", ":a.txt")], [was, "staged"]);
  git(folder, "reset", "-q", "--hard");
  put(folder, { "a.txt": "seen\n" });
  const { seen, commit } = await copies.stood(id), { stamp } = trees;
  let looks = 0;
  // Right after the first look, and not while Git reads the file: there Git itself would give up.
  trees.stamp = function (...args) { const found = stamp.apply(this, args); if ((looks += 1) === 1) put(folder, { "a.txt": "not seen\n" }); return found; };
  await assert.rejects(trees.commit(folder, "x", { seen, at: commit }), { code: "merge_moved" });
  trees.stamp = stamp;
  assert.equal(looks, 2);
  git(folder, "commit", "-qam", "somebody else");
  await assert.rejects(trees.commit(folder, "x", { at: commit }), { code: "merge_moved" });
  assert.equal(read(project, "a.txt"), "a\n");
});

test("what else a merge brings is told also where nothing was committed yet", withGit, async (t) => {
  const { project, copies } = place(t, {}, (dir) => { git(dir, "branch", "old"); git(dir, "commit", "-q", "--allow-empty", "-m", "two"); });
  const { id, folder } = await copies.make(project, "work", undefined, undefined, { base: "main" });
  git(project, "checkout", "-q", "old");
  put(folder, { "new.txt": "x" });
  const { commits, brings, open, into } = await copies.stood(id);
  assert.deepEqual([commits, brings, open, into], [0, 1, 1, "old"]);
});

test("a worktree that was moved away keeps what only Git's place for it has, and one that is back is not deleted", withGit, async (t) => {
  const { dir, project, copies, branches } = place(t), { id, folder } = await copies.make(project, "work"), away = path.join(dir, "away");
  const original = fs.readFileSync(path.join(gitOf(folder).git, "gitdir"));
  put(folder, { "a.txt": "staged\n" });
  git(folder, "add", "a.txt");
  fs.renameSync(folder, away);
  assert.equal(await copies.release(id), false);
  git(project, "worktree", "repair", away);
  assert.equal(git(away, "show", ":a.txt"), "staged");
  git(away, "reset", "-q", "--hard");
  git(project, "worktree", "lock", away);
  git(project, "worktree", "repair", away);
  fs.writeFileSync(path.join(gitOf(away).git, "gitdir"), original);
  assert.equal(await copies.release(id), false, "somebody said that it must stay");
  git(project, "worktree", "unlock", folder);
  // Back in the very moment Git is to forget it.
  const { git: ask } = copies.trees;
  copies.trees.git = function (common, args, more) {
    if (args.includes("worktree") && args.includes("remove")) { copies.trees.git = ask; fs.renameSync(away, folder); put(folder, { "open.txt": "x" }); }
    return ask.call(this, common, args, more);
  };
  await assert.rejects(copies.release(id));
  assert.deepEqual([read(folder, "open.txt"), git(folder, "branch", "--show-current"), branches().includes("consens/work")], ["x", "consens/work", true]);
});

test("a branch stays while it is the last to have a commit, and one of somebody else's is never moved", withGit, async (t) => {
  const { project, copies, clear, branches } = place(t);
  git(project, "checkout", "-q", "-b", "side");
  git(project, "commit", "-q", "--allow-empty", "-m", "side");
  git(project, "checkout", "-q", "main");
  const one = await copies.make(project, "work", undefined, undefined, { base: "side" });
  git(project, "branch", "-q", "-D", "side");
  await clear(one.id);
  assert.deepEqual(branches(), ["consens/work", "main"]);
  const two = await copies.make(project, "other");
  put(two.folder, { "a.txt": "two\n" });
  git(two.folder, "commit", "-qam", "two");
  const { grown } = await clear(two.id), old = git(project, "rev-parse", "consens/other");
  git(project, "merge", "-q", "consens/other");
  git(project, "branch", "-q", "-D", "consens/other");
  git(project, "branch", "consens/other", old);
  git(project, "commit", "-q", "--allow-empty", "-m", "on");
  const again = await copies.make(project, "other", undefined, undefined, { resume: grown });
  assert.deepEqual([git(project, "rev-parse", "consens/other"), git(again.folder, "branch", "--show-current")], [old, "consens/other-2"]);
  // The one of another chat with the same name, begun when the project had all of the first.
  const first = await copies.make(project, "same");
  put(first.folder, { "a.txt": "first\n" });
  git(first.folder, "commit", "-qam", "first");
  const gone = (await clear(first.id)).grown;
  git(project, "merge", "-q", "--no-edit", "consens/same");
  git(project, "branch", "-q", "-D", "consens/same");
  const second = await copies.make(project, "same");
  git(second.folder, "commit", "-q", "--allow-empty", "-m", "second");
  await clear(second.id);
  const back = await copies.make(project, "same", undefined, undefined, { resume: gone });
  assert.deepEqual([git(back.folder, "branch", "--show-current"), git(back.folder, "log", "--format=%s").includes("second")], ["consens/same-2", false]);
  // Renamed or copied by the person it is theirs.
  const third = await copies.make(project, "third");
  git(third.folder, "branch", "-m", "consens/saved");
  git(project, "branch", "-c", "consens/saved", "consens/third");
  await clear(third.id);
  assert.ok(["consens/saved", "consens/third"].every((name) => branches().includes(name)));
});

test("a worktree somebody gave another name stays one of Git's", withGit, async (t) => {
  const { project, copies } = place(t), { id, folder } = await copies.make(project, "work"), moved = `${folder}-mine`;
  put(folder, { "open.txt": "mine\n" });
  fs.renameSync(folder, moved);
  assert.equal(await copies.release(id, { keep: true }), false);
  git(project, "worktree", "repair", moved);
  assert.equal(git(moved, "status", "--porcelain"), "?? open.txt");
  // Deleted for good it is in nobody's way.
  fs.rmSync(moved, { recursive: true });
  assert.equal(await copies.release(id), true);
});

test("a commit takes what the files are, not what the index says of them, and nothing that came later", withGit, async (t) => {
  const { project, copies } = place(t, { "b.txt": "b\n", ".gitignore": "node_modules/\n" }), { trees } = copies, { folder } = await copies.make(project, "work"), file = path.join(folder, "a.txt");
  git(folder, "config", "user.name", "T");
  git(folder, "config", "user.email", "t@example.org");
  // As long and as old as the staged one. When it was written at all Git knows by the second.
  put(folder, { "a.txt": "HIDE\n" });
  const then = new Date(Date.now() - 60_000);
  fs.utimesSync(file, then, then);
  git(folder, "add", ".");
  await new Promise((resolve) => { setTimeout(resolve, 1100); });
  put(folder, { "a.txt": "SHOW\n" });
  fs.utimesSync(file, then, then);
  const save = async () => trees.commit(folder, "saved", { seen: trees.stamp(folder, await trees.changes(folder)), at: git(folder, "rev-parse", "HEAD"), on: "consens/work" });
  await assert.rejects(save(), { code: "merge_staged" });
  assert.deepEqual([git(folder, "show", ":a.txt"), read(folder, "a.txt")], ["HIDE", "SHOW\n"]);
  git(folder, "add", "--renormalize", "a.txt");
  await save();
  assert.equal(git(folder, "show", "HEAD:a.txt"), "SHOW");
  // A folder in the place of a file.
  fs.unlinkSync(path.join(folder, "b.txt"));
  put(folder, { "b.txt/inside.txt": "in\n", "b.txt/__pycache__/late.txt": "late\n" });
  await save();
  assert.equal(git(folder, "ls-tree", "-r", "--name-only", "HEAD", "b.txt/"), "b.txt/inside.txt");
  // Staged as deleted, and on another branch meanwhile.
  git(folder, "rm", "-q", "a.txt");
  await assert.rejects(trees.commit(folder, "saved", { on: "main" }), { code: "merge_moved" });
  await save();
  assert.equal(git(folder, "ls-files", "a.txt"), "");
});

test("no other project and no other branch is taken for the one that was meant", withGit, async (t) => {
  const { project, copies } = place(t, {}, (dir) => {
    git(dir, "checkout", "-q", "-b", "nested");
    git(dir, "update-index", "--add", "--cacheinfo", `160000,${git(dir, "rev-parse", "HEAD")},sub`);
    git(dir, "commit", "-qm", "with another repository");
    git(dir, "checkout", "-q", "main");
  });
  await assert.rejects(copies.make(project, "work", undefined, undefined, { base: "nested" }), { code: "base_unfit" });
  const { tree } = await copies.make(project, "work", undefined, undefined, { resume: { branch: "consens/work", commit: "1".repeat(40), made: true } });
  assert.equal(tree.lost, true);
});

test("Windows checks the project contents before merging even when Git remembers the same size and time", { skip: process.platform !== "win32" || withGit.skip }, async (t) => {
  const { project, merge, commit, head } = await finished(t);
  const file = path.join(project, "a.txt"), then = new Date(Date.now() - 60_000);
  fs.utimesSync(file, then, then);
  git(project, "update-index", "--refresh");
  commit("changed\n");
  const was = head();
  put(project, { "a.txt": "x\n" });
  fs.utimesSync(file, then, then);
  await assert.rejects(merge(), { code: "merge_open" });
  assert.deepEqual([read(project, "a.txt"), head()], ["x\n", was]);
});

test("Windows worktree transfer keeps the project's line endings and real conflicts", { skip: process.platform !== "win32" || withGit.skip }, async (t) => {
  const { project, copies } = place(t, { "a.txt": "one\ntwo\nthree\nfour\n" });
  git(project, "config", "core.autocrlf", "true");
  const { id, folder } = await copies.make(project, "work", undefined, undefined, { carry: true });
  const compare = async () => (await copies.changed(copies.get(id))).found[0];
  put(folder, { "a.txt": "mine\r\ntwo\r\nthree\r\nfour\r\n" });
  put(project, { "a.txt": "one\ntwo\nthree\ntheirs\n" });
  assert.equal((await compare()).joined, "mine\ntwo\nthree\ntheirs\n");
  put(project, { "a.txt": "theirs\ntwo\nthree\nfour\n" });
  assert.equal((await compare()).how, "clash");
  put(project, { "a.txt": "one\ntwo\r\nthree\nfour\n" });
  assert.equal((await compare()).how, "clash");
});

test("Windows keeps an edit with the same size and timestamp when cleaning up a worktree", { skip: process.platform !== "win32" || withGit.skip }, async (t) => {
  const { project, copies, clear, lost } = place(t);
  const { id, folder } = await copies.make(project, "work");
  const file = path.join(folder, "a.txt"), then = new Date(Date.now() - 60_000);
  put(folder, { "a.txt": "old\n" });
  fs.utimesSync(file, then, then);
  git(folder, "add", "a.txt");
  git(folder, "commit", "-qm", "old");
  put(folder, { "a.txt": "new\n" });
  fs.utimesSync(file, then, then);
  assert.equal(git(project, "show", "consens/work:a.txt"), "old");
  assert.deepEqual((await lost(id)).rest, [{ name: "a.txt", gone: false, bytes: 4 }]);
  assert.equal((await clear(id)).gone, undefined);
  assert.equal(read(folder, "a.txt"), "new\n");
});
