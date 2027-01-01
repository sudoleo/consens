/**
 * File transfer and undo replace one whole file with another.
 *
 * Somebody can save the file at any moment, also between a look at it and the
 * change. So nothing is ever written over: the file first gets a name of ours,
 * is looked at once more under that, and the new one takes the place only while
 * that is free. Whatever else is found goes back to where it was.
 *
 * Every step works inside an open folder, by a path nothing can be exchanged
 * for: a folder that becomes a link meanwhile leads nowhere.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

import { backupSlot, freeName, openNoLinks, readPlain, written } from "./workspace.mjs";

/** Read into memory as a whole, one at a time. */
export const MOST = 10 * 1024 * 1024;

export const sumOf = (bytes) => createHash("sha256").update(bytes).digest("hex");
const native = (name) => name.split("/").join(path.sep);
const problem = (code) => Object.assign(new Error(code), { code });

/** Names for the two files that lie beside the real one for a moment, so that they are known before they are there. */
export function besides() {
  const word = randomBytes(6).toString("hex");
  return { fresh: `.consens-${word}.new`, aside: `.consens-${word}.old` };
}

/**
 * A file as it is now: `{ bytes, mode, sum }`, null where nothing is, or a word
 * for what this program does not touch: "link" for anything that is no plain
 * file of its own, "large", "name" where the disk has it in another spelling.
 */
export function look(folder, name) {
  const file = readPlain(folder, native(name), MOST);
  if (file === null) return null;
  if (typeof file === "string") return "link";
  if (written(folder, native(name)) !== native(name)) return "name";
  if (file.large) return "large";
  return { bytes: file.bytes, mode: file.mode, sum: sumOf(file.bytes) };
}

/** Whether two versions are the same, or both none. */
export const alike = (a, b) => (a === null || b === null ? a === b : Boolean(a?.sum) && a.sum === b?.sum && (process.platform === "win32" || a.mode === b.mode));

/** A path to an open folder that nothing can be exchanged for. */
function pathOf(handle) {
  const { dev, ino } = fs.fstatSync(handle);
  return process.platform === "darwin" ? `/.vol/${dev}/${ino}` : `/proc/self/fd/${handle}`;
}

/** Whether the disk of this folder has such paths: one in exFAT, as on many sticks, has none on a Mac. Without them nothing is changed there. */
export function workable(folder) {
  if (process.platform === "win32") return true;
  const handle = openNoLinks(path.dirname(folder), path.basename(folder), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    return Boolean(fs.statSync(pathOf(handle), { throwIfNoEntry: false })?.isDirectory());
  } finally {
    fs.closeSync(handle);
  }
}

/** Works in the open folder `dir` below `folder`: `at(name)` is a path in it. Missing ones are made with `make`. */
export function inside(folder, dir, work, make = false) {
  const { O_RDONLY, O_DIRECTORY } = fs.constants;
  if (process.platform === "win32") {
    const full = path.join(folder, dir);
    if (make && dir !== ".") {
      let current = folder;
      for (const part of dir.split(path.sep)) {
        if (fs.realpathSync(current) !== current) throw problem("link");
        current = path.join(current, part);
        try { fs.mkdirSync(current); } catch (error) { if (error.code !== "EEXIST") throw error; }
      }
    }
    if (fs.realpathSync(full) !== full) throw problem("link");
    return work((name) => path.join(full, name), () => {});
  }
  const parts = dir === "." ? [] : dir.split(path.sep);
  const open = (count) => openNoLinks(path.dirname(folder), path.join(path.basename(folder), ...parts.slice(0, count)), O_RDONLY | O_DIRECTORY);
  let handle = open(make ? 0 : parts.length);
  try {
    for (let count = 1; make && count <= parts.length; count += 1) {
      try {
        fs.mkdirSync(path.join(pathOf(handle), parts[count - 1]));
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      const next = open(count);
      fs.closeSync(handle);
      handle = next;
    }
    const base = pathOf(handle);
    return work((name) => path.join(base, name), () => { try { fs.fsyncSync(handle); } catch { /* not every disk does that for a folder */ } });
  } finally {
    fs.closeSync(handle);
  }
}

function readAt(file) {
  const handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.size > MOST) return "link";
    return { mode: stat.mode & 0o777, sum: sumOf(fs.readFileSync(handle)), stamp: `${stat.size} ${stat.mtimeMs} ${stat.mode}` };
  } finally {
    fs.closeSync(handle);
  }
}
const versionAt = (file) => {
  try {
    return readAt(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    if (["ELOOP", "EISDIR", "ENXIO"].includes(error.code)) return "link";
    throw error;
  }
};
const gone = (file) => { try { fs.unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; } };

// Only rollback may publish a copy. Keep the saved inode if the volume
// cannot make another name for it. Never rename over a concurrent creation.
export function restoreName(from, to) {
  try {
    fs.linkSync(from, to);
  } catch (error) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EMLINK"].includes(error.code)) throw error;
    if (!fs.lstatSync(from).isFile()) throw error;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    return;
  }
  if (sameFile(from, to)) gone(from);
}

/** `recovery`: `{root, project, title, chat, turn}`. All files of one step share the backup it gets here (`slot`). */
function keep(file, recovery, name) {
  if (!recovery) return;
  const { root, slot, ...more } = recovery;
  try {
    if (!slot || !fs.existsSync(slot)) recovery.slot = backupSlot(root, { kind: "exchange", ...more });
    fs.renameSync(file, freeName(path.join(recovery.slot, "files"), native(name)));
  } catch {
    // A disconnected or different volume leaves the file under its local name.
    if (recovery.slot && recovery.slot !== slot) {
      fs.rmSync(path.join(recovery.slot, "record.json"), { force: true });
      hollow(recovery.slot);
      delete recovery.slot;
    }
  }
}

/** Takes away folders that stayed empty, and nothing else. */
function hollow(dir) {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) hollow(path.join(dir, entry.name));
    fs.rmdirSync(dir);
  } catch { /* something lies in it */ }
}

function sameFile(a, b) {
  const stat = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  const x = stat(a), y = stat(b);
  return x?.isFile() && y?.isFile() && x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
}

/** A check followed by a rename could replace a new save. Stop on disks without exclusive publication. */
function settle(from, to) {
  fs.linkSync(from, to);
  if (sameFile(from, to)) gone(from);
}

/**
 * Puts `to` in the place of `from`, both as `look` returns them. Returns whether it did: false when something else
 * stands there by now, which then stays. Throws what the disk says, and the file
 * is as it was. `names` as from `besides`, written down before.
 */
export function exchange(folder, name, from, to, { fresh, aside, recovery }) {
  const file = native(name);
  const base = path.basename(file);
  return inside(folder, path.dirname(file), (at, sync) => {
    if (!alike(versionAt(at(base)), from)) return false;
    // Restoring an original also needs an exclusive name. Check support
    // before ever moving it, including on a disk that has no hard links.
    if (from) {
      // Probe with an empty file. Even a crash must not leave the editor
      // writing to a name that an older recovery routine regards as temporary.
      const probe = at(fresh + ".probe");
      fs.writeFileSync(probe, "", { flag: "wx", mode: 0o600 });
      try {
        fs.linkSync(probe, at(fresh));
        if (!sameFile(at(fresh), probe)) throw Object.assign(new Error("changed"), { code: "EEXIST" });
        gone(at(fresh));
      } finally {
        if (versionAt(probe)?.sum === sumOf(Buffer.alloc(0))) gone(probe);
      }
    }
    let prepared = false;
    try {
      if (to) {
        const handle = fs.openSync(at(fresh), "wx", 0o600);
        prepared = true;
        try {
          fs.writeFileSync(handle, to.bytes);
          fs.fchmodSync(handle, to.mode);
          fs.fsyncSync(handle);
        } finally {
          fs.closeSync(handle);
        }
      }
      let found = null;
      if (from) {
        if (versionAt(at(aside)) !== null) return false;
        try {
          fs.renameSync(at(base), at(aside));
        } catch (error) {
          if (error.code === "ENOENT") return false;
          throw error;
        }
        found = versionAt(at(aside));
        if (!alike(found, from)) {
          back(at, base, aside);
          return false;
        }
      }
      if (to) {
        try {
          settle(at(fresh), at(base));
        } catch (error) {
          // A new file can arrive at the old name while somebody still writes through an open handle.
          if (error.code === "EEXIST") {
            if (from && alike(versionAt(at(aside)), from)) keep(at(aside), recovery, name);
            return false;
          }
          if (from) back(at, base, aside);
          throw error;
        }
      }
      // A write through an open handle can leave size and timestamp unchanged.
      if (from) {
        const last = versionAt(at(aside));
        if (last?.stamp !== found.stamp || last?.sum !== found.sum) {
          if (to && alike(versionAt(at(base)), to)) {
            const saved = at(besides().aside);
            fs.renameSync(at(base), saved);
            keep(saved, recovery, name);
          }
          back(at, base, aside);
          return false;
        }
        keep(at(aside), recovery, name);
      }
      sync();
      return true;
    } finally {
      if (prepared && versionAt(at(fresh)) !== null) keep(at(fresh), recovery, name);
    }
  }, Boolean(to));
}

/** The file gets its own name back. Is that taken, both stay: neither is this program's to remove. */
function back(at, base, aside) {
  try {
    restoreName(at(aside), at(base));
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

/**
 * After a hard end in the middle of `exchange`: the file is one of the two, and
 * ambiguous side files stay available. Returns whether that is `to` now.
 */
export function mend(folder, name, from, to, { fresh, aside, recovery }) {
  const file = native(name);
  const base = path.basename(file);
  try {
    return inside(folder, path.dirname(file), (at, sync) => {
      for (const other of [fresh, fresh + ".probe"]) {
        if (versionAt(at(other)) === null) continue;
        if (sameFile(at(other), at(base)) || sameFile(at(other), at(aside))) gone(at(other));
        else keep(at(other), recovery, name);
      }
      const left = versionAt(at(aside));
      const now = versionAt(at(base));
      const done = alike(now, to);
      if (left === null) return done;
      if (sameFile(at(aside), at(base))) gone(at(aside));
      else if (alike(left, from) && (now !== null || to === null)) keep(at(aside), recovery, name);
      else if (now === null) back(at, base, aside);
      else if (done && to) {
        const saved = at(besides().aside);
        fs.renameSync(at(base), saved);
        keep(saved, recovery, name);
        back(at, base, aside);
        return false;
      }
      sync();
      return to === null ? alike(versionAt(at(base)), null) : done;
    });
  } catch (error) {
    // Without its folder there is no file and nothing of ours either.
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return to === null;
    throw error;
  }
}

/** Takes a folder away if nothing is in it. */
export function dropEmpty(folder, name) {
  const dir = native(name);
  try {
    inside(folder, path.dirname(dir), (at) => fs.rmdirSync(at(path.basename(dir))));
  } catch { /* somebody has something in it, or it is gone */ }
}
