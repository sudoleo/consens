/** The backups in a private folder, by what they say of themselves. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function backups(root, kind) {
  return fs.readdirSync(root).sort().flatMap(name => {
    const slot = path.join(root, name), file = path.join(slot, "record.json");
    if (!fs.existsSync(file)) return [];
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    return !kind || record.kind === kind ? [{ slot, name, record, files: path.join(slot, "files") }] : [];
  });
}
export const backup = (root, kind) => backups(root, kind)[0];

/** A file of this size that takes no room. Windows has to be told that it may not. */
export function hole(file, size) {
  fs.writeFileSync(file, "");
  if (process.platform === "win32") spawnSync("fsutil", ["sparse", "setflag", file], { windowsHide: true });
  fs.truncateSync(file, size);
}

/** What is written down of a merge that is not over: `{file, record}`. */
export function halted(root) {
  const notes = path.join(path.dirname(root), "backups");
  const [file] = fs.readdirSync(notes).filter(name => name.startsWith("consens-saved-")).map(name => path.join(notes, name));
  return { file, record: JSON.parse(fs.readFileSync(file, "utf8")) };
}
