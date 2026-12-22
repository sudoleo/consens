/**
 * The folder a chat works in, under ~/consens. Names from a chat, an
 * attachment or a result only ever decorate a path; the random part this
 * program adds decides it.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

/** What the line carries in either direction. A larger result stays in the folder. */
export const MAX_FILE = 5 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
const MAX_DEPTH = 8;
const SKIP = new Set(["node_modules", "__pycache__", "venv", "env", "site-packages", "target", "dist-info"]);

/** Letters, digits, spaces and -_. in any script; no separators, no leading dot, nothing Windows reserves. */
export function safeName(value, fallback, limit = 60) {
  const name = String(value || "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ")
    .replace(/^[ .-]+/, "").slice(0, limit).replace(/[ .]+$/, "");
  return !name || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? fallback : name;
}

export function createWorkspace(root, title) {
  fs.mkdirSync(root, { recursive: true });
  const folder = path.join(fs.realpathSync(root), `${safeName(title, "Chat", 40)}-${randomBytes(4).toString("hex")}`);
  fs.mkdirSync(folder);
  return folder;
}

/** The folder must still be the one made here: not moved away, not a link to somewhere else. */
export function openWorkspace(root, folder) {
  try {
    return path.dirname(folder) === fs.realpathSync(root) && fs.lstatSync(folder).isDirectory() && fs.realpathSync(folder) === folder;
  } catch {
    return false;
  }
}

export function removeEmptyWorkspace(folder) {
  if (!folder) return true;
  // Claude Code leaves these two behind, empty.
  for (const dir of [path.join(folder, ".claude", ".cc-writes"), path.join(folder, ".claude")]) {
    try {
      fs.rmdirSync(dir);
    } catch { /* not there, or something in it */ }
  }
  try {
    fs.rmdirSync(folder);
    return true;
  } catch (error) {
    return error.code === "ENOENT";
  }
}

const TYPES = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  svg: "image/svg+xml", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json", html: "text/html",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", zip: "application/zip",
};
export const typeOf = (name) => TYPES[path.extname(name).slice(1).toLowerCase()] || "application/octet-stream";

/** Puts an attachment into the folder and returns the name it got there. */
export function placeAttachment(folder, file, source) {
  const extension = safeName(path.extname(file.name).slice(1), "", 10);
  const stem = safeName(path.basename(file.name, path.extname(file.name)), "Datei", 50);
  const name = `${stem}-${file.id.slice(0, 6)}${extension ? `.${extension}` : ""}`;
  const target = path.join(folder, name);
  if (!fs.existsSync(target)) fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
  return name;
}

/** Every plain file with what tells whether it changed. Links are never followed. */
export function snapshot(folder) {
  const files = new Map();
  let left = MAX_ENTRIES;
  const visit = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      left -= 1;
      if (left < 0) return;
      if (entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < MAX_DEPTH) visit(full, depth + 1);
      if (!entry.isFile()) continue;
      try {
        const { size, mtimeMs, ino } = fs.lstatSync(full);
        files.set(path.relative(folder, full), `${size} ${mtimeMs} ${ino}`);
      } catch { /* gone again */ }
    }
  };
  visit(folder, 0);
  return files;
}

export function changedFiles(folder, before) {
  const after = snapshot(folder);
  return [...after.keys()].filter((name) => after.get(name) !== before.get(name)).sort();
}

/**
 * Copies a result out of the folder with `adopt(path)`. A command may leave a
 * link behind that points to the user's private files, so the file has to be a
 * plain one with a single name, and still be the same one after the copy.
 * Returns "taken", "large" for one the line does not carry, or null.
 */
export function takeResult(folder, name, adopt) {
  const full = path.join(folder, name);
  const look = () => {
    const stat = fs.lstatSync(full);
    if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(full) !== full) return null;
    return stat.size > MAX_FILE ? "large" : `${stat.dev} ${stat.ino} ${stat.size}`;
  };
  try {
    const before = look();
    if (!before || before === "large") return before;
    const drop = adopt(full);
    if (look() === before) return "taken";
    drop();
  } catch { /* gone or unreadable: nothing to share */ }
  return null;
}
