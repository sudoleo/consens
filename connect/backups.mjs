/**
 * Where a backup goes. Only a rename keeps what an editor still writes to a
 * file through an open handle, and a rename stays on one disk. So the private
 * folder takes what lies on its own disk, and every other disk gets a folder
 * of its own: in the repository where there is one, else in the project, under
 * a name that no copy and no comparison looks into.
 *
 * What this program has to know of them stands beside the private folder, not
 * in it: the person looks through that one and may delete anything there.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

import { noSpace, readJson, writeJson } from "./paths.mjs";
import { backupSlot, freeName } from "./workspace.mjs";

const IN_GIT = "consens-backups";
const IN_PROJECT = /^\.consens-backups-[0-9a-f]{8}$/;
/** Says that such a folder is ours. The name alone could be anybody's. */
const RECORD = "record.json";
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
/** A folder under just this name, and no link to another one. */
export const straight = dir => { try { return fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === dir; } catch { return false; } };

export function notesDir(recovery) {
  const dir = path.join(path.dirname(recovery), "backups");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** The folders on other disks, `[{dir, project}]`. One whose disk is not there stays known. */
export function houses(recovery) {
  const list = readJson(path.join(notesDir(recovery), "places.json"), [], { damaged: [] });
  return (Array.isArray(list) ? list : []).filter(one => path.isAbsolute(one?.dir || "") && typeof one.project === "string");
}

function enlist(recovery, dir, project) {
  const list = houses(recovery);
  if (!list.some(one => one.dir === dir)) writeJson(path.join(notesDir(recovery), "places.json"), [...list, { dir, project }]);
  return dir;
}

export function isHouse(dir) {
  if (!IN_PROJECT.test(path.basename(dir)) || !straight(dir)) return false;
  try { return readJson(path.join(dir, RECORD))?.kind === "backups"; } catch { return false; }
}

/** The folder of this repository for them, known from now on. */
export function gitHouse(recovery, common, project) {
  const dir = path.join(common, IN_GIT);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!straight(dir)) throw Object.assign(new Error("folder"), { code: "ELOOP" });
  return enlist(recovery, dir, project);
}
/** What a copy of this repository does without. */
export const inGit = path.join(".git", IN_GIT);

/** The topmost folder of the project on the disk of this file, which is the project itself but for another disk inside of it. */
function topOf(folder, file) {
  let top = path.dirname(path.join(folder, file));
  while (!exists(top)) top = path.dirname(top);
  const { dev } = fs.statSync(top);
  while (top !== folder && fs.statSync(path.dirname(top)).dev === dev) top = path.dirname(top);
  return top;
}

function projectHouse(recovery, folder, file) {
  const top = topOf(folder, file);
  const known = fs.readdirSync(top).map(name => path.join(top, name)).find(isHouse);
  if (known) return enlist(recovery, known, folder);
  const dir = path.join(top, `.consens-backups-${randomBytes(4).toString("hex")}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  try {
    // Should the project become a repository some day, Git leaves it alone too.
    fs.writeFileSync(path.join(dir, ".gitignore"), "*\n", { mode: 0o600 });
    writeJson(path.join(dir, RECORD), { kind: "backups" });
    // There a dot hides nothing.
    if (process.platform === "win32") spawnSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "attrib.exe"), ["+h", dir], { windowsHide: true, timeout: 5000 });
    return enlist(recovery, dir, folder);
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Renames `from` into the backup of this step, as `file` of `folder`, and
 * returns its new path. Throws when no place on its disk takes it. All files of
 * one step share a backup. `recovery`: `{root, project, title, chat, turn}`,
 * and `git(folder)` for the repository the folder belongs to.
 */
export function putAway(recovery, folder, file, from) {
  const { root, git, slots: _, project = "", ...more } = recovery, slots = recovery.slots ||= {};
  const errors = [];
  for (const [kind, place] of Object.entries({
    private: () => root,
    git: () => { const common = git?.(folder); return common && gitHouse(root, common, folder); },
    project: () => projectHouse(root, folder, file),
  })) {
    try {
      if (!slots[kind] || !exists(slots[kind])) {
        const dir = place();
        if (!dir) continue;
        slots[kind] = backupSlot(dir, { kind: "exchange", project, ...more });
      }
      const target = freeName(path.join(slots[kind], "files"), file);
      fs.renameSync(from, target);
      return target;
    } catch (error) {
      errors.push(error);
      letGo(recovery);
    }
  }
  throw errors.find(noSpace) || errors.at(-1);
}

/** Makes sure of a place before the file itself is touched. `probe`: an empty file beside it. Returns the path that is free for it. */
export function reserve(recovery, folder, file, probe) {
  const target = putAway(recovery, folder, file, probe);
  fs.unlinkSync(target);
  return target;
}

/** Takes the backups of this step away that stayed empty, and nothing else. */
export function letGo({ slots = {} }) {
  for (const [kind, slot] of Object.entries(slots)) {
    hollow(path.join(slot, "files"));
    try {
      if (fs.readdirSync(slot).some(name => name !== RECORD)) continue;
      fs.unlinkSync(path.join(slot, RECORD));
      fs.rmdirSync(slot);
    } catch { /* gone already */ }
    delete slots[kind];
  }
}

/** Takes away folders that stayed empty, and nothing else. */
export function hollow(dir) {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) hollow(path.join(dir, entry.name));
    fs.rmdirSync(dir);
  } catch { /* something lies in it */ }
}
