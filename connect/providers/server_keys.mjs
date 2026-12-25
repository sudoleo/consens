/**
 * Codex keeps the keys of the servers a person has logged in at (logins.mjs) in
 * the system's store, where every Codex of theirs finds them. Without one it
 * keeps them in a file of its folder, and here every chat has a folder of its
 * own. So that one login holds for all chats, that file comes along.
 */
import fs from "node:fs";
import path from "node:path";

import { writePrivate } from "../paths.mjs";

const FILE = ".credentials.json";

function read(file) {
  try {
    const found = JSON.parse(fs.readFileSync(file, "utf8"));
    return found && typeof found === "object" && !Array.isArray(found) ? found : {};
  } catch {
    return {};
  }
}

/** What `to` holds with what `from` has. A key that was renewed holds longer, and the one before it counts for nothing any more. */
function merge(from, to) {
  const before = read(to);
  const all = { ...before };
  for (const [name, key] of Object.entries(read(from))) if (!((all[name]?.expires_at || 0) > (key?.expires_at || 0))) all[name] = key;
  if (JSON.stringify(all) !== JSON.stringify(before)) writePrivate(to, JSON.stringify(all));
  return JSON.stringify(all);
}

/** Lays them in the folder of a chat that may use servers, and takes them out of any other. Returns what takes back what Codex has changed. */
export function lendKeys(shared, codexHome, used) {
  const own = path.join(codexHome, FILE);
  if (!used) {
    fs.rmSync(own, { force: true });
    return () => {};
  }
  let given = merge(shared, own);
  return () => {
    if (!fs.existsSync(own) || JSON.stringify(read(own)) === given) return;
    merge(own, shared);
    given = JSON.stringify(read(own));
  };
}
