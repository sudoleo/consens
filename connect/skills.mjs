/**
 * Skills on this computer: folders with a SKILL.md, as Claude Code and Codex
 * keep them, and commands, which are one file each that only the person calls.
 * `print` is the hash of everything in one, so a yes to it holds for
 * exactly that. An answer reads a copy with this very content (`keepSkill`), for
 * the folder of a project can change while it works.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

import { privateDir, replace, sweep } from "./paths.mjs";
import { lies } from "./places.mjs";

const MOST_FILES = 2000;
const MOST_BYTES = 50 * 1024 * 1024;
const MOST_DEPTH = 12;
const HEAD_BYTES = 64 * 1024;
const LEFT_OUT = new Set([".DS_Store", ".git", "__pycache__"]);
export const SKILL_FILE = "SKILL.md";
/** Also what is typed after "/". */
const NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u;
const MOST_COMMANDS = 300;
const COMMAND_DEPTH = 3;
const COMMAND_BYTES = 256 * 1024;

const stampOf = (stat) => [stat.dev, stat.ino, stat.size, stat.mode, stat.mtimeNs, stat.ctimeNs].join(" ");

/** The files as `{name, file, runs, stamp}`, of a command the one it is, under the name a skill has it. Links are followed, in a project only to what lies in it (`within`). Throws where it is too much or something cannot be read. */
function filesOf(root, within) {
  const whole = fs.statSync(root, { bigint: true });
  if (whole.isFile()) {
    if (whole.size > COMMAND_BYTES) throw new Error("large");
    return [{ name: SKILL_FILE, file: root, runs: false, stamp: stampOf(whole) }];
  }
  const files = [];
  let bytes = 0;
  const walk = (dir, name, depth) => {
    if (depth > MOST_DEPTH) throw new Error("depth");
    for (const entry of fs.readdirSync(dir).sort()) {
      if (LEFT_OUT.has(entry)) continue;
      const file = path.join(dir, entry);
      const called = name ? `${name}/${entry}` : entry;
      if (within && fs.lstatSync(file).isSymbolicLink() && !lies(within, fs.realpathSync(file))) throw new Error("outside");
      const stat = fs.statSync(file, { bigint: true });
      if (stat.isDirectory()) walk(file, called, depth + 1);
      else {
        bytes += Number(stat.size);
        if (!stat.isFile() || files.length >= MOST_FILES || bytes > MOST_BYTES) throw new Error("large");
        files.push({ name: called, file, runs: (stat.mode & 0o100n) !== 0n, stamp: stampOf(stat) });
      }
    }
  };
  walk(root, "", 0);
  return files;
}

function printOf(files) {
  const hash = createHash("sha256");
  for (const { name, file, runs } of files) {
    const bytes = fs.readFileSync(file);
    hash.update(JSON.stringify([name, runs, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}

/** Folder to what it was hashed as: the list is asked for often, and the files say themselves whether they changed. */
const known = new Map();
const KNOWN = 1000;

function printed(dir, within) {
  const files = filesOf(dir, within);
  const stamp = createHash("sha256").update(files.map((one) => `${one.name}\0${one.stamp}`).join("\n")).digest("hex");
  const before = known.get(dir);
  if (before?.stamp === stamp) return before.print;
  const print = printOf(files);
  if (known.size >= KNOWN) known.clear();
  known.set(dir, { stamp, print });
  return print;
}

/** What stands between the two lines of dashes, as far as a skill needs it: plain, quoted and folded values of one level. */
export function frontmatter(text) {
  const [, head] = /^\ufeff?---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)/s.exec(text) || [];
  const found = {};
  let key = "";
  for (const line of (head || "").split(/\r?\n/)) {
    const [, name, value] = /^([A-Za-z][\w-]*):(?:[ \t]+(.*))?$/.exec(line) || [];
    if (name) {
      key = name;
      found[key] = /^[|>][+-]?\d?$/.test((value || "").trim()) ? "" : (value || "").trim();
    } else if (key && /^[ \t]+\S/.test(line)) found[key] = `${found[key]} ${line.trim()}`.trim();
  }
  for (const [name, value] of Object.entries(found)) {
    const [, single, double] = /^(?:'(.*)'|"(.*)")$/s.exec(value) || [];
    if (single !== undefined) found[name] = single.replaceAll("''", "'");
    else if (double !== undefined) found[name] = double.replace(/\\(["\\])/g, "$1");
  }
  return found;
}

function headOf(file) {
  const handle = fs.openSync(file, "r");
  try {
    const bytes = Buffer.alloc(HEAD_BYTES);
    return bytes.subarray(0, fs.readSync(handle, bytes, 0, HEAD_BYTES, 0)).toString("utf8");
  } finally {
    fs.closeSync(handle);
  }
}

/** Every skill in a folder of them as `{name, about, called, print, dir, within}`. One that cannot be read or is far too large is none. `called`: only the person may call it up. */
export function readSkills(folder, within = "") {
  let names = [];
  try {
    if (within && !lies(within, fs.realpathSync(folder))) return [];
    names = fs.readdirSync(folder).filter((name) => NAME.test(name)).sort();
  } catch { /* none */ }
  return names.flatMap((name) => {
    const dir = path.join(folder, name);
    try {
      if (within && !lies(within, fs.realpathSync(dir))) return [];
      if (!fs.statSync(path.join(dir, SKILL_FILE)).isFile()) return [];
      const { description = "", "disable-model-invocation": closed } = frontmatter(headOf(path.join(dir, SKILL_FILE)));
      return [{ name, about: description, called: closed === "true", print: printed(dir, within), dir, within }];
    } catch {
      return [];
    }
  });
}

/** The first line that says something, where a command has no description of its own. */
const firstLine = (text) => text.replace(/^\ufeff?---[ \t]*\r?\n.*?\r?\n---[ \t]*(?:\r?\n|$)/s, "").split(/\r?\n/).map((line) => line.replace(/^#+\s*/, "").trim()).find(Boolean) || "";

/** Every command in a folder of them, in the form of a skill. One that lies deeper is called "folder:name", as Claude Code calls it. */
export function readCommands(folder, within = "") {
  const found = [];
  const walk = (dir, before, depth) => {
    let names = [];
    try {
      if (within && !lies(within, fs.realpathSync(dir))) return;
      names = fs.readdirSync(dir).sort();
    } catch { /* none */ }
    for (const name of names) {
      const file = path.join(dir, name);
      const own = name.replace(/\.md$/i, "");
      if (!NAME.test(own) || found.length >= MOST_COMMANDS) continue;
      try {
        if (within && !lies(within, fs.realpathSync(file))) continue;
        const stat = fs.statSync(file);
        if (stat.isDirectory()) {
          if (depth < COMMAND_DEPTH) walk(file, `${before}${own}:`, depth + 1);
        } else if (own !== name && stat.isFile()) {
          const text = headOf(file);
          found.push({ name: `${before}${own}`, about: frontmatter(text).description || firstLine(text).slice(0, 300), called: true, print: printed(file, within), dir: file, within });
        }
      } catch { /* cannot be read, or is far too large */ }
    }
  };
  walk(folder, "", 1);
  return found;
}

/** Where the copy of a skill lies below `root`, "" when it could not be made with that content. Looked at anew each time: an answer may have written into it. */
export function keepSkill({ name, dir, within, print }, root) {
  const place = path.join(root, print.slice(0, 32));
  // The ":" of a command cannot be in the name of a folder everywhere.
  const called = name.replaceAll(":", "-");
  const copy = path.join(place, called);
  const good = (folder) => {
    try {
      return printOf(filesOf(folder, folder)) === print;
    } catch {
      return false;
    }
  };
  if (good(copy)) return copy;
  const fresh = path.join(privateDir(root), `.${randomBytes(6).toString("hex")}`);
  try {
    for (const one of filesOf(dir, within)) {
      const file = path.join(fresh, called, one.name);
      privateDir(path.dirname(file));
      fs.writeFileSync(file, fs.readFileSync(one.file), { mode: one.runs ? 0o700 : 0o600 });
    }
    if (!good(path.join(fresh, called))) return "";
    sweep(place);
    replace(fresh, place);
    return copy;
  } finally {
    sweep(fresh);
  }
}

/** Copies nobody has switched on any more. */
export function tidySkills(root, prints) {
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch { /* none yet */ }
  const kept = new Set(prints.map((print) => print.slice(0, 32)));
  for (const name of names) if (!kept.has(name)) sweep(path.join(root, name));
}
