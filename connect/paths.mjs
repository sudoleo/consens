import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

/** Every path of one installation. Tests and side-by-side installs move it with CONSENS_HOME and CONSENS_FILES. */
export function locate(env = process.env) {
  const home = path.resolve(env.CONSENS_HOME || path.join(os.homedir(), ".consens"));
  return {
    home,
    files: path.resolve(env.CONSENS_FILES || path.join(os.homedir(), "consens")),
    device: path.join(home, "device.json"),
    pairing: path.join(home, "pairing.json"),
    left: path.join(home, "left.json"),
    settings: path.join(home, "settings.json"),
    accounts: path.join(home, "accounts"),
    chatgpt: path.join(home, "chatgpt"),
    gemini: path.join(home, "gemini"),
    programs: path.join(home, "programs"),
    app: path.join(home, "app"),
    tmp: path.join(home, "tmp"),
    changes: path.join(home, "changes"),
    skills: path.join(home, "skills"),
    computer: path.join(home, "computer"),
    log: path.join(home, "connect.log"),
    status: path.join(home, "status.json"),
    usage: path.join(home, "usage.json"),
    history: path.join(home, "usage_history"),
    spent: path.join(home, "spent.json"),
    spentOwn: path.join(home, "spent_own.jsonl"),
  };
}

const temporaryName = (file) => `${file}.${process.pid}.${randomBytes(4).toString("hex")}`;

const UNFINISHED = /\.(\d+)\.[0-9a-f]{8}$/;

/**
 * New files whose program died before they had their place. `names`: only what
 * was to become one of these, for where others write as well.
 */
export function sweepUnfinished(dir, names = null) {
  let found = [];
  try {
    found = fs.readdirSync(dir);
  } catch { /* none there */ }
  for (const name of found) {
    const [end, pid] = UNFINISHED.exec(name) || [];
    if (!end || Number(pid) === process.pid) continue;
    const target = name.slice(0, -end.length);
    if (names && !(Array.isArray(names) ? names.includes(target) : names.test(target))) continue;
    if (!dead(Number(pid))) continue;
    const file = path.join(dir, name);
    try {
      if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
    } catch { /* gone or still in use */ }
  }
}

/** What this program and its installers put into `home`. Whole names only: other tools and the user keep something there as well. */
export function ownNames({ home, files: _, ...paths }) {
  const own = new Set([...Object.values(paths).map((file) => path.basename(file)), "node", "device.json.lock", "settings.json.lock", "connect.log.1", "connect.sock", "connect.sock.claim"]);
  return fs.readdirSync(home).filter((name) => own.has(name) || own.has(/^(.+)\.\d+\.[0-9a-f]{8}$/.exec(name)?.[1]));
}

/** One consens account's chats. Another account paired later gets another folder and never sees them. */
export const accountDir = (paths, key) => path.join(paths.accounts, key);

/** mkdir's mode only applies to new folders, so an existing one is tightened as well. */
export function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
  return dir;
}

/** Cleanup identifies a program by this path. Never adopt an existing directory.
 * The longest suffix, /tmp for a login, must still fit Claude Code's 33 characters. */
export function sessionDir(root) {
  // The OS may have removed the empty root while Connect was idle.
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return fs.mkdtempSync(path.join(root, "s"));
}

/**
 * The provider programs' folder for sockets and temporary files. Claude Code
 * silently turns to a shared one, which its own sandbox then forbids, when this
 * path has more than 33 characters; a long user name is enough for that. So it
 * lies in /tmp under a random name, and `paths.tmp` is a link that remembers it.
 */
export function freshTmp(paths) {
  dropTmp(paths);
  if (process.platform === "win32") return privateDir(paths.tmp);
  privateDir(paths.home);
  const dir = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "c-"));
  try {
    fs.symlinkSync(dir, paths.tmp);
  } catch (error) {
    // Without the link nobody would ever find it again.
    sweep(dir);
    throw error;
  }
  return dir;
}

/**
 * Windows refuses to replace or delete what another program has open at that
 * moment, and a virus scanner opens every new file for a moment.
 */
export function replace(from, to) {
  for (let left = process.platform === "win32" ? 12 : 0; ; left -= 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (!left || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

/** For leftovers: what is still in use now goes the next time. */
export function sweep(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3 });
  } catch { /* in use */ }
}

/** The folder of a program that has not cleared it away, or "": it runs, or it crashed. */
export function leftTmp(paths) {
  let target = "";
  try {
    target = fs.readlinkSync(paths.tmp);
  } catch { /* none, or a folder on Windows */ }
  return /^(\/private)?\/tmp\/c-\w{6}$/.test(target) ? target : "";
}

export function dropTmp(paths) {
  const left = leftTmp(paths);
  if (left) sweep(left);
  sweep(paths.tmp);
}

/** `change` gets what the settings are now and returns what they are to be, while no other program changes them. */
export function changeSettings(paths, change) {
  locked(paths.settings, (held) => writeJson(paths.settings, change(readJson(paths.settings, {}) || {}), held));
}

/** A late error can follow a successful rename. A missing source alone cannot prove it. */
function placed(temporary, file, content) {
  try {
    if (fs.lstatSync(temporary, { throwIfNoEntry: false })) return false;
    return fs.readFileSync(file).equals(typeof content === "string" ? Buffer.from(content) : content);
  } catch {
    return false;
  }
}

/** `ready` is asked right before the new content takes its place. */
export function writePrivate(file, content, ready = () => true) {
  privateDir(path.dirname(file));
  const temporary = temporaryName(file);
  const handle = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(handle, content);
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    if (!ready()) throw Object.assign(new Error("lock"), { code: "lock" });
    try {
      replace(temporary, file);
    } catch (error) {
      if (!placed(temporary, file, content)) throw error;
    }
  } catch (error) {
    // On a full disk every attempt would leave one more behind.
    try { fs.rmSync(temporary, { force: true }); } catch { /* in use */ }
    throw error;
  }
}

const encode = (value) => `${JSON.stringify(value, null, 1)}\n`;

/** In place, because a full disk still takes that: nothing new is made. JSON does not mind spaces at its end. */
function overwrite(file, value) {
  const handle = fs.openSync(file, "r+");
  try {
    const bytes = Buffer.from(encode(value));
    const { size } = fs.fstatSync(handle);
    const text = Buffer.concat([bytes, Buffer.alloc(Math.max(0, size - bytes.length), " ")]);
    for (let at = 0; at < text.length;) at += fs.writeSync(handle, text, at, text.length - at, at);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
}

/** A lock without a number in it is one that was being written. Its program is still at it only for a moment. */
const LOCK_STALE = 3000;
const CLOCKS = 60_000;
const LOCK_WAIT = 4000;

/** Whether the program that holds a lock is gone. One with our own number is, for here nothing else runs meanwhile. */
function dead(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

export const beforeBoot = since => since < Date.now() - os.uptime() * 1000 - CLOCKS;

function abandoned(owner, since) {
  const pid = Number(owner.split(" ")[0]);
  if (!pid) return Math.abs(Date.now() - since) > LOCK_STALE;
  return dead(pid) || beforeBoot(since);
}

/**
 * `work` changes `file` while no other program does. It must not wait for
 * anything. Only a lock whose program is gone counts for nothing, also one from
 * before the computer started: numbers are given out again then. `held`, which
 * `work` gets and asks last, says whether it still has the lock. Without one,
 * also on a full disk, nothing is changed and the caller gets the error.
 */
export function locked(file, work) {
  const lock = `${file}.lock`;
  const mine = `${process.pid} ${randomBytes(8).toString("hex")}`;
  const owner = () => {
    try {
      return fs.readFileSync(lock, "utf8");
    } catch {
      return null;
    }
  };
  privateDir(path.dirname(file));
  for (const end = Date.now() + LOCK_WAIT; ;) {
    try {
      fs.writeFileSync(lock, mine, { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if (noSpace(error)) {
        if (owner() === "") sweep(lock);
        throw error;
      }
      // Windows says so of one that is just going.
      if (error.code !== "EEXIST" && !(process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(error.code))) throw error;
    }
    const other = owner();
    const since = fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
    if (other !== null && since !== undefined && abandoned(other, since)) {
      const away = temporaryName(lock);
      try {
        fs.renameSync(lock, away);
        // Somebody was faster, and this is already the lock of the next one.
        if (fs.readFileSync(away, "utf8") !== other) fs.linkSync(away, lock);
      } catch { /* gone, or taken again */ }
      sweep(away);
      continue;
    }
    if (Date.now() > end) throw Object.assign(new Error("lock"), { code: "lock" });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  try {
    return work(() => owner() === mine);
  } finally {
    if (owner() === mine) sweep(lock);
  }
}

const ROOM = 64 * 1024;

/**
 * Room for a new `file`, taken before a step that cannot be taken back: a token
 * that works once, a computer made at consens. Freeing a file just before
 * writing another one does not do; APFS gives its room back only later.
 * `write` keeps the value in `temporary`, `settle` puts it in its place.
 */
export function reserve(file, temporary = temporaryName(file), room = ROOM) {
  privateDir(path.dirname(file));
  const drop = () => fs.rmSync(temporary, { force: true });
  try {
    const handle = fs.openSync(temporary, "w", 0o600);
    try {
      fs.writeFileSync(handle, " ".repeat(room));
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
  } catch (error) {
    drop();
    throw error;
  }
  return { write: (value) => overwrite(temporary, value), settle: () => replace(temporary, file), drop };
}

/** For taking something out of a file, which must work on a full disk as well. */
export function forgetIn(file, value) {
  try {
    writeJson(file, value);
  } catch {
    overwrite(file, value);
  }
}

export const noSpace = (error) => ["ENOSPC", "EDQUOT"].includes(error?.code);

export function writeJson(file, value, ready) {
  writePrivate(file, encode(value), ready);
}

/**
 * `fallback` stands for "there is none". A disk that does not answer or a file
 * a virus scanner holds is something else and throws: taken for missing, it
 * would start a question twice or bring settings back that somebody changed.
 * `damaged` is for files this program can do without and writes anew.
 */
export function readJson(file, fallback = null, { damaged } = {}) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    if (damaged !== undefined) return damaged;
    // The message of a SyntaxError quotes the file.
    throw Object.assign(new Error("damaged"), { code: "damaged" });
  }
}
