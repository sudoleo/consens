/**
 * The backups of this account, for the person to look through (workspace.mjs
 * `backupSlot`). Nothing is ever deleted here: an editor can still be writing
 * to a file, and only the person knows what they need. Whatever they delete
 * themselves is simply not there the next time.
 *
 * Nearly all of them lie side by side in one private folder, those of a
 * project on another disk in a folder there (backups.mjs).
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";

import { houses, straight } from "./backups.mjs";
import { merges, shelve } from "./merge_files.mjs";
import { say } from "./text.mjs";

/** With less room than this on their disk, backups of this size are worth clearing up. */
const TIGHT = 10 * 1024 ** 3, WORTH = 1024 ** 3;
/** What this program wrote down beside the files. */
const OWN = new Set(["record.json"]);
/** A look at a large folder ends in time for the page, and then says "at least". */
const PATIENCE = 20_000;
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
const below = dir => fs.readdirSync(dir).filter(name => !name.startsWith(".")).map(name => path.join(dir, name)).filter(straight);
const idOf = dir => createHash("sha256").update(dir).digest("hex").slice(0, 32);

/** Where backups lie, `{dir, project}`, with the private folder first. `dirs`: each single one of them, with `saved` where it does not say itself when that was. */
async function found(copies) {
  const root = copies.recovery(), places = [{ dir: root, project: "" }], dirs = [];
  for (const one of merges(root)) {
    const { folder, project, saved } = one.record, common = path.dirname(folder);
    // What a program held on to the last time may be free by now.
    await copies.trees?.alone(common, () => { if (!exists(path.join(common, "consens-merge"))) shelve(one, root); });
    if (!straight(folder)) continue;
    dirs.push({ dir: folder, saved });
    places.push({ dir: folder, project: path.basename(project) });
  }
  for (const { dir, project } of houses(root)) if (straight(dir)) places.push({ dir, project: path.basename(project) });
  for (const { dir } of places) if (!dirs.some(one => one.dir === dir)) try { dirs.push(...below(dir).map(one => ({ dir: one }))); } catch { /* a disk that is being taken away */ }
  return { root, places: places.filter(({ dir }) => dir === root || dirs.some(one => one.dir === dir || path.dirname(one.dir) === dir)), dirs };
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

/** `{count, bytes, partial, first, last, low, tight, places: [{id, project}]}`. `tight`: a disk has little room left, and the backups on it are a good part of that. No path: the page asks for one on a click. */
export async function look(copies, patience = PATIENCE) {
  const { places, dirs } = await found(copies), on = new Map(), seen = new Set(), until = Date.now() + patience;
  const info = { count: 0, bytes: 0, partial: false, first: 0, last: 0 };
  for (const { dir, saved } of dirs) {
    const sum = { files: 0, bytes: 0 };
    try {
      if (!await measure(dir, seen, sum, until)) info.partial = true;
    } catch (error) {
      // Somebody may be clearing up this moment.
      if (error.code !== "ENOENT") info.partial = true;
    }
    if (!sum.files) continue;
    const at = saved || recorded(dir) || exists(dir)?.birthtimeMs || 0;
    const place = places.find((one) => dir === one.dir || path.dirname(dir) === one.dir)?.dir;
    on.set(place, (on.get(place) || 0) + sum.bytes);
    info.count += 1;
    info.bytes += sum.bytes;
    if (at) info.first = Math.min(info.first || at, at);
    info.last = Math.max(info.last, at);
  }
  const tight = [...on].some(([dir, bytes]) => bytes >= WORTH && copies.free(dir) < TIGHT);
  return { ...info, low: !copies.roomy(), tight, places: places.map(({ dir, project }) => ({ id: idOf(dir), project })) };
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
