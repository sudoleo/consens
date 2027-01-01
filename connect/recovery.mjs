/**
 * The backups of this account, for the person to look through (workspace.mjs
 * `backupSlot`). Nothing is ever deleted here: an editor can still be writing
 * to a file, and only the person knows what they need. Whatever they delete
 * themselves is simply not there the next time.
 *
 * Nearly all of them lie side by side in one private folder. Those of a merge
 * cannot leave the disk of their project without losing what an editor still
 * writes to them, so on another disk they stay in the project's repository.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";

import { HOUSE, merges, shelve } from "./merge_files.mjs";
import { say } from "./text.mjs";

/** What this program wrote down beside the files. */
const OWN = new Set(["record.json", "plan.json", "Location.txt", "Speicherort.txt"]);
/** A look at a large folder ends in time for the page, and then says "at least". */
const PATIENCE = 20_000;
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
/** A folder under just this name, and no link to another one. */
const straight = dir => { try { return fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === dir; } catch { return false; } };
const idOf = dir => createHash("sha256").update(dir).digest("hex").slice(0, 32);

/** Where backups lie, `{dir, project}`, with the private folder first. `dirs`: those of them outside of it, each with its place. */
async function found(copies) {
  const root = copies.recovery(), places = new Map([[root, { dir: root, project: "" }]]), dirs = [];
  for (const { slot, record } of merges(root)) {
    const { folder, project } = record, common = path.dirname(folder), house = path.join(common, HOUSE);
    // What a program held on to the last time may be free by now.
    if (exists(folder)) await copies.trees?.alone(common, () => { if (!exists(path.join(common, "consens-merge"))) shelve({ slot, record }); });
    for (const [dir, place] of [[folder, folder], [path.join(house, path.basename(slot)), house]]) {
      if (!straight(dir)) continue;
      dirs.push({ dir, saved: record.saved });
      if (!places.has(place)) places.set(place, { dir: place, project: path.basename(project) });
    }
  }
  return { root, places: [...places.values()], dirs };
}

/** The size of the files below `dir`, each counted once however many names it has. Resolves to false where not all of it could be read. */
async function measure(dir, seen, sum, until) {
  const todo = [dir];
  for (let step = 1; todo.length; step += 1) {
    if (step % 32 === 0) await setImmediate();
    if (Date.now() > until) return false;
    const folder = todo.pop();
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (folder === dir && OWN.has(entry.name)) continue;
      if (entry.isDirectory()) { todo.push(file); continue; }
      const stat = exists(file);
      if (!stat) continue;
      sum.files += 1;
      if (stat.nlink > 1) {
        const name = `${stat.dev}:${stat.ino}`;
        if (seen.has(name)) continue;
        seen.add(name);
      }
      sum.bytes += stat.size;
    }
  }
  return true;
}

/** `{count, bytes, partial, first, last, low, places: [{id, project}]}`. No path: the page asks for one on a click. */
export async function look(copies, patience = PATIENCE) {
  const { root, places, dirs } = await found(copies), seen = new Set(), until = Date.now() + patience;
  const info = { count: 0, bytes: 0, partial: false, first: 0, last: 0 };
  const names = fs.readdirSync(root).filter(name => !name.startsWith(".")).map(name => path.join(root, name)).filter(straight);
  for (const { dir, saved } of [...names.map(dir => ({ dir })), ...dirs]) {
    const sum = { files: 0, bytes: 0 };
    try {
      if (!await measure(dir, seen, sum, until)) info.partial = true;
    } catch (error) {
      // Somebody may be clearing up this moment.
      if (error.code !== "ENOENT") info.partial = true;
    }
    if (!sum.files) continue;
    const at = saved || recorded(dir) || exists(dir)?.birthtimeMs || 0;
    info.count += 1;
    info.bytes += sum.bytes;
    if (at) info.first = Math.min(info.first || at, at);
    info.last = Math.max(info.last, at);
  }
  return { ...info, low: !copies.roomy(), places: places.map(({ dir, project }) => ({ id: idOf(dir), project })) };
}

const recorded = dir => {
  try {
    const { saved } = JSON.parse(fs.readFileSync(path.join(dir, "record.json"), "utf8"));
    return Number.isFinite(saved) && saved > 0 ? saved : 0;
  } catch { return 0; }
};

/**
 * Shows one of these folders in a window of this computer, by the id `look`
 * gave it, or null for none of them. With `here` false only says where it is:
 * whoever asks sits somewhere else. Resolves to `{path, open}`.
 */
export async function open(copies, id, show, here) {
  const { root, places } = await found(copies), place = places.find(({ dir }) => idOf(dir) === id);
  if (!place || !straight(place.dir)) return null;
  if (place.dir === root) try { fs.writeFileSync(path.join(root, say("backups.guide")), say("backups.about"), { mode: 0o600 }); } catch { /* the folder explains itself well enough */ }
  const opened = here ? await show(place.dir).then(() => true, () => false) : false;
  return { path: place.dir, open: opened };
}
