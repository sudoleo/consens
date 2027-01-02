/**
 * What an answer changed in its folder, for the list below it. This only
 * looks: nothing here ever writes to that folder. What is needed to take a
 * change back is kept here as well; undo.mjs does that.
 *
 *   changes/<folder>/<id>              a file as it was before an answer, for a day at most
 *   chats/<chat>/changes/<turn>.json   the changed lines of one answer, as long as there is the chat
 *   chats/<chat>/undo/                 what the changed files were before and after (undo.mjs)
 *
 * Apart from noting the stamp when a tool reports a write, this happens
 * in a thread of its own, one per answer, because a large
 * folder or a slow disk would hold up everything else here. An answer waits for
 * it `before` it begins and `after` it, at most so many milliseconds. Whatever
 * takes longer, is too large or does not work is missing in the list, or has no
 * lines there.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

import { count, lineDiff, places } from "./diff.mjs";
import { made as madeIn } from "./engines.mjs";
import { MOST, sumOf } from "./exchange.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { ignoredIn } from "./ignored.mjs";
import { readJson } from "./paths.mjs";
import { plainName } from "./places.mjs";
import { guarded } from "./project.mjs";
import { isHouse } from "./backups.mjs";
import { begin, entry } from "./undo.mjs";
import { headOf, nestedHead, ranOver } from "./whose.mjs";
import { folded, markOf, openNoLinks, readPlain } from "./workspace.mjs";

const MB = 1024 * 1024;
/** `file`: how large one may be whose lines are shown, `whole` how large one that can be taken back. */
export const LIMITS = { file: MB, whole: MOST, copies: 100 * MB, places: 3, files: 20_000, depth: 40, before: 1500, after: 500, shown: MB };
const DAY = 86_400_000;
const LISTED = 200;
const SHOWN_LINES = 200_000;
/** Copying goes first for this long, for an answer may write at once, and then beside the answer. */
const HEAD_START = 200;
/** What the thread keeps back of `after`, for the way there and back. */
const MARGIN = 100;
/** Then a thread that is still at it is ended, and its answer stays without the list. */
const LATE = 30_000;
const SKIP = new Set([
  ".git", "node_modules", "venv", ".venv", "__pycache__", "site-packages", "target", ".next", ".nuxt", ".cache", ".gradle", ".tox",
  ".mypy_cache", ".pytest_cache", "deriveddata", ".cc-writes", ".ds_store",
]);
/** Made by a build only where something is built; elsewhere it may be anybody's folder. */
const BUILT = new Set(["build", "dist", "out"]);
const BUILDS = ["package.json", "pyproject.toml", "setup.py", "Cargo.toml", "build.gradle", "build.gradle.kts", "CMakeLists.txt", "Makefile", "composer.json"];

/** One file or link as it stands in a list. `one`: a file without a second name, which may belong to one elsewhere. Rights of a link are none of its own. */
export const entryOf = (stat) => {
  const { size, mtimeMs, ctimeMs, ino, nlink, mode, birthtimeMs } = stat;
  const link = stat.isSymbolicLink();
  return { size, mtimeMs, ino, stamp: markOf(stat), one: nlink === 1 && !link, mode: link ? null : mode & 0o777, born: birthtimeMs, changed: ctimeMs };
};

export const nobody = () => ({ files: new Map(), dirs: new Set(), unseen: new Set(), aside: new Set(), inside: new Set(), whole: true });

/**
 * Every plain file of a folder, and every link as such: nobody looks where it leads.
 * `unseen` is what nobody looked at or the disk said nothing about. A folder
 * that was there `before` the answer is treated as it was then: with its
 * Makefile gone, `dist` would otherwise suddenly be full of new files.
 * `aside` are those of `unseen` that hold what is made there and not written:
 * what a build leaves, and folders the project's .gitignore names, which `left`
 * tells. Thousands of files in there would hide the few that matter. Single
 * files it names are listed, for a changed .env is worth knowing.
 */
export function list(folder, { limits = LIMITS, before = null, over = () => false, left = () => false, trackHeads = false } = {}) {
  const found = nobody();
  if (trackHeads) found.heads = new Map();
  const { files, dirs, unseen, aside } = found;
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
    if (trackHeads && here && names.has(".git")) found.heads.set(here, nestedHead(dir));
    const builds = BUILDS.some((name) => names.has(name));
    const engine = madeIn(names);
    // readdir supplies a single component. Resolving both paths for every file
    // would spend the time reserved for taking the before snapshot.
    const base = dir.endsWith(path.sep) ? dir : dir + path.sep;
    const prefix = here ? here + path.sep : "";
    for (const entry of entries) {
      if (files.size >= limits.files || over()) {
        found.whole = false;
        return;
      }
      if (SKIP.has(plainName(entry.name))) continue;
      const full = base + entry.name;
      const name = prefix + entry.name;
      if (entry.isDirectory()) {
        if (isHouse(full)) continue;
        const made = before?.aside.has(name) || (!before?.dirs.has(name) && ((builds && BUILT.has(entry.name)) || engine.any(entry.name) || left(name.split(path.sep).join("/"), true)));
        if (made) aside.add(name);
        if (made || before?.unseen.has(name)) unseen.add(name);
        else if (depth >= limits.depth) found.whole = false;
        else {
          dirs.add(name);
          visit(full, depth + 1);
        }
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      try {
        files.set(name, entryOf(fs.lstatSync(full)));
      } catch (error) {
        if (error.code !== "ENOENT") unseen.add(name);
      }
    }
  };
  visit(folder, 0);
  if (!before) found.inside = namesIn(folder, aside, { limits, over });
  return found;
}

/** The names of all files in these folders, or null when they are too many: only so is one the AI wrote there known to be new. */
function namesIn(folder, dirs, { limits, over }) {
  const names = new Set();
  const next = [...dirs];
  try {
    while (next.length) {
      const dir = next.pop();
      if (over()) return null;
      for (const entry of fs.readdirSync(path.join(folder, dir), { withFileTypes: true })) {
        if (SKIP.has(plainName(entry.name))) continue;
        if (entry.isDirectory()) next.push(path.join(dir, entry.name));
        else if (names.size >= limits.files) return null;
        else names.add(path.join(dir, entry.name));
      }
    }
  } catch {
    return null;
  }
  return names;
}

/** Whether `name` or a folder it lies in is one of these. */
function under(names, name) {
  if (names.has("")) return true;
  for (let at = name; at !== "."; at = path.dirname(at)) if (names.has(at)) return true;
  return false;
}

/** A save between listing and reading must not become the version that undo can overwrite. */
function readWhole(folder, name, limit, expected) {
  let handle;
  try {
    handle = openNoLinks(folder, name, fs.constants.O_RDONLY);
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) return null;
    if (markOf(stat) !== expected) return null;
    const bytes = fs.readFileSync(handle);
    return bytes.length === stat.size && markOf(fs.fstatSync(handle)) === expected ? bytes : null;
  } catch {
    return null;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 32);
export const copyOf = (job, name, { stamp }) => path.join(job.place, hash(`${name}\0${stamp}`));
const NAME = /^[0-9a-f]{32}$/;
/** Nothing in a folder that somebody put a link in the place of. */
const ownDir = (dir) => Boolean(fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory());
const plain = (stat) => stat.isFile() && stat.nlink === 1;
const rightsOf = (mode) => mode.toString(8).padStart(3, "0");

/** The files as they are now, those last worked on first and the large ones after all others. One that changed since it was listed is no longer what it was before. */
export function copy(job, { limits = LIMITS, over = () => false, ready = () => {} } = {}) {
  let room = limits.copies;
  const wanted = [...job.before.files].filter(([, { size, one }]) => one && size <= limits.whole)
    .sort(([, a], [, b]) => Number(a.size > limits.file) - Number(b.size > limits.file) || b.mtimeMs - a.mtimeMs).filter(([, { size }]) => { room -= size; return room >= 0; });
  for (const dir of [path.dirname(job.place), job.place]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!ownDir(dir)) return;
  }
  fs.utimesSync(job.place, new Date(), new Date());
  const begun = Date.now();
  for (const [name, file] of wanted) {
    if (over()) return;
    if (Date.now() - begun > HEAD_START) ready();
    const target = copyOf(job, name, file);
    const there = fs.lstatSync(target, { throwIfNoEntry: false });
    if (there && (!plain(there) || there.size === file.size)) continue;
    const found = readWhole(job.folder, name, limits.whole, file.stamp);
    if (!found) continue;
    if (there) fs.rmSync(target, { force: true });
    try {
      // Only where nothing is, so never through a link.
      fs.writeFileSync(target, found, { mode: 0o600, flag: "wx" });
    } catch (error) {
      // Another answer in this folder copies the same files right now.
      if (error.code !== "EEXIST") throw error;
    }
  }
}

/** A file as it was before the answer, or null. One the disk took only half of is none. */
function copied(job, name, file) {
  const copy = copyOf(job, name, file);
  try {
    if (!ownDir(path.dirname(job.place)) || !ownDir(job.place) || !plain(fs.lstatSync(copy))) return null;
    const bytes = fs.readFileSync(copy);
    return bytes.length === file.size ? bytes : null;
  } catch {
    return null;
  }
}

/** Files the AI says it edited and the list does not have. Only names from inside the folder count. */
function add(files, folder, edited) {
  for (const given of edited) {
    const name = path.normalize(given);
    const parts = name.split(path.sep);
    if (path.isAbsolute(name) || parts.includes("..") || parts.some((part) => SKIP.has(plainName(part))) || files.has(name)) continue;
    try {
      if (fs.realpathSync(path.dirname(path.join(folder, name))) !== path.dirname(path.join(folder, name))) continue;
      const stat = fs.lstatSync(path.join(folder, name));
      if (stat.isFile()) files.set(name, entryOf(stat));
    } catch { /* not there any more */ }
  }
}

/** Whether one of these files lies in a project with git, whose files are the result themselves. Where nobody can tell, it counts as one. */
function inProject(folder, names) {
  const seen = new Map();
  const here = (dir) => {
    try {
      return Boolean(fs.lstatSync(path.join(folder, dir, ".git")));
    } catch (error) {
      return !["ENOENT", "ENOTDIR"].includes(error.code);
    }
  };
  const has = (dir) => {
    if (!seen.has(dir)) seen.set(dir, here(dir) || (dir !== "." && has(path.dirname(dir))));
    return seen.get(dir);
  };
  return names.some((name) => has(path.dirname(name)));
}

/**
 * Whose a change is: "own", "other" for somebody else's, or "unsure" for one shown with the answer but never taken
 * back with it. `job.shared` (runs.mjs) is what other answers edited, `parallel` their commands (null if alone). Without `shared`
 * the computer is the agent's own (the workspace). After a commit, a checkout or a pull nobody can tell the command that
 * wrote a file from one that only names it while Git brings another version.
 * `late`: the answer went out without this list. Somebody may have worked there since, and a command only says what it named,
 * not how it left it: no time of a file or folder tells the two apart for certain (a move keeps it, a deletion has none).
 */
function whose(job, changed, late) {
  if (!job.shared) return () => "own";
  const edited = names(job.edited || []), shared = names(job.shared);
  // A competing edit hides when the command wrote. A match here can only be "unsure".
  const candidates = shared.size ? changed.map((file) => shared.has(folded(file.name)) ? { name: file.name } : file) : changed;
  const ran = job.commands?.length ? ranOver(job.folder, candidates, job.commands) : new Set();
  const disputed = job.parallel?.length ? ranOver(job.folder, changed.filter(({ name }) => edited.has(folded(name))), job.parallel, { competing: true }) : new Set();
  const still = job.head === headOf(job.folder, job.home);
  const unchanged = (name) => {
    for (let dir = path.dirname(name); dir !== "."; dir = path.dirname(dir)) {
      if (!job.before.heads?.has(dir) && !job.after.heads?.has(dir)) continue;
      const before = job.before.heads?.get(dir);
      return Boolean(before && before === job.after.heads?.get(dir));
    }
    return still;
  };
  return (name) => {
    const key = folded(name);
    if (!edited.has(key) && !ran.has(name)) return "other";
    if (shared.has(key) || disputed.has(name)) return "unsure";
    // On a disk that counts in whole seconds a save of the same size right after the answer's leaves no mark.
    if (late() && job.after.files.get(name)?.mtimeMs % 1000 === 0) return "unsure";
    if (!edited.has(key)) return !job.late && !job.parallel && unchanged(name) ? "own" : "unsure";
    return job.marks && job.marks.get(key) !== (job.after.files.get(name)?.stamp ?? null) ? "unsure" : "own";
  };
}

/** What is different in the folder now, for the turn, or null. `job.after` is how it was found, `job.edited` what the AI says of it. `late`: whether the answer went out without it by now. */
export function compare(job, { limits = LIMITS, over = () => false, late = () => false } = {}) {
  const { before, folder } = job;
  // Another folder lies there by now, and nothing in it is this answer's.
  if (!sameFolder(job.at, identityOf(folder))) return null;
  const after = list(folder, { limits, before, over, left: job.left, trackHeads: Boolean(job.commands?.length) });
  job.after = after;
  // What was found before the answer went out is not from after it, however long the rest takes.
  job.late = late();
  const partial = !before.whole || !after.whole;
  const made = (name) => under(after.aside, name);
  const edited = new Set((job.edited || []).map((name) => path.normalize(name)).filter((name) => partial || made(name)));
  add(after.files, folder, edited);
  const all = [...new Set([...before.files.keys(), ...after.files.keys()])].sort()
    .filter((name) => (edited.has(name) && made(name)) || ![before, after].some(({ unseen }) => under(unseen, name)));
  const found = [];
  const shown = [];
  const sides = [];
  let room = limits.shown;
  const owner = whose(job, all.filter((name) => before.files.get(name)?.stamp !== after.files.get(name)?.stamp).map((name) => ({ name, now: after.files.get(name) })), late);
  // The answer's own first: the list has an end.
  for (const name of [...all.filter((one) => owner(one) !== "other"), ...all.filter((one) => owner(one) === "other")]) {
    const [old, now] = [before.files.get(name), after.files.get(name)];
    if (old?.stamp === now?.stamp) continue;
    // We put it there ourselves (cloud.mjs), and nobody has touched it since.
    if (!old && now && job.placed?.get(name) === now.stamp) continue;
    // A list that stopped halfway says nothing about what is not in it.
    if (!now && !after.whole) continue;
    const unknown = !old && (made(name) ? !before.inside || before.inside.has(name) : !before.whole && now.born < job.begun);
    if (unknown && !edited.has(name)) continue;
    const looks = found.length < LISTED && !over();
    // Those whose lines nobody could show wait until the others have theirs.
    const small = ![old, now].some((file) => file?.size > limits.file);
    const was = looks && small && old ? copied(job, name, old) : null;
    const is = looks && small && now ? readWhole(folder, name, limits.file, now.stamp) : null;
    const text = ![was, is].some((bytes) => bytes?.includes(0));
    const same = was && is ? was.equals(is) : old && now && old.size === now.size && old.mtimeMs === now.mtimeMs && old.ino === now.ino;
    const rights = old && now && ![old.mode, now.mode].includes(null) && old.mode !== now.mode ? { rights: [rightsOf(old.mode), rightsOf(now.mode)] } : {};
    if (same && !rights.rights) continue;
    const diff = !same && text && !unknown && (!old || was) && (!now || is) ? lineDiff(String(was || ""), String(is || "")) : [];
    const { added, removed } = count(diff);
    const file = { path: name.split(path.sep).join("/"), kind: unknown || (old && now) ? "changed" : now ? "added" : "deleted", added, removed };
    // Other line ends are no lines to show, but the reason why it is listed.
    const ends = !same && text && was && is && !rights.rights && !added && !removed ? { ends: true } : {};
    const part = places(diff, Math.min(room, SHOWN_LINES));
    for (const [, text] of part.lines) room -= text.length + 1;
    const lines = part.lines.length > 0;
    shown.push(lines ? { path: file.path, kind: file.kind, ...part } : null);
    const by = owner(name);
    found.push({ ...file, lines, ...rights, ...ends, ...(by === "own" ? {} : { [by]: true }) });
    sides.push({ name, old, now, unknown, by, ...(small && looks ? { was, is } : {}) });
  }
  // Looking took its time, and what was found is another folder's then as well.
  if (!found.length || !sameFolder(job.at, identityOf(folder))) return null;
  const written = write(job, shown.slice(0, LISTED));
  const back = keep(job, sides.slice(0, LISTED), { limits, over });
  return { files: found.slice(0, LISTED).map((file, index) => ({ ...file, ...(written ? {} : { lines: false }), ...(back.has(index) ? { undo: true } : {}) })), more: found.slice(LISTED).filter(({ other }) => !other).length, ...(partial ? { partial } : {}), project: inProject(folder, sides.map(({ name }) => name)) };
}

/** Why a change is not one that can be taken back, or "". `job.open`: the computer is the agent's own, where no file says what it may do. */
function fixed(job, { name, old, now, unknown, by }, limits) {
  if ([old, now].some((file) => file && !file.one)) return "link";
  if (!job.open && guarded(name.split(path.sep).join("/"))) return "guarded";
  if (by !== "own") return "shared";
  if ([old, now].some((file) => file?.size > limits.whole)) return "large";
  return unknown ? "kept" : "";
}

/** As they are compared: an agent may write a name in other letters than the disk does. */
const names = (given) => new Set([...given].map((name) => folded(path.normalize(name))));

/** Keeps both versions of what changed (undo.mjs). Returns the places in the list that can be taken back. */
function keep(job, sides, { limits, over }) {
  const { undo, turn, folder, at, before, after, log } = job;
  const able = new Set();
  if (!undo) return able;
  try {
    if (!fs.existsSync(undo)) fs.mkdirSync(undo, { mode: 0o700 });
    const files = sides.map((side, index) => {
      const { name, old, now } = side;
      const file = { path: name.split(path.sep).join("/") };
      const why = fixed(job, side, limits) || (over() ? "kept" : "");
      if (why) return { ...file, why };
      const was = old ? side.was || copied(job, name, old) : null;
      const is = now ? side.is || readWhole(folder, name, limits.whole, now.stamp) : null;
      // Not copied in time, or changed again already.
      if ((old && !was) || (now && (!is || is.length !== now.size))) return { ...file, why: "kept" };
      able.add(index);
      const version = (bytes, { mode }) => ({ bytes, mode, sum: sumOf(bytes) });
      return entry(undo, turn, { ...file, before: old ? version(was, old) : null, after: now ? version(is, now) : null });
    });
    const dirs = new Set();
    for (const { name, old, now } of sides) {
      const [here, there] = old ? [before, after] : [after, before];
      if (old && now) continue;
      for (let dir = path.dirname(name); dir !== "."; dir = path.dirname(dir)) if (here.dirs.has(dir) && !there.dirs.has(dir) && !under(there.unseen, dir)) dirs.add(dir.split(path.sep).join("/"));
    }
    begin(undo, turn, { folder, at, files, dirs, own: true });
  } catch (error) {
    log(error);
    able.clear();
  }
  return able;
}

/** Returns whether the lines are there to be shown. */
function write({ shown, log }, files) {
  if (!files.some(Boolean)) return true;
  const written = `${shown}.new`;
  try {
    // Only this one folder is made: a chat deleted meanwhile must not get its own back.
    if (!fs.existsSync(path.dirname(shown))) fs.mkdirSync(path.dirname(shown), { mode: 0o700 });
    fs.writeFileSync(written, JSON.stringify({ files }), { mode: 0o600 });
    fs.renameSync(written, shown);
    return true;
  } catch (error) {
    fs.rmSync(written, { force: true });
    log(error);
    return false;
  }
}

/** Takes the copies out of a folder of ours, except those named. What is not called like one stays, and with it the folder. */
export function tidy(place, keep = null) {
  if (!ownDir(path.dirname(place)) || !ownDir(place)) return;
  for (const name of fs.readdirSync(place)) if (NAME.test(name) && !keep?.has(name) && fs.lstatSync(path.join(place, name)).isFile()) fs.rmSync(path.join(place, name), { force: true });
  if (!keep && !fs.readdirSync(place).length) fs.rmdirSync(place);
}

/** The copies of a folder nobody worked in for a day go, and those of all but the last few. `used` are those somebody works in now. */
export function clean(dir, used, limits = LIMITS) {
  if (!ownDir(dir)) return;
  fs.readdirSync(dir).filter((name) => NAME.test(name)).map((name) => path.join(dir, name))
    .map((place) => ({ place, stat: fs.lstatSync(place, { throwIfNoEntry: false }) })).filter(({ stat }) => stat?.isDirectory())
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
    .forEach(({ place, stat }, index) => { if (!used.includes(place) && (index >= limits.places || Date.now() - stat.mtimeMs > DAY)) tidy(place); });
}

/** What a thread cannot do it says, and goes on. */
const log = (error) => parentPort.postMessage({ failed: error.code || error.name });
const attempt = (work) => {
  try {
    return work();
  } catch (error) {
    log(error);
    return null;
  }
};

/** What the thread does: `before` an answer, and once more when it is told that the answer is over. */
function look({ flag, limits, home, empty, ...job }) {
  const over = () => Atomics.load(flag, 0) !== 0, late = () => Atomics.load(flag, 0) === 2;
  const until = Date.now() + limits.before - MARGIN;
  job.before = nobody();
  let ready = () => { ready = () => {}; parentPort.postMessage({ ready: true }); };
  parentPort.once("message", ({ shown, undo, turn, used, edited, shared, commands, parallel, marks, placed }) => {
    const end = Date.now() + limits.after - MARGIN;
    const changes = attempt(() => compare(Object.assign(job, { shown, undo, turn, edited, shared, commands, parallel, marks, home, placed, log }), { limits, over: () => Date.now() > end, late }));
    const waited = !late();
    parentPort.postMessage({ changes });
    // By now the next answer may keep its copies there, and `used` does not know of it. They go after that one or with the day.
    if (!waited) return parentPort.close();
    if (!used.includes(job.place)) attempt(() => tidy(job.place, new Set([job.before, job.after || nobody()].flatMap(({ files }) => [...files].map(([name, file]) => path.basename(copyOf(job, name, file)))))));
    attempt(() => clean(path.dirname(job.place), used, limits));
    parentPort.close();
  });
  attempt(() => {
    job.left = ignoredIn(job.folder, home);
    job.head = headOf(job.folder, home);
    if (!empty) job.before = list(job.folder, { limits, left: job.left, trackHeads: true, over: () => over() || Date.now() > until });
    copy(job, { limits, over, ready: () => ready() });
  });
  ready();
}

if (!isMainThread && workerData?.changes === "look") look(workerData);
if (!isMainThread && workerData?.changes === "clean") attempt(() => clean(workerData.dir, workerData.used, workerData.limits));

/** Built into one file with the rest, this is that file: cli.mjs does nothing there in a thread. */
const thread = (data) => new Worker(new URL(import.meta.url), { workerData: data });

// Even a hidden file, a link or an empty subfolder needs the full comparison.
// The workspace is also read on this thread for downloads. Never probe a project here.
function emptyWorkspace(folder, at) {
  try {
    const dir = fs.opendirSync(folder);
    try {
      return !dir.readSync() && fs.realpathSync(folder) === folder && sameFolder(at, identityOf(folder));
    } finally {
      dir.closeSync();
    }
  } catch {
    return false;
  }
}

export class Changes {
  /** `home`: a repository further up than that says nothing about a folder. `kept(chat)` is the folder for what is shown of a chat's answers, `undo(chat)` the one for taking them back. The one above both is there as long as the chat. */
  constructor({ dir, kept, undo = () => "", home = "", limits = {}, log = () => {}, start = thread }) {
    Object.assign(this, { dir, kept, undo, home, limits: { ...LIMITS, ...limits }, log, start });
    this.jobs = new Set();
  }

  /** Before an answer, whose question need not wait. `ready` resolves when it may begin to write. `finish` or `drop` has to follow. Never throws: without it only the list is missing. */
  begin({ chat, turn, folder, workspace = false }) {
    const at = identityOf(folder);
    const empty = workspace && Boolean(at) && emptyWorkspace(folder, at);
    const job = { chat, turn, folder, marks: new Map(), empty, place: path.join(this.dir, hash(folder)), flag: new Int32Array(new SharedArrayBuffer(4)), worker: null, ready: null, noted: empty, owed: empty ? Date.now() + this.limits.before : 0 };
    this.jobs.add(job);
    job.worker = this.run({ changes: "look", folder, at, empty, place: job.place, begun: Date.now(), flag: job.flag, limits: this.limits, home: this.home });
    job.ready = empty ? Promise.resolve(true) : reply(job.worker, "ready", this.limits.before);
    if (!empty) job.ready.then(() => { job.noted = true; });
    return job;
  }

  run(data) {
    const failed = (error) => this.log("changes_failed", { error: error.code || error.name });
    try {
      const worker = this.start(data);
      worker.on("error", failed);
      worker.on("message", ({ failed: code }) => { if (code) failed({ code }); });
      worker.unref();
      return worker;
    } catch (error) {
      failed(error);
      return null;
    }
  }

  /** A later save must not become the tool's work while another answer is still reporting its steps. Only metadata, never file contents. */
  written(job, paths) {
    if (!this.jobs.has(job)) return;
    for (const given of paths) {
      const name = path.normalize(given), key = folded(name);
      if (job.marks.size >= LISTED && !job.marks.has(key)) continue;
      if (path.isAbsolute(name) || name.split(path.sep).some((part) => part === ".." || SKIP.has(plainName(part)))) continue;
      try {
        const file = readPlain(job.folder, name, -1);
        job.marks.set(key, file === null ? null : file.mark || "");
      } catch {
        job.marks.set(key, "");
      }
    }
  }

  /** After an answer. Resolves to what is different in its folder, for the turn, or null when that takes too long. Never rejects. `edited`: the files the AI says it edited, as seen from the folder. `shared` and `commands` as for `whose`. `placed`: files put there for the AI meanwhile, name to stamp. `late` gets a list that is there only after that. */
  async finish(job, edited = [], { shared = null, commands = [], parallel = null } = {}, placed = new Map(), late = () => {}) {
    if (!this.jobs.delete(job) || !job.worker) return null;
    const { chat, turn, worker, flag } = job;
    // No step begins before `ready`, so nothing changed. Half a look would take the files it had not reached for new ones.
    if (!job.noted) {
      worker.terminate();
      return null;
    }
    Atomics.store(flag, 0, 1);
    setTimeout(() => worker.terminate(), LATE).unref();
    // Nobody waited for this thread at the start. After a short answer it may not be up yet, and the list and the way back would be lost.
    const changes = reply(worker, "changes", this.limits.after + Math.max(0, job.owed - Date.now()));
    worker.postMessage({ shown: path.join(this.kept(chat), `${turn}.json`), undo: this.undo(chat), turn, shared, commands, parallel, marks: job.marks, placed, used: this.used(), edited });
    const found = await changes;
    // A busy computer gives the thread its turn too late. Its list and the way back count all the same.
    if (!found) {
      Atomics.store(flag, 0, 2);
      worker.on("message", ({ changes: after }) => {
        try { if (after) late(after); } catch (error) { this.log("changes_failed", { error: error.code || error.name }); }
      });
    }
    return found;
  }

  /** For an answer that ended without its list. */
  drop(job) { if (this.jobs.delete(job)) job.worker?.terminate(); }

  /** The changed lines of one file of the list, or null. */
  lines(chat, turn, index) { return readJson(path.join(this.kept(chat), `${turn}.json`), null, { damaged: null })?.files?.[index] || null; }

  /** Puts the lines of one file into it, also where there was no list. Returns whether they are there. */
  put(chat, turn, index, lines) {
    const shown = path.join(this.kept(chat), `${turn}.json`);
    const files = readJson(shown, null, { damaged: null })?.files || [];
    while (files.length < index) files.push(null);
    files[index] = lines;
    return write({ shown, log: (error) => this.log("changes_failed", { error: error.code || error.name }) }, files);
  }

  used() { return [...this.jobs].map((job) => job.place); }

  /** The same without an answer, for a day may pass without one. Never throws. */
  clean() { this.run({ changes: "clean", dir: this.dir, used: this.used(), limits: this.limits }); }
}

/** What a thread says under this name, or null when it does not within `time`. */
function reply(worker, key, time) {
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (value = null) => {
      clearTimeout(timer);
      worker.off("message", said).off("exit", gone);
      resolve(value);
    };
    // Its word may have come in while everything here was busy.
    const timer = setTimeout(() => setImmediate(done), time);
    const said = (message) => { if (key in message) done(message[key]); };
    const gone = () => done();
    worker.on("message", said).on("exit", gone);
  });
}
