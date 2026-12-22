/**
 * What an answer changed in its folder, and the way back. Before every answer
 * the folder's files are copied to ~/.consens/undo; what is still there
 * unchanged since the last time is not copied again.
 *
 *   places/<folder>/last.json   the files as last copied, with what tells whether they changed
 *   places/<folder>/<id>        the content of one file, or one that was moved aside (swap.mjs)
 *   records/<chat>-<turn>.json  one answer: each changed file before and after
 *   records/<chat>-<turn>.todo  what somebody wants to have back, written before the first file changes
 *   records/<chat>-<turn>.done  how it went, for each file. Without it the files themselves say how they stand
 *
 * The folder is the user's and commands may still run in it, so files are
 * opened only through `openNoLinks`, and swap.mjs changes them so that no
 * version is ever lost. What the AI is not proven to have changed (wrote.mjs)
 * stays unless the person names it.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

import { count, lineDiff, places } from "./diff.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { encode, noSpace, privateDir, readJson, reserve, sweep, writeJson } from "./paths.mjs";
import { overlap, plainName } from "./places.mjs";
import { run } from "./process.mjs";
import { isNear, LEFTOVER, Swap, TAG, tidy } from "./swap.mjs";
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
  ".mypy_cache", ".pytest_cache", "deriveddata", ".cc-writes", ".ds_store",
]);
/** Made by a build only where something is built; elsewhere it may be anybody's folder. */
const BUILT = new Set(["build", "dist", "out"]);
const BUILDS = ["package.json", "pyproject.toml", "setup.py", "Cargo.toml", "build.gradle", "build.gradle.kts", "CMakeLists.txt", "Makefile", "composer.json"];

const stampOf = ({ size, mtimeMs, ctimeMs, ino }) => `${size} ${mtimeMs} ${ctimeMs} ${ino}`;
const RECORD = /^[0-9a-f]{32}-[0-9a-f]{32}\.json$/;
const PART = /^([0-9a-f]{32}-[0-9a-f]{32})\.(json|todo|done)$/;
/** Only that says a file is not there. After any other error nobody knows. */
const missing = (error) => ["ENOENT", "ENOTDIR"].includes(error.code);

/** One file as it stands in a list. */
const entryOf = (stat) => ({ size: stat.size, stamp: stampOf(stat), one: stat.nlink === 1, mode: stat.mode & 0o777, ino: stat.ino, mtimeMs: stat.mtimeMs, born: stat.birthtimeMs });

/**
 * Every plain file with its size and stamp. Links are left alone, wherever they
 * lead. `unseen` are the folders nobody looked into, `unknown` the files the
 * disk said nothing about. A folder that was there
 * `before` the answer is treated as it was then: with its Makefile gone, `dist`
 * would otherwise suddenly be full of new files.
 */
export function list(folder, limits = LIMITS, before = null) {
  const files = new Map();
  const dirs = new Set();
  const unseen = new Set();
  const unknown = new Set();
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
      if (SKIP.has(plainName(entry.name)) || LEFTOVER.test(entry.name)) continue;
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
      } catch (error) {
        if (!missing(error)) unknown.add(name);
      }
    }
  };
  visit(folder, 0);
  return { files, dirs, unseen, unknown, whole };
}

/** The same for these files alone, without looking at the rest of the folder. */
function listed(folder, names) {
  const found = { files: new Map(), dirs: new Set(), unseen: new Set(), unknown: new Set(), whole: true };
  for (const name of names) {
    let dir = path.dirname(name);
    try {
      const real = path.join(folder, dir);
      if (fs.realpathSync(real) !== real) {
        found.unknown.add(name);
        continue;
      }
      for (; dir !== "."; dir = path.dirname(dir)) found.dirs.add(dir);
      const stat = fs.lstatSync(path.join(folder, name));
      if (stat.isFile()) found.files.set(name, entryOf(stat));
    } catch (error) {
      if (!missing(error)) found.unknown.add(name);
    }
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
const nobody = { files: new Map(), dirs: new Set(), unseen: new Set(), unknown: new Set(), whole: true };
const rightsOf = (mode) => mode.toString(8).padStart(3, "0");
const failure = (changes = null) => Object.assign(new Error("undo"), { code: "undo_failed", changes });

export class Undo {
  constructor({ dir, limits = {}, clock = Date.now, log = () => {} }) {
    Object.assign(this, { dir, limits: { ...LIMITS, ...limits }, clock, log });
    this.jobs = new Set();
  }

  recordFile(chat, turn, part = "json") { return path.join(this.dir, "records", `${chat}-${turn}.${part}`); }

  placeOf(folder) { return path.join(this.dir, "places", createHash("sha256").update(folder).digest("hex").slice(0, 24)); }

  /**
   * Before an answer. Never throws: without a copy the answer still comes, and
   * its list says why nothing can be taken back.
   *
   * With `only` it is for these files of the folder, which this program is
   * about to write itself outside of an answer. `finish` has to follow in any
   * case, also when the writing fails halfway. `at` is which folder it is
   * (identity.mjs), for whoever knew before this was called.
   */
  async begin({ chat, turn, folder, at = identityOf(folder), only, over = () => false }) {
    const job = { chat, turn, folder, at, only: only && plainNames(only), place: this.placeOf(folder), before: nobody, base: {}, note: "", shared: false, begun: Date.now(), wrote: new Wrote(folder) };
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

  /** Of what `begin` was told it would write, this program wrote only these. The rest is none of its work, whoever changed it meanwhile. */
  narrow(job, names) {
    const own = new Set(plainNames([...names]));
    job.only = job.only.filter((name) => own.has(name));
    job.before = { ...job.before, files: new Map([...job.before.files].filter(([name]) => own.has(name))) };
  }

  /** What the provider program reports to have written (wrote.mjs), in its order. With `only` it is what this program wrote itself. */
  wrote(job, steps) { job?.wrote.add(steps); }

  /** Who works in this folder, above it or in it. */
  besides(folder) { return [...this.jobs].filter((job) => overlap(job.folder, folder)); }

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

  /** The same, or null when the copy itself cannot be read. */
  copied(place, id) {
    try {
      return this.blob(place, id);
    } catch {
      return null;
    }
  }

  /** After an answer: what it changed, for the turn, or null. Never throws. */
  finish(job) {
    try {
      return this.compare(job);
    } catch (error) {
      this.log("undo_failed", { error: error.code || error.name });
      return null;
    } finally {
      this.jobs.delete(job);
      try {
        this.thin(job);
      } catch (error) {
        this.log("clean_failed", { error: error.code || error.name });
      }
    }
  }

  compare(job) {
    const { before, folder } = job;
    // Another folder lies there by now, and nothing in it is this answer's.
    if (!sameFolder(job.at, identityOf(folder))) {
      this.drop(`${job.chat}-${job.turn}.json`);
      return null;
    }
    const after = this.look(job, before);
    const names = [...new Set([...before.files.keys(), ...after.files.keys()])].sort()
      .filter((name) => ![before, after].some(({ unseen, unknown }) => under(unseen, name) || unknown.has(name)));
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
      const was = entry.before ? this.copied(job.place, entry.before) : null;
      // Going back would leave the other name with another file.
      const linked = old?.one === false || now?.one === false;
      // Nobody may read it any more, but nothing else about it has changed.
      const closed = was && now && !content && now.size === old.size && now.mtimeMs === old.mtimeMs && now.ino === old.ino;
      if (closed || (content && was?.equals(content.bytes))) {
        base[name] = [now.stamp, entry.before, now.mode];
        if (now.mode !== entry.mode) found.push({ ...entry, after: entry.before, modeAfter: now.mode, kept: linked ? "linked" : "", sure: false, lines: false, added: 0, removed: 0 });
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
      entry.kept = !saved || (now && !entry.after) ? "large" : linked ? "linked" : "";
      const state = states.get(name);
      entry.sure = (now ? Boolean(content && state?.equals(content.bytes)) && (!old || old.mode === now.mode) : state === null);
      // A second name may belong to a file elsewhere, and what is in that does not go to the page.
      const texts = [was, content?.bytes].filter(Boolean);
      const { added, removed } = !entry.kept && texts.every(isText) ? count(lineDiff(String(was || ""), String(content?.bytes || ""))) : { added: 0, removed: 0 };
      // Other line ends are no lines to show.
      found.push({ ...entry, lines: added + removed > 0, added, removed });
    }
    if (!job.note && after.whole) {
      job.base = base;
      try {
        this.saveBase(job);
      } catch { /* copied anew the next time */ }
    }
    // What this turn did before, if it did something, is no longer what lies there.
    this.drop(`${job.chat}-${job.turn}.json`);
    if (!found.length) return null;
    const note = job.shared ? "shared" : job.note || (!after.whole ? "large" : full ? "space" : "");
    const back = !note && found.some((entry) => !entry.kept);
    if (back) {
      writeJson(this.recordFile(job.chat, job.turn), {
        at: this.clock(), folder, which: job.at, place: path.basename(job.place), files: found, made: [...after.dirs].filter((dir) => !before.dirs.has(dir)),
      });
    }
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

  /** What is known of an answer's changes, or null. Of one that cannot be read right now `load` throws. */
  record(chat, turn) {
    try {
      return this.load(chat, turn);
    } catch {
      return null;
    }
  }

  load(chat, turn) {
    const [found, todo, done] = ["json", "todo", "done"].map((part) => readJson(this.recordFile(chat, turn, part)));
    if (!found) return null;
    if (!Array.isArray(found.files) || !/^[0-9a-f]{24}$/.test(found.place) || typeof found.folder !== "string") throw Object.assign(new Error("damaged"), { code: "damaged" });
    const open = todo && TAG.test(todo.tag) && done?.tag !== todo.tag ? todo : null;
    return {
      ...found, place: path.join(this.dir, "places", found.place), state: done?.state || "ready", intent: open,
      files: found.files.map((file, index) => (done?.files[index] ? { ...file, kept: done.files[index][0], back: done.files[index][1] } : file)),
      tags: [...new Set([...done?.tags || [], ...(open ? [open.tag] : [])])], restored: done?.made || [],
    };
  }

  /** The folder is still the one the answer worked in. */
  here({ folder, which }) {
    try {
      return sameFolder(which, identityOf(folder)) && fs.realpathSync(folder) === folder;
    } catch {
      return false;
    }
  }

  /** "ready" or "undone". Where the end of an attempt was never written down, the files say it. */
  stand(record) {
    const { intent, state } = record;
    if (!intent || !this.here(record)) return state;
    try {
      const swap = new Swap({ ...record, tag: intent.tag, limit: this.limits.file });
      return record.files.every((file, index) => swap.reached(this.plan(record, file, index, intent))) ? intent.to : state;
    } catch {
      return state;
    }
  }

  /** The changes as they stand now. The record knows, also when the turn could not be saved; an old one may be gone. */
  shown(turn) {
    if (!turn.changes?.undo) return turn;
    const record = this.record(turn.chat_id, turn.id);
    const changes = record ? this.publicChanges(record.files, { undo: this.stand(record) })
      : { ...turn.changes, undo: "", files: turn.changes.files.map((file) => ({ ...file, lines: false })) };
    return { ...turn, changes };
  }

  /** Whether files of this answer are not as it left them, because somebody took them back. */
  taken(turn) {
    const record = turn.changes?.undo ? this.record(turn.chat_id, turn.id) : null;
    return Boolean(record) && (this.stand(record) === "undone" || record.files.some(({ back }) => back));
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

  /** Whether all of these are files of this answer that the person has seen. */
  names(record, given) {
    const known = new Set(record.files.slice(0, LISTED).map((file) => shownPath(file.path)));
    return given.every((name) => known.has(name));
  }

  /**
   * Takes an answer's changes back, or brings them back with `again`. `also`
   * names the files that are not proven to be the AI's and go back as well. In
   * one go and without a pause, so that no answer begins in between. Returns
   * the changes as they are then, or null when the copy is gone or another
   * folder lies there. Throws `undo_failed` with the changes when it did not
   * work, or not everywhere, or nobody could write down how it went.
   *
   * What was begun and cut off comes to its end first.
   */
  apply(chat, turn, again = false, also = []) {
    const record = this.record(chat, turn);
    if (!record || !this.here(record)) return null;
    const to = again ? "ready" : "undone";
    if (!record.intent) return this.carry(chat, turn, record, { to, also, tag: randomBytes(6).toString("hex") });
    const changes = this.carry(chat, turn, record, record.intent, true);
    return changes.undo === to ? changes : this.apply(chat, turn, again, also);
  }

  carry(chat, turn, record, intent, resuming = false) {
    const { folder, place, state } = record;
    const again = intent.to === "ready";
    const [todo, done] = [this.recordFile(chat, turn, "todo"), this.recordFile(chat, turn, "done")];
    const moves = record.files.map((file, index) => this.plan(record, file, index, intent));
    const missed = (move, error) => {
      this.log("undo_failed", { error: error.code || error.name });
      move.kept = "failed";
      move.back = false;
    };
    let room;
    let swap;
    if (!resuming) this.tidy(folder, place);
    try {
      if (!resuming) writeJson(todo, { ...intent, at: this.clock() });
      room = reserve(done, undefined, this.longest(record, intent));
      swap = new Swap({ folder, place, tag: intent.tag, limit: this.limits.file, near: this.near?.(folder), resuming, missed });
      for (const move of moves) swap.stage(move);
      if (moves.some(({ kept }) => kept === "failed")) throw Object.assign(new Error("undo"), { code: "undo_failed" });
    } catch (error) {
      if (error.code !== "undo_failed") this.log("undo_failed", { error: error.code || error.name });
      room?.drop();
      if (!resuming) {
        swap?.sweep(moves);
        sweep(todo);
      }
      const files = record.files.map((file, index) => (moves[index].kept === "failed" ? { ...file, kept: "failed" } : file));
      throw failure(this.publicChanges(files, { undo: this.stand(this.record(chat, turn) || record) }));
    }
    // The folders the answer made for new files, or the ones going back made for old files.
    const folders = () => this.dropDirs(folder, again ? record.restored : record.made || [], moves);
    swap.run(moves, folders);
    folders();
    this.dropMade(folder, moves);
    const now = moves.some(({ kept }) => kept === "failed") ? state : intent.to;
    const files = record.files.map((file, index) => {
      const { kept, back = false } = moves[index];
      return { ...file, kept, back: again ? Boolean(file.back) && kept === "failed" : back };
    });
    if (swap.stranded(moves)) {
      room.drop();
      throw failure(this.publicChanges(files, { undo: state }));
    }
    const restored = [...again ? [] : record.restored, ...moves.flatMap(({ made = [] }) => made)];
    try {
      room.write({ tag: intent.tag, state: now, tags: [...this.prune(record, intent.tag), intent.tag], made: [...new Set(restored)], files: files.map(({ kept, back }) => [kept, back]) });
      room.settle();
    } catch (error) {
      this.log("undo_failed", { error: error.code || error.name });
      room.drop();
      throw failure(this.publicChanges(files, { undo: this.stand({ ...record, intent }) }));
    }
    sweep(todo);
    swap.sweep(moves);
    const changes = this.publicChanges(files, { undo: now });
    if (now !== intent.to) throw failure(changes);
    return changes;
  }

  /** With the backup on another disk something may still lie in the project that could not be taken out of it. Never throws. */
  tidy(folder, place) {
    try {
      if (this.near ? this.near(folder) : isNear(folder, place)) return;
      const records = this.records().map((name) => this.record(...name.slice(0, -5).split("-"))).filter((record) => record?.folder === folder);
      const open = new Set(records.flatMap(({ intent }) => (intent ? [intent.tag] : [])));
      tidy({ folder, place, limit: this.limits.file, known: new Set(records.flatMap(({ tags }) => tags)), open });
    } catch (error) {
      this.log("clean_failed", { error: error.code || error.name });
    }
  }

  /** How long the note about the end can get, so that there is room for it before anything changes. */
  longest({ files, tags }, { tag }) {
    const dirs = new Set(files.flatMap(({ path: name }) => name.split(path.sep).slice(0, -1).map((_, end, parts) => parts.slice(0, end + 1).join(path.sep))));
    return Buffer.byteLength(encode({ tag, state: "undone", tags: [...tags, tag], made: [...dirs], files: files.map(() => ["linked", false]) })) + 1024;
  }

  /** What has to happen with one file (swap.mjs), `done` when nothing. */
  plan({ place }, file, index, { to, also }) {
    const again = to === "ready";
    const { path: name, kept, sure, back } = file;
    if (kept === "large" || kept === "linked") return { index, kept, done: true };
    // Only what really went back is brought back.
    if (again && !back) return { index, kept: "", done: true };
    if (!again && back) return { index, kept: "", back: true, done: true };
    if (!again && !sure && !(also || []).includes(shownPath(name))) return { index, kept: "unsure", done: true };
    const move = { index, name, kept: "" };
    try {
      const [from, wanted, mode, modeTo] = again ? [file.before, file.after, file.mode, file.modeAfter] : [file.after, file.before, file.modeAfter, file.mode];
      if (from && from === wanted) return { ...move, rights: [mode, modeTo] };
      const expected = this.blob(place, from);
      return wanted ? { ...move, wanted: this.blob(place, wanted), expected, mode, modeTo } : { ...move, gone: true, expected, mode };
    } catch (error) {
      this.log("undo_failed", { error: error.code || error.name });
      return { ...move, kept: "failed" };
    }
  }

  /** Which earlier attempts still have something aside that the copies do not have. What they have as well goes, or every click would take the same room again. */
  prune({ place, files, tags }, now) {
    return tags.filter((tag) => tag !== now && this.asides(place, tag).filter(({ id, index }) => {
      const file = files[index];
      try {
        const bytes = fs.readFileSync(path.join(place, id));
        if (![file.before, file.after].some((copy) => copy && this.copied(place, copy)?.equals(bytes))) return true;
        fs.unlinkSync(path.join(place, id));
        return false;
      } catch {
        return true;
      }
    }).length);
  }

  asides(place, tag) {
    return fs.readdirSync(place).filter((id) => id.startsWith(tag) && id.length === 24 && id[12] !== "b").map((id) => ({ id, index: parseInt(id.slice(13), 16) }));
  }

  /** After a crash: brings to its end what was begun, where `may(record, chat, turn)` still allows it. */
  resume(may) {
    for (const name of this.records()) {
      const [chat, turn] = name.slice(0, -5).split("-");
      try {
        const { intent, ...record } = this.load(chat, turn) || {};
        if (intent && may(record, chat, turn)) this.apply(chat, turn, intent.to === "ready", intent.also);
      } catch (error) {
        this.log("undo_failed", { error: error.code || error.name });
      }
    }
  }

  /** Of these folders go the ones a file went from and nothing is left in. */
  dropDirs(folder, names, moves) {
    const left = new Set(moves.filter(({ gone, kept }) => gone && !kept).flatMap(({ name }) => {
      const dirs = [];
      for (let dir = path.dirname(name); dir !== "."; dir = path.dirname(dir)) dirs.push(dir);
      return dirs;
    }));
    this.dropEmpty(folder, names.filter((dir) => left.has(dir)));
  }

  /** What was made for a file that did not come after all. */
  dropMade(folder, moves) {
    for (const move of moves) {
      if (!move.kept || !move.made) continue;
      this.dropEmpty(folder, move.made);
      move.made = move.made.filter((dir) => fs.existsSync(path.join(folder, dir)));
    }
  }

  dropEmpty(folder, names) {
    for (const name of [...names].sort((a, b) => b.length - a.length)) {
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

  drop(name) { for (const part of ["json", "todo", "done"]) sweep(path.join(this.dir, "records", `${name.slice(0, -5)}.${part}`)); }

  forget(chat) {
    for (const name of this.records()) if (name.startsWith(`${chat}-`)) this.drop(name);
    this.clean();
  }

  /** When something in `records` was last written, 0 where nobody can say. */
  age(name) {
    try {
      return fs.statSync(path.join(this.dir, "records", name)).mtimeMs;
    } catch {
      return 0;
    }
  }

  /** Only the last answers of a chat can be taken back. */
  thin({ chat }) {
    const own = this.records().filter((name) => name.startsWith(`${chat}-`)).sort((a, b) => this.age(b) - this.age(a));
    for (const name of own.slice(this.limits.records)) this.drop(name);
  }

  /** Whatever is too old, and every copy no record knows any more. */
  clean() {
    const now = this.clock();
    const old = (at) => now - at > this.limits.days * DAY;
    const used = new Map();
    // Nobody knows which copies one belongs to that cannot be read. Until it is too old as well, no copy goes.
    let blind = false;
    for (const name of this.records()) {
      let record;
      try {
        record = this.load(...name.slice(0, -5).split("-"));
      } catch {
        if (old(this.age(name))) this.drop(name);
        else blind = true;
        continue;
      }
      if (!record || old(record.at)) {
        this.drop(name);
        continue;
      }
      const ids = used.get(record.place) || new Set();
      for (const { before, after } of record.files) ids.add(before).add(after);
      for (const tag of record.tags) ids.add(tag);
      if (record.intent) ids.add(`${record.intent.tag}b`);
      else if (this.here(record)) this.tidy(record.folder, record.place);
      used.set(record.place, ids);
    }
    this.cleanParts(now);
    if (!blind) this.cleanPlaces(now, used);
  }

  /** What a crash left of a record: a part without the rest, or one that was never finished. */
  cleanParts(now) {
    const whole = new Set(this.records().map((name) => name.slice(0, -5)));
    const dir = path.join(this.dir, "records");
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch { /* nothing yet */ }
    for (const name of names) {
      const known = PART.exec(name);
      if (known ? !whole.has(known[1]) : now - this.age(name) > DAY) sweep(path.join(dir, name));
    }
  }

  cleanPlaces(now, used) {
    let all = [];
    try {
      all = fs.readdirSync(path.join(this.dir, "places")).map((name) => path.join(this.dir, "places", name));
    } catch { /* nothing yet */ }
    for (const place of all) {
      if ([...this.jobs].some((job) => job.place === place)) continue;
      try {
        const last = readJson(path.join(place, "last.json"), null, { damaged: null });
        const fresh = last && now - last.at < BASE_DAYS * DAY;
        const ids = used.get(place) || new Set();
        if (!fresh && !ids.size) {
          sweep(place);
          continue;
        }
        if (fresh) for (const [, id] of Object.values(last.files)) ids.add(id);
        else sweep(path.join(place, "last.json"));
        // One that was moved aside stays as long as its record, what was about to come only until that is settled.
        const kept = (id) => ids.has(id) || (ids.has(id.slice(0, 12)) && (id[12] !== "b" || ids.has(id.slice(0, 13))));
        for (const id of fs.readdirSync(place)) if (/^[0-9a-f]{24}$/.test(id) && !kept(id)) sweep(path.join(place, id));
      } catch (error) {
        this.log("clean_failed", { error: error.code || error.name });
      }
    }
  }
}
