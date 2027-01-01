/** The backups in a private folder, by what they say of themselves. */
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
