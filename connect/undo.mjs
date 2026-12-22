/**
 * What an answer changed in its folder, and the way back. Before every answer
 * the folder's files are copied to ~/.consens/undo; what is still there
 * unchanged since the last time is not copied again.
 *
 *   places/<folder>/last.json   the files as last copied, with what tells whether they changed
 *   places/<folder>/<id>        the content of one file
 *   records/<chat>-<turn>.json  one answer: each changed file before and after
 *
 * The folder is the user's and commands may still run in it, so files are
 * opened only through `openNoLinks`, and nothing is written over that is no
 * longer as the answer left it.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

import { count, lineDiff, places } from "./diff.mjs";
import { noSpace, privateDir, readJson, sweep, writeJson } from "./paths.mjs";
import { within } from "./places.mjs";
import { run } from "./process.mjs";
import { openNoLinks } from "./workspace.mjs";

const MB = 1024 * 1024;
export const LIMITS = { file: 20 * MB, all: 500 * MB, files: 50_000, depth: 40, records: 10, days: 7 };
/** A copy of a whole folder is only worth its space while somebody works in it. */
const BASE_DAYS = 1;
const DAY = 86_400_000;
const LISTED = 200;
const TEXT = MB;
const CLONE = MB;
const SKIP = new Set([
  ".git", "node_modules", "venv", ".venv", "__pycache__", "site-packages", "target", ".next", ".nuxt", ".cache", ".gradle", ".tox",
  ".mypy_cache", ".pytest_cache", "DerivedData", ".cc-writes", ".DS_Store",
]);
/** Made by a build only where something is built; elsewhere it may be anybody's folder. */
const BUILT = new Set(["build", "dist", "out"]);
const BUILDS = ["package.json", "pyproject.toml", "setup.py", "Cargo.toml", "build.gradle", "build.gradle.kts", "CMakeLists.txt", "Makefile", "composer.json"];

const stampOf = ({ size, mtimeMs, ctimeMs, ino }) => `${size} ${mtimeMs} ${ctimeMs} ${ino}`;
const RECORD = /^[0-9a-f]{32}-[0-9a-f]{32}\.json$/;

/** Every plain file with its size and stamp. Links are left alone, wherever they lead. */
export function list(folder, limits = LIMITS) {
  const files = new Map();
  const dirs = new Set();
  let whole = true;
  const visit = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
      if (fs.realpathSync(dir) !== dir) return;
    } catch {
      return;
    }
    const names = new Set(entries.map((entry) => entry.name));
    const builds = BUILDS.some((name) => names.has(name));
    for (const entry of entries) {
      if (SKIP.has(entry.name) || (builds && BUILT.has(entry.name))) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth >= limits.depth) whole = false;
        else {
          dirs.add(path.relative(folder, full));
          visit(full, depth + 1);
        }
      }
      if (!entry.isFile()) continue;
      if (files.size >= limits.files) {
        whole = false;
        return;
      }
      try {
        const stat = fs.lstatSync(full);
        files.set(path.relative(folder, full), { size: stat.size, stamp: stampOf(stat), one: stat.nlink === 1 });
      } catch { /* gone again */ }
    }
  };
  visit(folder, 0);
  return { files, dirs, whole };
}

/** The same for these files alone, without looking at the rest of the folder. */
function listed(folder, names) {
  const found = { files: new Map(), dirs: new Set(), whole: true };
  for (const name of names) {
    let dir = path.dirname(name);
    try {
      const real = path.join(folder, dir);
      if (fs.realpathSync(real) !== real) continue;
      for (; dir !== "."; dir = path.dirname(dir)) found.dirs.add(dir);
      const stat = fs.lstatSync(path.join(folder, name));
      if (stat.isFile()) found.files.set(name, { size: stat.size, stamp: stampOf(stat), one: stat.nlink === 1 });
    } catch { /* not there, or not yet */ }
  }
  return found;
}

/** Relative paths as they are used here. One that leads out is a mistake of the caller, not something to leave out quietly. */
function plainNames(names) {
  return [...new Set(names.map((name) => {
    const plain = path.normalize(name);
    if (path.isAbsolute(name) || plain === "." || plain.split(path.sep)[0] === "..") throw Object.assign(new Error("path"), { code: "path" });
    return plain;
  }))].sort();
}

/** The content through one handle that was checked, or null. */
function read(folder, name, limit) {
  let handle;
  try {
    handle = openNoLinks(folder, name, fs.constants.O_RDONLY);
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.size > limit) return null;
    return { bytes: fs.readFileSync(handle), stamp: stampOf(stat), mode: stat.mode & 0o777, one: stat.nlink === 1 };
  } catch {
    return null;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

const isText = (bytes) => bytes.length <= TEXT && !bytes.includes(0);
const shownPath = (name) => name.split(path.sep).join("/");
const nobody = { files: new Map(), dirs: new Set(), whole: true };

export class Undo {
  constructor({ dir, limits = {}, clock = Date.now, log = () => {} }) {
    Object.assign(this, { dir, limits: { ...LIMITS, ...limits }, clock, log });
    this.jobs = new Set();
  }

  recordFile(chat, turn) { return path.join(this.dir, "records", `${chat}-${turn}.json`); }

  placeOf(folder) { return path.join(this.dir, "places", createHash("sha256").update(folder).digest("hex").slice(0, 24)); }

  /**
   * Before an answer. Never throws: without a copy the answer still comes, and
   * its list says why nothing can be taken back.
   *
   * With `only` it is for these files of the folder, which this program is
   * about to write itself outside of an answer. `finish` has to follow in any
   * case, also when the writing fails halfway.
   */
  async begin({ chat, turn, folder, only, over = () => false }) {
    const job = { chat, turn, folder, only: only && plainNames(only), place: this.placeOf(folder), before: nobody, base: {}, note: "", shared: false };
    // Whose change is whose cannot be told where two worked at once, so neither can take back the other's work.
    for (const other of this.besides(folder)) other.shared = job.shared = true;
    this.jobs.add(job);
    try {
      job.before = this.look(job);
      const sizes = [...job.before.files.values()].map(({ size }) => (size > this.limits.file ? 0 : size));
      if (!job.before.whole || sizes.reduce((sum, size) => sum + size, 0) > this.limits.all) job.note = "large";
      else await this.copy(job, over);
    } catch (error) {
      this.log("undo_failed", { error: error.code || error.name });
      job.note = "space";
      job.base = {};
    }
    return job;
  }

  look({ folder, only }) { return only ? listed(folder, only) : list(folder, this.limits); }

  /** Who works in this folder, above it or in it. */
  besides(folder) { return [...this.jobs].filter((job) => within(job.folder, folder) || within(folder, job.folder)); }

  async copy(job, over) {
    privateDir(job.place);
    const last = readJson(path.join(job.place, "last.json"), {}, { damaged: {} })?.files || {};
    // What is known of the other files stays known.
    if (job.only) job.base = Object.fromEntries(Object.entries(last).filter(([name]) => !job.only.includes(name)));
    let copied = 0;
    for (const [name, { size, stamp }] of job.before.files) {
      if (over()) return;
      if (size > this.limits.file) continue;
      const [before, id] = (Object.hasOwn(last, name) && last[name]) || [];
      if (before === stamp && fs.existsSync(path.join(job.place, id))) {
        job.base[name] = last[name];
        continue;
      }
      const kept = size >= CLONE ? await this.clone(job, name, stamp) : this.keep(job, name);
      if (kept) job.base[name] = kept;
      copied += 1;
      // The line to consens must go on answering meanwhile.
      if (copied % 50 === 0) await new Promise(setImmediate);
    }
    this.saveBase(job);
  }

  saveBase({ place, base }) { writeJson(path.join(place, "last.json"), { at: this.clock(), files: base }); }

  /** `[stamp, id, mode]` of a copy, or null for a file that cannot be read. A full disk throws. */
  keep({ folder, place }, name, found = read(folder, name, this.limits.file)) {
    if (!found) return null;
    const id = randomBytes(12).toString("hex");
    try {
      fs.writeFileSync(path.join(place, id), found.bytes, { flag: "wx", mode: 0o600 });
    } catch (error) {
      fs.rmSync(path.join(place, id), { force: true });
      throw error;
    }
    return [found.stamp, id, found.mode];
  }

  /** On a Mac only its own `cp` makes a copy that takes no space. It goes by the path, so afterwards that must still be the file that was listed. */
  async clone(job, name, stamp) {
    if (process.platform !== "darwin") return this.keep(job, name);
    const id = randomBytes(12).toString("hex");
    const to = path.join(job.place, id);
    const { code } = await run("/bin/cp", ["-c", path.join(job.folder, name), to], { timeout: 60_000 });
    let handle;
    try {
      handle = openNoLinks(job.folder, name, fs.constants.O_RDONLY);
      const stat = fs.fstatSync(handle);
      if (code === 0 && stampOf(stat) === stamp && fs.statSync(to).size === stat.size) {
        fs.chmodSync(to, 0o600);
        return [stamp, id, stat.mode & 0o777];
      }
    } catch { /* copied the plain way */ } finally {
      if (handle !== undefined) fs.closeSync(handle);
    }
    fs.rmSync(to, { force: true });
    return this.keep(job, name);
  }

  blob(place, id) { return id ? fs.readFileSync(path.join(place, id)) : null; }

  /** After an answer: what it changed, for the turn, or null. Never throws. */
  finish(job) {
    try {
      return this.compare(job);
    } catch (error) {
      this.log("undo_failed", { error: error.code || error.name });
      return null;
    } finally {
      this.jobs.delete(job);
      this.thin(job);
    }
  }

  compare(job) {
    const { before, folder } = job;
    const after = this.look(job);
    const names = [...new Set([...before.files.keys(), ...after.files.keys()])].sort();
    const base = { ...job.base };
    const found = [];
    let room = this.limits.all;
    let full = false;
    for (const name of names) {
      const [old, now] = [before.files.get(name), after.files.get(name)];
      if (old?.stamp === now?.stamp) continue;
      const entry = { path: name, kind: !old ? "added" : !now ? "deleted" : "changed", before: job.base[name]?.[1] || "", mode: job.base[name]?.[2], after: "" };
      const content = now && now.size <= this.limits.file ? read(folder, name, this.limits.file) : null;
      const was = entry.before ? this.blob(job.place, entry.before) : null;
      if (content && was?.equals(content.bytes)) {
        base[name] = [content.stamp, entry.before, content.mode];
        continue;
      }
      delete base[name];
      const saved = !job.note && !full && (!old || was) && (!now || (content && content.bytes.length <= room));
      if (saved && now) {
        try {
          base[name] = this.keep(job, name, content);
          entry.after = base[name][1];
          entry.modeAfter = content.mode;
          room -= content.bytes.length;
        } catch (error) {
          if (!noSpace(error)) throw error;
          full = true;
        }
      }
      entry.kept = !saved || (now && !entry.after) ? "large" : "";
      // A second name may belong to a file elsewhere, and what is in that does not go to the page.
      const texts = [was, content?.bytes].filter(Boolean);
      const lines = !entry.kept && (!content || content.one) && old?.one !== false && texts.every(isText);
      const { added, removed } = lines ? count(lineDiff(String(was || ""), String(content?.bytes || ""))) : { added: 0, removed: 0 };
      found.push({ ...entry, lines, added, removed });
    }
    if (!job.note) {
      job.base = base;
      try {
        this.saveBase(job);
      } catch { /* copied anew the next time */ }
    }
    if (!found.length) return null;
    const note = job.shared ? "shared" : job.note || (full ? "space" : "");
    const back = !note && found.some((entry) => !entry.kept);
    if (back) {
      writeJson(this.recordFile(job.chat, job.turn), {
        at: this.clock(), folder, place: path.basename(job.place), files: found, made: [...after.dirs].filter((dir) => !before.dirs.has(dir)),
      });
    } else sweep(this.recordFile(job.chat, job.turn));
    return this.publicChanges(found, { undo: back ? "ready" : "", note });
  }

  publicChanges(files, { undo, note = "" }) {
    return {
      files: files.slice(0, LISTED).map(({ path: name, kind, added, removed, lines, kept }) => ({ path: shownPath(name), kind, added, removed, lines: undo ? lines : false, ...(undo && kept ? { kept } : {}) })),
      more: Math.max(0, files.length - LISTED), undo, ...(note ? { note } : {}),
    };
  }

  record(chat, turn) {
    const found = readJson(this.recordFile(chat, turn), null, { damaged: null });
    return found && Array.isArray(found.files) && /^[0-9a-f]{24}$/.test(found.place) ? { ...found, place: path.join(this.dir, "places", found.place) } : null;
  }

  /** The changes as they stand now: an old copy may be gone. */
  shown(turn) {
    if (!turn.changes?.undo || fs.existsSync(this.recordFile(turn.chat_id, turn.id))) return turn;
    return { ...turn, changes: { ...turn.changes, undo: "", files: turn.changes.files.map((file) => ({ ...file, lines: false })) } };
  }

  /** One file's changed lines, or null. */
  diff(chat, turn, index) {
    const record = this.record(chat, turn);
    const file = record?.files[index];
    if (!file?.lines || index >= LISTED) return null;
    try {
      const [before, after] = [file.before, file.after].map((id) => String(this.blob(record.place, id) || ""));
      return { path: shownPath(file.path), kind: file.kind, ...places(lineDiff(before, after)) };
    } catch {
      return null;
    }
  }

  /**
   * Takes an answer's changes back, or brings them back with `again`. In one go
   * and without a pause, so that no answer begins in between. Returns the
   * changes as they are then, or null when the copy is gone.
   */
  apply(chat, turn, again = false) {
    const record = this.record(chat, turn);
    if (!record || !fs.existsSync(record.folder) || fs.realpathSync(record.folder) !== record.folder) return null;
    const files = record.files.map((file) => {
      if (file.kept === "large") return file;
      const [from, to, mode] = again ? [file.before, file.after, file.modeAfter] : [file.after, file.before, file.mode];
      return { ...file, kept: this.turnBack(record, file.path, { from, to, mode }) ? "" : "newer" };
    });
    if (!again) this.dropDirs(record);
    writeJson(this.recordFile(chat, turn), { ...record, place: path.basename(record.place), files });
    return this.publicChanges(files, { undo: again ? "ready" : "undone" });
  }

  /** Whether the file is now as wanted. One that somebody changed since stays. */
  turnBack({ folder, place }, name, { from, to, mode = 0o644 }) {
    try {
      const wanted = this.blob(place, to);
      const there = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false });
      const now = there ? read(folder, name, this.limits.file) : null;
      if (wanted ? now?.bytes.equals(wanted) : !there) return true;
      const expected = this.blob(place, from);
      if (expected ? !now?.one || !now.bytes.equals(expected) : there) return false;
      if (!wanted) return this.remove(folder, name);
      if (!expected) this.makeParents(folder, name);
      // Written into the very file that was looked at: a new one put in its place could land behind a link.
      const { O_WRONLY, O_CREAT, O_EXCL } = fs.constants;
      const handle = openNoLinks(folder, name, expected ? O_WRONLY : O_WRONLY | O_CREAT | O_EXCL, mode);
      try {
        const stat = fs.fstatSync(handle);
        if (!stat.isFile() || stat.nlink !== 1 || (expected && stampOf(stat) !== now.stamp)) return false;
        // Emptied and then without room to be filled again, it would be lost.
        const { bavail, bsize } = fs.statfsSync(folder);
        if (bavail * bsize < wanted.length + MB) return false;
        fs.ftruncateSync(handle, 0);
        for (let at = 0; at < wanted.length;) at += fs.writeSync(handle, wanted, at, wanted.length - at, at);
      } finally {
        fs.closeSync(handle);
      }
      return true;
    } catch (error) {
      this.log("undo_failed", { error: error.code || error.name });
      return false;
    }
  }

  remove(folder, name) {
    const full = path.join(folder, name);
    if (fs.realpathSync(path.dirname(full)) !== path.dirname(full)) return false;
    fs.unlinkSync(full);
    return true;
  }

  makeParents(folder, name) {
    let dir = folder;
    for (const part of name.split(path.sep).slice(0, -1)) {
      dir = path.join(dir, part);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir);
      if (fs.realpathSync(dir) !== dir) throw Object.assign(new Error("link"), { code: "link" });
    }
  }

  /** Folders the answer made go when nothing is left in them. */
  dropDirs({ folder, made = [] }) {
    for (const name of [...made].sort((a, b) => b.length - a.length)) {
      try {
        const full = path.join(folder, name);
        if (fs.realpathSync(full) === full) fs.rmdirSync(full);
      } catch { /* something in it, or gone */ }
    }
  }

  records() {
    try {
      return fs.readdirSync(path.join(this.dir, "records")).filter((name) => RECORD.test(name));
    } catch {
      return [];
    }
  }

  drop(name) { sweep(path.join(this.dir, "records", name)); }

  forget(chat) {
    for (const name of this.records()) if (name.startsWith(`${chat}-`)) this.drop(name);
    this.clean();
  }

  /** Only the last answers of a chat can be taken back. */
  thin({ chat }) {
    const age = (name) => fs.statSync(path.join(this.dir, "records", name), { throwIfNoEntry: false })?.mtimeMs || 0;
    const own = this.records().filter((name) => name.startsWith(`${chat}-`)).sort((a, b) => age(b) - age(a));
    for (const name of own.slice(this.limits.records)) this.drop(name);
  }

  /** Whatever is too old, and every copy no record knows any more. */
  clean() {
    const now = this.clock();
    const used = new Map();
    for (const name of this.records()) {
      const record = this.record(...name.slice(0, -5).split("-"));
      if (!record || now - record.at > this.limits.days * DAY) {
        this.drop(name);
        continue;
      }
      const ids = used.get(record.place) || new Set();
      for (const { before, after } of record.files) ids.add(before).add(after);
      used.set(record.place, ids);
    }
    let all = [];
    try {
      all = fs.readdirSync(path.join(this.dir, "places")).map((name) => path.join(this.dir, "places", name));
    } catch { /* nothing yet */ }
    for (const place of all) {
      if ([...this.jobs].some((job) => job.place === place)) continue;
      const last = readJson(path.join(place, "last.json"), null, { damaged: null });
      const fresh = last && now - last.at < BASE_DAYS * DAY;
      const ids = used.get(place) || new Set();
      if (!fresh && !ids.size) {
        sweep(place);
        continue;
      }
      if (fresh) for (const [, id] of Object.values(last.files)) ids.add(id);
      else sweep(path.join(place, "last.json"));
      for (const id of fs.readdirSync(place)) if (/^[0-9a-f]{24}$/.test(id) && !ids.has(id)) sweep(path.join(place, id));
    }
  }
}
