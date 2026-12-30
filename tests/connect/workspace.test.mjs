/** Names never decide a path, and nothing outside the chat's folder is ever handed out. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";

import { dropTmp, freshTmp, locate, sessionDir } from "../../connect/paths.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { changedFiles, copyWorkspace, createWorkspace, openWorkspace, placeAttachment, provenWorkspace, removeEmptyWorkspace, safeName, snapshot, takeResult } from "../../connect/workspace.mjs";
import { settled, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

test("names are decoration", () => {
  for (const [given, wanted] of [
    ["../../etc/passwd", "etc passwd"], ["..", "x"], ["", "x"], [".ssh", "ssh"], ["CON", "x"], ["nul.txt", "x"], ["a/b\\c:d", "a b c d"],
    ["Steuer 2026 – Übersicht", "Steuer 2026 Übersicht"], ["\u0000\n\u202e", "x"], ["日本語", "日本語"], ["a".repeat(200), "a".repeat(60)],
  ]) assert.equal(safeName(given, "x"), wanted, JSON.stringify(given));
});

test("a folder from before its identity was written down shows itself by its name and by when it was made", async (t) => {
  const root = path.join(tempDir(t), "consens");
  const folder = createWorkspace(root, "Plan");
  await settled(folder);
  const now = Date.now();
  const proven = (...asked) => provenWorkspace(root, folder, asked);
  assert.equal(proven(now - 3600_000, now - 500, now + 3600_000), identityOf(folder));
  for (const asked of [[], [now - 61_500], [now + 10_000]]) assert.equal(proven(...asked), "", String(asked));
  const other = path.join(fs.realpathSync(root), "Plan");
  fs.mkdirSync(other);
  assert.equal(provenWorkspace(root, other, [Date.now()]), "");
  // Disks that do not know when a folder was made say nothing, or on Linux when it was changed last.
  const { statSync } = fs;
  t.after(() => { fs.statSync = statSync; });
  const at = BigInt(now) * 1_000_000n;
  for (const [platform, birthtimeNs] of [[process.platform, 0n], ["linux", at]]) {
    const was = Object.getOwnPropertyDescriptor(process, "platform");
    fs.statSync = (...args) => (args[1]?.bigint ? { ino: 5n, birthtimeNs, ctimeNs: at } : statSync(...args));
    Object.defineProperty(process, "platform", { value: platform });
    const said = proven(now);
    Object.defineProperty(process, "platform", was);
    fs.statSync = statSync;
    assert.equal(said, "", String(birthtimeNs));
  }
});

test("two chats with one title get two folders", (t) => {
  const root = path.join(tempDir(t), "consens");
  const [a, b] = [createWorkspace(root, "../Plan"), createWorkspace(root, "../Plan")];
  assert.notEqual(a, b);
  assert.match(path.relative(root, a), /^Plan-[0-9a-f]{8}$/);
  assert.ok(openWorkspace(root, a));
  if (process.platform !== "win32") for (const place of [root, a]) assert.equal(fs.statSync(place).mode & 0o777, 0o700);
  assert.ok(!openWorkspace(root, path.dirname(root)));
  fs.mkdirSync(path.join(a, ".claude", ".cc-writes"), { recursive: true });
  assert.ok(!removeEmptyWorkspace(root, a), "nobody knows whose it is");
  assert.ok(removeEmptyWorkspace(root, a, identityOf(a)));
  assert.ok(removeEmptyWorkspace(root, a) && removeEmptyWorkspace(root, ""));
  fs.writeFileSync(path.join(b, "x"), "");
  assert.ok(!removeEmptyWorkspace(root, b, identityOf(b)));
});

test("a folder swapped for a link is not used any more", posix, (t) => {
  const dir = tempDir(t);
  const folder = createWorkspace(path.join(dir, "consens"), "x");
  fs.rmdirSync(folder);
  fs.symlinkSync(dir, folder);
  assert.ok(!openWorkspace(path.join(dir, "consens"), folder));
});

test("an attachment never overwrites or steers", (t) => {
  const dir = tempDir(t);
  const source = path.join(dir, "bytes");
  fs.writeFileSync(source, "hello");
  const folder = createWorkspace(path.join(dir, "consens"), "x");
  const id = "ab".repeat(16);
  const placed = ["../../.zshrc", "AGENTS.md", ".mcp.json", ".claude", "a.txt/../../b"].map((name, i) => placeAttachment(folder, { id: `${i}${id}`, name }, source));
  for (const name of placed) {
    assert.equal(path.dirname(path.join(folder, name)), folder);
    assert.ok(!name.startsWith(".") && !["AGENTS.md", "CLAUDE.md"].includes(name), name);
  }
});

test("results: plain changed files only", posix, (t) => {
  const dir = tempDir(t);
  const folder = createWorkspace(path.join(dir, "consens"), "x");
  const secret = path.join(dir, "secret");
  fs.writeFileSync(secret, "secret");
  fs.writeFileSync(path.join(folder, "old.txt"), "old");
  const before = snapshot(folder);
  fs.mkdirSync(path.join(folder, "sub"));
  fs.mkdirSync(path.join(folder, "node_modules"));
  fs.writeFileSync(path.join(folder, "sub", "new.txt"), "new");
  fs.writeFileSync(path.join(folder, "node_modules", "x.js"), "");
  fs.writeFileSync(path.join(folder, ".hidden"), "");
  fs.symlinkSync(secret, path.join(folder, "link.txt"));
  fs.symlinkSync(dir, path.join(folder, "linkdir"));
  fs.linkSync(secret, path.join(folder, "hard.txt"));
  fs.writeFileSync(path.join(folder, "big.bin"), Buffer.alloc(5 * 1024 * 1024 + 1));
  assert.deepEqual(changedFiles(folder, before), ["big.bin", "hard.txt", path.join("sub", "new.txt")]);
  spawnSync("mkfifo", [path.join(folder, "pipe")]);
  for (const name of ["link.txt", "linkdir/secret", "hard.txt", "../../secret", secret, "gone", "sub", "pipe"]) assert.equal(takeResult(folder, name), null, name);
  assert.equal(takeResult(folder, "big.bin"), "large");
  assert.equal(String(takeResult(folder, path.join("sub", "new.txt"))), "new");
});

test("linked worktrees and test output stay on disk without crowding requested files out of the answer", (t) => {
  const folder = createWorkspace(path.join(tempDir(t), "consens"), "x");
  const put = (name) => {
    const full = path.join(folder, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "x");
  };
  const before = snapshot(folder);
  for (const name of [
    ".consens-tmp/attempt.log", "repo/.git", "repo/src/main.js", "checks/ui.xcresult/Data/1",
    "checks/before.png", "checks/browser.log", "run.xcresult/Info.plist", "test-results/.last-run.json",
    "test-results/browser/trace.zip", "playwright-report/index.html", "playwright-report/data/trace.zip",
  ]) put(name);
  put("zipped.zip");
  put("requested.log");
  put("reports/checks/results.csv");
  put("reports/test-results/chart.png");
  assert.deepEqual(changedFiles(folder, before), [
    "requested.log", "zipped.zip", path.join("reports", "checks", "results.csv"), path.join("reports", "test-results", "chart.png"),
  ]);
  assert.equal(String(takeResult(folder, path.join("checks", "browser.log"))), "x");
});

test("what an engine makes for itself is no result, a finished build is", (t) => {
  const folder = createWorkspace(path.join(tempDir(t), "consens"), "x");
  const put = (...name) => { fs.mkdirSync(path.join(folder, ...name.slice(0, -1)), { recursive: true }); fs.writeFileSync(path.join(folder, ...name), "x"); };
  put("ProjectSettings", "a.txt");
  put("Assets", "a.cs");
  const before = snapshot(folder);
  put("Library", "b");
  put("Assets", "c.cs");
  put("Builds", "game.zip");
  assert.deepEqual(changedFiles(folder, before).sort(), [path.join("Assets", "c.cs"), path.join("Builds", "game.zip")]);
});

/** Exchanges a file, or the folder it lies in, for a link to the outside and back, as fast as it can. */
const FLIP = `const fs = require("fs"); const [dir, secret] = process.argv.slice(1); process.chdir(dir);
fs.symlinkSync(secret + "/a.txt", ".link"); fs.symlinkSync(secret, ".dir");
for (;;) { fs.renameSync("a.txt", ".real"); fs.renameSync(".link", "a.txt"); fs.renameSync("a.txt", ".link"); fs.renameSync(".real", "a.txt");
  fs.renameSync("sub", ".sub"); fs.renameSync(".dir", "sub"); fs.renameSync("sub", ".dir"); fs.renameSync(".sub", "sub"); }`;

test("nothing from outside is taken, however fast a command exchanges file and link", posix, async (t) => {
  const dir = tempDir(t);
  const folder = createWorkspace(path.join(dir, "consens"), "x");
  const secret = path.join(dir, "secret");
  for (const [place, words] of [[secret, "private"], [folder, "harmless"], [path.join(folder, "sub"), "harmless"]]) {
    fs.mkdirSync(place, { recursive: true });
    fs.writeFileSync(path.join(place, "a.txt"), words);
  }
  const child = spawn(process.execPath, ["-e", FLIP, folder, secret], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  await until(() => fs.existsSync(path.join(folder, ".dir")));
  let taken = 0;
  for (const end = Date.now() + 1500; Date.now() < end;) {
    for (const name of ["a.txt", path.join("sub", "a.txt")]) {
      const bytes = takeResult(folder, name);
      if (bytes) taken += 1;
      assert.ok(!bytes || String(bytes) === "harmless");
    }
  }
  assert.ok(taken > 100, `only ${taken}`);
});

test("an attachment does not go where a command has put a link", posix, (t) => {
  const dir = tempDir(t);
  const folder = createWorkspace(path.join(dir, "consens"), "x");
  const [source, secret] = [path.join(dir, "bytes"), path.join(dir, "secret")];
  fs.writeFileSync(source, "hello");
  fs.writeFileSync(secret, "private");
  const file = { id: "ab".repeat(16), name: "notes.txt" };
  for (const trap of [(place) => fs.symlinkSync(secret, place), (place) => fs.linkSync(secret, place), (place) => fs.symlinkSync(path.join(dir, "new"), place), (place) => fs.mkdirSync(place)]) {
    const place = path.join(folder, "notes-ababab.txt");
    fs.rmSync(place, { recursive: true, force: true });
    trap(place);
    const name = placeAttachment(folder, file, source);
    assert.match(name, /^notes-[0-9a-f]{8}\.txt$/);
    assert.equal(fs.readFileSync(path.join(folder, name), "utf8"), "hello");
  }
  assert.equal(fs.readFileSync(secret, "utf8"), "private");
  assert.ok(!fs.existsSync(path.join(dir, "new")));
  const again = { id: "cd".repeat(16), name: "notes.txt" };
  assert.equal(placeAttachment(folder, again, source), placeAttachment(folder, again, source));
});

test("the providers' temporary folder stays short under any user name and is taken away again", { skip: process.platform === "win32" }, (t) => {
  const paths = locate({ CONSENS_HOME: path.join(tempDir(t), "a.very.long.name.of.a.person", ".consens") });
  const first = freshTmp(paths);
  const chat = sessionDir(first);
  const login = sessionDir(first);
  assert.notEqual(chat, login);
  assert.equal(fs.statSync(chat).mode & 0o777, 0o700);
  assert.ok(path.join(login, "tmp").length <= 33);
  assert.equal(fs.statSync(first).mode & 0o777, 0o700);
  const second = freshTmp(paths);
  assert.ok(!fs.existsSync(first) && fs.existsSync(second));
  dropTmp(paths);
  assert.ok(!fs.existsSync(second) && !fs.existsSync(paths.tmp));
  const mine = tempDir(t);
  fs.symlinkSync(mine, paths.tmp);
  dropTmp(paths);
  assert.ok(fs.existsSync(mine));
});

test("a new session restores its empty temporary root if it disappeared between chats", t => {
  const paths = locate({ CONSENS_HOME: path.join(tempDir(t), ".consens") });
  const root = freshTmp(paths);
  t.after(() => dropTmp(paths));
  fs.rmdirSync(root);
  const session = sessionDir(root);
  assert.equal(path.dirname(session), root);
  assert.equal(fs.realpathSync(paths.tmp), fs.realpathSync(root));
  assert.ok(fs.statSync(session).isDirectory());
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(root).mode & 0o777, 0o700);
    assert.equal(fs.statSync(session).mode & 0o777, 0o700);
  }
});

test("a copy never writes over a file that is there", async (t) => {
  const root = path.join(tempDir(t), "consens");
  const [from, to] = [createWorkspace(root, "a"), createWorkspace(root, "b")];
  fs.writeFileSync(path.join(from, "a.txt"), "copied");
  fs.writeFileSync(path.join(to, "a.txt"), "mine");
  await assert.rejects(copyWorkspace(from, to), { code: "EEXIST" });
  assert.equal(fs.readFileSync(path.join(to, "a.txt"), "utf8"), "mine");
});

test("a file somebody put there is named as the reason, whatever else failed beside it", posix, async (t) => {
  const root = path.join(tempDir(t), "consens");
  const [from, to] = [createWorkspace(root, "a"), createWorkspace(root, "b")];
  for (const name of ["a.txt", "b.txt"]) fs.writeFileSync(path.join(from, name), "copied");
  fs.writeFileSync(path.join(to, "b.txt"), "mine");
  const { copyFile } = fs.promises;
  t.after(() => { fs.promises.copyFile = copyFile; });
  fs.promises.copyFile = async (source, target, ...more) => {
    if (target.endsWith("a.txt")) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    return copyFile(source, target, ...more);
  };
  await assert.rejects(copyWorkspace(from, to), { code: "EEXIST" });
});

test("nothing is put into a folder that came to the place of one inside the copy", posix, async (t) => {
  for (const link of [true, false]) {
    const dir = fs.realpathSync(tempDir(t));
    const root = path.join(dir, "consens");
    const [from, to] = [createWorkspace(root, "a"), createWorkspace(root, "b")];
    fs.mkdirSync(path.join(from, "deep"));
    fs.writeFileSync(path.join(from, "deep", "x.txt"), "of the chat");
    const [foreign, inside] = [path.join(dir, "foreign"), path.join(to, "deep")];
    fs.mkdirSync(foreign);
    const { readdir } = fs.promises;
    t.after(() => { fs.promises.readdir = readdir; });
    fs.promises.readdir = async (place, ...more) => {
      const found = await readdir(place, ...more);
      if (place === path.join(from, "deep")) {
        fs.renameSync(inside, `${inside}-old`);
        if (link) fs.symlinkSync(foreign, inside);
        else fs.mkdirSync(inside);
      }
      return found;
    };
    await assert.rejects(copyWorkspace(from, to), { code: "EEXIST" });
    fs.promises.readdir = readdir;
    assert.deepEqual([fs.readdirSync(foreign), fs.readdirSync(inside)], [[], []]);
  }
});

test("a copy has everything of the chat and nothing from elsewhere", posix, async (t) => {
  const dir = tempDir(t);
  const root = path.join(dir, "consens");
  const [from, to] = [createWorkspace(root, "a"), createWorkspace(root, "b")];
  fs.writeFileSync(path.join(dir, "secret"), "secret");
  fs.mkdirSync(path.join(from, "deep", ".hidden"), { recursive: true });
  fs.writeFileSync(path.join(from, "deep", ".hidden", "x.sh"), "echo", { mode: 0o755 });
  fs.symlinkSync("deep/.hidden/x.sh", path.join(from, "inside"));
  fs.symlinkSync("../../secret", path.join(from, "outside"));
  fs.symlinkSync(path.join(dir, "secret"), path.join(from, "absolute"));
  fs.linkSync(path.join(dir, "secret"), path.join(from, "second-name"));
  for (let i = 0; i < 100; i += 1) fs.writeFileSync(path.join(from, `f${i}`), String(i));
  await copyWorkspace(from, to);
  assert.deepEqual(fs.readdirSync(to).filter((name) => !/^f\d/.test(name)).sort(), ["deep", "inside"]);
  assert.equal(fs.readdirSync(to).length, 102);
  assert.equal(fs.readFileSync(path.join(to, "inside"), "utf8"), "echo");
  assert.equal(fs.statSync(path.join(to, "deep", ".hidden", "x.sh")).mode & 0o777, 0o755);
  assert.ok(Math.abs(fs.statSync(path.join(to, "f1")).mtimeMs - fs.statSync(path.join(from, "f1")).mtimeMs) < 2);
});
