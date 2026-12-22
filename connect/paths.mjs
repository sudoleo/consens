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
    left: path.join(home, "left.json"),
    settings: path.join(home, "settings.json"),
    accounts: path.join(home, "accounts"),
    chatgpt: path.join(home, "chatgpt"),
    programs: path.join(home, "programs"),
    app: path.join(home, "app"),
    tmp: path.join(home, "tmp"),
    undo: path.join(home, "undo"),
    log: path.join(home, "connect.log"),
    status: path.join(home, "status.json"),
    usage: path.join(home, "usage.json"),
  };
}

const temporaryName = (file) => `${file}.${process.pid}.${randomBytes(4).toString("hex")}`;

/** What this program and its installers put into `home`. Whole names only: other tools and the user keep something there as well. */
export function ownNames({ home, files: _, ...paths }) {
  const own = new Set([...Object.values(paths).map((file) => path.basename(file)), "node", "connect.log.1", "connect.sock", "connect.sock.claim"]);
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

export function dropTmp(paths) {
  let target = "";
  try {
    target = fs.readlinkSync(paths.tmp);
  } catch { /* none, or a folder on Windows */ }
  if (/^(\/private)?\/tmp\/c-\w{6}$/.test(target)) sweep(target);
  sweep(paths.tmp);
}

export function writePrivate(file, content) {
  privateDir(path.dirname(file));
  const temporary = temporaryName(file);
  let handle = fs.openSync(temporary, "wx", 0o600);
  try {
    fs.writeFileSync(handle, content);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = null;
    replace(temporary, file);
  } catch (error) {
    // On a full disk every attempt would leave one more behind.
    if (handle !== null) fs.closeSync(handle);
    fs.rmSync(temporary, { force: true });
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

const ROOM = 64 * 1024;

/**
 * Room for a new `file`, taken before a step that cannot be taken back: a token
 * that works once, a computer made at consens. Freeing a file just before
 * writing another one does not do; APFS gives its room back only later.
 * `write` keeps the value in `temporary`, `settle` puts it in its place.
 */
export function reserve(file, temporary = temporaryName(file)) {
  privateDir(path.dirname(file));
  const drop = () => fs.rmSync(temporary, { force: true });
  try {
    const handle = fs.openSync(temporary, "w", 0o600);
    try {
      fs.writeFileSync(handle, " ".repeat(ROOM));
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

export function writeJson(file, value) {
  writePrivate(file, encode(value));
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
