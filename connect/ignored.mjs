/**
 * What a project says is not part of it, in its .gitignore files. Read here and
 * not by asking git: git runs what a repository's own settings name, and those
 * may have been written by an answer a moment ago.
 */
import fs from "node:fs";
import path from "node:path";

const RULES_BYTES = 256 * 1024;
/** With more places than this where anything may stand, a pattern tries every way to share a long name out among them. */
const OPEN_PLACES = 3;

/** The same rule, one letter after the other: `parts` as the pattern, each once ({one}: a letter, {many}: any number, {skip}: may leave out the next ones). */
function stepwise(parts) {
  return { test: (name) => {
    let at = new Set([0]);
    for (const letter of name) {
      const next = new Set();
      for (const i of open(at, parts)) {
        const { one, many } = parts[i] || {};
        if (many?.test(letter)) next.add(i);
        if (one?.test(letter)) next.add(i + 1);
      }
      if (!next.size) return false;
      at = next;
    }
    return open(at, parts).has(parts.length);
  } };
}
/** The places reached without a letter as well. */
function open(at, parts) {
  const all = new Set(at);
  for (const i of all) {
    const { many, skip } = parts[i] || {};
    if (many || skip) all.add(i + 1);
    if (skip) all.add(i + 1 + skip);
  }
  return all;
}

/** One line as a rule, or null. Everything git knows except a backslash before a trailing space. */
function rule(line) {
  let text = line.replace(/\r$/, "").replace(/(?<!\\) +$/, "");
  if (!text || text.startsWith("#")) return null;
  const again = text.startsWith("!");
  if (again) text = text.slice(1);
  const folder = text.endsWith("/");
  if (folder) text = text.slice(0, -1);
  const anchored = text.includes("/");
  if (text.startsWith("/")) text = text.slice(1);
  const parts = [];
  const anyFolders = [{ pattern: "(?:.*/)?", skip: 2 }, { many: /./u }, { one: /\//u }];
  const only = (pattern) => ({ pattern, one: new RegExp(`^${pattern}$`, "u") });
  if (!anchored) parts.push(...anyFolders);
  try {
    for (let i = 0; i < text.length; i += 1) {
      const letter = String.fromCodePoint(text.codePointAt(i));
      if (letter === "*" && text[i + 1] === "*") {
        const before = !i || text[i - 1] === "/";
        if (before && text[i + 2] === "/") { parts.push(...anyFolders); i += 2; } else { parts.push({ pattern: ".*", many: /./u }); i += 1; }
      } else if (letter === "*") parts.push({ pattern: "[^/]*", many: /[^/]/u });
      else if (letter === "?") parts.push(only("[^/]"));
      else if (letter === "[" && text.indexOf("]", i + 2) > 0) {
        const end = text.indexOf("]", i + 2);
        parts.push(only(`[${text.slice(i + 1, end).replace(/^!/, "^").replace(/[[\\]/g, "\\$&")}]`));
        i = end;
      } else {
        const itself = letter === "\\" && i + 1 < text.length ? String.fromCodePoint(text.codePointAt(i += 1)) : letter;
        parts.push(only(itself.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")));
        i += itself.length - 1;
      }
    }
    const hard = parts.filter((part) => part.many).length > OPEN_PLACES;
    return { again, folder, test: hard ? stepwise(parts) : new RegExp(`^${parts.map((part) => part.pattern || "").join("")}$`, "u") };
  } catch {
    return null;
  }
}

/** `read(name)` gives the text of a .gitignore, or "". What comes back takes a name, relative and with "/", and whether it is a folder. */
export function ignoring(read) {
  const known = new Map();
  // Siblings share the same ordered set of rules. Empty levels need no relative
  // name, and a file, unlike its folder, is never an ancestor of another entry.
  const parentOf = (name) => name.slice(0, Math.max(0, name.lastIndexOf("/")));
  const rulesOf = (dir) => {
    if (known.has(dir)) return known.get(dir);
    const parent = dir ? rulesOf(parentOf(dir)) : [];
    const rules = read(path.posix.join(dir, ".gitignore")).split("\n").map(rule).filter(Boolean);
    const all = rules.length ? [...parent, { start: dir ? dir.length + 1 : 0, rules }] : parent;
    known.set(dir, all);
    return all;
  };
  const seen = new Map();
  const ignored = (name, folder = false) => {
    if (folder && seen.has(name)) return seen.get(name);
    const parent = parentOf(name);
    let answer = Boolean(parent) && ignored(parent, true);
    if (!answer) {
      for (const { start, rules } of rulesOf(parent)) {
        const below = name.slice(start);
        for (const one of rules) if ((folder || !one.folder) && one.test.test(below)) answer = !one.again;
      }
    }
    if (folder) seen.set(name, answer);
    return answer;
  };
  return ignored;
}

function rulesIn(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size <= RULES_BYTES ? fs.readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
}

/** The repository `folder` belongs to, up to the person's home, or `folder` itself. Its rules count in a folder further down as well. */
function repositoryOf(folder, home) {
  for (let at = folder; at !== home && path.dirname(at) !== at; at = path.dirname(at)) if (fs.lstatSync(path.join(at, ".git"), { throwIfNoEntry: false })) return at;
  return folder;
}

/** Whether git leaves a name of `folder` out: `(name, isFolder)`. */
export function ignoredIn(folder, home) {
  const root = repositoryOf(folder, home);
  const above = path.relative(root, folder).split(path.sep).filter(Boolean).join("/");
  const own = [home && path.join(home, ".config", "git", "ignore"), path.join(root, ".git", "info", "exclude")].filter(Boolean).map(rulesIn).join("\n");
  const ignored = ignoring((name) => `${name === ".gitignore" ? `${own}\n` : ""}${rulesIn(path.join(root, ...name.split("/")))}`);
  // A folder that its own repository ignores was still given to the chat: then only what lies in it is asked about.
  if (above && ignored(above, true)) return ignoring((name) => rulesIn(path.join(folder, ...name.split("/"))));
  return (name, isFolder) => ignored(above ? `${above}/${name}` : name, isFolder);
}
