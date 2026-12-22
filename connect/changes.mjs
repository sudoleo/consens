/**
 * What an answer changed in its folder, for the list below it. This only
 * looks: nothing here ever writes to that folder, and nothing can be put back.
 *
 *   changes/<folder>/<id>              a text file as it was before an answer, for a day at most
 *   chats/<chat>/changes/<turn>.json   the changed lines of one answer, as long as there is the chat
 *
 * No answer and no Stop waits for it longer than `time`. Whatever takes longer,
 * is too large or does not work is missing in the list, or has no lines there.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

import { count, lineDiff, places } from "./diff.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { privateDir, readJson, sweep, writeJson } from "./paths.mjs";
import { plainName } from "./places.mjs";
import { openNoLinks } from "./workspace.mjs";

const MB = 1024 * 1024;
export const LIMITS = { file: MB, copies: 100 * MB, places: 3, files: 20_000, depth: 40, time: 1000, shown: MB };
const DAY = 86_400_000;
const LISTED = 200;
const SHOWN_LINES = 200_000;
/** Copying goes first for this long, for an answer may write at once, and then beside the answer in steps of the other. */
const HEAD_START = 200;
const STEP = 20;
const SKIP = new Set([
  ".git", "node_modules", "venv", ".venv", "__pycache__", "site-packages", "target", ".next", ".nuxt", ".cache", ".gradle", ".tox",
  ".mypy_cache", ".pytest_cache", "deriveddata", ".cc-writes", ".ds_store",
]);
/** Made by a build only where something is built; elsewhere it may be anybody's folder. */
const BUILT = new Set(["build", "dist", "out"]);
const BUILDS = ["package.json", "pyproject.toml", "setup.py", "Cargo.toml", "build.gradle", "build.gradle.kts", "CMakeLists.txt", "Makefile", "composer.json"];

/** One file as it stands in a list. `one`: it has no second name, which may belong to a file elsewhere. */
const entryOf = ({ size, mtimeMs, ctimeMs, ino, nlink, mode, birthtimeMs }) => ({
  size, mtimeMs, ino, stamp: `${size} ${mtimeMs} ${ctimeMs} ${ino}`, one: nlink === 1, mode: mode & 0o777, born: birthtimeMs,
});

const nobody = () => ({ files: new Map(), dirs: new Set(), unseen: new Set(), whole: true });

/**
 * Every plain file of a folder. Links are left alone, wherever they lead.
 * `unseen` is what nobody looked at or the disk said nothing about. A folder
 * that was there `before` the answer is treated as it was then: with its
 * Makefile gone, `dist` would otherwise suddenly be full of new files.
 */
export function list(folder, limits = LIMITS, before = null) {
  const found = nobody();
  const { files, dirs, unseen } = found;
  const until = Date.now() + limits.time;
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
      if (files.size >= limits.files || Date.now() > until) {
        found.whole = false;
        return;
      }
      if (SKIP.has(plainName(entry.name))) continue;
      const full = path.join(dir, entry.name);
      const name = path.relative(folder, full);
      if (entry.isDirectory()) {
        if (before?.unseen.has(name) || (builds && BUILT.has(entry.name) && !before?.dirs.has(name))) unseen.add(name);
        else if (depth >= limits.depth) found.whole = false;
        else {
          dirs.add(name);
          visit(full, depth + 1);
        }
      }
      if (!entry.isFile()) continue;
      try {
        files.set(name, entryOf(fs.lstatSync(full)));
      } catch (error) {
        if (error.code !== "ENOENT") unseen.add(name);
      }
    }
  };
  visit(folder, 0);
  return found;
}

/** Whether `name` or a folder it lies in is one of these. */
function under(names, name) {
  if (names.has("")) return true;
  for (let at = name; at !== "."; at = path.dirname(at)) if (names.has(at)) return true;
  return false;
}

/** A text with its stamp, read through one handle that was checked, or null for anything else. */
function readText(folder, name, limit) {
  let handle;
  try {
    handle = openNoLinks(folder, name, fs.constants.O_RDONLY);
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) return null;
    const bytes = fs.readFileSync(handle);
    return bytes.length > limit || bytes.includes(0) ? null : { bytes, stamp: entryOf(stat).stamp };
  } catch {
    return null;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const copyOf = (job, name, { stamp }) => path.join(job.place, hash(`${name}\0${stamp}`));
const rightsOf = (mode) => mode.toString(8).padStart(3, "0");

export class Changes {
  /** `kept(chat)` is the folder for what is shown of a chat's answers. The one above it is there as long as the chat. */
  constructor({ dir, kept, limits = {}, log = () => {} }) {
    Object.assign(this, { dir, kept, limits: { ...LIMITS, ...limits }, log });
    this.jobs = new Set();
  }

  /** Before an answer. `finish` has to follow. Never throws: without it only the list is missing. */
  begin({ chat, turn, folder, over = () => false }) {
    const job = { chat, turn, folder, at: identityOf(folder), place: path.join(this.dir, hash(folder)), before: nobody(), begun: Date.now(), over: false };
    this.jobs.add(job);
    const failed = (error) => this.log("changes_failed", { error: error.code || error.name });
    try {
      job.before = list(folder, this.limits);
      this.clean();
      this.copy(job, () => job.over || over()).catch(failed);
    } catch (error) {
      failed(error);
    }
    return job;
  }

  /** The files as they are now, those last worked on first. One that changed since it was listed is no longer what it was before. */
  async copy(job, over) {
    let room = this.limits.copies;
    const wanted = new Map([...job.before.files].filter(([, { size, one }]) => one && size <= this.limits.file)
      .sort(([, a], [, b]) => b.mtimeMs - a.mtimeMs).filter(([, { size }]) => { room -= size; return room >= 0; })
      .map(([name, file]) => [copyOf(job, name, file), { name, ...file }]));
    privateDir(job.place);
    fs.utimesSync(job.place, new Date(), new Date());
    if (![...this.jobs].some((other) => other !== job && other.place === job.place)) {
      for (const id of fs.readdirSync(job.place)) if (!wanted.has(path.join(job.place, id))) fs.rmSync(path.join(job.place, id), { force: true });
    }
    let pause = Date.now() + HEAD_START;
    for (const [copy, { name, size, stamp }] of wanted) {
      if (Date.now() > pause) {
        await new Promise(setImmediate);
        pause = Date.now() + STEP;
      }
      if (over()) return;
      if (fs.statSync(copy, { throwIfNoEntry: false })?.size === size) continue;
      const found = readText(job.folder, name, this.limits.file);
      if (found?.stamp === stamp) fs.writeFileSync(copy, found.bytes, { mode: 0o600 });
    }
  }

  /** The text of a file before the answer, or null. One the disk took only half of is none. */
  copied(job, name, file) {
    try {
      const bytes = fs.readFileSync(copyOf(job, name, file));
      return bytes.length === file.size ? bytes : null;
    } catch {
      return null;
    }
  }

  /** After an answer: what is different in its folder, for the turn, or null. Never throws. */
  finish(job) {
    job.over = true;
    this.jobs.delete(job);
    try {
      return this.compare(job);
    } catch (error) {
      this.log("changes_failed", { error: error.code || error.name });
      return null;
    }
  }

  compare(job) {
    const { before, folder } = job;
    // Another folder lies there by now, and nothing in it is this answer's.
    if (!sameFolder(job.at, identityOf(folder))) return null;
    const until = Date.now() + this.limits.time;
    const after = list(folder, this.limits, before);
    const names = [...new Set([...before.files.keys(), ...after.files.keys()])].sort()
      .filter((name) => ![before, after].some(({ unseen }) => under(unseen, name)));
    const found = [];
    const shown = [];
    let room = this.limits.shown;
    for (const name of names) {
      const [old, now] = [before.files.get(name), after.files.get(name)];
      if (old?.stamp === now?.stamp) continue;
      // A list that stopped halfway says nothing about what is not in it.
      if (!now && !after.whole) continue;
      if (!old && !before.whole && now.born < job.begun) continue;
      const looks = found.length < LISTED && Date.now() < until;
      const was = looks && old ? this.copied(job, name, old) : null;
      const is = looks && now ? readText(folder, name, this.limits.file)?.bytes || null : null;
      const same = was && is ? was.equals(is) : old && now && old.size === now.size && old.mtimeMs === now.mtimeMs && old.ino === now.ino;
      const rights = old && now && old.mode !== now.mode ? { rights: [rightsOf(old.mode), rightsOf(now.mode)] } : {};
      if (same && !rights.rights) continue;
      const diff = !same && (!old || was) && (!now || is) ? lineDiff(String(was || ""), String(is || "")) : [];
      const { added, removed } = count(diff);
      const file = { path: name.split(path.sep).join("/"), kind: !old ? "added" : !now ? "deleted" : "changed", added, removed };
      // Other line ends are no lines to show.
      const part = places(diff, Math.min(room, SHOWN_LINES));
      for (const [, text] of part.lines) room -= text.length + 1;
      const lines = part.lines.length > 0;
      shown.push(lines ? { path: file.path, kind: file.kind, ...part } : null);
      found.push({ ...file, lines, ...rights });
    }
    if (!found.length) return null;
    const written = this.write(job, shown.slice(0, LISTED));
    return { files: found.slice(0, LISTED).map((file) => (written ? file : { ...file, lines: false })), more: Math.max(0, found.length - LISTED) };
  }

  /** Returns whether the lines are there to be shown. */
  write({ chat, turn }, files) {
    if (!files.some(Boolean)) return true;
    try {
      const dir = this.kept(chat);
      // Only this one: a chat deleted meanwhile must not get its folder back.
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
      writeJson(path.join(dir, `${turn}.json`), { files });
      return true;
    } catch (error) {
      this.log("changes_failed", { error: error.code || error.name });
      return false;
    }
  }

  /** The changed lines of one file of the list, or null. */
  lines(chat, turn, index) { return readJson(path.join(this.kept(chat), `${turn}.json`), null, { damaged: null })?.files?.[index] || null; }

  /** The copies of a folder nobody worked in for a day go, and those of all but the last few. */
  clean() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch { /* none yet */ }
    const used = new Set([...this.jobs].map((job) => job.place));
    names.map((name) => path.join(this.dir, name)).map((place) => ({ place, at: fs.statSync(place, { throwIfNoEntry: false })?.mtimeMs || 0 }))
      .sort((a, b) => b.at - a.at)
      .forEach(({ place, at }, index) => { if (!used.has(place) && (index >= this.limits.places || Date.now() - at > DAY)) sweep(place); });
  }
}
