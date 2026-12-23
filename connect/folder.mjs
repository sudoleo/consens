/** The folder a chat works in, as far as the page hears of it: the Git branch it is on, and a window of the system that shows it. */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import { system } from "./process.mjs";

const HEAD_BYTES = 4096;
/** Only what Git itself takes for a name: anything else in that file could be a path of the person's. */
const BRANCH = /^ref: refs\/heads\/((?!\/)(?:(?!\/\/|\.\.|@\{)[^\u0000-\u0020\u007f~^:?*[\\]){1,200})(?<!\/)\s*$/;

function start(file) {
  const handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    if (!fs.fstatSync(handle).isFile()) return "";
    const bytes = Buffer.alloc(HEAD_BYTES);
    return bytes.toString("utf8", 0, fs.readSync(handle, bytes, 0, HEAD_BYTES, 0));
  } finally {
    fs.closeSync(handle);
  }
}

/**
 * The branch `folder` or one above it is on, up to the person's home, "" for
 * none. Read, not asked of Git: a repository can name programs that Git would
 * run for it.
 */
export function branchOf(folder, home = "") {
  for (let place = folder; place !== home && path.dirname(place) !== place; place = path.dirname(place)) {
    const git = path.join(place, ".git");
    try {
      const kind = fs.statSync(git);
      // A worktree or a submodule keeps its state elsewhere and says where.
      const state = kind.isDirectory() ? git : path.resolve(place, /^gitdir: ([^\u0000-\u001f]+)\s*$/.exec(start(git))?.[1] || "?");
      return BRANCH.exec(start(path.join(state, "HEAD")))?.[1] || "";
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code)) return "";
    }
  }
  return "";
}

/** Shows a folder in Finder, Explorer or what the desktop has. Named as the program to open it with, Finder never starts a folder that is an app. */
export function showFolder(folder, run = spawn) {
  const [program, args] = process.platform === "darwin" ? ["/usr/bin/open", ["-a", "Finder", folder]]
    : process.platform === "win32" ? [system("rundll32"), ["url.dll,FileProtocolHandler", folder]] : ["xdg-open", [folder]];
  return new Promise((resolve, reject) => {
    const child = run(program, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}
