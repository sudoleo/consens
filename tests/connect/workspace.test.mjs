/** Names never decide a path, and nothing outside the chat's folder is ever handed out. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";

import { dropTmp, freshTmp, locate } from "../../connect/paths.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { changedFiles, createWorkspace, openWorkspace, placeAttachment, provenWorkspace, removeEmptyWorkspace, safeName, snapshot, takeResult } from "../../connect/workspace.mjs";
import { tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

test("names are decoration", () => {
  for (const [given, wanted] of [
    ["../../etc/passwd", "etc passwd"], ["..", "x"], ["", "x"], [".ssh", "ssh"], ["CON", "x"], ["nul.txt", "x"], ["a/b\\c:d", "a b c d"],
    ["Steuer 2026 – Übersicht", "Steuer 2026 Übersicht"], ["\u0000\n\u202e", "x"], ["日本語", "日本語"], ["a".repeat(200), "a".repeat(60)],
  ]) assert.equal(safeName(given, "x"), wanted, JSON.stringify(given));
});

test("a folder from before its identity was written down shows itself by its name and by when it was made", (t) => {
  const root = path.join(tempDir(t), "consens");
  const folder = createWorkspace(root, "Plan");
  fs.writeFileSync(path.join(folder, "x"), "");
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
  assert.ok(path.join(first, "ab12").length <= 26);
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
