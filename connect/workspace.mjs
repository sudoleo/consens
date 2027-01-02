/**
 * The folder a chat works in, under ~/consens. Names from a chat, an
 * attachment or a result only ever decorate a path; the random part this
 * program adds decides it.
 *
 * Commands may leave links in there, and may still be running while this
 * program looks. Their sandbox stops at a link that leads out, this program
 * would not, so it opens nothing in the folder except through the functions here.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

import { copier } from "./clone.mjs";
import { made } from "./engines.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { writeJson } from "./paths.mjs";

/** What the line carries in either direction. A larger result stays in the folder. */
export const MAX_FILE = 5 * 1024 * 1024;
/** Darwin's O_NOFOLLOW_ANY, which Node does not name: no part of the path may be a link. */
const NOFOLLOW_ANY = 0x20000000;
const MAX_ENTRIES = 20_000;
const MAX_DEPTH = 8;
const COPIED_AT_ONCE = 32;
const SKIP = new Set(["node_modules", "__pycache__", "venv", "env", "site-packages", "target", "dist-info"]);

/** Letters, digits, spaces and -_. in any script; no separators, no leading dot, nothing Windows reserves. */
export function safeName(value, fallback, limit = 60) {
  const name = String(value || "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ")
    .replace(/^[ .-]+/, "").slice(0, limit).replace(/[ .]+$/, "");
  return !name || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? fallback : name;
}

export function createWorkspace(root, title) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const folder = path.join(fs.realpathSync(root), `${safeName(title, "Chat", 40)}-${randomBytes(4).toString("hex")}`);
  fs.mkdirSync(folder, { mode: 0o700 });
  return folder;
}

/** Worktrees of the person's projects lie together beside the folders of the chats: `worktrees/<project>/<branch>`. */
const TREES = "worktrees";

/** An empty folder for a worktree of `project`. `wish` is the name of one that went, taken again where nothing is in its place. */
export function createTree(root, project, name, wish = "") {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const house = path.join(fs.realpathSync(root), TREES, safeName(path.basename(project), "Project", 40));
  fs.mkdirSync(house, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(house) !== house) throw Object.assign(new Error("folder"), { code: "worktree" });
  const again = path.basename(wish) === wish && /-[0-9a-f]{8}$/.test(wish) && missing(path.join(house, wish)) && missing(path.join(house, `.${wish}.leaving`));
  const folder = path.join(house, again ? wish : `${name}-${randomBytes(4).toString("hex")}`);
  fs.mkdirSync(folder, { mode: 0o700 });
  return folder;
}

/** Whether this program makes folders for work right where this one lies. */
export function lodges(root, folder) {
  const home = fs.realpathSync(root), dir = path.dirname(folder);
  return dir === home || path.dirname(dir) === path.join(home, TREES);
}

/** Where the file behind an open handle can be read by a path that nothing can be exchanged for. */
function pathOf(handle, stat, full) {
  if (process.platform === "darwin") return `/.vol/${stat.dev}/${stat.ino}`;
  return process.platform === "linux" ? `/proc/self/fd/${handle}` : full;
}

/**
 * Everything the new folder `target` gets from `source`. On a disk that can
 * share file contents we try a clone before copying bytes. A link that leads
 * out and a file with a second name stay behind: their content may be from
 * elsewhere, and a copy could no longer be told from a file of the chat.
 * `still` throws once one of the two is another folder than at the beginning.
 */
export async function copyWorkspace(source, target, still = () => {}) {
  const visit = async (dir, here) => {
    const copy = copier(here);
    const from = path.join(source, dir);
    const entries = await fs.promises.readdir(from, { withFileTypes: true });
    here();
    if (fs.realpathSync(from) !== from) return;
    for (let at = 0; at < entries.length; at += COPIED_AT_ONCE) {
      const done = await Promise.allSettled(entries.slice(at, at + COPIED_AT_ONCE).filter((entry) => !entry.isDirectory()).map((entry) => copyEntry(source, target, path.join(dir, entry.name), entry, here, copy)));
      const failed = done.filter(({ status }) => status === "rejected").map(({ reason }) => reason);
      // Whatever else went wrong: what somebody else put there must stay.
      if (failed.length) throw failed.find(({ code }) => code === "EEXIST") || failed[0];
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = path.join(dir, entry.name);
      const to = path.join(target, name);
      here();
      fs.mkdirSync(to, { mode: 0o700 });
      const made = identityOf(to);
      await visit(name, () => {
        still();
        if (realFolder(to) !== to || !sameFolder(made, identityOf(to))) throw Object.assign(new Error("folder"), { code: "EEXIST" });
      });
    }
  };
  await visit("", still);
}

const realFolder = (folder) => {
  try {
    return fs.realpathSync(folder);
  } catch {
    return "";
  }
};

async function copyEntry(source, target, name, entry, still, copy) {
  const to = path.join(target, name);
  if (entry.isSymbolicLink()) {
    const link = await fs.promises.readlink(path.join(source, name));
    const leads = path.relative(source, path.resolve(source, path.dirname(name), link));
    if (!path.isAbsolute(link) && leads.split(path.sep)[0] !== "..") {
      still();
      await fs.promises.symlink(link, to);
    }
    return;
  }
  if (!entry.isFile()) return;
  let handle;
  try {
    handle = openNoLinks(source, name, fs.constants.O_RDONLY);
  } catch (error) {
    if (["EMFILE", "ENFILE", "EIO"].includes(error.code)) throw error;
    return;
  }
  try {
    const stat = fs.fstatSync(handle);
    if (!plain(stat)) return;
    still();
    await copy(pathOf(handle, stat, path.join(source, name)), to, stat.size);
    still();
    await fs.promises.utimes(to, stat.atime, stat.mtime);
  } finally {
    fs.closeSync(handle);
  }
}

/**
 * Sets a nonempty workspace aside and removes an empty one. `made`: which one
 * that was (identity.mjs). Another one can come to its place at any moment, so
 * it first gets a name nobody works with and is looked at once more under that.
 * Called again it goes on where this program died. False means a different
 * folder was left alone. A failed rename or removal keeps the deletion pending.
 */
export async function removeWorkspace(root, folder, made, recovery) {
  const aside = path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
  const ours = (place) => openWorkspace(root, place) && sameFolder(made, identityOf(place));
  if (ours(folder)) {
    // rename can replace an empty directory belonging to somebody else.
    if (!missing(aside)) throw Object.assign(new Error("folder"), { code: "EEXIST" });
    fs.renameSync(folder, aside);
    if (!ours(aside)) {
      if (missing(folder)) fs.renameSync(aside, folder);
      return false;
    }
  }
  if (ours(aside)) {
    try { fs.rmdirSync(aside); }
    catch (error) {
      if (!recovery || !["ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
      const slot = backupSlot(recovery, { kind: "unfinished", title: path.basename(folder).replace(/-[0-9a-f]{8}$/, "") });
      if (!ours(aside)) return false;
      fs.renameSync(aside, path.join(slot, "files"));
    }
  }
  return missing(folder) && missing(aside);
}

export function recoveryDir(dir) {
  const root = path.join(path.dirname(dir), "recovery");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(root) !== root) throw new Error("folder");
  return root;
}

/** What a backup is called, so that a file manager says what it is of: the project, when, and the chat. */
export function backupName({ project = "", title = "", saved = Date.now() }) {
  const now = new Date(saved), two = (number) => String(number).padStart(2, "0");
  const when = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}`;
  // Windows still has programs that end at 260 characters, and the files have paths of their own.
  return [safeName(path.basename(project), "consens", 24), when, safeName(title, "", 32), randomBytes(4).toString("hex")].filter(Boolean).join(" - ");
}

/** A folder for one backup. What the person had lies in `files`. */
export function backupSlot(root, { project = "", title = "", ...more }) {
  const saved = Date.now(), slot = path.join(root, backupName({ project, title, saved }));
  fs.mkdirSync(slot, { mode: 0o700 });
  writeJson(path.join(slot, "record.json"), { ...more, project, title, saved });
  return slot;
}

/** Where `name` can go in the folder `files` of a backup, numbered where another version of it lies there already. */
export function freeName(files, name) {
  const { dir, name: stem, ext } = path.parse(path.join(files, name));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let at = 1; ; at += 1) {
    const file = path.join(dir, `${stem}${at > 1 ? ` (${at})` : ""}${ext}`);
    if (missing(file)) return file;
  }
}

/** The folder must still be the one made here, not a link to somewhere else and with `at` (identity.mjs) no other one at its place. */
export function openWorkspace(root, folder, at = "") {
  try {
    return lodges(root, folder) && fs.lstatSync(folder).isDirectory() && fs.realpathSync(folder) === folder
      && (!at || sameFolder(at, identityOf(folder)));
  } catch {
    return false;
  }
}

/** The folder is made right after the question is written down. A slow disk may take seconds for that, and nothing else belongs in between. */
const MADE_WITHIN = 60_000;
/** Some disks note times in steps of two seconds, so one may seem to be from before. */
const COARSE = 2000;

/**
 * For a chat from before `folder_at` was written down: which folder this is,
 * when it shows itself that it was made for the chat, by its name and by when
 * it was made. `asked` are the times of the chat's questions. Returns "" where
 * that does not fit or the disk does not know when a folder was made.
 */
export function provenWorkspace(root, folder, asked) {
  if (!/-[0-9a-f]{8}$/.test(folder) || !openWorkspace(root, folder)) return "";
  const at = identityOf(folder);
  const [, born, unsure] = at.split(" ");
  const made = Number(born) / 1e6;
  if (unsure || !(made > 0)) return "";
  for (const time of asked) if (made >= time - COARSE && made <= time + MADE_WITHIN) return at;
  return "";
}

const missing = (folder) => {
  try {
    return !fs.lstatSync(folder, { throwIfNoEntry: false });
  } catch {
    return false;
  }
};

/** Returns whether nothing is left there. Never throws. What is not proven by `at` to be the folder made here is left alone. */
export function removeEmptyWorkspace(root, folder, at) {
  if (!folder || missing(folder)) return true;
  if (!at || !openWorkspace(root, folder, at)) return false;
  // Claude Code leaves these two behind, empty.
  for (const dir of [path.join(folder, ".claude", ".cc-writes"), path.join(folder, ".claude")]) {
    try {
      if (fs.realpathSync(path.dirname(dir)) === path.dirname(dir)) fs.rmdirSync(dir);
    } catch { /* not there, or something in it */ }
  }
  try {
    fs.rmdirSync(folder);
    return true;
  } catch (error) {
    return error.code === "ENOENT";
  }
}

const TYPES = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  svg: "image/svg+xml", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json", html: "text/html",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", zip: "application/zip",
};
/** The name of a file as this program keeps it, from the one a browser says. */
export const fileName = (given) => given.split(/[\\/]/).at(-1).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || "Datei";
export const typeOf = (name) => TYPES[path.extname(name).slice(1).toLowerCase()] || "application/octet-stream";

const samePlace = (a, b) => a.dev === b.dev && a.ino === b.ino;

/**
 * Opens `name` in the folder, or throws where any part of the path is a link.
 * On Linux every folder is opened and the next name looked up inside the open
 * one, so nothing can be exchanged in between. Windows has neither way; no
 * command ever runs there beside us, so looking before and after is enough.
 */
export function openNoLinks(folder, name, flags, mode) {
  const { O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const full = path.join(folder, name);
  if (process.platform === "darwin") return fs.openSync(full, flags | NOFOLLOW_ANY | O_NONBLOCK, mode);
  if (process.platform === "linux") {
    const parts = name.split(path.sep);
    let dir = fs.openSync(folder, O_DIRECTORY | O_NOFOLLOW);
    try {
      for (const part of parts.slice(0, -1)) {
        const next = fs.openSync(`/proc/self/fd/${dir}/${part}`, O_DIRECTORY | O_NOFOLLOW);
        fs.closeSync(dir);
        dir = next;
      }
      return fs.openSync(`/proc/self/fd/${dir}/${parts.at(-1)}`, flags | O_NOFOLLOW | O_NONBLOCK, mode);
    } finally {
      fs.closeSync(dir);
    }
  }
  const parent = path.dirname(full);
  const straight = () => fs.realpathSync(parent) === parent;
  if (!straight()) throw new Error("link");
  const handle = fs.openSync(full, flags, mode);
  if (straight() && samePlace(fs.lstatSync(full), fs.fstatSync(handle))) return handle;
  fs.closeSync(handle);
  throw new Error("link");
}

/** A second name is how a file from elsewhere could stand in the folder without being a link. */
const plain = (stat) => stat.isFile() && stat.nlink === 1;

/** `name` as it stands below the folder it belongs to, or null for one that leads anywhere else. */
const within = (name) => (typeof name === "string" && name && !path.isAbsolute(name) && path.normalize(name) === name && !name.endsWith(path.sep) && ![".", ".."].includes(name.split(path.sep)[0]) ? name : null);

// A size and timestamp can be restored by a copy or by an editor.
export function contentOf(folder, name) {
  const reading = contentBlocks(folder, name);
  let step = reading.next();
  while (!step.done) step = reading.next();
  return step.value;
}

// Inventory scans can yield even while hashing one large file.
export function* contentBlocks(folder, name) {
  const file = openNoLinks(folder, name, fs.constants.O_RDONLY);
  try {
    const stat = fs.fstatSync(file);
    if (!stat.isFile() || !(stat.mode & 0o444)) throw new Error("unreadable");
    const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(Math.min(stat.size || 1, 128 * 1024));
    let total = 0;
    for (let got; (got = fs.readSync(file, buffer)) > 0;) {
      hash.update(buffer.subarray(0, got));
      total += got;
      if (total > stat.size) throw new Error("changed");
      if (total < stat.size && total % (1024 * 1024) === 0) yield;
    }
    if (total !== stat.size || markOf(stat) !== markOf(fs.fstatSync(file))) throw new Error("changed");
    return hash.digest("hex");
  } finally {
    fs.closeSync(file);
  }
}

export const markOf = ({ size, mtimeMs, ino, mode, ctimeMs }) => `${size} ${mtimeMs} ${ino} ${mode} ${ctimeMs}`;

/**
 * A plain file as `{ mode, mark, bytes }`, or with `large` in place of the bytes
 * above `limit`; "folder"; "other" for a link or anything else that is no plain
 * file this program may read; null where nothing is.
 */
export function readPlain(folder, name, limit) {
  let handle;
  try {
    const there = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false });
    if (!there) return null;
    if (there.isDirectory()) return "folder";
  } catch (error) {
    if (error.code === "ENOTDIR") return null;
    if (["EACCES", "EPERM", "ELOOP"].includes(error.code)) return "other";
    throw error;
  }
  try {
    handle = openNoLinks(folder, name, fs.constants.O_RDONLY);
    const stat = fs.fstatSync(handle);
    if (!plain(stat)) return "other";
    const [mode, mark] = [stat.mode & 0o777, markOf(stat)];
    if (stat.size > limit) return { mode, mark, large: true };
    const bytes = readAll(handle, stat.size);
    // Written to while it was read: these bytes are no version the file will be known by.
    return { mode, mark: markOf(fs.fstatSync(handle)) === mark ? mark : "", bytes };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    if (["ELOOP", "ENOTDIR", "EACCES", "EPERM"].includes(error.code) || error.message === "link") return "other";
    throw error;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

/** Two names a disk may take for one. For a Mac `Straße` is `STRASSE` as well, which only capital letters show. */
export const folded = (name) => name.normalize("NFC").toLowerCase().toUpperCase().toLowerCase().normalize("NFC");

/** `name` the way it is really written in the folder: most Macs and Windows find `a` as `A`. */
export function written(folder, name) {
  try {
    const real = path.relative(fs.realpathSync.native(folder), fs.realpathSync.native(path.join(folder, name)));
    return folded(real) === folded(name) ? real : name;
  } catch {
    return name;
  }
}

/** Opens a plain file to copy from, or throws. The caller closes it. */
export function openPlain(folder, name) {
  const handle = openNoLinks(folder, name, fs.constants.O_RDONLY);
  if (plain(fs.fstatSync(handle))) return handle;
  fs.closeSync(handle);
  throw new Error("link");
}

/** Copies one plain file to the new file `to` and returns its size. Throws where it is no plain file, or larger than `most`. */
export async function copyPlain(folder, name, to, most) {
  const handle = openPlain(folder, name);
  try {
    const stat = fs.fstatSync(handle);
    if (stat.size > most) throw Object.assign(new Error("large"), { code: "too_large" });
    await copier()(pathOf(handle, stat, path.join(folder, name)), to, stat.size);
    await fs.promises.chmod(to, 0o600);
    return fs.statSync(to).size;
  } finally {
    fs.closeSync(handle);
  }
}

function readAll(handle, size) {
  const bytes = Buffer.alloc(size);
  let got = 0;
  for (let more = -1; more && got < size; got += more) more = fs.readSync(handle, bytes, got, size - got, got);
  return bytes.subarray(0, got);
}

/** Puts an attachment into the folder and returns the name it got there. */
export function placeAttachment(folder, file, source) {
  const extension = safeName(path.extname(file.name).slice(1), "", 10);
  const stem = safeName(path.basename(file.name, path.extname(file.name)), "Datei", 50);
  for (let id = file.id.slice(0, 6); ; id = randomBytes(4).toString("hex")) {
    const name = `${stem}-${id}${extension ? `.${extension}` : ""}`;
    const there = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false });
    // An earlier question brought it along; what has become of it since stays.
    if (there && plain(there)) return name;
    if (there) continue;
    const handle = openNoLinks(folder, name, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    try {
      fs.writeFileSync(handle, fs.readFileSync(source));
    } finally {
      fs.closeSync(handle);
    }
    return name;
  }
}

/** A linked checkout and test runners' scratch folders can each hold thousands of files.
 * A name like "checks" alone could just as well belong to the requested result. */
function generated(dir, entries) {
  if (entries.some((entry) => entry.name === ".git" && entry.isFile())) return true;
  switch (path.basename(dir).toLowerCase()) {
    case "checks": return entries.some((entry) => entry.isDirectory() && /\.xcresult$/i.test(entry.name));
    case "test-results": return entries.some((entry) => entry.name === ".last-run.json" && entry.isFile());
    case "playwright-report": return entries.some((entry) => entry.name === "index.html" && entry.isFile());
    default: return false;
  }
}

/** Candidates for automatic attachment only. Links are never followed. */
export function snapshot(folder, shown) {
  const files = new Map();
  // `shown` has the paths as the disk writes them. Windows may know the folder
  // by a short name, and most Macs find it under any capital letters.
  let real = folder;
  try {
    if (shown?.size) real = fs.realpathSync.native(folder);
  } catch { /* gone: nothing is found in it either */ }
  let left = MAX_ENTRIES;
  const visit = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
      // Exchanged for a link just now. Taking a file looks again, this only keeps foreign names out.
      if (fs.realpathSync(dir) !== dir) return;
    } catch {
      return;
    }
    if (depth && generated(dir, entries)) return;
    const engine = made(entries.map(({ name }) => name));
    // Reserve the traversal budget for files at this level before descending.
    const children = [];
    for (const entry of entries) {
      left -= 1;
      if (left < 0) return;
      if (entry.name.startsWith(".") || SKIP.has(entry.name) || engine.again.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < MAX_DEPTH && !/\.xcresult$/i.test(entry.name)) children.push(full);
      if (!entry.isFile()) continue;
      try {
        const stat = fs.lstatSync(full);
        const name = path.relative(folder, full);
        if (shown?.get(path.join(real, name)) === markOf(stat)) continue;
        const { size, mtimeMs, ino } = stat;
        files.set(name, `${size} ${mtimeMs} ${ino}`);
      } catch { /* gone again */ }
    }
    for (const child of children) {
      if (left <= 0) break;
      visit(child, depth + 1);
    }
  };
  visit(folder, 0);
  return files;
}

export function changedFiles(folder, before, shown) {
  const after = snapshot(folder, shown);
  // Only a limited number can travel with the answer. Prefer the files at its root.
  const root = [], nested = [];
  for (const [name, mark] of after) {
    if (mark !== before.get(name)) (name.includes(path.sep) ? nested : root).push(name);
  }
  return root.sort().concat(nested.sort());
}

/**
 * The bytes of a result, read through the one handle that was checked, so an
 * exchange at any moment yields the checked file or nothing. Returns "large"
 * for one the line does not carry, or null.
 */
export function takeResult(folder, name) {
  if (!within(name)) return null;
  let handle;
  try {
    handle = openNoLinks(folder, name, fs.constants.O_RDONLY);
    const stat = fs.fstatSync(handle);
    if (!plain(stat)) return null;
    if (stat.size > MAX_FILE) return "large";
    return readAll(handle, stat.size);
  } catch {
    return null;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}
