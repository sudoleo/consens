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
    settings: path.join(home, "settings.json"),
    accounts: path.join(home, "accounts"),
    chatgpt: path.join(home, "chatgpt"),
    programs: path.join(home, "programs"),
    app: path.join(home, "app"),
    tmp: path.join(home, "tmp"),
    log: path.join(home, "connect.log"),
    status: path.join(home, "status.json"),
  };
}

/** What this program and its installers put into `home`. Other tools of consens may keep something there as well. */
export const ownNames = (paths) => fs.readdirSync(paths.home).filter((name) => ["node", "bin"].includes(name)
  || /^(install|connect\.sock|connect\.log)(\.|$)/.test(name)
  || Object.values(paths).some((file) => file !== paths.home && path.dirname(file) === paths.home && (name === path.basename(file) || name.startsWith(`${path.basename(file)}.`))));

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
  const dir = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "c-"));
  privateDir(paths.home);
  fs.symlinkSync(dir, paths.tmp);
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
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString("hex")}`;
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

export const noSpace = (error) => ["ENOSPC", "EDQUOT"].includes(error?.code);

export function writeJson(file, value) {
  writePrivate(file, `${JSON.stringify(value, null, 1)}\n`);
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
