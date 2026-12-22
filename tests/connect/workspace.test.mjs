/** Names never decide a path, and nothing outside the chat's folder is ever handed out. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { dropTmp, freshTmp, locate } from "../../connect/paths.mjs";
import { changedFiles, createWorkspace, openWorkspace, placeAttachment, removeEmptyWorkspace, safeName, snapshot, takeResult } from "../../connect/workspace.mjs";
import { tempDir } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

test("names are decoration", () => {
  for (const [given, wanted] of [
    ["../../etc/passwd", "etc passwd"], ["..", "x"], ["", "x"], [".ssh", "ssh"], ["CON", "x"], ["nul.txt", "x"], ["a/b\\c:d", "a b c d"],
    ["Steuer 2026 – Übersicht", "Steuer 2026 Übersicht"], ["\u0000\n\u202e", "x"], ["日本語", "日本語"], ["a".repeat(200), "a".repeat(60)],
  ]) assert.equal(safeName(given, "x"), wanted, JSON.stringify(given));
});

test("two chats with one title get two folders", (t) => {
  const root = path.join(tempDir(t), "consens");
  const [a, b] = [createWorkspace(root, "../Plan"), createWorkspace(root, "../Plan")];
  assert.notEqual(a, b);
  assert.match(path.relative(root, a), /^Plan-[0-9a-f]{8}$/);
  assert.ok(openWorkspace(root, a));
  assert.ok(!openWorkspace(root, path.dirname(root)));
  fs.mkdirSync(path.join(a, ".claude", ".cc-writes"), { recursive: true });
  assert.ok(removeEmptyWorkspace(a));
  fs.writeFileSync(path.join(b, "x"), "");
  assert.ok(!removeEmptyWorkspace(b));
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
  const taken = [];
  const take = (name) => takeResult(folder, name, (file) => { taken.push(file); return () => taken.pop(); });
  for (const name of ["link.txt", "linkdir/secret", "hard.txt", "../../secret", "gone"]) assert.equal(take(name), null, name);
  assert.equal(take("big.bin"), "large");
  assert.equal(take("sub/new.txt"), "taken");
  assert.equal(taken.length, 1);
});

test("a file swapped while it is copied is dropped again", posix, (t) => {
  const dir = tempDir(t);
  const folder = createWorkspace(path.join(dir, "consens"), "x");
  fs.writeFileSync(path.join(dir, "secret"), "secret");
  const file = path.join(folder, "a.txt");
  fs.writeFileSync(file, "fine");
  let dropped = false;
  assert.equal(takeResult(folder, "a.txt", () => {
    fs.rmSync(file);
    fs.symlinkSync(path.join(dir, "secret"), file);
    return () => { dropped = true; };
  }), null);
  assert.ok(dropped);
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
