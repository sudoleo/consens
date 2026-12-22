import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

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
    lock: path.join(home, "connect.lock"),
    status: path.join(home, "status.json"),
  };
}

/** One consens account's chats. Another account paired later gets another folder and never sees them. */
export function accountDir(paths, address) {
  const key = createHash("sha256").update(address.trim().toLowerCase()).digest("hex").slice(0, 16);
  return path.join(paths.accounts, key);
}

/** mkdir's mode only applies to new folders, so an existing one is tightened as well. */
export function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
  return dir;
}

export function writePrivate(file, content) {
  privateDir(path.dirname(file));
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString("hex")}`;
  const handle = fs.openSync(temporary, "wx", 0o600);
  try {
    fs.writeFileSync(handle, content);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temporary, file);
}

export function writeJson(file, value) {
  writePrivate(file, `${JSON.stringify(value, null, 1)}\n`);
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
