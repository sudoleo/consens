/** A prepared Git index cannot lock out editors. Keep the actual originals
 * and the previous index, whatever becomes of the two Git updates.
 *
 * A merge that stopped halfway, at a full disk for example, is settled by the
 * next one that looks at the repository (`settle`): it goes by what is on the
 * disk and by a plan in the private folder, beside the backups and not among
 * them (backups.mjs `notesDir`). A repository can hold anything, so nothing
 * found there alone ever moves a file of the project. */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";

import { gitHouse, notesDir } from "./backups.mjs";
import { inside, restoreName } from "./exchange.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { noSpace, readJson, writeJson } from "./paths.mjs";
import { Names, parts } from "./repository.mjs";
import { backupName, contentOf, copyPlain, openNoLinks } from "./workspace.mjs";

const problem = (code, name) => Object.assign(new Error(code), { code, files: name ? [name] : [] });
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
const sync = file => {
  // FlushFileBuffers needs write access even if all writes have completed.
  const fd = fs.openSync(file, process.platform === "win32" ? "r+" : "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
};
const syncDir = dir => {
  if (process.platform !== "win32") sync(dir);
};
const native = name => name.split("/").join(path.sep);
const numberOf = file => {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.ino ? stat.dev + ":" + stat.ino : "";
};
const MARKER = "consens-merge";
/** What a merge keeps beside the project while it works. */
const AREA = /^consens-saved-[0-9a-f]{16}$/;
/** No merge takes that long. Another program can have the number of one that died. */
const AT_WORK = 60 * 60_000;

function version(root, file, blob = "") {
  const handle = openNoLinks(root, file, fs.constants.O_RDONLY);
  try {
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.nlink !== 1) throw Object.assign(problem("merge_open", file), { linked: stat.isFile() });
    const hash = createHash("sha256");
    const git = blob && createHash(blob.length === 64 ? "sha256" : "sha1").update("blob " + stat.size + "\0");
    const block = Buffer.allocUnsafe(Math.min(128 * 1024, stat.size + 1));
    let total = 0;
    for (let got; (got = fs.readSync(handle, block)) > 0;) {
      const part = block.subarray(0, got);
      hash.update(part);
      if (git) git.update(part);
      if ((total += got) > stat.size) throw problem("merge_open", file);
    }
    if (total !== stat.size) throw problem("merge_open", file);
    return { sum: hash.digest("hex") + ":" + (stat.mode & 0o777), stored: git && git.digest("hex") === blob };
  } finally { fs.closeSync(handle); }
}

export function records(raw, project) {
  const result = [], items = parts(raw);
  for (let i = 0; i < items.length; i += 2) {
    const [before, after, blob] = items[i].slice(1).split(" "), name = items[i + 1];
    if (!name || name.includes("\ufffd") || name.split("/").some(part => !part || /^\.{1,2}$|^\.git$/i.test(part) || (path.sep === "\\" && /[\\:]/.test(part)))) throw problem("merge_unable");
    if (![before, after].every(mode => ["100644", "100755", "000000"].includes(mode))) throw problem("merge_structure", name);
    result.push({ name, blob: before === "000000" ? "" : blob, put: after !== "000000", slot: String(result.length) });
  }
  // Turning a file into a folder can be done by moving the file first.
  // The other direction would displace an entire, possibly non-empty tree.
  const puts = new Set(result.filter(row => row.put).map(row => row.name));
  const removed = new Set(result.filter(row => !row.put).map(row => row.name.normalize("NFC").toLowerCase()));
  for (const { name, put } of result) {
    if (put && removed.has(name.normalize("NFC").toLowerCase()) && (!project || exists(path.join(project, native(name))))) throw problem("merge_structure");
    for (let parent = path.posix.dirname(name); parent !== "."; parent = path.posix.dirname(parent)) {
      if (puts.has(parent)) throw problem("merge_structure");
    }
  }
  return result;
}

/** Whether the program that wrote this is at work with it right now. In this process the turn of the repository says so. */
function working({ pid, started }) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || Math.abs(Date.now() - started) > AT_WORK) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

export class MergeFiles {
  /** `recovery`: the private folder for backups. `title`: of the chat, for whoever looks there. */
  constructor(project, git, rows, common = git, { recovery, title = "", into = "" }) {
    Object.assign(this, { project, git, rows, recovery, title, into });
    // Removing a linked worktree also removes its private Git directory.
    this.common = common;
    this.marker = path.join(common, MARKER);
    this.dir = path.join(common, "consens-saved-" + randomBytes(8).toString("hex"));
    this.stage = path.join(this.dir, "new");
    this.old = path.join(this.dir, "old");
    this.original = path.join(this.dir, "original");
    this.undo = path.join(this.dir, "undo");
    this.index = path.join(git, "index");
    if (exists(this.marker)) throw problem("merge_recover");
  }

  async capture() {
    for (const [i, row] of this.rows.entries()) {
      if (row.blob) {
        try {
          const value = version(this.project, native(row.name), row.blob);
          row.before = value.sum;
          row.stored = value.stored;
        } catch (error) { throw Object.assign(problem("merge_open", row.name), { linked: Boolean(error.linked) }); }
      }
      if (i % 64 === 63) await setImmediate();
    }
  }

  async prepare(ask, head, next) {
    if (fs.statSync(this.project).dev !== fs.statSync(this.common).dev) throw problem("merge_volume");
    const began = { pid: process.pid, started: Date.now() };
    const record = { kind: "merge", folder: this.dir, project: this.project, title: this.title, saved: began.started, ...began };
    // Known before any of it takes room, so that even a part of it is found.
    this.note = noteOf(this.recovery, this.dir);
    writeJson(this.note, record);
    fs.mkdirSync(this.dir, { mode: 0o700 });
    // Test exclusive publication before making changes. The same file
    // publishes the recovery location only once the plan is durable.
    const marker = path.join(this.dir, MARKER);
    fs.writeFileSync(marker, [path.basename(this.dir), began.pid, began.started].join("\n"), { flag: "wx", mode: 0o600 });
    sync(marker);
    try { fs.linkSync(marker, marker + ".link"); }
    catch (error) { throw noSpace(error) ? error : problem("merge_volume"); }
    fs.unlinkSync(marker + ".link");
    for (const dir of [this.stage, this.old, this.undo]) fs.mkdirSync(dir, { mode: 0o700 });
    const index = path.join(this.dir, "index.before");
    fs.copyFileSync(this.index, index, fs.constants.COPYFILE_EXCL);
    sync(index);
    this.before = contentOf(this.dir, "index.before");
    // No -u: Git never installs or removes a file in the project.
    await ask("read-tree", "-i", "-m", head, next);
    const names = this.rows.filter(row => row.put).map(row => row.name);
    if (names.length) {
      const prefix = this.stage.split(path.sep).join("/") + "/";
      await ask("checkout-index", "--prefix=" + prefix, "-z", "--stdin", Buffer.from(names.join("\0") + "\0"));
    }
    this.after = contentOf(this.git, "index.lock");
    // A Git blob can differ from its checkout. Make those bytes durable
    // before renaming anything, even if the directory update never lands.
    fs.mkdirSync(this.original, { mode: 0o700 });
    for (const [i, row] of this.rows.entries()) {
      // A full disk must not stop the files halfway for want of a folder.
      if (row.before) fs.mkdirSync(path.join(this.old, path.dirname(native(row.name))), { recursive: true, mode: 0o700 });
      if (row.before && !row.stored) {
        const saved = path.join(this.original, row.slot);
        await copyPlain(this.project, native(row.name), saved, Infinity);
        if (contentOf(this.original, row.slot) !== row.before.split(":")[0]) throw problem("merge_open", row.name);
        sync(saved);
      }
      if (row.put) row.after = version(this.stage, native(row.name)).sum;
      if (i % 64 === 63) await setImmediate();
    }
    writeJson(this.note, { ...record, plan: { made: identityOf(this.dir), project: this.project, at: identityOf(this.project), git: this.git, into: this.into, head, next, before: this.before, after: this.after, lock: numberOf(this.index + ".lock"), files: this.rows } });
    sync(this.note);
    syncDir(path.dirname(this.note));
    syncDir(this.original);
    syncDir(this.dir);
    fs.linkSync(marker, this.marker);
    this.owned = true;
    syncDir(this.common);
  }

  async install() {
    for (const [i, row] of this.rows.entries()) {
      const file = native(row.name), saved = path.join(this.old, file);
      try {
        inside(this.project, path.dirname(file), at => {
          const target = at(path.basename(file));
          if (row.before) {
            if (exists(saved)) throw problem("merge_recover");
            fs.renameSync(target, saved);
            row.moved = true;
            if (version(this.old, file).sum !== row.before) throw problem("merge_open", row.name);
          }
          if (row.put) {
            const source = path.join(this.stage, file);
            fs.linkSync(source, target);
            fs.unlinkSync(source);
          }
        }, !row.before);
      } catch (error) {
        if (error.code === "merge_recover" || noSpace(error)) throw error;
        throw problem("merge_open", row.name);
      }
      if (i % 64 === 63) await setImmediate();
    }
    syncDir(this.old);
    for (const [i, row] of this.rows.entries()) {
      if (i % 64 === 63) await setImmediate();
      if (row.moved && version(this.old, native(row.name)).sum !== row.before) throw problem("merge_open", row.name);
    }
  }

  /** Before the marker nothing of the project was moved. What was only laid out for it is no backup, and would take the room the next attempt needs. */
  abandon() {
    if (this.owned) return;
    try {
      if (this.note && exists(this.dir)) fs.rmSync(this.dir, { recursive: true, maxRetries: 3 });
      if (this.note) gone(this.note);
    } catch { /* it is registered, and stays visible */ }
  }
}

// Capture before inspecting. A newer save at either name must survive, even
// when it is a prefix of the planned result. Each step can be the last one of
// a process, so where a file is says what was done with it.
function restore(plan, row) {
  const file = native(row.name);
  const [source, saved, kept] = [path.join(plan.dir, "new", file), path.join(plan.dir, "old", file), path.join(plan.dir, "undo", row.slot)];
  let fresh = exists(source);
  if (!exists(saved) && !exists(kept) && (!row.put || (fresh && fresh.nlink === 1))) return;
  const ours = () => {
    try { return version(path.dirname(kept), row.slot).sum === row.after; }
    catch (error) { if (error.code === "merge_open") return false; throw error; }
  };
  try {
    inside(plan.project, path.dirname(file), at => {
      const target = at(path.basename(file));
      // First of all its second name: with two, what this merge put there is taken for somebody else's.
      if (fresh && [target, kept].some(one => numberOf(one) === numberOf(source))) { fs.unlinkSync(source); fresh = null; }
      if (row.put && !exists(kept) && !fresh && exists(target)?.isFile()) fs.renameSync(target, kept);
      if (exists(kept) && !exists(target) && !ours()) restoreName(kept, target);
      if (exists(saved) && !exists(target)) restoreName(saved, target);
      // A file with two names is taken for somebody else's the next time.
      for (const one of [kept, saved]) if (numberOf(one) && numberOf(one) === numberOf(target)) fs.unlinkSync(one);
    }, Boolean(exists(saved)));
  } catch (error) {
    // Something newer has the place, and the original stays in the backup.
    if (!["EEXIST", "ENOENT", "ENOTDIR", "ELOOP", "link"].includes(error.code) && error.message !== "link") throw error;
  }
}

/** Puts the index of before back, but only in the place of the one this merge made. */
async function restoreIndex(plan, git) {
  const index = path.join(plan.git, "index"), lock = index + ".lock", before = path.join(plan.dir, "index.before"), after = path.join(plan.dir, "index.after");
  if (!exists(before) || (exists(index) && contentOf(plan.git, "index") === plan.before)) return;
  // A second name takes no room, unlike a copy.
  try { fs.linkSync(before, lock); }
  catch (error) { throw error.code === "EEXIST" ? problem("merge_pending") : error; }
  try {
    if (exists(index)) {
      // Git writes new times into an index it only looked at.
      const ours = contentOf(plan.git, "index") === plan.after || await git(plan.git, ["diff-index", "--cached", "--quiet", plan.next, "--"], { env: { GIT_INDEX_FILE: index } }).then(() => true, error => {
        if (error.exit === 1) return false;
        throw error;
      });
      if (!ours) return;
      fs.renameSync(index, after);
    }
    fs.linkSync(lock, index);
  } finally { fs.unlinkSync(lock); }
  // An index with a second name is left out of a copy of the project.
  fs.unlinkSync(before);
}

/** A lock of Git that this merge took and could not give back. Any other one is somebody's who is at work. */
function unlock(plan) {
  const lock = path.join(plan.git, "index.lock"), number = numberOf(lock);
  if (number && [plan.lock, numberOf(path.join(plan.dir, "index.before")), numberOf(path.join(plan.git, "index"))].includes(number)) fs.renameSync(lock, path.join(plan.dir, "index.left"));
}

const gone = file => { try { fs.unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; } };

/** What is written down of a merge. No person clears up there, unlike among the backups. */
const noteOf = (recovery, dir) => path.join(notesDir(recovery), path.basename(dir) + ".json");

/** Every merge that is not laid aside yet: `{file, record}`. */
export function merges(recovery) {
  const notes = notesDir(recovery);
  return fs.readdirSync(notes).flatMap(name => {
    try {
      const file = path.join(notes, name), record = readJson(file);
      return record?.kind === "merge" && AREA.test(path.basename(record.folder)) && name === path.basename(record.folder) + ".json" ? [{ file, record }] : [];
    } catch { return []; }
  });
}

/** Whether a file of the project may lie below this folder. */
function displaced(dir) {
  if (!straight(dir)) return true;
  return Boolean(exists(dir)) && fs.readdirSync(dir, { withFileTypes: true }).some(entry => !entry.isDirectory() || displaced(path.join(dir, entry.name)));
}

/**
 * Lays what a merge kept among the backups, with a rename that keeps every
 * file, also for an editor that still writes to it. Where it displaced nothing
 * there is nothing to lay aside. Goes on from wherever the last try ended.
 */
export function shelve({ file, record }, recovery) {
  const { folder: dir, unknown, project, title, saved } = record, common = path.dirname(dir);
  if (working(record) || !exists(common)) return;
  try {
    if (exists(dir)) {
      // Without a plan nothing was moved yet, unless nobody here knows what the folder is of.
      if (!unknown && !["old", "undo", "files", "details"].some(name => displaced(path.join(dir, name)))) fs.rmSync(dir, { recursive: true, maxRetries: 3 });
      else {
        const details = path.join(dir, "details"), own = ["files", "details", "record.json"];
        if (exists(path.join(dir, "old"))) fs.renameSync(path.join(dir, "old"), path.join(dir, "files"));
        fs.mkdirSync(details, { recursive: true, mode: 0o700 });
        for (const name of fs.readdirSync(dir)) if (!own.includes(name)) fs.renameSync(path.join(dir, name), path.join(details, name));
        writeJson(path.join(dir, "record.json"), { kind: "merge", project, title, saved });
        const name = backupName({ project, title, saved });
        try { fs.renameSync(dir, path.join(recovery, name)); }
        catch (error) {
          if (error.code !== "EXDEV") throw error;
          fs.renameSync(dir, path.join(gitHouse(recovery, common, project), name));
        }
      }
    }
    gone(file);
  } catch { /* A program on Windows can hold a file in it. The next look tries again. */ }
}

/**
 * Brings the last merge of this repository to an end, inside its turn. Resolves
 * to "" where there was none, "done" with everything in the branch, "back" with
 * the project as it was, and "left" where somebody went on with the project
 * meanwhile: then nothing in it is touched. Throws what the disk says, and the
 * next call goes on from there. `git(dir, args, more)` asks Git.
 */
export async function settle(common, recovery, git) {
  const marker = path.join(common, MARKER);
  if (!exists(marker)) return "";
  const [name, pid, started] = fs.readFileSync(marker, "utf8").split("\n");
  if (!AREA.test(name)) throw problem("merge_recover");
  if (working({ pid: Number(pid), started: Number(started) })) throw problem("merge_pending");
  const dir = path.join(common, name);
  let one = merges(recovery).find(({ record }) => record.folder === dir);
  const plan = one?.record.plan && { ...one.record.plan, dir };
  let state = "left";
  // Without its plan, which another account can have, or with other folders by now there is nothing to go by.
  if (plan && sameFolder(plan.made, identityOf(dir)) && ["", "old", "new", "undo"].every(sub => straight(path.join(dir, sub))) && exists(plan.git)) {
    unlock(plan);
    const names = new Names({ git: plan.git, common }), tip = names.commit("refs/heads/" + plan.into);
    if (tip === plan.next || (tip !== plan.head && await git(common, ["merge-base", "--is-ancestor", plan.next, tip]).then(() => true, () => false))) state = "done";
    else if (tip === plan.head && names.head.branch === plan.into && sameFolder(plan.at, identityOf(plan.project))) {
      let trouble = null;
      for (const [i, row] of plan.files.slice().reverse().entries()) {
        if (i % 64 === 63) await setImmediate();
        try { restore(plan, row); } catch (error) { trouble ||= error; }
      }
      await restoreIndex(plan, git).catch(error => { trouble ||= error; });
      if (trouble) throw trouble;
      state = "back";
    }
  }
  if (!one && exists(dir)) {
    // What lies there is somebody's, and has to be found.
    const project = path.basename(common) === ".git" ? path.dirname(common) : common;
    one = { file: noteOf(recovery, dir), record: { kind: "merge", folder: dir, project, title: "", saved: Date.now(), unknown: true } };
    writeJson(one.file, one.record);
  }
  gone(marker);
  try {
    gone(path.join(dir, MARKER));
    syncDir(common);
  } catch { /* the marker is gone, and only that counts */ }
  if (one) shelve(one, recovery);
  return state;
}

/** A folder that somebody put a link in the place of is no longer ours to work in. One that was deleted holds nothing. */
function straight(dir) {
  const stat = exists(dir);
  return !stat || (stat.isDirectory() && fs.realpathSync(path.dirname(dir)) === path.dirname(dir));
}
