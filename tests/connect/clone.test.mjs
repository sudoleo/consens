import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { copier } from "../../connect/clone.mjs";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";
import { copyPlain, copyWorkspace } from "../../connect/workspace.mjs";
import { tempDir } from "./helpers.mjs";

const mac = { skip: process.platform !== "darwin" };
const size = 1024 * 1024;

// du counts shared blocks for both files. ATTR_CMNEXT_PRIVATESIZE reports
// only the space released by removing this particular file.
function privateBytes(...files) {
  const script = `
import ctypes, os, struct, sys
lib = ctypes.CDLL(None, use_errno=True)
attrs = ctypes.create_string_buffer(struct.pack("=HHIIIII", 5, 0, 0, 0, 0, 0, 8))
for name in sys.argv[1:]:
    result = ctypes.create_string_buffer(12)
    if lib.getattrlist(os.fsencode(name), attrs, result, len(result), 0x20):
        raise OSError(ctypes.get_errno(), name)
    length, count = struct.unpack("=IQ", result.raw)
    assert length == 12
    print(count)
`;
  return execFileSync("python3", ["-c", script, ...files], { encoding: "utf8" }).trim().split("\n").map(Number);
}

test("on APFS the working copy and filtered base share data until one file changes", mac, async t => {
  const root = tempDir(t);
  if (fs.statfsSync(root).type !== 0x1a) return t.skip("not APFS");
  const source = path.join(root, "source");
  const name = "ä \"Zeile\"\n.txt";
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, name), Buffer.alloc(size, 65), { mode: 0o755 });
  fs.writeFileSync(path.join(source, "large"), Buffer.alloc(size + 1));
  fs.symlinkSync(name, path.join(source, "link"));
  for (const dir of ["node_modules", ".claude/worktrees", "ios/build", "_preview"]) {
    fs.mkdirSync(path.join(source, dir), { recursive: true });
    fs.writeFileSync(path.join(source, dir, "a"), Buffer.alloc(size, 66));
  }
  const copies = new Copies({ dir: path.join(root, "copies"), files: path.join(root, "chats") });
  const { id, folder } = await copies.make(source, "example");
  const base = copies.path(id, "base");
  for (const skipped of ["node_modules", ".claude/worktrees", "large", "link"]) assert.ok(!fs.existsSync(path.join(base, skipped)));
  const [original, work, start] = [source, folder, base].map(dir => path.join(dir, name));
  const measured = privateBytes(work, start, path.join(base, "ios/build/a"), path.join(base, "_preview/a"));
  assert.deepEqual(measured, [0, 0, 0, 0]);
  assert.equal(fs.statSync(start).mode & 0o777, 0o755);
  assert.ok(Math.abs(fs.statSync(start).mtimeMs - fs.statSync(original).mtimeMs) < 2);
  fs.writeFileSync(work, Buffer.alloc(size, 67));
  assert.deepEqual(privateBytes(work, start), [size, 0]);
  assert.deepEqual(fs.readFileSync(start), Buffer.alloc(size, 65));
  assert.deepEqual(fs.readFileSync(original), fs.readFileSync(start));
});

test("on APFS a fork and an individual file share blocks through their open handles", mac, async t => {
  const root = tempDir(t);
  if (fs.statfsSync(root).type !== 0x1a) return t.skip("not APFS");
  const [source, fork, file] = ["source", "fork", "file"].map(name => path.join(root, name));
  fs.mkdirSync(source);
  fs.mkdirSync(fork);
  fs.writeFileSync(path.join(source, "one"), Buffer.alloc(size, 65), { mode: 0o755 });
  await copyWorkspace(source, fork);
  assert.equal(await copyPlain(source, "one", file, size), size);
  assert.deepEqual(privateBytes(path.join(fork, "one"), file), [0, 0]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(fork, "one")).mode & 0o777, 0o755);
  await assert.rejects(copyPlain(source, "one", file, size), { code: "EEXIST" });
});

test("on APFS the temporary repository shares a large Git index", mac, async t => {
  const root = tempDir(t);
  if (fs.statfsSync(root).type !== 0x1a) return t.skip("not APFS");
  const project = path.join(root, "project");
  execFileSync("git", ["init", "-q", project]);
  const index = path.join(project, ".git", "index");
  fs.writeFileSync(index, Buffer.alloc(size, 65));
  const repository = new Repository({ home: root, tmp: () => root });
  const result = await repository.inside(project, async () => {
    const own = fs.readdirSync(root).find(name => name.startsWith("git-"));
    return privateBytes(path.join(root, own, "index"));
  });
  assert.deepEqual(result, [0]);
});

test("a failed pair never replaces an existing destination or spoils another pair", async t => {
  const root = tempDir(t);
  const [source, first, second] = ["from", "first", "second"].map(name => path.join(root, name));
  fs.writeFileSync(source, Buffer.alloc(size, 65));
  fs.writeFileSync(first, "mine");
  const copy = copier();
  await Promise.all([assert.rejects(copy(source, first, size), { code: "EEXIST" }), copy(source, second, size)]);
  assert.equal(fs.readFileSync(first, "utf8"), "mine");
  assert.deepEqual(fs.readFileSync(second), fs.readFileSync(source));
});

test("the base checks cancellation between large clone batches and waits before cleanup", mac, async t => {
  const root = tempDir(t);
  const source = path.join(root, "source");
  fs.mkdirSync(path.join(source, "source"), { recursive: true });
  for (let i = 0; i < 1100; i++) fs.writeFileSync(path.join(source, "source", String(i)), Buffer.alloc(128));
  const copies = new Copies({ dir: path.join(root, "copies"), files: path.join(root, "work") });
  let base, written;
  const begin = copies.begin.bind(copies);
  t.mock.method(copies, "begin", (copy, ...args) => {
    base = copies.path(copy.id, "base", "source");
    return begin(copy, ...args);
  });
  await assert.rejects(copies.make(source, "sample", () => {
    if (!base || !fs.existsSync(base)) return false;
    written = fs.readdirSync(base).length;
    return written > 0;
  }), { code: "cancelled" });
  assert.ok(written > 0 && written < 1100);
  assert.deepEqual(fs.readdirSync(copies.files), []);
  assert.deepEqual(fs.readdirSync(copies.dir), []);
});
