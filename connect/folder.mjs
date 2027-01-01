/** The folder a chat works in, as far as the page hears of it: the Git branch it is on, and a window of the system that shows it. */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import { system } from "./process.mjs";

const HEAD_BYTES = 4096;
/** Only what Git itself takes for a name: anything else in that file could be a path of the person's. */
export const BRANCH = /^ref: refs\/heads\/((?!\/)(?:(?!\/\/|\.\.|@\{)[^\u0000-\u0020\u007f~^:?*[\\]){1,200})(?<!\/)\s*$/;

export function start(file) {
  const handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    if (!fs.fstatSync(handle).isFile()) return "";
    const bytes = Buffer.alloc(HEAD_BYTES);
    return bytes.toString("utf8", 0, fs.readSync(handle, bytes, 0, HEAD_BYTES, 0));
  } finally {
    fs.closeSync(handle);
  }
}

const real = (place) => {
  try {
    return fs.realpathSync.native(place);
  } catch {
    return "";
  }
};
const beginning = (file) => {
  try {
    return start(file);
  } catch {
    return "";
  }
};

/**
 * The state behind `<root>/.git` as `{ git, common }`, or null. A worktree or a
 * submodule keeps it elsewhere and says where. That counts only when the other
 * place names this folder as well: a file alone could name any repository.
 */
function stateOf(root) {
  const file = path.join(root, ".git"), kind = fs.lstatSync(file);
  if (kind.isDirectory()) {
    if (fs.existsSync(path.join(file, "commondir"))) return null;
    // The worktree points back by the long Windows name, even for an 8.3 project path.
    if (process.platform !== "win32") return { git: file, common: file };
    const git = real(file);
    return git && path.dirname(git) === real(root) ? { git, common: git } : null;
  }
  const said = kind.isFile() && /^gitdir: ([^\u0000-\u001f]+)\s*$/.exec(start(file))?.[1];
  const git = said ? real(path.resolve(root, said)) : "";
  if (!git) return null;
  const shared = beginning(path.join(git, "commondir")).trim();
  if (shared) {
    const common = real(path.resolve(git, shared)), back = beginning(path.join(git, "gitdir")).trim();
    const here = real(file);
    return common && back && here && path.dirname(git) === path.join(common, "worktrees") && real(path.resolve(git, back)) === here ? { git, common } : null;
  }
  const [, tree] = /^[ \t]*worktree[ \t]*=[ \t]*"?(.+?)"?[ \t\r]*$/im.exec(beginning(path.join(git, "config"))) || [];
  return tree && real(path.resolve(git, tree)) === real(root) ? { git, common: git } : null;
}

/**
 * Where Git keeps the state of `folder` or of one above it, up to the person's
 * home: `{ root, git, common }`, or null for none. `common`: what a worktree
 * shares with its repository. Read, not asked of Git: a repository can name
 * programs that Git would run for it.
 */
export function gitOf(folder, home = "") {
  for (let place = folder; place !== home && path.dirname(place) !== place; place = path.dirname(place)) {
    try {
      const state = stateOf(place);
      return state && { root: place, ...state };
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code)) return null;
    }
  }
  return null;
}

/** The branch named in a repository's HEAD, "" for a commit without one. */
export function headOf(git) {
  try {
    return BRANCH.exec(start(path.join(git, "HEAD")))?.[1] || "";
  } catch {
    return "";
  }
}

export function branchOf(folder, home = "") {
  const found = gitOf(folder, home);
  return found ? headOf(found.git) : "";
}

const SHOWN_MS = 2000;
/** Shows a folder in Finder, Explorer or what the desktop has. Named as the program to open it with, Finder never starts a folder that is an app. */
export function showFolder(folder, run = spawn) {
  const [program, args] = process.platform === "darwin" ? ["/usr/bin/open", ["-a", "Finder", folder]]
    : process.platform === "win32" ? [system("rundll32"), ["url.dll,FileProtocolHandler", folder]] : ["xdg-open", [folder]];
  return new Promise((resolve, reject) => {
    const child = run(program, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.once("error", reject);
    // Without a desktop these programs end at once and say so, but for Windows, where the number means nothing. One that goes on has its window.
    const timer = setTimeout(() => { child.unref(); resolve(); }, SHOWN_MS);
    child.once("exit", (code) => { clearTimeout(timer); if (code && process.platform !== "win32") reject(new Error("closed")); else resolve(); });
  });
}

// No path supplied by a page, no SVG, links, or unbounded reads. A site may
// have a separate light-on-dark mark for the browser's dark tab strip.
export function folderIcon(root, dark = false) {
  const names = [...(dark ? ["favicon-dark.png"] : []), "favicon.png", "favicon.ico", "apple-touch-icon.png"];
  for (const sub of ["", "public", "static", "app", "src/app"]) {
    const dir = path.join(root, sub);
    try {
      if (fs.realpathSync.native(dir) !== dir) continue;
    } catch { continue; }
    for (const name of names) {
      const file = path.join(dir, name);
      let fd;
      try {
        const before = fs.lstatSync(file, { bigint: true });
        if (!before.isFile() || before.nlink !== 1n || before.size > 65536n || before.size < 24n) continue;
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const after = fs.fstatSync(fd, { bigint: true });
        if (!after.isFile() || after.ino !== before.ino || after.dev !== before.dev || after.nlink !== 1n || fs.realpathSync.native(file) !== file) continue;
        const bytes = Buffer.alloc(Number(before.size));
        if (fs.readSync(fd, bytes) !== bytes.length) continue;
        const png = bytes.toString("hex", 0, 8) === "89504e470d0a1a0a" && bytes.toString("latin1", 12, 16) === "IHDR"
          && [16, 20].every(offset => bytes.readUInt32BE(offset) > 0 && bytes.readUInt32BE(offset) <= 512);
        const ico = bytes.readUInt32LE(0) === 65536 && bytes.readUInt16LE(4) > 0 && bytes.readUInt16LE(4) <= 32;
        if (png || ico) return `data:image/${png ? "png" : "x-icon"};base64,${bytes.toString("base64")}`;
      } catch { /* Missing or unreadable: try the next common location. */ }
      finally { if (fd !== undefined) fs.closeSync(fd); }
    }
  }
  return "";
}
