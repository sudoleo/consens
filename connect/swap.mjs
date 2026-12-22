/**
 * Puts other versions of files in the place of those in a folder, and loses
 * none of either (undo.mjs). Until its very last moment somebody may save a
 * file, so what lies there is first moved aside and only then looked at: if it
 * is not what was expected, exactly that comes back. Nothing is put over
 * anything, and nothing that was moved aside is deleted here.
 *
 * Aside means in the backup, where nothing of it is left in the folder after a
 * crash. With the backup on another disk it is the folder itself, until the end.
 * The names carry the `tag` of the attempt and the file's number, so that one
 * that was cut off can be picked up again:
 *
 *   <tag> b <number>            what is to come, also still there once it has its place
 *   <tag> a, c, d, … <number>   what was moved aside, one after the other
 */
import fs from "node:fs";
import path from "node:path";

import { noSpace, replace } from "./paths.mjs";
import { plainName as fold } from "./places.mjs";
import { openNoLinks } from "./workspace.mjs";

const ASIDE = "acdef0123456789";
export const TAG = /^[0-9a-f]{12}$/;
export const LEFTOVER = /^\.consens-[0-9a-f]{24}\.tmp$/;

const stampOf = ({ size, mtimeMs, ctimeMs, ino }) => `${size} ${mtimeMs} ${ctimeMs} ${ino}`;
const missing = (error) => ["ENOENT", "ENOTDIR"].includes(error.code);
function lstat(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

/**
 * Calls `work` with a way to the folder `name` lies in. On a Mac and Linux it
 * leads to that very folder, also when somebody puts a link in its place
 * meanwhile: a command that still runs in there could otherwise have this
 * program move files that it must not reach itself.
 */
export function held(folder, name, work) {
  const dir = path.dirname(name);
  const full = path.join(folder, dir);
  const straight = () => { if (fs.realpathSync(full) !== full) throw Object.assign(new Error("link"), { code: "link" }); };
  if (process.platform === "win32") {
    straight();
    return work(full);
  }
  const handle = openNoLinks(folder, dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    const { dev, ino } = fs.fstatSync(handle, { bigint: true });
    const way = process.platform === "linux" ? `/proc/self/fd/${handle}` : `/.vol/${dev}/${ino}`;
    if (fs.statSync(way, { throwIfNoEntry: false, bigint: true })?.ino === ino) return work(way);
    // Not every kind of disk has that way in.
    straight();
    return work(full);
  } finally {
    fs.closeSync(handle);
  }
}

/** A plain file's content, or null for anything else and for one that cannot be read. */
function read(file, limit) {
  let handle;
  try {
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    handle = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.size > limit) return null;
    return { bytes: fs.readFileSync(handle), mode: stat.mode & 0o777, one: stat.nlink === 1, stamp: stampOf(stat) };
  } catch {
    return null;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

/** Gives a file a second name unless something has it by now. Where that does not work, on a disk that knows none, it gets a copy. */
function putNew(from, to, spare) {
  try {
    fs.linkSync(from, to);
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
  }
  try {
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(to, fs.statSync(from).mode & 0o777);
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
    // Half of it may lie there.
    if (lstat(to)) replace(to, spare());
    throw error;
  }
}

/** Should it not work, or be more than a file's worth, it stays where it is: then that is the only one. */
function bringHome(file, place, limit) {
  const name = path.basename(file).slice(9, -4);
  const from = read(file, limit);
  if (!from) return;
  for (const kind of ASIDE) {
    const to = path.join(place, name.slice(0, 12) + kind + name.slice(13));
    try {
      fs.copyFileSync(file, to, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      // From an attempt that was cut off: perhaps this very one, perhaps half of it.
      if (error.code !== "EEXIST") throw error;
    }
    if (!read(to, limit)?.bytes.equals(from.bytes)) continue;
    fs.unlinkSync(file);
    return;
  }
}

/** Whether what is moved aside can go into the backup at once. */
export const isNear = (folder, place) => fs.statSync(folder).dev === fs.statSync(place).dev;

/**
 * What earlier attempts could not take out of the folder. `known` are the tags
 * whose moved files the backup keeps, `open` those that are not at their end.
 * What was only about to come is in the backup anyway.
 */
export function tidy({ folder, place, limit, known, open }) {
  for (const name of fs.readdirSync(folder)) {
    if (!LEFTOVER.test(name)) continue;
    const tag = name.slice(9, 21);
    if (open.has(tag)) continue;
    if (name[21] === "b") fs.unlinkSync(path.join(folder, name));
    else if (known.has(tag)) bringHome(path.join(folder, name), place, limit);
  }
}

/**
 * A move is `{index, name}` with one of
 *   wanted     the bytes that shall lie there, `modeTo` their rights
 *   gone       nothing shall
 * and `expected`, the bytes that lie there now (null: nothing), `mode` their
 * rights. It gets `back` once this program changed the file, and `kept` where
 * it did not and why. `missed(move, error)` notes one that failed.
 */
export class Swap {
  constructor({ folder, place, tag, limit, resuming = false, missed, near = isNear(folder, place) }) {
    Object.assign(this, { folder, place, tag, limit, resuming, missed, near, moved: [] });
    /** What an attempt that was cut off had moved aside, by the file's number. */
    this.left = new Map();
    if (!resuming) return;
    for (const dir of [place, folder]) {
      for (const name of fs.readdirSync(dir).sort((a, b) => this.order(a) - this.order(b))) {
        const [, kind, number] = new RegExp(`^${dir === folder ? "\\.consens-" : ""}${tag}([0-9a-f])([0-9a-f]{11})${dir === folder ? "\\.tmp" : ""}$`).exec(name) || [];
        if (!kind || kind === "b") continue;
        const index = parseInt(number, 16);
        const file = path.join(dir, name);
        this.left.set(index, [...this.left.get(index) || [], file]);
        if (dir === folder) this.moved.push({ file, index });
      }
    }
  }

  order(name) { return ASIDE.indexOf(name.replace(".consens-", "")[12]); }

  file(kind, index) {
    const name = `${this.tag}${kind}${index.toString(16).padStart(11, "0")}`;
    return this.near ? path.join(this.place, name) : path.join(this.folder, `.consens-${name}.tmp`);
  }

  aside(index) {
    for (const kind of ASIDE) if (!lstat(this.file(kind, index))) return this.file(kind, index);
    throw Object.assign(new Error("full"), { code: "EEXIST" });
  }

  /** What lies under exactly this name now. A disk that takes "a" for "A" would show the other one. */
  look(name, at = path.join(this.folder, name)) {
    const full = path.join(this.folder, name);
    if (at === full) {
      // Whatever lies behind a link is somewhere else.
      const dir = path.dirname(full);
      try {
        if (fs.realpathSync(dir) !== dir) return { stat: fs.lstatSync(dir), now: null };
      } catch (error) {
        if (missing(error)) return { stat: null, now: null };
        throw error;
      }
    }
    const stat = lstat(at);
    if (!stat) return { stat: null, now: null };
    if (!stat.isSymbolicLink()) {
      try {
        if (path.basename(fs.realpathSync.native(full)) !== path.basename(name)) return { stat: null, now: null };
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
    return { stat, now: read(at, this.limit) };
  }

  /** Whether that is what `move` starts from. Only a file that would go for good has to have its rights as well; one that is replaced hands them on. */
  expects({ expected, gone, mode }, { stat, now }) {
    return expected ? Boolean(now?.one && now.bytes.equals(expected) && (!gone || mode === undefined || now.mode === mode)) : !stat;
  }

  /** Before the first file changes: whatever is to come lies on the disk. Throws when there is no room for it. */
  stage(move) {
    if (move.done || move.kept || !move.wanted) return;
    const file = this.file("b", move.index);
    try {
      const at = this.look(move.name);
      if (this.resuming && lstat(file)) {
        move.staged = true;
        if (at.now?.bytes.equals(move.wanted)) return;
        // Perhaps only half of it.
        fs.unlinkSync(file);
        move.staged = false;
      }
      if (at.now?.bytes.equals(move.wanted) || (!this.expects(move, at) && !this.left.has(move.index))) return;
      const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW = 0 } = fs.constants;
      const handle = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
      try {
        for (let done = 0; done < move.wanted.length;) done += fs.writeSync(handle, move.wanted, done, move.wanted.length - done, done);
        // Whoever changed the rights since keeps them.
        fs.fchmodSync(handle, (at.now && at.now.mode !== move.mode ? at.now.mode : move.modeTo) ?? 0o644);
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
      move.seen = at.now?.mode;
      move.staged = true;
    } catch (error) {
      if (noSpace(error)) throw error;
      this.missed(move, error);
    }
  }

  /**
   * First everything comes that is missing, then goes what is new, and only if
   * all of it came: of a file that was renamed there is always one. What is in
   * the way of something goes before it, "a" for "A" or a file for a folder,
   * and comes back if that does not come. `folders()` takes away empty ones.
   */
  run(moves, folders) {
    const comes = moves.filter((move) => move.wanted);
    const goes = moves.filter((move) => move.gone);
    const names = new Map(comes.flatMap((move) => {
      const parts = fold(move.name).split(path.sep);
      return parts.map((_, end) => [parts.slice(0, end + 1).join(path.sep), true]);
    }));
    const whole = new Map(comes.map((move) => [fold(move.name), move]));
    const inWay = (move) => {
      const name = fold(move.name);
      if (names.has(name)) return true;
      for (let dir = path.dirname(name); dir !== "."; dir = path.dirname(dir)) if (whole.has(dir)) return true;
      return false;
    };
    const first = goes.filter(inWay);
    for (const move of moves) if (move.rights) this.settle(move);
    for (const move of first) this.settle(move);
    if (first.length) folders();
    for (const move of comes) this.settle(move);
    const failed = comes.filter(({ kept }) => kept === "failed").map(({ name }) => fold(name));
    if (failed.length) {
      for (const move of first) if (move.back && failed.some((name) => [name, fold(move.name)].some((one, at, both) => one === both[1 - at] || one.startsWith(both[1 - at] + path.sep)))) this.takeBack(move);
      for (const move of goes) if (!first.includes(move) && !move.done && !move.kept) move.kept = "failed";
    } else for (const move of goes) if (!first.includes(move)) this.settle(move);
    for (const move of moves) this.late(move);
    this.bringHome();
  }

  settle(move) {
    if (move.done || move.kept) return;
    try {
      if (move.rights) {
        this.turnRights(move);
        return;
      }
      if (!this.left.has(move.index)) {
        const at = this.look(move.name);
        if (move.gone ? !at.stat : at.now?.bytes.equals(move.wanted) && !move.staged) return;
        if (!at.now?.bytes.equals(move.wanted || Buffer.alloc(0)) && (!this.expects(move, at) || (move.wanted && !move.staged))) {
          move.kept = "newer";
          return;
        }
      }
      if (move.wanted) this.makeParents(move);
      held(this.folder, move.name, (dir) => this.exchange(move, path.join(dir, path.basename(move.name))));
    } catch (error) {
      if (move.gone && !this.left.has(move.index) && missing(error)) return;
      this.missed(move, error);
    }
  }

  exchange(move, to) {
    const at = this.look(move.name, to);
    let taken = this.left.get(move.index)?.at(-1) || "";
    const there = Boolean(move.wanted && at.now?.bytes.equals(move.wanted));
    if (there) {
      // It has its place already, from this program if it was still about to put it there.
      move.back = Boolean(taken || move.staged);
      move.aside = taken;
      return;
    }
    // A copy that a crash cut in half, on a disk that knows no second names.
    if (this.resuming && !this.near && move.staged && at.now && at.now.bytes.length < move.wanted.length && move.wanted.subarray(0, at.now.bytes.length).equals(at.now.bytes)) {
      this.take(to, move.index);
      at.stat = null;
    }
    if (taken && at.stat) {
      move.kept = this.fits(taken, move) ? "newer" : "failed";
      return;
    }
    if (!taken) {
      if (move.gone && !at.stat) return;
      if (!this.expects(move, at) || (move.wanted && !move.staged)) {
        move.kept = "newer";
        return;
      }
      if (at.stat) taken = this.take(to, move.index);
    }
    if (taken && !this.fits(taken, move)) {
      move.kept = this.giveBack(taken, to, move.index) ? "newer" : "failed";
      return;
    }
    move.aside = taken;
    if (move.wanted) {
      let came;
      try {
        came = putNew(this.file("b", move.index), to, () => this.aside(move.index));
      } catch (error) {
        if (taken) this.giveBack(taken, to, move.index);
        throw error;
      }
      if (!came) {
        move.kept = "newer";
        return;
      }
    }
    move.back = true;
  }

  take(from, index) {
    const file = this.aside(index);
    replace(from, file);
    this.moved.push({ file, index });
    return file;
  }

  /** Whether what was moved aside is what was expected there, with the rights it was seen with. */
  fits(file, move) {
    const now = read(file, this.limit);
    const mode = move.gone ? move.mode : move.seen;
    move.stamp = now?.stamp;
    return Boolean(now?.one && move.expected && now.bytes.equals(move.expected) && (mode === undefined || now.mode === mode));
  }

  /** Puts something back under its name, whatever it is. False when the name is taken by now: then it stays aside. */
  giveBack(file, to, index) {
    const stat = lstat(file);
    if (stat.isSymbolicLink()) {
      try {
        fs.symlinkSync(fs.readlinkSync(file), to);
      } catch (error) {
        if (error.code === "EEXIST") return false;
        throw error;
      }
    } else if (stat.isDirectory()) {
      if (lstat(to)) return false;
      fs.renameSync(file, to);
    } else if (!putNew(file, to, () => this.aside(index))) return false;
    this.moved = this.moved.filter((other) => other.file !== file);
    if (!stat.isDirectory()) fs.unlinkSync(file);
    return true;
  }

  /** What went comes again, because the one it made room for did not come. */
  takeBack(move) {
    move.back = false;
    move.kept = "failed";
    try {
      this.makeParents(move);
      held(this.folder, move.name, (dir) => this.giveBack(move.aside, path.join(dir, path.basename(move.name)), move.index));
      move.aside = "";
    } catch (error) {
      this.missed(move, error);
    }
  }

  /** An editor that had the file open wrote into the one that was moved aside. Then that is the newest and gets its place again. */
  late(move) {
    if (!move.back || !move.aside) return;
    try {
      const stat = lstat(move.aside);
      if (move.stamp ? stat && stampOf(stat) === move.stamp : this.fits(move.aside, move)) return;
      move.back = false;
      move.kept = "failed";
      held(this.folder, move.name, (dir) => {
        const to = path.join(dir, path.basename(move.name));
        if (move.wanted && lstat(to)) {
          const second = this.take(to, move.index);
          if (!read(second, this.limit)?.bytes.equals(move.wanted)) {
            this.giveBack(second, to, move.index);
            return;
          }
        }
        if (this.giveBack(move.aside, to, move.index)) move.kept = "newer";
      });
    } catch (error) {
      this.missed(move, error);
    }
  }

  /** Whether a file lies aside and nothing in its place, because it could not be put back. The next attempt has to go on from there. */
  stranded(moves) {
    return moves.some(({ kept, index, name }) => kept === "failed" && this.moved.some((other) => other.index === index) && !lstat(path.join(this.folder, name)));
  }

  /** From the folder into the backup on another disk. */
  bringHome() {
    if (this.near) return;
    for (const { file } of this.moved) {
      try {
        bringHome(file, this.place, this.limit);
      } catch (error) {
        this.missed({}, error);
      }
    }
  }

  /** Once it is written down how it went, nobody needs these any more. What has its place has it under its own name. */
  sweep(moves) {
    for (const { index, wanted } of moves) {
      if (!wanted) continue;
      try {
        fs.unlinkSync(this.file("b", index));
      } catch { /* none, or in use: `clean` comes again */ }
    }
  }

  makeParents(move) {
    let dir = this.folder;
    move.made ||= [];
    for (const part of move.name.split(path.sep).slice(0, -1)) {
      dir = path.join(dir, part);
      if (!lstat(dir)) {
        fs.mkdirSync(dir);
        move.made.push(path.relative(this.folder, dir));
      }
      if (fs.realpathSync(dir) !== dir) throw Object.assign(new Error("link"), { code: "link" });
    }
  }

  /** Only the rights had changed. Without the right to read it there is no handle, and the name in a folder that is held has to do. */
  turnRights(move) {
    const [from, to] = move.rights;
    held(this.folder, move.name, (dir) => {
      const file = path.join(dir, path.basename(move.name));
      const { stat } = this.look(move.name, file);
      const mode = stat && stat.mode & 0o777;
      if (!stat?.isFile() || stat.nlink !== 1 || ![from, to].includes(mode)) {
        move.kept = "newer";
        return;
      }
      if (mode !== to) {
        let handle;
        try {
          handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
          if (stampOf(fs.fstatSync(handle)) === stampOf(stat)) fs.fchmodSync(handle, to);
          else move.kept = "newer";
        } catch (error) {
          if (error.code !== "EACCES") throw error;
          fs.chmodSync(file, to);
        } finally {
          if (handle !== undefined) fs.closeSync(handle);
        }
      }
      if (!move.kept) move.back = mode !== to || this.resuming;
    });
  }

  /** Whether a file is already as `move` wants it, for a reader that must not touch anything. */
  reached(move) {
    if (move.done) return true;
    if (move.kept) return false;
    const { stat, now } = this.look(move.name);
    if (move.rights) return Boolean(stat) && (stat.mode & 0o777) === move.rights[1];
    return move.gone ? !stat : Boolean(now?.bytes.equals(move.wanted));
  }
}
