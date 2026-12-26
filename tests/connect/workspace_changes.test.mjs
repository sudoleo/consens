/** What an answer changed in the workspace (app/services/workspace_vm/changes), run as the server sends it there. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { build } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const built = await build({ entryPoints: [path.join(ROOT, "app/services/workspace_vm/changes/main.mjs")], bundle: true, write: false, platform: "node", format: "esm", target: "node22" });
const PROGRAM = built.outputFiles[0].text;

function workspace(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "consens-workspace-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const roots = { chat: path.join(home, "chats", "report-abc123"), repos: path.join(home, "repos") };
  const base = path.join(home, ".local", "share", "consens", "changes");
  fs.mkdirSync(roots.chat, { recursive: true });
  const ask = (request) => {
    const done = spawnSync(process.execPath, ["--input-type=module", "-"], { input: `globalThis.request=${JSON.stringify({ base, chat: "a1", roots, ...request })};\n${PROGRAM}`, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  };
  const one = {
    home, roots, base, ask,
    put: (name, text, where = roots.chat) => { fs.mkdirSync(path.dirname(path.join(where, name)), { recursive: true }); fs.writeFileSync(path.join(where, name), text); },
    text: (name, where = roots.chat) => fs.readFileSync(path.join(where, name), "utf8"),
    begin: (turn, more = {}) => ask({ do: "begin", turn, ...more }),
    end: (turn, more = {}) => ask({ do: "end", turn, ...more }).find((line) => "changes" in line)?.changes,
    undo: (turn, back = true, paths = null, more = {}) => ask({ do: "undo", turn, back, paths, ...more }).at(-1),
  };
  return one;
}
const git = (dir, ...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", "-c", "init.defaultBranch=main", "-C", dir, ...args], { encoding: "utf8" });
const brief = (changes) => changes.files.map(({ path: name, kind, added, removed }) => `${kind} ${name} +${added} -${removed}`);

test("a message's changes are listed with their lines, whoever wrote them, and go back and come again", (t) => {
  const at = workspace(t);
  at.put("a.txt", "one\ntwo\n");
  at.put("old.txt", "x\n");
  at.put("name.txt", "same\n");
  assert.deepEqual(at.begin("t1"), [{ ready: true }]);
  at.put("a.txt", "one\n2\n");
  at.put("sub/new.txt", "hello\n");
  fs.rmSync(path.join(at.roots.chat, "old.txt"));
  fs.renameSync(path.join(at.roots.chat, "name.txt"), path.join(at.roots.chat, "named.txt"));
  at.put("node_modules/x/index.js", "1");
  at.put("pic.bin", Buffer.from([0, 1, 2]));
  const changes = at.end("t1");
  assert.deepEqual(brief(changes), ["changed a.txt +1 -1", "deleted name.txt +0 -1", "added named.txt +1 -0", "deleted old.txt +0 -1", "added pic.bin +0 -0", "added sub/new.txt +1 -0"]);
  assert.equal(changes.project, false);
  assert.ok(changes.files.every((file) => file.undo));
  assert.deepEqual(changes.lines[0].lines, [[" ", "one"], ["-", "two"], ["+", "2"]]);
  assert.equal(changes.lines[4], null);
  assert.equal(changes.files[4].lines, false);
  assert.ok(!fs.existsSync(path.join(at.base, "chats", "a1", "copies")), "no copies are left behind");

  assert.ok(at.undo("t1").files.every(({ back, why }) => back && !why));
  assert.equal(at.text("a.txt"), "one\ntwo\n");
  assert.equal(at.text("old.txt"), "x\n");
  assert.ok(!fs.existsSync(path.join(at.roots.chat, "sub")));
  assert.deepEqual(at.undo("t1", false, ["sub/new.txt"]).files, [{ path: "sub/new.txt", back: false }]);
  assert.equal(at.text("sub/new.txt"), "hello\n");
});

test("what the user changed since stays, or keeps its part", (t) => {
  const at = workspace(t);
  at.put("both.txt", "1\n2\n3\n4\n5\n6\n7\n8\n");
  at.put("same.txt", "a\n");
  at.begin("t1");
  at.put("both.txt", "1\nTWO\n3\n4\n5\n6\n7\n8\n");
  at.put("same.txt", "b\n");
  at.end("t1");
  at.put("both.txt", "1\nTWO\n3\n4\n5\n6\n7\nEIGHT\n");
  at.put("same.txt", "c\n");
  assert.deepEqual(at.undo("t1").files, [{ path: "both.txt", back: true }, { path: "same.txt", back: false, why: "changed" }]);
  assert.equal(at.text("both.txt"), "1\n2\n3\n4\n5\n6\n7\nEIGHT\n");
  assert.equal(at.text("same.txt"), "c\n");
});

test("a repository beside the chat's folder: what git has needs no copy, and what came with it is no change", (t) => {
  const at = workspace(t);
  const source = path.join(at.home, "source");
  at.put("app.js", "a\nb\n", source);
  at.put("AGENTS.md", "rules\n", source);
  at.put("gone.js", "x\n", source);
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-qm", "one");
  at.begin("t1");
  fs.mkdirSync(at.roots.repos, { recursive: true });
  const repo = path.join(at.roots.repos, "shop");
  execFileSync("git", ["clone", "-q", source, repo]);
  at.put("app.js", "a\nB\n", repo);
  at.put("AGENTS.md", "rules\nmore\n", repo);
  at.put("new.js", "n\n", repo);
  fs.rmSync(path.join(repo, "gone.js"));
  const first = at.end("t1");
  assert.deepEqual(brief(first), ["changed ~/repos/shop/AGENTS.md +1 -0", "changed ~/repos/shop/app.js +1 -1", "deleted ~/repos/shop/gone.js +0 -1", "added ~/repos/shop/new.js +1 -0"]);
  assert.ok(first.files.every((file) => file.undo));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "two");

  at.begin("t2");
  at.put("app.js", "a\nB\nc\n", repo);
  git(repo, "commit", "-qam", "three");
  assert.deepEqual(brief(at.end("t2")), ["changed ~/repos/shop/app.js +1 -0"], "a commit hides nothing");
  assert.deepEqual(at.undo("t2").files, [{ path: "~/repos/shop/app.js", back: true }]);
  assert.equal(at.text("app.js", repo), "a\nB\n");
  assert.deepEqual(at.undo("t1", true, ["~/repos/shop/gone.js"]).files, [{ path: "~/repos/shop/gone.js", back: true }]);
  assert.equal(at.text("gone.js", repo), "x\n");
  fs.rmSync(repo, { recursive: true });
  assert.deepEqual(at.undo("t1"), { code: "folder_gone" });
});

test("a clone in the chat's own folder shows only what was changed in it", (t) => {
  const at = workspace(t);
  const source = path.join(at.home, "source");
  // The Linux workspace checks out the same LF bytes that git stores.
  at.put(".gitattributes", "*.js text eol=lf\n", source);
  at.put("a/b.js", "1\n", source);
  git(source, "init", "-q");
  git(source, "add", "-A");
  git(source, "commit", "-qm", "one");
  at.begin("t1");
  execFileSync("git", ["clone", "-q", source, path.join(at.roots.chat, "shop")]);
  assert.equal(at.end("t1"), null, "a clone alone is no change");
  at.begin("t2");
  at.put("shop/a/b.js", "2\n");
  const changes = at.end("t2");
  assert.deepEqual([brief(changes), changes.project], [["changed shop/a/b.js +1 -1"], true]);
  at.begin("t3");
  at.put("make.py", "1\n");
  assert.equal(at.end("t3").project, false, "a script beside it");
  at.begin("t4");
  fs.rmSync(path.join(at.roots.chat, "shop"), { recursive: true });
  assert.equal(at.end("t4").project, true, "a project that is gone was one");
  at.put("a.txt", "1\n", path.join(at.roots.repos, "plain"));
  at.begin("t5");
  at.put("a.txt", "2\n", path.join(at.roots.repos, "plain"));
  assert.equal(at.end("t5").project, true, "what lies in ~/repos is one, with git or not");
});

test("a message that broke off is told with the next one, unless another chat worked in between", (t) => {
  const at = workspace(t);
  at.begin("t1");
  at.put("a.txt", "1\n");
  const [left, ready] = at.begin("t2");
  assert.equal(left.left, "t1");
  assert.deepEqual(brief(left.changes), ["added a.txt +1 -0"]);
  assert.deepEqual(ready, { ready: true });
  at.put("b.txt", "1\n");
  at.begin("x1", { chat: "b2" });
  assert.deepEqual(at.begin("t3"), [{ ready: true }]);
  assert.deepEqual(at.undo("t1").files, [{ path: "a.txt", back: true }]);
});

test("a message that changed nothing leaves nothing, and a renamed folder is still the chat's", (t) => {
  const at = workspace(t);
  at.put("a.txt", "1\n");
  at.begin("t1");
  assert.equal(at.ask({ do: "end", turn: "t1", drop: true }).length, 0);
  at.begin("t2");
  assert.equal(at.end("t2"), null);
  at.begin("t3");
  at.put("a.txt", "2\n");
  at.end("t3");
  const moved = path.join(at.home, "chats", "another-abc123");
  fs.renameSync(at.roots.chat, moved);
  assert.deepEqual(at.undo("t3", true, null, { roots: { ...at.roots, chat: moved } }).files, [{ path: "a.txt", back: true }]);
  assert.equal(at.text("a.txt", moved), "1\n");
  assert.deepEqual(at.undo("nothing"), { code: "undo_gone" });
});

test("the program the server sends is built from these sources", () => {
  const done = spawnSync(process.execPath, [path.join(ROOT, "scripts", "build_workspace.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
});
