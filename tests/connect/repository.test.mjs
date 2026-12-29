import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";

import { Pulls, checksOf, hosted } from "../../connect/pulls.mjs";
import { Repository } from "../../connect/repository.mjs";
import { granted, newChat, question, tempDir } from "./helpers.mjs";

const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.invalid", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.invalid" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8" }).trim();
const asked = (t, home) => { const tmp = tempDir(t); return new Repository({ home, tmp: () => tmp }); };

/** A project with a remote, on a branch of its own with one commit, one change and one new file. */
function project(t) {
  const home = tempDir(t), far = path.join(home, "far.git"), shop = path.join(home, "shop");
  git(home, "init", "-q", "--bare", "-b", "main", far);
  git(home, "init", "-q", "-b", "main", shop);
  put(path.join(shop, "src", "a.js"), "one\ntwo\nthree\n");
  put(path.join(shop, "src", "größe.js"), "alt\n");
  put(path.join(shop, "old.txt"), "stays\nas\nit\nis\n");
  put(path.join(shop, ".gitignore"), "dist/\n");
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "Anfang");
  git(shop, "remote", "add", "origin", far);
  git(shop, "push", "-q", "-u", "origin", "main");
  git(shop, "remote", "set-head", "origin", "main");
  git(shop, "switch", "-qc", "feat/preis");
  put(path.join(shop, "src", "a.js"), "one\nzwei\nthree\n");
  git(shop, "commit", "-qam", "Preis anzeigen");
  put(path.join(shop, "src", "größe.js"), "neu\n");
  put(path.join(shop, "neu datei.txt"), "x\ny\n");
  put(path.join(shop, "dist", "out.js"), "built\n");
  return { home, far, shop };
}
const first = async (repository, folder, more) => (await repository.state(folder, more)).repositories[0];

const plain = (files) => files.map(({ seen, ...file }) => { assert.match(seen, /^[0-9a-f]{64}$/); return file; });

test("a branch beside its main one: commits, what is open, and every line together", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home);
  const before = fs.readFileSync(path.join(shop, ".git", "index"));
  const found = await first(repository, shop);
  assert.deepEqual([found.branch, found.into, found.main, found.ahead, found.behind, found.unpushed, found.open, found.total, found.sum], ["feat/preis", "main", false, 1, 0, null, 2, 3, [4, 2]]);
  assert.deepEqual(found.commits.map(({ title }) => title), ["Preis anzeigen"]);
  assert.deepEqual(plain(found.files), [
    { path: "neu datei.txt", kind: "added", added: 2, removed: 0, lines: true, open: true },
    { path: "src/a.js", kind: "changed", added: 1, removed: 1, lines: true },
    { path: "src/größe.js", kind: "changed", added: 1, removed: 1, lines: true, open: true },
  ]);
  assert.deepEqual((await repository.lines(shop, { path: "src/a.js" })).lines, [[" ", "one"], ["-", "two"], ["+", "zwei"], [" ", "three"]]);
  assert.deepEqual((await repository.lines(shop, { path: "neu datei.txt" })).lines, [["+", "x"], ["+", "y"]]);
  const seen = found.files[1].seen;
  put(path.join(shop, "src", "a.js"), "one\ndrei\nthree\n");
  assert.notEqual((await first(repository, shop)).files[1].seen, seen, "other lines under the same counts");
  assert.deepEqual(fs.readFileSync(path.join(shop, ".git", "index")), before, "nothing of the repository is written");
  assert.deepEqual(fs.readdirSync(repository.tmp()), []);
});

test("the comparison follows the qualified target, including a changed default, and never substitutes another for an unknown one", async (t) => {
  const { home, shop } = project(t), repo = asked(t, home);
  git(shop, "tag", "main", "HEAD");
  git(shop, "tag", "feat/preis", "refs/heads/main");
  const initial = await first(repo, shop);
  assert.equal(initial.commit, git(shop, "rev-parse", "refs/heads/feat/preis").slice(0, 12));
  assert.deepEqual([initial.into, initial.ahead], ["main", 1]);
  git(shop, "update-ref", "refs/remotes/origin/next", "HEAD");
  git(shop, "remote", "set-head", "origin", "next");
  const next = await first(repo, shop);
  assert.deepEqual([next.into, next.ahead], ["next", 0]);
  assert.notEqual(next.basis, initial.basis);
  const target = await first(repo, shop, { into: () => "main" });
  assert.deepEqual([target.into, target.ahead], ["main", 1]);
  const unknown = await first(repo, shop, { into: () => "unfetched" });
  assert.deepEqual([unknown.unknown, unknown.into, unknown.ahead, unknown.total], [true, "", 0, 2]);
  git(shop, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/missing");
  assert.equal((await first(repo, shop)).unknown, true);
});

async function movingComparison(t) {
  const { server, app, browser, project: shop, folder } = await granted(t);
  git(shop, "init", "-q", "-b", "main");
  git(shop, "commit", "--allow-empty", "-qm", "base");
  git(shop, "remote", "add", "origin", "https://github.com/a/b");
  git(shop, "switch", "-qc", "feature");
  put(path.join(shop, "one.txt"), "one\n");
  git(shop, "add", "one.txt");
  git(shop, "commit", "-qm", "one");
  git(shop, "branch", "release");
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  const stand = async () => (await browser.send(server, `POST /agent/chats/${chat}/git`, {})).json.repositories;
  const { repository, pulls } = app.api;
  const view = repository.view.bind(repository);
  const before = (await stand())[0];
  const between = (change) => {
    let calls = 0;
    repository.view = (...args) => {
      change(++calls);
      return view(...args);
    };
    return () => calls;
  };
  return { app, shop, folder, stand, repository, pulls, before, between };
}

test("a commit between status and verification replaces the comparison and its files", async (t) => {
  const { shop, stand, before, between } = await movingComparison(t);
  const calls = between(n => {
    if (n !== 1) return;
    put(path.join(shop, "two.txt"), "two\n");
    git(shop, "add", "two.txt");
    git(shop, "commit", "-qm", "two");
  });
  const [after] = await stand();
  assert.equal(calls(), 2);
  assert.notEqual(after.basis, before.basis);
  assert.equal(after.commit, git(shop, "rev-parse", "HEAD").slice(0, 12));
  assert.equal(after.ahead, 2);
  assert.deepEqual(after.files.map(file => file.path), ["one.txt", "two.txt"]);
  assert.notEqual(after.files[0].seen, before.files[0].seen);
});

test("a newly known PR target replaces the counts and files from the default branch", async (t) => {
  const { pulls, stand, before, between } = await movingComparison(t);
  assert.deepEqual([before.into, before.ahead, before.total], ["main", 1, 1]);
  const pull = { state: "open", number: 7, into: "release" };
  const calls = between(() => { pulls.kept = () => pull; });
  const [after] = await stand();
  assert.equal(calls(), 2);
  assert.notEqual(after.basis, before.basis);
  assert.deepEqual([after.into, after.ahead, after.files, after.pull], ["release", 0, [], pull]);
});

test("a second change exposes only the folder and retry state", async (t) => {
  const { pulls, stand, between } = await movingComparison(t);
  const calls = between(n => { pulls.into = () => n === 1 ? "release" : "main"; });
  assert.deepEqual(await stand(), [{ folder: "", basisChanged: true }]);
  assert.equal(calls(), 2);
});

test("a failed retry and a failed initial read both stay unreadable", async (t) => {
  const { pulls, repository, stand, between } = await movingComparison(t);
  const calls = between(() => {
    pulls.into = () => "release";
    repository.one = async () => null;
  });
  assert.deepEqual(await stand(), [{ folder: "", unreadable: true }]);
  assert.deepEqual(await stand(), [{ folder: "", unreadable: true }]);
  assert.equal(calls(), 1);
});

test("a change cannot trigger another read after the project is withdrawn", async (t) => {
  const { app, folder, pulls, repository, stand, between } = await movingComparison(t);
  const read = t.mock.method(repository, "one");
  between(() => {
    pulls.into = () => "release";
    app.access.removeFolder(folder);
  });
  assert.deepEqual(await stand(), []);
  assert.equal(read.mock.callCount(), 1);
});

test("a delayed pull lookup cannot follow the previous branch into detached HEAD", async (t) => {
  const { server, app, browser, project: shop, folder } = await granted(t);
  const chat = await newChat(server), at = `/agent/chats/${chat}/git`;
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  git(shop, "init", "-q", "-b", "main");
  git(shop, "commit", "--allow-empty", "-qm", "base");
  git(shop, "remote", "add", "origin", "https://github.com/a/b");
  git(shop, "switch", "-qc", "feature");
  put(path.join(shop, "one.txt"), "one\n");
  git(shop, "add", "one.txt");
  git(shop, "commit", "-qm", "one");
  git(shop, "tag", "feature", "refs/heads/main");
  const start = Promise.withResolvers(), answer = Promise.withResolvers();
  let calls = 0;
  app.api.pulls.asks = () => true;
  app.api.pulls.of = async () => { calls += 1; start.resolve(); return answer.promise; };
  const stand = async () => (await browser.send(server, `POST ${at}`, {})).json.repositories[0];
  const before = await stand();
  assert.deepEqual([before.branch, before.ahead, before.total], ["feature", 1, 1]);
  const request = () => browser.send(server, `POST ${at}/pull`, { basis: before.basis, refresh: true });
  const pending = request();
  await start.promise;
  git(shop, "switch", "-q", "--detach", "refs/heads/main");
  answer.resolve({ number: 7, state: "open", into: "main" });
  assert.deepEqual((await pending).json, { basisChanged: true, pull: null });
  const after = await stand();
  assert.deepEqual([after.branch, after.ahead, after.total, after.pull, after.asks], ["", 0, 0, undefined, undefined]);
  assert.equal((await request()).json.basisChanged, true);
  assert.equal(calls, 1);

  git(shop, "switch", "-q", "-c", "another", "refs/heads/feature");
  git(shop, "branch", "release", "HEAD");
  const current = await stand();
  const target = { number: 8, state: "open", into: "release" };
  app.api.pulls.of = async () => {
    app.api.pulls.kept = () => target;
    return target;
  };
  assert.deepEqual((await browser.send(server, `POST ${at}/pull`, { basis: current.basis })).json, { basisChanged: true, pull: null });
  const rebased = await stand();
  assert.deepEqual([rebased.into, rebased.ahead, rebased.total, rebased.pull], ["release", 0, 0, target]);
  assert.equal((await browser.send(server, `POST ${at}/lines`, { path: "one.txt", seen: current.files[0].seen })).status, 404);

  app.api.pulls.of = async () => {
    git(shop, "commit", "--allow-empty", "-qm", "another change");
    return { number: 7, state: "open", into: "main" };
  };
  const choice = await browser.send(server, `POST ${at}/pull`, { basis: rebased.basis, number: 7 });
  assert.deepEqual(choice.json, { basisChanged: true, pull: null });
});

test("a change of the same length in the second it was committed in is seen", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home), file = path.join(shop, "src", "größe.js"), second = new Date("2026-12-25T10:00:00Z");
  git(shop, "add", ".");
  fs.utimesSync(file, second, second);
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "alles");
  put(file, "alt\n");
  for (const one of [file, path.join(shop, ".git", "index")]) fs.utimesSync(one, second, second);
  assert.equal((await first(repository, shop)).open, 1);
});

test("a file where a folder was hides nothing of the project", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home);
  fs.rmSync(path.join(shop, "src"), { recursive: true });
  put(path.join(shop, "src"), "eine Datei\n");
  assert.deepEqual((await first(repository, shop)).files.map(({ path: name, kind }) => [name, kind]), [["neu datei.txt", "added"], ["src", "added"], ["src/a.js", "deleted"], ["src/größe.js", "deleted"]]);
  assert.deepEqual((await repository.lines(shop, { path: "src/größe.js" })).lines, [["-", "alt"]]);
});

test("line ends that Git writes into the folder and does not keep are no change, new ones are", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home), lines = async (folder, name) => (await repository.lines(folder, { path: name })).lines;
  git(shop, "config", "core.autocrlf", "true");
  put(path.join(shop, "src", "a.js"), "one\r\ndrei\r\nthree\r\n");
  const changed = [[" ", "one"], ["-", "two"], ["+", "drei"], [" ", "three"]];
  const { added, removed } = (await first(repository, shop)).files.find((file) => file.path === "src/a.js");
  assert.deepEqual([added, removed], [1, 1]);
  assert.deepEqual([await lines(shop, "src/a.js"), await lines(path.join(shop, "src"), "a.js")], [changed, changed]);
  git(shop, "config", "core.autocrlf", "false");
  assert.equal((await lines(shop, "src/a.js")).length, 6);
});

test("pushed, behind, on the main branch, detached, and with nothing committed", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home);
  git(shop, "push", "-q", "-u", "origin", "feat/preis");
  assert.equal((await first(repository, shop)).unpushed, 0);
  assert.equal((await repository.origin(shop)).branch, "feat/preis");
  git(shop, "remote", "add", "upstream", "https://github.com/a/b");
  assert.equal((await repository.origin(shop)).address, "https://github.com/a/b");
  git(shop, "remote", "remove", "upstream");
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "Größe");
  assert.deepEqual([(await first(repository, shop)).unpushed, (await first(repository, shop)).open], [1, 0]);
  git(shop, "switch", "-q", "main");
  put(path.join(shop, "x"), "1\n");
  git(shop, "add", "x");
  git(shop, "commit", "-qm", "x");
  const main = await first(repository, shop);
  assert.equal(await repository.origin(shop), null, "the main branch goes nowhere else");
  assert.deepEqual([main.branch, main.into, main.main, main.ahead, main.unpushed, main.files.map(({ path: name }) => name)], ["main", "main", true, 1, 1, ["x"]]);
  git(shop, "push", "-q");
  git(shop, "pack-refs", "--all");
  git(shop, "switch", "-q", "feat/preis");
  assert.deepEqual([(await first(repository, shop)).ahead, (await first(repository, shop)).behind], [2, 1]);
  git(shop, "switch", "-q", "--detach");
  assert.deepEqual([(await first(repository, shop)).branch, (await first(repository, shop)).ahead], ["", 2]);
  const fresh = path.join(home, "fresh");
  git(home, "init", "-q", "-b", "main", fresh);
  put(path.join(fresh, "a"), "1\n");
  git(fresh, "add", "a");
  const found = await first(repository, fresh);
  assert.deepEqual([found.branch, found.into, plain(found.files)], ["main", "", [{ path: "a", kind: "added", added: 1, removed: 0, lines: true, open: true }]]);
});

test("a worktree, a folder within, one with several repositories, and none", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home);
  const beside = path.join(home, "beside");
  git(shop, "worktree", "add", "-q", "-b", "feat/zwei", beside, "main");
  put(path.join(beside, "z"), "1\n");
  const tree = await first(repository, beside);
  assert.deepEqual([tree.branch, tree.files.map(({ path: name }) => name)], ["feat/zwei", ["z"]]);
  const within = await first(repository, path.join(shop, "src"));
  assert.deepEqual(within.files.map(({ path: name }) => name), ["a.js", "größe.js"], "only what lies in the folder the chat works in");
  assert.deepEqual((await repository.lines(path.join(shop, "src"), { path: "a.js" })).lines.length, 4);
  // As a chat gets its folder (places.mjs realFolder). Windows can have a short name in the path to its temporary files.
  const work = path.join(fs.realpathSync.native(home), "work");
  for (const name of ["api", "web"]) git(home, "init", "-q", "-b", name, path.join(work, name));
  put(path.join(work, "api", "a"), "1\n");
  const several = (await repository.state(work)).repositories;
  assert.deepEqual(several.map(({ folder, branch, total }) => [folder, branch, total]), [["api", "api", 1], ["web", "web", 0]]);
  assert.deepEqual((await repository.lines(work, { repository: "api", path: "a" })).lines, [["+", "1"]]);
  assert.equal(await repository.lines(work, { repository: "../shop", path: "old.txt" }), null);
  assert.deepEqual((await repository.state(tempDir(t))).repositories, []);
  assert.deepEqual(await new Repository({ git: "", tmp: () => "" }).state(shop), { repositories: [], missing: "git" });
});

test("a folder within a repository tells only of what was done in it", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home);
  put(path.join(shop, "other", "b.js"), "1\n");
  git(shop, "add", "other");
  git(shop, "commit", "-qm", "Etwas daneben");
  assert.deepEqual((await first(repository, shop)).commits.length, 2);
  const within = await first(repository, path.join(shop, "src"));
  assert.deepEqual([within.ahead, within.commits.map(({ title }) => title)], [1, ["Preis anzeigen"]]);
  git(shop, "push", "-q", "-u", "origin", "feat/preis");
  put(path.join(shop, "other", "b.js"), "2\n");
  git(shop, "add", "other");
  git(shop, "commit", "-qm", "Noch etwas daneben");
  assert.deepEqual([(await first(repository, shop)).unpushed, (await first(repository, path.join(shop, "src"))).unpushed], [1, 0]);
  git(shop, "stash", "-q");
  git(shop, "switch", "-q", "main");
  put(path.join(shop, "old.txt"), "x\n");
  git(shop, "commit", "-qam", "Auf dem Hauptbranch");
  git(shop, "push", "-q");
  git(shop, "switch", "-q", "feat/preis");
  assert.deepEqual([(await first(repository, shop)).behind, (await first(repository, path.join(shop, "src"))).behind], [1, 0]);
});

test("only the state that belongs to a folder is read", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home);
  const reads = async (folder) => { const [found] = (await repository.state(folder)).repositories; return Boolean(found) && !found.unreadable; };
  const other = path.join(home, "other"), state = path.join(shop, ".git");
  put(path.join(other, "src", "a.js"), "x\n");
  put(path.join(other, ".git"), `gitdir: ${state}\n`);
  assert.equal(await reads(other), false);
  assert.equal(await repository.lines(other, { path: "src/a.js" }), null);
  assert.equal(await repository.origin(other), null);
  fs.rmSync(path.join(other, ".git"));
  git(home, "init", "-q", "-b", "main", other);
  assert.equal(await reads(other), true);
  put(path.join(other, ".git", "commondir"), `${state}\n`);
  assert.equal(await reads(other), false);
  fs.rmSync(path.join(other, ".git", "commondir"));
  put(path.join(other, ".git", "objects", "info", "alternates"), `${path.join(state, "objects")}\n`);
  assert.equal(await reads(other), false);
  fs.rmSync(path.join(other, ".git", "objects", "info", "alternates"));
  if (process.platform !== "win32") {
    fs.rmSync(path.join(other, ".git", "objects", "pack"), { recursive: true, force: true });
    fs.symlinkSync(path.join(state, "objects", "pack"), path.join(other, ".git", "objects", "pack"));
    assert.equal(await reads(other), false);
    fs.rmSync(path.join(other, ".git"), { recursive: true });
    fs.symlinkSync(state, path.join(other, ".git"));
    assert.equal(await reads(other), false);
  }
  // A submodule's state lies in the repository around it, and says so.
  git(shop, "-c", "protocol.file.allow=always", "submodule", "add", "-q", path.join(home, "far.git"), "part");
  assert.equal(await reads(path.join(shop, "part")), true);
  assert.equal(await reads(shop), true);
});

test("the short name of a copy and the long name of its submodule give the same relative indexes", async (t) => {
  const { home, shop, far } = project(t);
  const repository = asked(t, home);
  git(shop, "-c", "protocol.file.allow=always", "submodule", "add", "-q", far, "part");
  const known = [".git", path.join("part", ".git")];
  const full = fs.realpathSync.native(shop);
  const expected = await repository.indexState(full, known);
  assert.deepEqual(expected?.indexes, [path.join(".git", "index"), path.join(".git", "modules", "part", "index")]);
  assert.equal(await repository.indexState(path.join(full, "part"), [".git"]), null);

  const short = path.join(home, "SHOP~1");
  fs.symlinkSync(full, short, "junction");
  assert.equal(await repository.indexState(short, known), null);
  // Model an 8.3 alias on any disk: only the native resolver expands the short prefix.
  const resolve = fs.realpathSync;
  t.mock.method(fs, "realpathSync", (file, ...args) =>
    file === short || file.startsWith(short + path.sep) ? file : resolve(file, ...args));
  assert.deepEqual(await repository.indexState(short, known), expected);
});

test("a moved file, a deleted one, a clash, and a file that holds keys", async (t) => {
  const { home, shop } = project(t);
  const repository = asked(t, home);
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "alles");
  git(shop, "mv", "old.txt", "moved.txt");
  put(path.join(shop, "moved.txt"), "stays\nas\nit\nwas\n");
  fs.rmSync(path.join(shop, "neu datei.txt"));
  put(path.join(shop, ".env"), "KEY=1\n");
  const by = new Map((await first(repository, shop)).files.map((file) => [file.path, file]));
  assert.deepEqual(plain([by.get("moved.txt")])[0], { path: "moved.txt", kind: "changed", added: 1, removed: 1, from: "old.txt", lines: true, open: true });
  assert.equal((await repository.lines(shop, { path: "moved.txt", from: "old.txt" })).lines.length, 5);
  assert.equal(by.has("neu datei.txt"), false, "it never was on the main branch");
  assert.equal(by.get(".env").lines, false);
  assert.equal(await repository.lines(shop, { path: ".env" }), null);
  assert.equal(await repository.lines(shop, { path: "../far.git/HEAD" }), null);
  assert.equal(await repository.lines(shop, { path: ".git/config" }), null);
  put(path.join(shop, "infra", ".aws", "config"), "region=x\n");
  assert.equal((await first(repository, shop)).files.find(({ path: name }) => name === "infra/.aws/config").lines, false);
  assert.equal(await repository.lines(shop, { path: "infra/.aws/config" }), null);
  assert.equal(await repository.lines(shop, { path: "infra/config", from: "infra/.aws/config" }), null);
  fs.rmSync(path.join(shop, "infra"), { recursive: true });
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "mehr");
  git(shop, "switch", "-q", "main");
  put(path.join(shop, "src", "a.js"), "one\nzwo\nthree\n");
  git(shop, "commit", "-qam", "anders");
  assert.throws(() => git(shop, "merge", "feat/preis"));
  assert.equal((await first(repository, shop)).files.find(({ path: name }) => name === "src/a.js").clash, true);
});

test("the settings and attributes of a repository start no program", { skip: process.platform === "win32" }, async (t) => {
  const { home, shop } = project(t);
  const mark = path.join(home, "ran"), program = path.join(home, "program.sh");
  fs.writeFileSync(program, `#!/bin/sh\ntouch ${mark}\ncat\n`, { mode: 0o755 });
  put(path.join(shop, ".gitattributes"), "* filter=own diff=own\n");
  for (const [key, value] of [["filter.own.clean", program], ["filter.own.smudge", program], ["filter.own.process", program], ["filter.own.required", "true"], ["diff.own.textconv", program], ["diff.own.command", program], ["diff.external", program], ["core.fsmonitor", program], ["core.pager", program], ["log.showSignature", "true"], ["gpg.program", program], ["include.path", path.join(home, "more")]]) git(shop, "config", key, value);
  fs.rmSync(mark, { force: true });
  assert.throws(() => git(shop, "status"));
  assert.ok(fs.existsSync(mark), "Git itself would run them");
  fs.rmSync(mark);
  const repository = asked(t, home);
  assert.equal((await first(repository, shop)).total, 4);
  await repository.lines(shop, { path: "src/a.js" });
  assert.equal(fs.existsSync(mark), false);
  // The person's own settings name such programs too, and a repository can choose among them.
  for (const key of git(shop, "config", "--local", "--name-only", "--get-regexp", "^(filter|diff|gpg|core\\.(fsmonitor|pager)|log|include)\\.").split("\n")) git(shop, "config", "--unset-all", key);
  const own = path.join(home, "own.gitconfig");
  for (const [key, value] of [["filter.own.clean", program], ["filter.own.smudge", program], ["filter.own.required", "true"], ["diff.own.textconv", program], ["diff.own.command", program]]) git(home, "config", "--file", own, key, value);
  fs.writeFileSync(path.join(home, "git"), `#!/bin/sh\nGIT_CONFIG_GLOBAL=${own} exec ${repository.program} "$@"\n`, { mode: 0o755 });
  repository.git = path.join(home, "git");
  put(path.join(shop, "src", "a.js"), "one\ndrei\nthree\n");
  put(path.join(shop, ".git", "info", "attributes"), "src/a.js filter=own");
  const found = await first(repository, shop);
  assert.deepEqual([found.total, found.files.find(({ path: name }) => name === "src/a.js").added], [4, 1]);
  await repository.lines(shop, { path: "src/a.js" });
  await repository.changed(shop, "", [{ path: "src/a.js" }]);
  assert.equal(fs.existsSync(mark), false);
});

test("a repository within another is only named, whatever its settings and the person's say", { skip: process.platform === "win32" }, async (t) => {
  const { home, shop } = project(t);
  const mark = path.join(home, "ran"), program = path.join(home, "program.sh"), inner = path.join(shop, "inner");
  fs.writeFileSync(program, `#!/bin/sh\ntouch ${mark}\ncat\n`, { mode: 0o755 });
  put(path.join(inner, "part.txt"), "part\n");
  git(inner, "init", "-q", "-b", "main");
  git(inner, "add", ".");
  git(inner, "commit", "-qm", "part");
  put(path.join(inner, ".git", "info", "attributes"), "* filter=own diff=own\n");
  for (const [key, value] of [["filter.own.clean", program], ["diff.own.textconv", program], ["diff.own.command", program], ["core.fsmonitor", program]]) git(inner, "config", key, value);
  git(shop, "add", "inner");
  git(shop, "commit", "-qm", "with a part");
  git(inner, "commit", "-q", "--allow-empty", "-m", "further");
  put(path.join(inner, "part.txt"), "PART\n");
  put(path.join(shop, ".gitmodules"), '[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n\tignore = none\n');
  const repository = asked(t, home);
  const own = path.join(home, "own.gitconfig");
  for (const [key, value] of [["diff.submodule", "diff"], ["status.submoduleSummary", "true"], ["diff.ignoreSubmodules", "none"], ["submodule.recurse", "true"]]) git(home, "config", "--file", own, key, value);
  fs.writeFileSync(path.join(home, "git"), `#!/bin/sh\nGIT_CONFIG_GLOBAL=${own} exec ${repository.program} "$@"\n`, { mode: 0o755 });
  repository.git = path.join(home, "git");
  fs.rmSync(mark, { force: true });
  const found = await first(repository, shop);
  assert.ok(found.files.some(({ path: name }) => name === "inner"));
  await repository.changed(shop, "", [{ path: "inner" }, { path: "src/a.js" }]);
  await repository.lines(shop, { path: "inner" });
  assert.equal(await repository.alone(shop, [], shop, [".git"]), null);
  assert.equal(fs.existsSync(mark), false);
  git(shop, "status");
  assert.ok(fs.existsSync(mark), "Git itself would run them");
});

test("an address becomes a repository GitHub's program knows, or none", () => {
  for (const address of ["https://github.com/a/b.git", "https://token@github.com/a/b", "git@github.com:a/b.git", "ssh://git@ssh.github.com:443/a/b.git", "ssh://git@github.com/a/b/"]) assert.deepEqual(hosted(address), { host: "github.com", name: "a/b" }, address);
  assert.deepEqual(hosted("git@git.firma.example:team/app.git"), { host: "git.firma.example", name: "team/app" });
  for (const address of ["", "/srv/a/b.git", "../b", "C:/a/b", "https://gitlab.com/a/b", "https://github.com/a", "https://github.com/../b", "https://github.com/-a/b", "file:///a/b"]) assert.equal(hosted(address), null, address);
});

test("the checks of a pull request: only the newest run of each counts", () => {
  const run = (name, status, conclusion, startedAt = "2026-01-01T10:00:00Z") => ({ name, status, conclusion, startedAt, workflowName: "CI", detailsUrl: `https://github.com/a/b/${name}` });
  assert.deepEqual(checksOf([run("test", "COMPLETED", "FAILURE"), run("test", "COMPLETED", "SUCCESS", "2026-01-01T11:00:00Z"), run("lint", "COMPLETED", "FAILURE"), run("e2e", "IN_PROGRESS", ""), run("skip", "COMPLETED", "SKIPPED"), { context: "deploy", state: "PENDING", targetUrl: "javascript:1" }]),
    { total: 5, open: 2, failed: 1, cancelled: 0, unclear: 0, names: [{ name: "lint", url: "https://github.com/a/b/lint" }] });
  assert.deepEqual(checksOf(null), { total: 0, open: 0, failed: 0, cancelled: 0, unclear: 0, names: [] });
});

test("equal line counts, file size and time still distinguish two commits and a vanished new file", async (t) => {
  const { home, shop } = project(t), repo = asked(t, home);
  const file = path.join(shop, "src", "a.js"), time = new Date("2026-03-01T10:00:00Z");
  fs.utimesSync(file, time, time);
  const before = await first(repo, shop);
  put(file, "one\ndrei\nthree\n");
  git(shop, "commit", "-qm", "Drei", "--", "src/a.js");
  fs.utimesSync(file, time, time);
  const after = await first(repo, shop);
  assert.deepEqual([before.files[1].added, before.files[1].removed, after.files[1].added, after.files[1].removed], [1, 1, 1, 1]);
  assert.notEqual(before.files[1].seen, after.files[1].seen);
  assert.equal(await repo.lines(shop, before.files[1]), null);
  assert.deepEqual((await repo.lines(shop, after.files[1])).lines[2], ["+", "drei"]);
  fs.unlinkSync(path.join(shop, after.files[0].path));
  assert.deepEqual(await repo.lines(shop, after.files[0]), { missing: true });
  assert.deepEqual((await repo.lines(shop, after.files[1])).lines[2], ["+", "drei"]);
});

test("losing a new file between status and counting marks just that file missing", async (t) => {
  const { home, shop } = project(t), repo = asked(t, home);
  const inside = repo.inside.bind(repo);
  repo.inside = (folder, work) => inside(folder, (ask, about) => work(async (...args) => {
    const result = await ask(...args);
    if (args[0] === "status") fs.unlinkSync(path.join(shop, "neu datei.txt"));
    return result;
  }, about));
  const { files, sum } = await first(repo, shop);
  assert.deepEqual([files[0].path, files[0].missing, files[0].lines, files[1].lines, sum], ["neu datei.txt", true, false, true, [2, 2]]);
});

const checkRun = (startedAt, conclusion) => ({ name: "test", workflowName: "ci", status: "COMPLETED", startedAt, conclusion });

test("approval is neither a failure nor a pending job that may time out", () => {
  const approval = checkRun("2026-01-01T10:00:00Z", "ACTION_REQUIRED");
  const red = checkRun(approval.startedAt, "FAILURE");
  const pending = { ...red, startedAt: null, status: "QUEUED", conclusion: null };
  for (const runs of [[approval], [red, approval], [approval, pending], [pending, approval, red]]) {
    assert.deepEqual(checksOf(runs), { total: 1, open: 0, approval: 1, failed: 0, cancelled: 0, unclear: 0, names: [] });
  }
  const later = checkRun("2026-01-01T10:01:00Z", "FAILURE");
  assert.deepEqual(checksOf([approval, later]), checksOf([later]));
});

test("CI runs are ordered by instant across offsets and the same instant is not a tiebreaker", () => {
  const older = checkRun("2026-01-01T10:00:00+02:00", "FAILURE");
  const newer = checkRun("2026-01-01T09:30:00Z", "SUCCESS");
  const same = checkRun("2026-01-01T08:00:00Z", "SUCCESS");
  for (const pair of [[older, newer], [newer, older], [older, same, newer], [newer, same, older]]) {
    assert.deepEqual(checksOf(pair), { total: 1, open: 0, failed: 0, cancelled: 0, unclear: 0, names: [] });
  }
  for (const other of [same, checkRun(older.startedAt, "SUCCESS"), checkRun(undefined, "SUCCESS"), checkRun("bad", "SUCCESS")]) {
    for (const pair of [[older, other], [other, older]]) {
      assert.deepEqual(checksOf(pair), { total: 1, open: 0, failed: 0, cancelled: 0, unclear: 1, names: [] });
    }
  }
});

test("cancelled runs replace earlier failures without inviting repairs, and a later success clears them", () => {
  const red = checkRun("2026-01-01T08:00:00Z", "FAILURE");
  const stopped = checkRun("2026-01-01T08:01:00Z", "CANCELLED");
  const green = checkRun("2026-01-01T08:02:00Z", "SUCCESS");
  for (const runs of [[stopped], [red, stopped], [stopped, red]]) {
    assert.deepEqual(checksOf(runs), { total: 1, open: 0, failed: 0, cancelled: 1, unclear: 0, names: [] });
  }
  assert.deepEqual(checksOf([green, stopped]), { total: 1, open: 0, failed: 0, cancelled: 0, unclear: 0, names: [] });
  assert.deepEqual(checksOf([stopped, { ...red, workflowName: "other" }]), { total: 2, open: 0, failed: 1, cancelled: 1, unclear: 0, names: [{ name: "test", url: "" }] });
});

test("simultaneous failures stay red and always choose the same job for logs", () => {
  const red = checkRun("2026-01-01T08:00:00Z", "FAILURE");
  const a = { ...red, detailsUrl: "https://github.com/x/a/actions/runs/1/job/2" };
  const b = { ...red, detailsUrl: "https://github.com/x/a/actions/runs/1/job/3" };
  const failed = { total: 1, open: 0, failed: 1, cancelled: 0, unclear: 0, names: [{ name: "test", url: a.detailsUrl }] };
  for (const runs of [[a, b], [b, a], [red, b, a], [a, a]]) assert.deepEqual(checksOf(runs), failed);
  assert.equal(checksOf([a, b, { ...red, conclusion: "CANCELLED" }]).unclear, 1);
});

test("a queued run with no start or gh's zero time keeps an earlier failure from triggering repair", () => {
  const red = checkRun("2026-01-01T08:00:00Z", "FAILURE");
  for (const startedAt of [null, "0001-01-01T00:00:00Z"]) {
    const queued = { ...red, status: "QUEUED", startedAt, conclusion: null };
    for (const runs of [[queued, red], [red, queued]]) {
      assert.deepEqual(checksOf(runs), { total: 1, open: 1, failed: 0, cancelled: 0, unclear: 0, names: [] });
    }
  }
  assert.equal(checksOf([checkRun(null, undefined)]).unclear, 1);
});

test("the failure list is stable before the limit and names are shortened only for display", () => {
  const runs = Array.from({ length: 12 }, (_, i) => ({ ...checkRun(null, "FAILURE"), name: "x".repeat(120) + i, detailsUrl: `https://github.com/x/${i}` }));
  const shown = checksOf(runs);
  assert.equal(shown.failed, 12);
  assert.equal(shown.names.length, 10);
  assert.deepEqual(checksOf(runs.reverse()), shown);
  const old = { context: "build", state: "FAILURE", createdAt: "2026-01-01T10:00:00+02:00" };
  assert.deepEqual(checksOf([{ ...old, state: "SUCCESS", createdAt: "2026-01-01T09:00:00Z" }, old]), { total: 1, open: 0, failed: 0, cancelled: 0, unclear: 0, names: [] });
});

/** A stand-in for `gh` that says what is in `answer.json` and notes how it was called. */
export function fakeGh(dir) {
  const program = path.join(dir, "gh");
  fs.writeFileSync(program, `#!${process.execPath}\nconst fs = require("fs");\nfs.appendFileSync(${JSON.stringify(path.join(dir, "asked"))}, JSON.stringify(process.argv.slice(2)) + "\\n");\ntry { process.stdout.write(fs.readFileSync(${JSON.stringify(path.join(dir, "answer.json"))})); } catch { process.exit(4); }\n`, { mode: 0o755 });
  return program;
}

test("the pull request of a branch, asked once at a time, and nothing where nobody is signed in", { skip: process.platform === "win32" }, async (t) => {
  const dir = tempDir(t);
  let now = 0, account = 1;
  const pulls = new Pulls({ tmp: () => dir, program: fakeGh(dir), now: () => now, account: () => account });
  const address = "git@github.com:a/b.git";
  const times = () => fs.readFileSync(path.join(dir, "asked"), "utf8").trim().split("\n").length;
  assert.equal(await pulls.of(address, "feat/x"), null);
  const pull = { number: 7, title: "Preis", url: "https://github.com/a/b/pull/7", state: "OPEN", isDraft: true, baseRefName: "next", mergeable: "CONFLICTING", reviewDecision: "CHANGES_REQUESTED", statusCheckRollup: [], headRefOid: "a".repeat(40), isCrossRepository: false };
  fs.writeFileSync(path.join(dir, "answer.json"), JSON.stringify([{ ...pull, number: 9, isCrossRepository: true }, { ...pull, number: 6, state: "MERGED" }, pull]));
  assert.equal(await pulls.of(address, "feat/x"), null, "not again right away");
  now += 3_000;
  assert.equal(await pulls.of(address, "feat/x"), null, "nor a moment later");
  assert.equal((await pulls.of(address, "feat/x", undefined, { soon: true })).number, 7, "an answer that ended may just have opened it");
  now += 100_000;
  const both = await Promise.all([pulls.of(address, "feat/x"), pulls.of(address, "feat/x")]);
  assert.deepEqual(both[0], { number: 7, title: "Preis", url: pull.url, state: "open", into: "next", commit: "a".repeat(12), draft: true, conflict: true, review: "changes", checks: { total: 0, open: 0, failed: 0, cancelled: 0, unclear: 0, names: [] } });
  assert.deepEqual([both[1], times(), pulls.into(address, "feat/x")], [both[0], 3, "next"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "asked"), "utf8").trim().split("\n").at(-1)).slice(0, 6), ["pr", "list", "-R", "github.com/a/b", "--head", "feat/x"]);
  fs.rmSync(path.join(dir, "answer.json"));
  now += 100_000;
  assert.equal((await pulls.of(address, "feat/x")).number, 7, "one that does not answer takes nothing away");
  fs.writeFileSync(path.join(dir, "answer.json"), JSON.stringify([{ ...pull, number: 3, isCrossRepository: true, headRepositoryOwner: { login: "Me" } }, { ...pull, number: 4 }]));
  assert.equal((await pulls.of(address, "fix", "https://github.com/me/b")).number, 3, "of a fork, the one that came from it");
  assert.equal((await pulls.of(address, "fix")).number, 4, "and not the other one's");
  assert.deepEqual([pulls.kept(address, "fix", "https://github.com/me/b").number, pulls.kept(address, "fix").number, pulls.kept(address, "fix", "https://github.com/you/b")], [3, 4, null]);
  account = 2;
  assert.equal(pulls.kept(address, "fix"), null, "somebody else is signed in");
  assert.equal(await pulls.of(address, "--web"), null);
  assert.equal(await new Pulls({ tmp: () => dir, program: "" }).of(address, "feat/x"), null);
});

test("only an approved browser hears how the project stands, and only of the folder the chat works in", { skip: process.platform === "win32" }, async (t) => {
  const { server, app, browser, project: shop, folder } = await granted(t);
  const chat = await newChat(server), at = `/agent/chats/${chat}/git`;
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  const secret = "https://user:hidden-word@github.com/a/b.git";
  git(shop, "init", "-q", "-b", "main");
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "Anfang", "--allow-empty");
  git(shop, "remote", "add", "origin", secret);
  git(shop, "switch", "-qc", "feat/x");
  put(path.join(shop, "n.txt"), "1\n");
  const dir = tempDir(t);
  app.api.pulls = new Pulls({ tmp: () => dir, program: fakeGh(dir), fresh: 0 });
  const reply = (statusCheckRollup) => fs.writeFileSync(path.join(dir, "answer.json"), JSON.stringify([{ number: 7, title: "X", url: "https://github.com/a/b/pull/7", state: "OPEN", statusCheckRollup }]));
  reply([]);
  assert.equal((await server.ask("POST", at, {})).json.code, "proof_required");
  assert.equal((await server.ask("POST", `${at}/lines`, { path: "n.txt" })).json.code, "proof_required");
  assert.equal((await server.ask("POST", `${at}/pull`, {})).json.code, "proof_required");
  const said = await browser.send(server, `POST ${at}`, {});
  assert.deepEqual([said.json.repositories[0].branch, said.json.repositories[0].files.map(({ path: name }) => name), said.json.repositories[0].asks], ["feat/x", ["n.txt"], true]);
  assert.ok(!said.text.includes("hidden-word") && !said.text.includes(path.basename(shop)));
  const pull = (await browser.send(server, `POST ${at}/pull`, {})).json.pull;
  assert.equal(pull.number, 7);
  assert.deepEqual((await browser.send(server, `POST ${at}`, {})).json.repositories[0].pull, pull, "known from then on");
  // Older pages interpreted a positive total with zero failed and open checks as success.
  const atOnce = "2026-01-01T10:00:00Z";
  const stopped = checkRun(atOnce, "CANCELLED"), bad = checkRun(atOnce, "FAILURE");
  const lint = { ...bad, name: "lint" };
  for (const [runs, hidden] of [[[checkRun(atOnce, "ACTION_REQUIRED")], true], [[stopped], true], [[bad, checkRun(atOnce, "SUCCESS")], true], [[stopped, lint], false]]) {
    reply(runs);
    const checks = checksOf(runs);
    const expected = hidden ? { ...checks, reported: checks.total, total: 0 } : checks;
    if (checks.approval) delete expected.unclear;
    assert.deepEqual((await browser.send(server, `POST ${at}/pull`, {})).json.pull.checks, expected);
    assert.deepEqual((await browser.send(server, `POST ${at}`, {})).json.repositories[0].pull.checks, expected);
  }
  assert.deepEqual((await browser.send(server, `POST ${at}/lines`, { path: "n.txt" })).json.lines, [["+", "1"]]);
  assert.equal((await browser.send(server, `POST ${at}/lines`, { path: "../x" })).status, 404);
  assert.equal((await browser.send(server, `POST ${at}/lines`, { path: 1 })).status, 422);
  app.access.removeFolder(folder);
  assert.deepEqual((await browser.send(server, `POST ${at}`, {})).json, { repositories: [] });
});

test("choosing one of two pull requests binds the comparison and keeps its repair switch available offline", { skip: process.platform === "win32" }, async (t) => {
  const { server, app, browser, project: shop, folder } = await granted(t);
  git(shop, "init", "-q", "-b", "main");
  git(shop, "commit", "-qm", "Start", "--allow-empty");
  git(shop, "branch", "release");
  git(shop, "remote", "add", "origin", "https://github.com/a/b.git");
  git(shop, "switch", "-qc", "feat/x");
  git(shop, "commit", "-qm", "Work", "--allow-empty");
  const headRefOid = git(shop, "rev-parse", "HEAD");
  const dir = tempDir(t), answer = path.join(dir, "answer.json");
  app.api.pulls = app.fixer.pulls = new Pulls({ tmp: () => dir, program: fakeGh(dir), fresh: 0 });
  const targets = [{ number: 7, into: "main" }, { number: 8, into: "release" }];
  fs.writeFileSync(answer, JSON.stringify(targets.map(({ number, into }) => ({
    number, title: "Work", state: "OPEN", headRefOid, headRefName: "feat/x", baseRefName: into, url: `https://github.com/a/b/pull/${number}`,
    statusCheckRollup: [checkRun("2026-01-01T10:00:00Z", "SUCCESS")],
  }))));
  const chat = await newChat(server), at = `/agent/chats/${chat}/git`;
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "all" } }));
  const pull = (number) => browser.send(server, `POST ${at}/pull`, { repository: "", number });
  const stand = async () => (await browser.send(server, `POST ${at}`, {})).json.repositories[0];
  const repair = (number, on = true) => browser.send(server, `POST ${at}/checks`, { repository: "", on, number, words: "Fix failed checks." });

  assert.deepEqual((await pull()).json.pull, { choices: targets });
  assert.equal((await repair(8)).json.code, "not_possible", "enabling a repair is not a choice");
  assert.equal((await pull(-1)).status, 422);
  assert.equal((await pull(99)).json.code, "not_possible");
  assert.deepEqual((await pull()).json.pull, { choices: targets });

  const chosen = (await pull(8)).json.pull;
  assert.equal(chosen.number, 8);
  assert.equal((await stand()).into, "release");
  assert.equal((await repair(8)).json.fixing.on, true);
  assert.equal((await pull(7)).json.code, "not_possible");
  assert.equal((await repair(7)).json.code, "not_possible");
  assert.equal((await repair(7, false)).status, 409, "an older tab must not turn off repairs on a different pull request");

  fs.rmSync(answer);
  assert.deepEqual((await pull()).json.pull, chosen, "gh failed, but the selected pull must stay visible");
  const offline = await stand();
  assert.equal(offline.into, "release");
  assert.deepEqual(offline.pull, chosen);
  assert.equal(offline.fixing.on, true);
  assert.equal((await repair(8, false)).status, 200);
  assert.equal((await stand()).fixing, undefined);
  const conversation = await browser.at(server, { id: folder, access: "all" }).ask("GET", `/bookmarks/${chat}/conversation`);
  assert.equal(conversation.json.turns.length, 1, "no repair was requested");
});

test("on the main commit, status alone settles a clean tree and untracked files", async (t) => {
  const { home, shop } = project(t);
  git(shop, "restore", "src/größe.js");
  git(shop, "switch", "-q", "main");
  const repository = asked(t, home);
  const inside = repository.inside.bind(repository);
  const calls = [];
  repository.inside = (folder, work) => inside(folder, (ask, about) => work((...args) => {
    calls.push(args[0]);
    return ask(...args);
  }, about));
  const found = await first(repository, shop);
  assert.deepEqual([found.ahead, found.behind, found.unpushed, found.total, found.sum], [0, 0, 0, 1, [2, 0]]);
  assert.deepEqual(calls.splice(0), ["status"]);
  git(shop, "add", "neu datei.txt");
  assert.equal((await first(repository, shop)).total, 1);
  assert.deepEqual(calls.splice(0), ["status", "diff"]);
  git(shop, "commit", "-qm", "weitere Datei");
  assert.equal((await first(repository, shop)).ahead, 1);
  assert.ok(calls.includes("diff"), "a clean tree may be ahead of its base");
});

test("numstat and both kinds of preview keep tabs, line breaks and trailing spaces", { skip: process.platform === "win32" }, async (t) => {
  const home = tempDir(t), shop = path.join(home, "shop"), repository = asked(t, home);
  git(home, "init", "-qb", "main", shop);
  const files = ["normal.txt", "preis", "preis\tneu.txt", "ein\tfach.txt", "ende ", "als\ntext"];
  for (const name of files) put(path.join(shop, name), "old\n");
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "base");
  files.forEach((name, i) => put(path.join(shop, name), `file ${i}\n`.repeat(i + 1)));
  const found = await first(repository, shop);
  assert.deepEqual(found.sum, [21, 6]);
  assert.equal(found.total, files.length);
  const patches = await repository.changed(shop, "", found.files);
  for (const [i, name] of files.entries()) {
    const file = found.files.find((one) => one.path === name);
    assert.deepEqual([file.added, file.removed, file.lines], [i + 1, 1, true]);
    assert.deepEqual((await repository.lines(shop, file)).lines, [["-", "old"], ...Array(i + 1).fill(["+", `file ${i}`])]);
    assert.match(patches.get(name), new RegExp(`\\+file ${i}`));
  }
  git(shop, "commit", "-qam", "counted");
  git(shop, "mv", "preis\tneu.txt", "\tstart");
  const moved = await first(repository, shop);
  assert.equal(moved.files.find(file => file.path === "\tstart")?.from, "preis\tneu.txt");
  assert.deepEqual(moved.sum, [0, 0]);
});

test("quoted Git headers and deletions keep the actual name of each file", { skip: process.platform === "win32" }, async t => {
  const home = tempDir(t), shop = path.join(home, "shop"), repository = asked(t, home);
  git(home, "init", "-qb", "main", shop);
  const names = ['a"b', "tab\tdatei", "tab\\tdatei", "höhe\u2028zwei", "weg\nhier", "ende\x1f"];
  for (const [i, name] of names.entries()) put(path.join(shop, name), "before " + i + "\n");
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "base");
  for (const name of names) fs.unlinkSync(path.join(shop, name));
  const found = await first(repository, shop);
  const patches = await repository.changed(shop, "", found.files);
  for (const [i, name] of names.entries()) assert.equal(patches.get(name), "@@ line 0\n-before " + i);
});

test("a signed selection reads just one more direct repository, never a sibling or an embedded file", { skip: process.platform === "win32" }, async (t) => {
  const { server, app, browser, project: work, folder } = await granted(t);
  const chat = await newChat(server), at = `/agent/chats/${chat}/git`;
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  const names = Array.from({ length: 13 }, (_, i) => `repo-${String(i + 1).padStart(2, "0")}`);
  for (const name of names) {
    git(work, "init", "-qb", "main", name);
    put(path.join(work, name, "same"), name);
  }
  const last = names.at(-1), root = path.join(work, last);
  fs.mkdirSync(path.join(work, "broken", ".git"), { recursive: true });
  git(root, "init", "-qb", "inner", "nested");
  put(path.join(root, "nested", "same"), "nested");
  const mark = path.join(tempDir(t), "ran");
  git(root, "config", "core.fsmonitor", `touch '${mark}'`);
  const read = (body) => browser.send(server, `POST ${at}`, body);
  const lines = (name) => browser.send(server, `POST ${at}/lines`, { repository: last, path: name });
  const overview = (await read({})).json;
  assert.equal(overview.repositories.length, 12);
  assert.deepEqual(overview.repositories[0], { folder: "broken", unreadable: true });
  assert.deepEqual(overview.scope, { kind: "children", total: 14, choices: names.slice(11) });
  const seen = t.mock.method(app.api.repository, "one");
  const chosen = (await read({ repository: last })).json;
  assert.deepEqual(seen.mock.calls.map(({ arguments: [place] }) => place), [root]);
  assert.deepEqual(chosen.repositories.map(({ folder, files }) => [folder, files.map(({ path }) => path)]), [[last, ["same"]]]);
  assert.deepEqual((await lines("same")).json.lines, [["+", last]]);
  assert.equal((await lines("nested/same")).status, 404);
  assert.equal(fs.existsSync(mark), false);
  fs.mkdirSync(path.join(root, ".ssh"));
  assert.equal((await read({ repository: last })).json.repositories[0].unreadable, true);
  assert.equal((await lines("same")).status, 404);
  fs.rmdirSync(path.join(root, ".ssh"));
  for (const repository of ["../else", `${last}/nested`, "./repo-01", "missing"]) assert.deepEqual((await read({ repository })).json.repositories, []);
  fs.renameSync(root, path.join(work, "moved"));
  fs.symlinkSync(path.join(work, names[0]), root);
  assert.deepEqual((await read({ repository: last })).json.repositories, []);
  assert.equal((await lines("same")).status, 404);
  app.access.removeFolder(folder);
  assert.deepEqual((await read({ repository: names[0] })).json, { repositories: [] });
});

test("a tracked directory that became an independent repository has its own preview only", async (t) => {
  const home = tempDir(t), outer = path.join(home, "outer"), inner = path.join(outer, "inner"), repository = asked(t, home);
  git(home, "init", "-qb", "main", outer);
  put(path.join(inner, "same"), "outer\n");
  git(outer, "add", ".");
  git(outer, "commit", "-qm", "base");
  put(path.join(inner, "same"), "changed\n");
  const before = await first(repository, outer);
  assert.equal(before.total, 1);
  git(outer, "init", "-qb", "inside", inner);
  put(path.join(inner, "same"), "inner\n");
  const after = await first(repository, outer);
  assert.deepEqual([after.open, after.total, after.sum], [0, 0, [0, 0]]);
  assert.equal(await repository.lines(outer, before.files[0]), null);
  assert.deepEqual(await repository.changed(outer, "", before.files), new Map());
  assert.deepEqual((await repository.lines(inner, { path: "same" })).lines, [["+", "inner"]]);
});

for (const link of [false, true]) {
  test(`a move out of a directory replaced by ${link ? "a symbolic link" : "another repository"} stays in the review`, { skip: link && process.platform === "win32" }, async (t) => {
    const home = tempDir(t), folder = path.join(home, "outer"), repository = asked(t, home);
    git(home, "init", "-qb", "main", folder);
    put(path.join(folder, "old", "one"), "first\nsecond\nthird\n");
    git(folder, "add", ".");
    git(folder, "commit", "-qm", "base");
    git(folder, "switch", "-qc", "move");
    git(folder, "mv", "old", "new");
    put(path.join(folder, "new", "one"), "first\nsecond\nthird\nextra\n");
    if (link) {
      fs.symlinkSync("new", path.join(folder, "old"));
      git(folder, "add", "old");
    }
    git(folder, "commit", "-qam", "move");
    if (!link) {
      git(folder, "init", "-qb", "inner", "old");
      put(path.join(folder, "old", "other"), "inner only\n");
    }
    const stand = await first(repository, folder);
    assert.deepEqual([...stand.names].sort(), link ? ["new/one", "old"] : ["new/one"]);
    const file = stand.files.find(one => one.path === "new/one");
    assert.equal(file.lines, true);
    assert.deepEqual(stand.sum, link ? [2, 0] : [4, 0]);
    assert.equal(file.from, link ? "old/one" : undefined);
    const preview = await repository.lines(folder, file);
    assert.deepEqual(preview.lines.at(-1), ["+", "extra"]);
    assert.equal(preview.lines.filter(([sign]) => sign === "+").length, file.added);
    const patches = await repository.changed(folder, "", [file]);
    assert.match(patches.get(file.path), /\+extra/);
    assert.equal(patches.get(file.path).split("\n").filter(line => line.startsWith("+")).length, file.added);
    assert.equal(await repository.lines(folder, { path: "old/other" }), null);
  });
}

test("moving into a nested repository keeps just the deletion in the parent", async (t) => {
  const home = tempDir(t), folder = path.join(home, "outer"), repository = asked(t, home);
  git(home, "init", "-qb", "main", folder);
  put(path.join(folder, "old"), "first\nsecond\n");
  git(folder, "add", ".");
  git(folder, "commit", "-qm", "base");
  git(folder, "switch", "-qc", "move");
  fs.mkdirSync(path.join(folder, "inner"));
  git(folder, "mv", "old", "inner/one");
  git(folder, "commit", "-qm", "move");
  git(folder, "init", "-qb", "inner", "inner");
  const stand = await first(repository, folder);
  assert.deepEqual(plain(stand.files), [{ path: "old", kind: "deleted", added: 0, removed: 2, lines: true }]);
  assert.deepEqual((await repository.lines(folder, stand.files[0])).lines, [["-", "first"], ["-", "second"]]);
  assert.match((await repository.changed(folder, "", stand.files)).get("old"), /-second/);
});

for (const committed of [false, true]) {
  test(`deletions remain visible under a replacement link (${committed ? "committed" : "open"})`, { skip: process.platform === "win32" }, async (t) => {
    const home = tempDir(t), folder = path.join(home, "outer"), repository = asked(t, home);
    git(home, "init", "-qb", "main", folder);
    put(path.join(folder, "old", "one"), "first\nsecond\n");
    put(path.join(folder, "old", "two"), "third\n");
    git(folder, "add", ".");
    git(folder, "commit", "-qm", "base");
    git(folder, "switch", "-qc", "remove");
    fs.rmSync(path.join(folder, "old"), { recursive: true });
    put(path.join(home, "other", "one"), "not part of this project\n");
    fs.symlinkSync("../other", path.join(folder, "old"));
    if (committed) {
      git(folder, "add", "-A");
      git(folder, "commit", "-qm", "link");
    }
    const stand = await first(repository, folder);
    assert.deepEqual([stand.open, stand.total, stand.sum], [committed ? 0 : 3, 3, [committed ? 1 : 0, 3]]);
    assert.deepEqual([...stand.names].sort(), ["old", "old/one", "old/two"]);
    const removed = stand.files.filter(file => file.kind === "deleted");
    assert.equal(removed.length, 2);
    const patches = await repository.changed(folder, "", removed);
    for (const file of removed) {
      const expected = file.path === "old/one" ? ["first", "second"] : ["third"];
      assert.deepEqual((await repository.lines(folder, file)).lines, expected.map(text => ["-", text]));
      assert.equal(patches.get(file.path), "@@ line 0\n-" + expected.join("\n-"));
    }
  });
}
