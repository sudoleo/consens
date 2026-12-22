/**
 * Nothing is ever lost by taking changes back or bringing them back: whatever an
 * editor, a full disk or a crash does in between, every version that lay in the
 * project lies there afterwards or in the backup.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { LEFTOVER } from "../../connect/swap.mjs";
import { Undo } from "../../connect/undo.mjs";
import { tempDir } from "./helpers.mjs";

const [CHAT, TURN] = ["a".repeat(32), "b".repeat(32)];
const real = { ...fs };
const HOOKED = ["lstatSync", "statSync", "fstatSync", "openSync", "closeSync", "readFileSync", "writeSync", "fsyncSync", "fchmodSync", "linkSync", "copyFileSync", "chmodSync",
  "renameSync", "unlinkSync", "symlinkSync", "mkdirSync", "rmdirSync", "rmSync", "readdirSync", "realpathSync", "writeFileSync", "existsSync"];
const CHANGING = new Set(["writeSync", "linkSync", "copyFileSync", "renameSync", "unlinkSync", "mkdirSync", "rmdirSync", "fsyncSync", "fchmodSync", "writeFileSync"]);
const NAMES = ["a.txt", "b.txt", "dir/a.txt", "dir/b.txt", "dir/deep/c.txt", "dir", "A.txt"];

/** The same numbers for the same seed on every computer. */
function dice(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (part) => next() < part, below: (count) => Math.floor(next() * count), one: (list) => list[Math.floor(next() * list.length)] };
}

/** Calls `at(name, args, number)` before every use of the disk; what it returns replaces the call. */
function hook(at) {
  let number = 0;
  for (const name of HOOKED) {
    fs[name] = (...args) => {
      number += 1;
      const other = at(name, args, number);
      return other ? other() : name === "fsyncSync" ? undefined : real[name](...args);
    };
  }
  fs.realpathSync.native = real.realpathSync.native;
}
const isFile = (file) => { try { return real.lstatSync(file).isFile(); } catch { return false; } };
const unhook = () => { for (const name of HOOKED) fs[name] = real[name]; };

function contents(dir) {
  const found = [];
  for (const entry of real.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) found.push([path.relative(dir, path.join(entry.parentPath, entry.name)), real.readFileSync(path.join(entry.parentPath, entry.name), "utf8")]);
  }
  return found.sort(([a], [b]) => (a < b ? -1 : 1));
}

async function round(seed) {
  const { chance, below, one } = dice(seed);
  const story = [];
  const folder = tempDir();
  const dir = tempDir();
  let count = 0;
  const fresh = (who) => `${who} ${count += 1} ${"x".repeat(below(40))}`;
  const at = (name) => path.join(folder, name);
  /** Like a person or a tool: it may not work, and then nothing happened. */
  const change = (who) => {
    const name = one(NAMES);
    const what = one(["write", "write", "replace", "remove", "rename"]);
    story.push(`${who} ${what} ${name}`);
    try {
      const old = isFile(at(name)) ? real.readFileSync(at(name), "utf8") : null;
      const text = fresh(who);
      if (what === "rename") {
        const to = one(NAMES);
        if (old === null || real.lstatSync(at(to), { throwIfNoEntry: false })) return {};
        real.mkdirSync(path.dirname(at(to)), { recursive: true });
        real.renameSync(at(name), at(to));
        return {};
      }
      if (what === "remove") {
        if (old !== null) real.unlinkSync(at(name));
        return { old };
      }
      real.mkdirSync(path.dirname(at(name)), { recursive: true });
      if (what === "replace") {
        real.writeFileSync(at("dir.tmp"), text);
        real.renameSync(at("dir.tmp"), at(name));
      } else real.writeFileSync(at(name), text);
      return { old, text };
    } catch {
      real.rmSync(at("dir.tmp"), { force: true });
      return {};
    }
  };

  for (let left = 1 + below(5); left > 0; left -= 1) change("before");
  const before = contents(folder);
  let undo = new Undo({ dir });
  const apart = chance(0.25);
  const open = () => {
    undo = new Undo({ dir });
    if (apart) undo.near = () => false;
  };
  open();
  const job = await undo.begin({ chat: CHAT, turn: TURN, folder });
  for (let left = 1 + below(5); left > 0; left -= 1) change("answer");
  const after = contents(folder);
  if (!undo.finish(job)?.undo) return "";
  const all = () => undo.record(CHAT, TURN).files.map((file) => file.path.split(path.sep).join("/"));

  /** What has to be somewhere in the end. What an editor itself wrote over or removed is not this program's doing. */
  const wanted = new Set([...before, ...after].map(([, text]) => text));
  const given = new Set(wanted);
  const quiet = chance(0.2);
  let clean = true;
  for (let step = 0; step < 1 + below(4); step += 1) {
    const again = step % 2 === 1;
    const fault = quiet ? "" : one(["", "editor", "editor", "error", "crash", "crash", "handle"]);
    const when = new Set(Array.from({ length: fault === "editor" ? 1 + below(3) : 1 }, () => 1 + below(220)));
    const long = fault === "error" && chance(0.5);
    const code = one(["EIO", "ENOSPC", "EACCES"]);
    let handle;
    let over = "";
    if (fault === "handle" && !apart) {
      over = one(NAMES);
      if (isFile(at(over))) handle = real.openSync(at(over), "r+");
    }
    story.push(`${again ? "redo" : "undo"} ${fault} ${[...when]}${apart ? " apart" : ""}`);
    const also = all();
    let dead = false;
    let failing = 0;
    hook((name, args, number) => {
      if (dead || (fault === "crash" && when.has(number))) {
        if (!dead && name === "writeSync") real.writeSync(args[0], args[1], args[2], Math.floor(args[3] / 2), args[4]);
        dead = true;
        if (name === "closeSync") real.closeSync(...args);
        return () => { throw Object.assign(new Error("crash"), { code: "CRASH" }); };
      }
      if (fault === "error" && CHANGING.has(name) && (number >= [...when][0]) && (failing === 0 || long)) {
        failing += 1;
        if (failing < 12) return () => { throw Object.assign(new Error("fault"), { code }); };
      }
      if (fault === "editor" && when.has(number)) {
        const { old, text } = change(`editor at ${name}`);
        if (old && !given.has(old)) wanted.delete(old);
        if (text) wanted.add(text);
      }
      if (handle !== undefined && when.has(number)) {
        const text = fresh("handle").padEnd(120, ".");
        const old = String(real.readFileSync(handle));
        if (!given.has(old)) wanted.delete(old);
        real.writeSync(handle, text, 0);
        wanted.add(text);
        real.closeSync(handle);
        handle = undefined;
      }
      return null;
    });
    try {
      undo.apply(CHAT, TURN, again, also);
    } catch (error) {
      if (!["undo_failed", "CRASH"].includes(error.code)) throw Object.assign(error, { story });
    } finally {
      unhook();
      if (handle !== undefined) real.closeSync(handle);
    }
    clean = !["error", "crash"].includes(fault);
    if (dead || chance(0.2)) {
      open();
      undo.resume(() => true);
      if (chance(0.3) || dead || fault === "error") undo.clean();
      clean = true;
    }
    const there = new Set([...contents(folder), ...contents(path.join(dir, "places"))].map(([, text]) => text));
    for (const text of wanted) assert.ok(there.has(text), `seed ${seed} lost "${text.trim()}"\n${story.join("\n")}`);
    if (clean) assert.deepEqual(contents(folder).filter(([name]) => LEFTOVER.test(name)), [], `seed ${seed} left something\n${story.join("\n")}`);
    if (quiet) assert.deepEqual(contents(folder), again ? after : before, `seed ${seed}\n${story.join("\n")}`);
  }
  return quiet ? "quiet" : "loud";
}

test("every version that ever lay in the project lies there afterwards or in the backup", { timeout: 60_000 }, async (t) => {
  t.after(unhook);
  const seen = { quiet: 0, loud: 0, "": 0 };
  const end = Date.now() + 40_000;
  const first = Number(process.env.CONSENS_TEST_SEED) || 1;
  const last = process.env.CONSENS_TEST_SEED ? first : 400;
  for (let seed = first; seed <= last && Date.now() < end; seed += 1) seen[await round(seed)] += 1;
  if (last > first) assert.ok(seen.quiet > 20 && seen.loud > 100, JSON.stringify(seen));
});
