/** One version of a file for another in a folder of the person's: whole or not at all, and never over somebody else's. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { alike, besides, exchange, look, mend, sumOf } from "../../connect/exchange.mjs";
import { tempDir } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const text = (words, mode = 0o644) => (words === null ? null : { bytes: Buffer.from(words), sum: sumOf(Buffer.from(words)), mode });
const NAMES = { recovery: { root: tempDir() }, fresh: ".consens-1.new", aside: ".consens-1.old" };

function place(files = {}) {
  const folder = path.join(tempDir(), "project");
  fs.mkdirSync(folder);
  const at = (name) => path.join(folder, name);
  for (const [name, words] of Object.entries(files)) { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), words); fs.chmodSync(at(name), 0o644); }
  return { folder, at, read: (name) => { try { return fs.readFileSync(at(name), "utf8"); } catch { return null; } }, all: () => fs.readdirSync(folder, { recursive: true }).sort() };
}

/** Does `work` right before the so-many-th call of one of these. */
function before(t, name, count, work) {
  const real = fs[name];
  let left = count;
  t.after(() => { fs[name] = real; });
  fs[name] = (...args) => {
    left -= 1;
    if (left === 0) { fs[name] = real; work(...args); }
    return real(...args);
  };
}

test("a file changes, comes, goes and keeps its rights, and nothing lies beside it", () => {
  const { folder, at, read, all } = place({ "a/b.txt": "new" });
  assert.equal(exchange(folder, "a/b.txt", look(folder, "a/b.txt"), text("old", 0o755), NAMES), true);
  assert.deepEqual([read("a/b.txt"), all()], ["old", ["a", path.join("a", "b.txt")]]);
  if (process.platform !== "win32") assert.equal(fs.statSync(at("a/b.txt")).mode & 0o777, 0o755);
  assert.equal(exchange(folder, "a/b.txt", look(folder, "a/b.txt"), null, NAMES), true);
  assert.deepEqual(all(), ["a"]);
  assert.equal(exchange(folder, "new/deep/c.txt", null, text("c"), NAMES), true);
  assert.deepEqual([read("new/deep/c.txt"), all()], ["c", ["a", "new", path.join("new", "deep"), path.join("new", "deep", "c.txt")]]);
});

test("what somebody else saved stays, whenever they did", (t) => {
  const theirs = () => fs.writeFileSync(path.join(folder, "a.txt"), "theirs");
  const { folder, read, all } = place({ "a.txt": "mine" });
  const from = look(folder, "a.txt");
  // After the look at it.
  before(t, "renameSync", 1, theirs);
  assert.equal(exchange(folder, "a.txt", from, text("old"), NAMES), false);
  assert.deepEqual([read("a.txt"), all()], ["theirs", ["a.txt"]]);
  // While it has the other name: saved as a new file, and the old one is not lost with it.
  fs.writeFileSync(path.join(folder, "a.txt"), "mine");
  before(t, "linkSync", 2, theirs);
  assert.equal(exchange(folder, "a.txt", from, text("old"), NAMES), false);
  assert.deepEqual([read("a.txt"), all()], ["theirs", ["a.txt"]]);
  // An open handle can write the same number of bytes before the timestamp changes.
  fs.writeFileSync(path.join(folder, "a.txt"), "mine");
  const handle = fs.openSync(path.join(folder, "a.txt"), "r+");
  const stamp = 1_700_000_000;
  try {
    fs.futimesSync(handle, stamp, stamp);
    before(t, "linkSync", 2, () => {
      fs.writeSync(handle, "late", 0);
      fs.futimesSync(handle, stamp, stamp);
    });
    assert.equal(exchange(folder, "a.txt", from, text("old"), NAMES), false);
  } finally {
    fs.closeSync(handle);
  }
  assert.deepEqual([read("a.txt"), all()], ["late", ["a.txt"]]);
  // One that is to go, and one that was to be new.
  before(t, "renameSync", 1, theirs);
  assert.equal(exchange(folder, "a.txt", look(folder, "a.txt"), null, NAMES), false);
  assert.equal(exchange(folder, "a.txt", null, text("x"), NAMES), false);
  assert.deepEqual([read("a.txt"), all()], ["theirs", ["a.txt"]]);
});

for (const step of ["linkSync", "unlinkSync"]) {
  test(`two saves during the exchange both survive (${step})`, (t) => {
    const { folder, at, read } = place({ "a.txt": "mine" });
    before(t, step, step === "linkSync" ? 2 : 3, () => {
      fs.writeFileSync(at(NAMES.aside), "late");
      fs.writeFileSync(at("a.txt"), "another save");
    });
    assert.equal(exchange(folder, "a.txt", look(folder, "a.txt"), text("old"), NAMES), false);
    assert.deepEqual([read("a.txt"), read(NAMES.aside), read(NAMES.fresh)], ["another save", "late", null]);
  });
}

test("links, folders, second names and other spellings are left alone", posix, () => {
  const { folder, at, read } = place({ "a.txt": "a", "README.md": "r" });
  const outside = path.join(tempDir(), "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "x.txt"), "outside");
  fs.symlinkSync(path.join(outside, "x.txt"), at("link.txt"));
  fs.symlinkSync(outside, at("dir"));
  fs.linkSync(path.join(outside, "x.txt"), at("hard.txt"));
  assert.deepEqual(["link.txt", "hard.txt", "dir", "dir/x.txt"].map((name) => look(folder, name)), ["link", "link", "link", "link"]);
  if (process.platform === "darwin") assert.equal(look(folder, "readme.md"), "name");
  // A folder becomes a link after the look: nothing is written where that leads.
  fs.mkdirSync(at("sub"));
  fs.writeFileSync(at("sub/x.txt"), "outside");
  const from = look(folder, "sub/x.txt");
  fs.renameSync(at("sub"), at("was"));
  fs.symlinkSync(outside, at("sub"));
  assert.throws(() => exchange(folder, "sub/x.txt", from, text("written"), NAMES));
  assert.throws(() => exchange(folder, "sub/new.txt", null, text("written"), NAMES));
  assert.deepEqual([fs.readFileSync(path.join(outside, "x.txt"), "utf8"), fs.readdirSync(outside), read("a.txt")], ["outside", ["x.txt"], "a"]);
});

test("a disk that refuses leaves the file as it was", posix, (t) => {
  const { folder, at, read, all } = place({ "a.txt": "mine" });
  fs.chmodSync(folder, 0o500);
  assert.throws(() => exchange(folder, "a.txt", look(folder, "a.txt"), text("old"), NAMES), { code: "EACCES" });
  fs.chmodSync(folder, 0o700);
  for (const name of ["linkSync", "writeFileSync"]) {
    before(t, name, 1, () => { throw Object.assign(new Error("full"), { code: "EIO" }); });
    // A disk without hard links must keep the original in place.
    try { exchange(folder, "a.txt", look(folder, "a.txt"), text("old"), NAMES); } catch (error) { assert.equal(error.code, "EIO"); }
    if (read("a.txt") === "old") exchange(folder, "a.txt", look(folder, "a.txt"), text("mine"), NAMES);
  }
  assert.deepEqual([read("a.txt"), all()], ["mine", ["a.txt"]]);
  assert.ok(at);
});

/** Dies at each step in turn, as a program does that is killed: whatever comes after it never happens. */
test("cut off at any step, the next start leaves one of the two versions and nothing beside it", () => {
  const steps = ["openSync", "writeFileSync", "fchmodSync", "fsyncSync", "renameSync", "linkSync", "unlinkSync", "mkdirSync"];
  const real = Object.fromEntries(steps.map((name) => [name, fs[name]]));
  for (const [from, to] of [["mine", "old"], ["mine", null], [null, "old"]]) {
    let died = 0;
    for (let count = 1; ; count += 1) {
      const { folder, read, all } = place(from === null ? {} : { "a.txt": from });
      const [now, next] = [look(folder, "a.txt"), text(to)];
      let left = count;
      let dead = false;
      for (const name of steps) {
        fs[name] = (...args) => {
          if (dead) throw Object.assign(new Error("dead"), { code: "DEAD" });
          const done = real[name](...args);
          left -= 1;
          if (left === 0) dead = true;
          return done;
        };
      }
      const names = { ...besides(), recovery: { root: tempDir() } };
      try { exchange(folder, "a.txt", now, next, names); } catch (error) { assert.equal(error.code, "DEAD"); }
      Object.assign(fs, real);
      const done = mend(folder, "a.txt", now, next, names);
      assert.equal(read("a.txt"), done ? to : from, `${from} to ${to}, step ${count}`);
      assert.deepEqual(all(), (done ? to : from) === null ? [] : ["a.txt"], `${from} to ${to}, step ${count}`);
      assert.equal(alike(look(folder, "a.txt"), done ? next : now), true);
      if (!dead) break;
      died += 1;
    }
    assert.ok(died > 2, "it was cut off in between");
  }
});

test("the next start gives somebody else's version its name back", () => {
  const { folder, at, read, all } = place({ [NAMES.aside]: "theirs" });
  assert.equal(mend(folder, "a.txt", text("mine"), text("old"), NAMES), false);
  assert.deepEqual([read("a.txt"), all()], ["theirs", ["a.txt"]]);
  // They wrote through an open handle, and ours stands there already.
  fs.renameSync(at("a.txt"), at(NAMES.aside));
  fs.writeFileSync(at("a.txt"), "old", { mode: 0o644 });
  fs.chmodSync(at("a.txt"), 0o644);
  assert.equal(mend(folder, "a.txt", text("mine"), text("old"), NAMES), false);
  assert.deepEqual([read("a.txt"), all()], ["theirs", ["a.txt"]]);
  assert.equal(mend(path.join(folder, "gone"), "a.txt", text("mine"), text("old"), NAMES), false);
});
