/**
 * Which folders of a person may be given to a chat. Always asked about the real
 * path, with every link resolved, and again before every message: a folder can
 * be exchanged for a link after it was chosen.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { run } from "./process.mjs";
import { holdsKeys } from "./secrets.mjs";

const SYSTEM = {
  darwin: ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/opt", "/dev", "/cores", "/private/etc", "/private/var"],
  linux: ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/boot", "/dev", "/proc", "/sys", "/run", "/var", "/opt", "/root", "/snap"],
  win32: [
    ...["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData"].map((name) => process.env[name]).filter(Boolean),
    "C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)", "C:\\ProgramData",
  ],
};
/** Where the users' own folders lie side by side, with one for all of them. */
const USERS = { darwin: "/Users", linux: "/home", win32: path.dirname(process.env.PUBLIC || "C:\\Users\\Public") }[process.platform];
/** Everybody's: no folder for a chat as a whole, but one in it is like any other. */
const SHARED = { darwin: ["/private/tmp"], linux: ["/tmp", "/var/tmp", "/dev/shm"] }[process.platform] || [];
/** The first name below the user's folder: programs and what they keep, not documents. */
const PROGRAMS = new Set(["library", "appdata", "application data", "applications", "snap", "bin"]);
/** Where Go puts the programs it builds. The sources beside it are documents like any other. */
const GO = ["go", "bin"];
/** Whoever may write there decides what the user's own programs do, or reads their keys. */
export const KEYS = new Set([".ssh", ".aws", ".gnupg", ".consens", ".claude", ".codex", ".kube", ".docker", ".git"]);
/** A file of a project that is not shown: it holds keys, or lies in a folder that does. */
export const keptBack = (name) => holdsKeys(name) || String(name).split(/[/\\]/).some((part) => KEYS.has(plainName(part)));
const MARKS_OF_A_HOME = [".ssh", ".aws", ".gnupg", ".consens"];
const CLOUD = /^(dropbox|onedrive|google ?drive|icloud ?drive)\b[^/\\]*$/i;
const CLOUD_ROOTS = new Set(["my drive", "meine ablage", "shared drives", "geteilte ablagen"]);
const REMOTE = /^(smbfs|nfs|afpfs|webdav|ftp|cifs|smb3|nfs4|fuse\.sshfs|9p\.remote)$/;

const caseless = process.platform !== "linux";
const fold = (value) => (caseless ? value.normalize("NFC").toLowerCase() : value);

/**
 * What a name is compared by where it must not slip through in another
 * spelling. A Mac's disk takes "ſ" for "s", the Kelvin sign for "k" and "ß" and
 * "ẞ" for "ss", which small letters alone do not show, and leaves out signs
 * nobody sees. For a path it goes part by part.
 */
export const plainName = (name) => name.replace(/\p{Cf}/gu, "").normalize("NFKC").toLowerCase().toUpperCase().toLowerCase().normalize("NFKC");

/** Which file or folder this is on the disk, "" for none. */
function onDisk(file) {
  try {
    const { dev, ino } = fs.statSync(file, { bigint: true });
    return `${dev} ${ino}`;
  } catch {
    return "";
  }
}

/** The folders above a file up to `folder`, or null when it does not lie in there. The disk is asked: only that knows whether two spellings are one name. */
export function wayUp(folder, file) {
  const wanted = onDisk(folder);
  const way = [];
  for (let at = path.dirname(file); wanted; at = path.dirname(at)) {
    way.push(at);
    if (onDisk(at) === wanted) return way;
    if (path.dirname(at) === at) return null;
  }
  return null;
}

/** Whether a real path is this folder or lies in it. */
export const lies = (folder, real) => (onDisk(folder) !== "" && onDisk(folder) === onDisk(real)) || Boolean(wayUp(folder, real));

/** Whether `inner` is called like `outer` or like something in it. It rather says yes, so it is good for keeping things out and never for letting them in. */
export function within(outer, inner) {
  const way = path.relative(fold(outer), fold(inner));
  return way === "" || (way !== ".." && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way));
}

export const samePath = (a, b) => fold(a) === fold(b);

/** The real path of a folder, or "" when there is none. */
export function realFolder(folder) {
  try {
    if (typeof folder !== "string" || !path.isAbsolute(folder)) return "";
    const real = fs.realpathSync.native(folder);
    return fs.lstatSync(real).isDirectory() ? real : "";
  } catch {
    return "";
  }
}

function driveRoot(real) {
  const parts = real.split(path.sep).filter(Boolean);
  if (path.dirname(real) === real || real.startsWith("\\\\")) return true;
  if (process.platform === "darwin") return parts[0] === "Volumes" && parts.length < 3;
  if (process.platform !== "linux" || !["mnt", "media", "home"].includes(parts[0])) return false;
  // WSL shows the Windows disks there, with the system on them.
  return parts.length < (parts[0] === "media" ? 4 : 3) || (parts[0] === "mnt" && /^(windows|program files.*|programdata)$/i.test(parts[2]));
}

function cloudRoot(parts) {
  const [first, second, third, ...rest] = parts;
  if (parts.length === 1) return CLOUD.test(first) || fold(first) === "library";
  if (fold(first) !== "library") return false;
  if (fold(second) === "mobile documents") return !third || !rest.length;
  if (fold(second) === "cloudstorage") return !third || !rest.length || (rest.length === 1 && CLOUD_ROOTS.has(rest[0].toLowerCase()));
  return true;
}

/** Whether a real path is a place no chat gets. `own`: this program's folders. */
export function blocked(real, { home = os.homedir(), own = [] } = {}) {
  const ours = [home, ...own].map((folder) => realFolder(folder) || folder);
  const temporary = realFolder(os.tmpdir());
  if ([...SYSTEM[process.platform] || [], ...SHARED, temporary].some((folder) => folder && within(real, folder))) return true;
  if (USERS && (samePath(real, USERS) || samePath(path.dirname(real), USERS))) return true;
  if (driveRoot(real) || ours.some((folder) => within(real, folder)) || ours.slice(1).some((folder) => within(folder, real))) return true;
  if (real.split(path.sep).some((part) => KEYS.has(plainName(part)))) return true;
  if (within(ours[0], real)) {
    const parts = path.relative(fold(ours[0]), fold(real)).split(path.sep).map(plainName);
    if (cloudRoot(parts) || parts.slice(0, GO.length).every((part, index) => part === GO[index])) return true;
    if (parts[0].startsWith(".") || (PROGRAMS.has(parts[0]) && parts[0] !== "library")) return true;
  } else if (!within(temporary, real) && SYSTEM[process.platform]?.some((folder) => within(folder, real))) return true;
  return MARKS_OF_A_HOME.some((name) => fs.lstatSync(path.join(real, name), { throwIfNoEntry: false }));
}

/** A folder on another computer: it may answer slowly or never, and others write there as well. */
export async function remote(real) {
  if (process.platform === "win32") return real.startsWith("\\\\");
  const { stdout } = await run(process.platform === "darwin" ? "/sbin/mount" : "mount", [], { timeout: 5000 });
  const mounts = stdout.split("\n").map((line) => (process.platform === "darwin" ? /^.* on (\/.*) \((\w+)/ : /^.* on (\/.*) type (\S+)/).exec(line)).filter(Boolean);
  const [, , kind = ""] = mounts.filter(([, place]) => within(place, real)).sort((a, b) => b[1].length - a[1].length)[0] || [];
  return REMOTE.test(kind);
}
