/** A schedule can observe the local commit only inside its approved project.
 * Even a Git process could run a hook or fetch objects. A .git file can point
 * anywhere, so neither worktrees with external metadata nor parents qualify. */
import fs from "node:fs";
import path from "node:path";

import { BRANCH } from "./folder.mjs";
import { markOf, openPlain } from "./workspace.mjs";

export const SOURCE = "git_head";
export const isRevision = value => typeof value === "string" && /^(?!0+$)(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

function read(folder, file, limit = 4096) {
  const fd = openPlain(folder, file);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.size || stat.size > limit) return "";
    const bytes = Buffer.alloc(stat.size);
    if (fs.readSync(fd, bytes) !== bytes.length || markOf(fs.fstatSync(fd)) !== markOf(stat)) return "";
    return bytes.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** Empty means unknown, never a change. A broken loose ref must not reveal
 * the older value that can still be in packed-refs. */
export function localRevision(folder) {
  try {
    const head = read(folder, path.join(".git", "HEAD")).replace(/\r?\n$/, "");
    if (isRevision(head)) return head;
    const branch = BRANCH.exec(head)?.[1];
    if (!branch || head !== `ref: refs/heads/${branch}` || branch.split("/").some(part => part.startsWith(".") || /(?:\.|\.lock)$/.test(part)
      || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) return "";
    const ref = `refs/heads/${branch}`;
    let value;
    try {
      value = read(folder, path.join(".git", ref)).replace(/\r?\n$/, "");
    } catch (error) {
      if (error.code !== "ENOENT") return "";
      const packed = read(folder, path.join(".git", "packed-refs"), 1024 * 1024);
      const lines = packed.split(/\r?\n/).filter(line => line.endsWith(` ${ref}`));
      if (lines.length !== 1) return "";
      value = lines[0].slice(0, -ref.length - 1);
    }
    return isRevision(value) ? value : "";
  } catch {
    return "";
  }
}
