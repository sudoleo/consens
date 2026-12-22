/**
 * What an answer changed in its folder, and the way back. Before every answer
 * the folder's files are copied to ~/.consens/undo; what is still there
 * unchanged since the last time is not copied again.
 *
 *   places/<folder>/last.json   the files as last copied, with what tells whether they changed
 *   places/<folder>/<id>        the content of one file
 *   records/<chat>-<turn>.json  one answer: each changed file before and after, and how things stand
 *
 * The folder is the user's and commands may still run in it, so files are
 * opened only through `openNoLinks`, and nothing is written over that is no
 * longer as the answer left it. What the AI is not proven to have changed
 * (wrote.mjs) stays unless the person names it.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

import { count, lineDiff, places } from "./diff.mjs";
import { forgetIn, noSpace, privateDir, readJson, replace, sweep, writeJson } from "./paths.mjs";
import { within } from "./places.mjs";
import { run } from "./process.mjs";
import { openNoLinks } from "./workspace.mjs";
import { Wrote } from "./wrote.mjs";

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

/** One file as it stands in a list. */
const entryOf = (stat) => ({ size: stat.size, stamp: stampOf(stat), one: stat.nlink === 1, mode: stat.mode & 0o777, ino: stat.ino, mtimeMs: stat.mtimeMs, born: stat.birthtimeMs });

/**
 * Every plain file with its size and stamp. Links are left alone, wherever they
 * lead. `unseen` are the folders nobody looked into. A folder that was there
 * `before` the answer is treated as it was then: with its Makefile gone, `dist`
 * would otherwise suddenly be full of new files.
 */
export function list(folder, limits = LIMITS, before = null) {
  const files = new Map();
  const dirs = new Set();
  const unseen = new Set();
  let whole = true;
  const visit = (dir, depth) => {
    const here = path.relative(folder, dir);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
      if (fs.realpathSync(dir) !== dir) throw new Error("link");
    } catch {
      unseen.add(here);
      return;
    }
    const names = new Set(entries.map((entry) => entry.name));
    const builds = BUILDS.some((name) => names.has(name));
    for (const entry of entries) {
      if (SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const name = path.relative(folder, full);
      if (entry.isDirectory()) {
        const left = before?.unseen.has(name) || (builds && BUILT.has(entry.name) && !before?.dirs.has(name));
        if (left) unseen.add(name);
        else if (depth >= limits.depth) whole = false;
        else {
          dirs.add(name);
          visit(full, depth + 1);
        }
      }
      if (!entry.isFile()) continue;
      if (files.size >= limits.files) {
        whole = false;
        return;
      }
      try {
        files.set(name, entryOf(fs.lstatSync(full)));
      } catch { /* gone again */ }
    }
  };
  visit(folder, 0);
  return { files, dirs, unseen, whole };
}

/** The same for these files alone, without looking at the rest of the folder. */
function listed(folder, names) {
  const found = { files: new Map(), dirs: new Set(), unseen: new Set(), whole: true };
  for (const name of names) {
    let dir = path.dirname(name);
    try {
      const real = path.join(folder, dir);
      if (fs.realpathSync(real) !== real) continue;
      for (; dir !== "."; dir = path.dirname(dir)) found.dirs.add(dir);
      const stat = fs.lstatSync(path.join(folder, name));
      if (stat.isFile()) found.files.set(name, entryOf(stat));
    } catch { /* not there, or not yet */ }
  }
  return found;
}

/** Whether `name` lies in one of these folders. */
function under(dirs, name) {
  if (dirs.has("")) return true;
  for (let dir = path.dirname(name); dir !== "."; dir = path.dirname(dir)) if (dirs.has(dir)) return true;
  return false;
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
const nobody = { files: new Map(), dirs: new Set(), unseen: new Set(), whole: true };
const rightsOf = (mode) => mode.toString(8).padStart(3, "0");
/** What lies beside a file until it takes its place. */
const besideName = (name, tag, index) => path.join(path.dirname(name), `.consens-${tag}-${index}.tmp`);
const failure = (changes = null) => Object.assign(new Error("undo"), { code: "undo_failed", changes });

const straight = (full) => fs.realpathSync(path.dirname(full)) === path.dirname(full);

/** Gives a file its name unless something has it by now. Some disks know no second name for a file; there a look before has to do. */
function linkNew(from, to) {
  try {
    fs.linkSync(from, to);
  } catch (error) {
    if (error.code === "EEXIST") return false;
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes(error.code)) throw error;
    if (fs.lstatSync(to, { throwIfNoEntry: false })) return false;
    replace(from, to);
    return true;
  }
  fs.unlinkSync(from);
  return true;
}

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
    const job = { chat, turn, folder, only: only && plainNames(only), place: this.placeOf(folder), before: nobody, base: {}, note: "", shared: false, begun: Date.now(), wrote: new Wrote(folder) };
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

  look({ folder, only }, before = null) { return only ? listed(folder, only) : list(folder, this.limits, before); }

  /** What the provider program reports to have written (wrote.mjs), in its order. */
  wrote(job, steps) { job?.wrote.add(steps); }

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
    const after = this.look(job, before);
    const names = [...new Set([...before.files.keys(), ...after.files.keys()])].sort().filter((name) => !under(before.unseen, name) && !under(after.unseen, name));
    const states = this.proven(job);
    const base = { ...job.base };
    const found = [];
    let room = this.limits.all;
    let full = false;
    for (const name of names) {
      const [old, now] = [before.files.get(name), after.files.get(name)];
      if (old?.stamp === now?.stamp) continue;
      // A list that stopped halfway says nothing about what is not in it.
      if (!now && !after.whole) continue;
      if (!old && !before.whole && now.born < job.begun) continue;
      const entry = { path: name, kind: !old ? "added" : !now ? "deleted" : "changed", before: job.base[name]?.[1] || "", mode: job.base[name]?.[2], after: "" };
      const content = now && now.size <= this.limits.file ? read(folder, name, this.limits.file) : null;
      const was = entry.before ? this.blob(job.place, entry.before) : null;
      // Nobody may read it any more, but nothing else about it has changed.
      const closed = was && now && !content && now.size === old.size && now.mtimeMs === old.mtimeMs && now.ino === old.ino;
      if (closed || (content && was?.equals(content.bytes))) {
        base[name] = [now.stamp, entry.before, now.mode];
        if (now.mode !== entry.mode) found.push({ ...entry, after: entry.before, modeAfter: now.mode, kept: "", sure: false, lines: false, added: 0, removed: 0 });
        continue;
      }
      delete base[name];
      const saved = !job.note && !full && after.whole && (!old || was) && (!now || (content && content.bytes.length <= room));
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
      const state = states.get(name);
      entry.sure = Boolean(job.only) || (now ? Boolean(content && state?.equals(content.bytes)) && (!old || old.mode === now.mode) : state === null);
      // A second name may belong to a file elsewhere, and what is in that does not go to the page.
      const texts = [was, content?.bytes].filter(Boolean);
      const lines = !entry.kept && (!content || content.one) && old?.one !== false && texts.every(isText);
      const { added, removed } = lines ? count(lineDiff(String(was || ""), String(content?.bytes || ""))) : { added: 0, removed: 0 };
      found.push({ ...entry, lines, added, removed });
    }
    if (!job.note && after.whole) {
      job.base = base;
      try {
        this.saveBase(job);
      } catch { /* copied anew the next time */ }
    }
    if (!found.length) return null;
    const note = job.shared ? "shared" : job.note || (!after.whole ? "large" : full ? "space" : "");
    const back = !note && found.some((entry) => !entry.kept);
    if (back) {
      writeJson(this.recordFile(job.chat, job.turn), {
        at: this.clock(), folder, place: path.basename(job.place), state: "ready", files: found, made: [...after.dirs].filter((dir) => !before.dirs.has(dir)),
      });
    } else sweep(this.recordFile(job.chat, job.turn));
    return this.publicChanges(found, { undo: back ? "ready" : "", note });
  }

  /** How the files would look if only the provider program had written them (wrote.mjs). */
  proven({ before, base, place, wrote }) {
    return wrote.play((name) => {
      if (!before.files.has(name)) return null;
      try {
        return base[name] ? this.blob(place, base[name][1]) : undefined;
      } catch {
        return undefined;
      }
    });
  }

  publicChanges(files, { undo, note = "" }) {
    return {
      files: files.slice(0, LISTED).map(({ path: name, kind, added, removed, lines, kept, sure, mode, modeAfter }) => ({
        path: shownPath(name), kind, added, removed, lines: undo ? lines : false,
        ...(kind === "changed" && mode !== undefined && modeAfter !== undefined && mode !== modeAfter ? { rights: [rightsOf(mode), rightsOf(modeAfter)] } : {}),
        ...(sure ? {} : { sure: false }), ...(undo && kept ? { kept } : {}),
      })),
      more: Math.max(0, files.length - LISTED), undo, ...(note ? { note } : {}),
    };
  }

  record(chat, turn) {
    const found = readJson(this.recordFile(chat, turn), null, { damaged: null });
    return found && Array.isArray(found.files) && /^[0-9a-f]{24}$/.test(found.place) ? { ...found, place: path.join(this.dir, "places", found.place) } : null;
  }

  /** The changes as they stand now. The record knows, also when the turn could not be saved; an old one may be gone. */
  shown(turn) {
    if (!turn.changes?.undo) return turn;
    const record = this.record(turn.chat_id, turn.id);
    const changes = record ? this.publicChanges(record.files, { undo: record.state || turn.changes.undo })
      : { ...turn.changes, undo: "", files: turn.changes.files.map((file) => ({ ...file, lines: false })) };
    return { ...turn, changes };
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

  /** Whether all of these are files of this answer. */
  names(record, given) {
    const known = new Set(record.files.map((file) => shownPath(file.path)));
    return given.every((name) => known.has(name));
  }

  /**
   * Takes an answer's changes back, or brings them back with `again`. `also`
   * names the files that are not proven to be the AI's and go back as well. In
   * one go and without a pause, so that no answer begins in between. Returns
   * the changes as they are then, or null when the copy is gone. Throws
   * `undo_failed` with the changes when it did not work, or not everywhere.
   *
   * What is wanted is written down first, so that a crash or a full disk in
   * the middle leaves something to be finished (`resume`).
   */
  apply(chat, turn, again = false, also = []) {
    const record = this.record(chat, turn);
    if (!record || !fs.existsSync(record.folder) || fs.realpathSync(record.folder) !== record.folder) return null;
    this.tidy(record);
    const want = { to: again ? "ready" : "undone", also, tag: randomBytes(6).toString("hex") };
    const { intent: _done, room: _room, ...rest } = record;
    const save = (more, write = writeJson) => write(this.recordFile(chat, turn), { ...rest, place: path.basename(record.place), ...more });
    const state = record.state || "ready";
    try {
      // With room for what is written in its place in the end, also where the disk is full by then.
      save({ state, intent: want, room: " ".repeat(200 + record.files.length * 20) });
    } catch (error) {
      this.log("undo_failed", { error: error.code || error.name });
      throw failure(this.publicChanges(record.files, { undo: state }));
    }
    const moves = record.files.map((file, index) => this.plan(record, file, { ...want, again, beside: besideName(file.path, want.tag, index) }));
    let { files } = record;
    let short = false;
    try {
      // Everything new lies on the disk before the first file changes: without room for it nothing happens at all.
      for (const move of moves) if (move.wanted) this.stage(record, move);
    } catch (error) {
      if (!noSpace(error)) throw error;
      this.log("undo_failed", { error: error.code });
      short = true;
    }
    if (!short) {
      // What goes, goes first: on a Mac "A.txt" and "a.txt" are one place.
      for (const move of moves) if (move.gone) this.settle(record, move);
      for (const move of moves) if (!move.gone) this.settle(record, move);
      files = files.map((file, index) => (file.kept === "large" ? file : { ...file, kept: moves[index].kept }));
      if (!again) this.dropDirs(record, files);
    }
    this.sweepBeside(record, want.tag);
    for (const dir of moves.filter(({ kept }) => short || kept).flatMap(({ made = [] }) => made).reverse()) {
      try {
        fs.rmdirSync(dir);
      } catch { /* something came into it */ }
    }
    const failed = short || files.some(({ kept }) => kept === "failed");
    const now = failed ? state : want.to;
    try {
      save({ state: now, files }, forgetIn);
    } catch (error) {
      this.log("undo_failed", { error: error.code || error.name });
    }
    const changes = this.publicChanges(files, { undo: now });
    if (failed) throw failure(changes);
    return changes;
  }

  /** What has to happen with one file: `done` when nothing, else what it has to become. */
  plan({ folder, place }, file, { to, also, again, beside }) {
    const { path: name, kept, sure } = file;
    if (kept === "large") return { kept, done: true };
    // Not taken back, so there is nothing to bring back either.
    if (again && kept === "unsure") return { kept: "", done: true };
    if (to === "undone" && !sure && !also.includes(shownPath(name))) return { kept: "unsure", done: true };
    const move = { name, beside, kept: "" };
    try {
      const [from, wanted, mode, modeTo] = again ? [file.before, file.after, file.mode, file.modeAfter] : [file.after, file.before, file.modeAfter, file.mode];
      if (from && from === wanted) return { ...move, rights: [mode, modeTo] };
      const expected = this.blob(place, from);
      if (!wanted) return { ...move, gone: true, expected };
      return { ...move, wanted: this.blob(place, wanted), expected, mode, modeTo };
    } catch (error) {
      return this.missed(move, error);
    }
  }

  missed(move, error) {
    this.log("undo_failed", { error: error.code || error.name });
    move.kept = "failed";
    return move;
  }

  /** Writes the content beside the file. Only a full disk throws. */
  stage(record, move) {
    try {
      const at = this.there(record.folder, move.name);
      if (at.now?.bytes.equals(move.wanted) || !this.expected(move, at)) return;
      if (!move.expected) this.makeParents(record.folder, move.name, move.made = []);
      const { O_WRONLY, O_CREAT, O_EXCL } = fs.constants;
      const handle = openNoLinks(record.folder, move.beside, O_WRONLY | O_CREAT | O_EXCL, 0o600);
      try {
        for (let done = 0; done < move.wanted.length;) done += fs.writeSync(handle, move.wanted, done, move.wanted.length - done, done);
        // Whoever changed the rights since keeps them.
        fs.fchmodSync(handle, (at.now && at.now.mode !== move.mode ? at.now.mode : move.modeTo) ?? 0o644);
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
      move.staged = true;
    } catch (error) {
      if (noSpace(error)) throw error;
      this.missed(move, error);
    }
  }

  /** What lies under exactly this name now. A disk that takes "a" for "A" would show the other one. */
  there(folder, name) {
    const full = path.join(folder, name);
    const stat = fs.lstatSync(full, { throwIfNoEntry: false });
    if (stat && !stat.isSymbolicLink() && path.basename(fs.realpathSync.native(full)) !== path.basename(name)) return { stat: null, now: null };
    return { stat, now: stat ? read(folder, name, this.limits.file) : null };
  }

  expected({ expected }, { stat, now }) {
    return expected ? Boolean(now?.one && now.bytes.equals(expected)) : !stat;
  }

  /** The last look at a file and its change. One that somebody changed since stays. */
  settle({ folder }, move) {
    if (move.kept || move.done) return;
    try {
      const full = path.join(folder, move.name);
      if (move.rights) {
        move.kept = this.turnRights(folder, move.name, move.rights) ? "" : "newer";
        return;
      }
      const at = this.there(folder, move.name);
      if (move.gone ? !at.stat : at.now?.bytes.equals(move.wanted)) return;
      if (!this.expected(move, at) || (!move.gone && !move.staged) || !straight(full)) {
        move.kept = "newer";
        return;
      }
      if (at.stat && stampOf(fs.lstatSync(full)) !== at.now.stamp) move.kept = "newer";
      else if (move.gone) fs.unlinkSync(full);
      // The name beside it is known in no other folder, so one put in its place takes nothing.
      else if (at.stat) replace(path.join(folder, move.beside), full);
      else if (!linkNew(path.join(folder, move.beside), full)) move.kept = "newer";
    } catch (error) {
      this.missed(move, error);
    }
  }

  /** Only the rights had changed. Without the right to read it there is no handle, and the path was looked at. */
  turnRights(folder, name, [from, to]) {
    const full = path.join(folder, name);
    const { stat } = this.there(folder, name);
    if (!stat?.isFile() || stat.nlink !== 1 || !straight(full)) return false;
    const mode = stat.mode & 0o777;
    if (mode === to) return true;
    if (mode !== from) return false;
    let handle;
    try {
      handle = openNoLinks(folder, name, fs.constants.O_RDONLY);
    } catch (error) {
      if (error.code !== "EACCES") throw error;
      fs.chmodSync(full, to);
      return true;
    }
    try {
      if (stampOf(fs.fstatSync(handle)) !== stampOf(stat)) return false;
      fs.fchmodSync(handle, to);
      return true;
    } finally {
      fs.closeSync(handle);
    }
  }

  /** What a run that was cut off left beside the files. */
  tidy(record) { if (record.intent) this.sweepBeside(record, record.intent.tag); }

  sweepBeside({ folder, files }, tag) {
    if (!/^[0-9a-f]{12}$/.test(tag)) return;
    files.forEach((file, index) => {
      const full = path.join(folder, besideName(file.path, tag, index));
      try {
        if (straight(full) && fs.lstatSync(full).isFile()) fs.unlinkSync(full);
      } catch { /* none */ }
    });
  }

  /** After a crash: brings to its end what was begun, where `may(record, chat, turn)` still allows it. */
  resume(may) {
    for (const name of this.records()) {
      const [chat, turn] = name.slice(0, -5).split("-");
      const record = this.record(chat, turn);
      if (!record?.intent || !may(record, chat, turn)) continue;
      try {
        this.apply(chat, turn, record.intent.to === "ready", record.intent.also);
      } catch (error) {
        this.log("undo_failed", { error: error.code || error.name });
      }
    }
  }

  makeParents(folder, name, made) {
    let dir = folder;
    for (const part of name.split(path.sep).slice(0, -1)) {
      dir = path.join(dir, part);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir);
        made.push(dir);
      }
      if (fs.realpathSync(dir) !== dir) throw Object.assign(new Error("link"), { code: "link" });
    }
  }

  /** The folders the answer made for the files that went go as well when nothing is left in them. */
  dropDirs({ folder, made = [] }, files) {
    const left = new Set(files.filter(({ kind, kept }) => kind === "added" && !kept).flatMap(({ path: name }) => {
      const dirs = [];
      for (let dir = path.dirname(name); dir !== "."; dir = path.dirname(dir)) dirs.push(dir);
      return dirs;
    }));
    for (const name of made.filter((dir) => left.has(dir)).sort((a, b) => b.length - a.length)) {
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
