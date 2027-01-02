/** The lock a stopped merge leaves on the index of the project: ours goes by itself, anybody else's never. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { notesDir } from "../../connect/backups.mjs";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";
import { Trees } from "../../connect/tree.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const exists = (file) => fs.existsSync(file);
const put = (dir, files) => { for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text); };

/** `linked`: the project is a worktree itself, so that its `.git` is a file. */
function setup(t, { linked = false, files = 1 } = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "index-lock-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const main = path.join(dir, "Main"), recovery = path.join(dir, "recovery");
  fs.mkdirSync(main);
  fs.mkdirSync(recovery);
  git(main, "init", "-qb", "main");
  for (const [name, value] of [["user.name", "Max"], ["user.email", "max@example.org"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"], ["gc.auto", "0"]]) git(main, "config", name, value);
  const all = (text) => Object.fromEntries(Array.from({ length: files }, (_, i) => [`f${i}.txt`, `${text} ${i}\n`]));
  put(main, { ...all("old"), "own.txt": "own\n" });
  git(main, "add", ".");
  git(main, "commit", "-qm", "base");
  git(main, "switch", "-qc", "work");
  put(main, all("new"));
  git(main, "commit", "-qam", "work");
  git(main, "switch", "-q", "main");
  const project = linked ? path.join(dir, "Linked") : main;
  if (linked) git(main, "worktree", "add", "-qb", "aside", project, "main");
  const into = linked ? "aside" : "main", [head, commit] = [into, "work"].map((name) => git(main, "rev-parse", name));
  const trees = () => new Trees(new Repository({ tmp: () => dir }), () => recovery);
  const place = git(project, "rev-parse", "--absolute-git-dir");
  return { dir, main, project, recovery, trees, common: path.join(main, ".git"), place, lock: path.join(place, "index.lock"), spec: { branch: "work", commit, into, head }, notes: () => fs.readdirSync(notesDir(recovery)) };
}

/** Another consens that is ended, or waits, while it holds the index. `how`: what it runs first. */
async function other(t, { dir, project, recovery, spec }, { how = "", at = "process.exit(83);", work = `trees.merge(${JSON.stringify(project)}, ${JSON.stringify(spec)})` } = {}) {
  const url = (name) => JSON.stringify(new URL(`../../connect/${name}`, import.meta.url).href);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { Trees } from ${url("tree.mjs")};
    import { Repository } from ${url("repository.mjs")};
    const trees = new Trees(new Repository({ tmp: () => ${JSON.stringify(dir)} }), () => ${JSON.stringify(recovery)});
    ${how}
    const { changes } = trees;
    trees.open = trees.changes = async function (...args) {
      if (fs.existsSync(${JSON.stringify(path.join(git(project, "rev-parse", "--absolute-git-dir"), "index.lock"))})) { ${at} }
      return changes.apply(this, args);
    };
    await ${work};
  `], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let wrong = "";
  child.stderr.on("data", (part) => { wrong += part; });
  return { child, over: once(child, "close").then(([status]) => assert.ok([83, null].includes(status), wrong || String(status))) };
}
const names = (place) => fs.readdirSync(place).filter((name) => /^consens-|^index\./.test(name));

for (const linked of [false, true]) test(`index lock: one a stopped merge left goes at the next start${linked ? ", in a worktree as well" : ""}`, async (t) => {
  const made = setup(t, { linked }), { dir, project, recovery, lock, place, trees, spec, notes } = made;
  await (await other(t, made)).over;
  assert.ok(exists(lock));
  const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), repository: new Repository({ tmp: () => dir }) });
  copies.recovery = () => recovery;
  copies.trees.recovery = () => recovery;
  await copies.tidy(new Set());
  assert.deepEqual([names(place), notes()], [[], []]);
  assert.equal(git(project, "status", "--porcelain"), "");
  assert.deepEqual(await trees().merge(project, spec), { commit: spec.commit, files: 1 });
});

test("index lock: a commit that was stopped frees the worktree", async (t) => {
  const made = setup(t), { project, lock, place, trees, notes } = made;
  put(project, { "own.txt": "mine\n" });
  await (await other(t, made, { work: `trees.commit(${JSON.stringify(project)}, "mine")` })).over;
  assert.ok(exists(lock));
  const commit = await trees().commit(project, "mine");
  assert.equal(git(project, "log", "-1", "--format=%H %s"), `${commit} mine`);
  assert.deepEqual([names(place), notes(), git(project, "status", "--porcelain")], [[], [], ""]);
});

test("index lock: while another consens is at work it stays, and goes once that one is gone", async (t) => {
  const made = setup(t), { project, lock, common, place, trees, spec } = made;
  const { child, over } = await other(t, made, { at: `console.log("held"); await new Promise((done) => setTimeout(done, 60_000));` });
  await once(child.stdout, "data");
  const was = fs.readFileSync(lock);
  await trees().mended(common);
  await assert.rejects(trees().merge(project, spec), (error) => error.code === "merge_pending" && error.lock === path.join(".git", "index.lock"));
  assert.deepEqual(fs.readFileSync(lock), was);
  child.kill("SIGKILL");
  await over;
  await trees().mended(common);
  assert.deepEqual(names(place), []);
  // Its Git lets go of the branch by itself.
  for (let i = 0; i < 200 && exists(path.join(common, "HEAD.lock")); i += 1) await new Promise((done) => setTimeout(done, 25));
  assert.equal((await trees().merge(project, spec)).files, 1);
});

test("index lock: what another program put in its place stays", async (t) => {
  const made = setup(t), { project, lock, common, place, trees, spec, notes } = made;
  await (await other(t, made)).over;
  // The same file, so that nothing but what it holds tells the two apart.
  const { ino } = fs.statSync(lock);
  fs.writeFileSync(lock, "DIRC of somebody else");
  assert.equal(fs.statSync(lock).ino, ino);
  await trees().mended(common);
  assert.equal(fs.readFileSync(lock, "utf8"), "DIRC of somebody else");
  assert.deepEqual([names(place), notes()], [["index.lock"], []]);
  await assert.rejects(trees().merge(project, spec), (error) => error.code === "merge_pending" && error.lock === path.join(".git", "index.lock"));
  assert.ok(exists(lock));
});

test("index lock: a commit of another program that is at work keeps its own, and comes off", async (t) => {
  const made = setup(t), { dir, project, lock, common, trees, spec } = made;
  await (await other(t, made)).over;
  // The person removed ours by hand, and their Git has the place now.
  fs.unlinkSync(lock);
  put(project, { "own.txt": "mine\n" });
  const go = path.join(dir, "go"), editor = path.join(dir, "editor.mjs");
  fs.writeFileSync(editor, `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(`${go}-asked`)}, ""); while (!fs.existsSync(${JSON.stringify(go)})) await new Promise((done) => setTimeout(done, 20)); fs.writeFileSync(process.argv[2], "theirs");`);
  const quoted = (file) => `"${file.replaceAll("\\", "/")}"`;
  const child = spawn("git", ["commit", "-a"], { cwd: project, env: { ...process.env, GIT_EDITOR: `${quoted(process.execPath)} ${quoted(editor)}` }, stdio: "ignore" }), over = once(child, "close");
  for (let i = 0; i < 400 && !exists(`${go}-asked`); i += 1) await new Promise((done) => setTimeout(done, 25));
  const was = fs.statSync(lock).ino;
  await trees().mended(common);
  await assert.rejects(trees().merge(project, spec), { code: "merge_pending" });
  assert.equal(fs.statSync(lock).ino, was);
  fs.writeFileSync(go, "");
  assert.deepEqual(await over, [0, null]);
  assert.equal(git(project, "log", "-1", "--format=%s"), "theirs");
  assert.ok(!exists(lock));
});

test("index lock: clearing up may be stopped at each step", async (t) => {
  const made = setup(t), { dir, main, recovery, lock, common, place, trees, notes } = made;
  await (await other(t, made)).over;
  const keep = path.join(dir, "keep");
  fs.cpSync(main, path.join(keep, "Main"), { recursive: true });
  fs.cpSync(notesDir(recovery), path.join(keep, "backups"), { recursive: true });
  let stops = 0;
  for (let step = 1; step < 20; step += 1) {
    fs.rmSync(main, { recursive: true });
    fs.cpSync(path.join(keep, "Main"), main, { recursive: true });
    fs.cpSync(path.join(keep, "backups"), notesDir(recovery), { recursive: true });
    const url = (name) => JSON.stringify(new URL(`../../connect/${name}`, import.meta.url).href);
    let status = 0;
    try {
      execFileSync(process.execPath, ["--input-type=module", "-e", `
        import fs from "node:fs";
        import { Trees } from ${url("tree.mjs")};
        import { Repository } from ${url("repository.mjs")};
        let left = ${step};
        for (const name of ["mkdirSync", "writeFileSync", "linkSync", "unlinkSync", "renameSync", "rmSync"]) {
          const original = fs[name];
          fs[name] = (...args) => { const done = original(...args); if (!--left) process.exit(83); return done; };
        }
        await new Trees(new Repository({ tmp: () => ${JSON.stringify(dir)} }), () => ${JSON.stringify(recovery)}).mended(${JSON.stringify(common)});
      `], { stdio: "pipe" });
    } catch (error) { ({ status } = error); }
    assert.ok([0, 83].includes(status));
    if (!status) break;
    stops += 1;
    await trees().mended(common);
    assert.deepEqual([exists(lock), names(place), notes()], [false, [], []], String(step));
  }
  assert.ok(stops >= 3 && stops < 19, String(stops));
});

test("index lock: a disk without second names works as well, and says what it cannot tell", async (t) => {
  const made = setup(t), { project, lock, common, place, trees, spec, notes } = made;
  const how = (after) => `const { linkSync, openSync, writeFileSync } = fs;
    fs.linkSync = (from, to) => { if (String(to).endsWith("index.lock")) throw Object.assign(new Error("no links"), { code: "ENOTSUP" }); return linkSync(from, to); };
    ${after}`;
  put(project, { "own.txt": "mine\n" });
  await (await other(t, made, { how: how(""), work: `trees.commit(${JSON.stringify(project)}, "mine")` })).over;
  assert.ok(exists(lock));
  await trees().mended(common);
  assert.deepEqual([names(place), notes()], [[], []]);
  // Stopped between making the file and filling it: nobody can say whose it is.
  await (await other(t, made, { how: how(`fs.writeFileSync = (to, ...rest) => { if (String(to).endsWith("index.lock")) { openSync(to, "wx"); process.exit(83); } return writeFileSync(to, ...rest); };`), work: `trees.commit(${JSON.stringify(project)}, "mine")` })).over;
  await trees().mended(common);
  assert.deepEqual([names(place), notes()], [["index.lock"], []]);
  await assert.rejects(trees().merge(project, spec), (error) => error.code === "merge_pending" && error.lock === path.join(".git", "index.lock"));
});
