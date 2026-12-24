/**
 * What a project says is not part of it, in its .gitignore files. Read here and
 * not by asking git: git runs what a repository's own settings name, and those
 * may have been written by an answer a moment ago.
 */
import fs from "node:fs";
import path from "node:path";

const RULES_BYTES = 256 * 1024;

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
  let source = "";
  for (let i = 0; i < text.length; i += 1) {
    const letter = text[i];
    if (letter === "*" && text[i + 1] === "*") {
      const before = !i || text[i - 1] === "/";
      if (before && text[i + 2] === "/") { source += "(?:.*/)?"; i += 2; } else { source += ".*"; i += 1; }
    } else if (letter === "*") source += "[^/]*";
    else if (letter === "?") source += "[^/]";
    else if (letter === "[" && text.indexOf("]", i + 2) > 0) {
      const end = text.indexOf("]", i + 2);
      source += `[${text.slice(i + 1, end).replace(/^!/, "^").replace(/[[\\]/g, "\\$&")}]`;
      i = end;
    } else source += (letter === "\\" && i + 1 < text.length ? text[i += 1] : letter).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  try {
    return { again, folder, test: new RegExp(`^${anchored ? "" : "(?:.*/)?"}${source}$`, "u") };
  } catch {
    return null;
  }
}

/** `read(name)` gives the text of a .gitignore, or "". What comes back takes a name, relative and with "/", and whether it is a folder. */
export function ignoring(read) {
  const known = new Map();
  const rulesOf = (dir) => {
    if (!known.has(dir)) known.set(dir, read(path.posix.join(dir, ".gitignore")).split("\n").map(rule).filter(Boolean));
    return known.get(dir);
  };
  const seen = new Map();
  const ignored = (name, folder) => {
    const key = `${name}${folder ? "/" : ""}`;
    if (seen.has(key)) return seen.get(key);
    const parent = path.posix.dirname(name);
    let answer = parent !== "." && ignored(parent, true);
    if (!answer) {
      const parts = name.split("/");
      for (let depth = 0; depth < parts.length; depth += 1) {
        const below = parts.slice(depth).join("/");
        for (const one of rulesOf(parts.slice(0, depth).join("/"))) if ((folder || !one.folder) && one.test.test(below)) answer = !one.again;
      }
    }
    seen.set(key, answer);
    return answer;
  };
  return (name, folder = false) => ignored(name, folder);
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

/**
 * What counts in `folder` without standing in it: `rules` of the .gitignore files further up, by their names in the
 * repository, `above`, the way from there to `folder`, and `own`, what the person's git leaves out without one.
 */
export function rulesFor(folder, home) {
  const root = repositoryOf(folder, home);
  const way = path.relative(root, folder).split(path.sep).filter(Boolean);
  const own = [home && path.join(home, ".config", "git", "ignore"), path.join(root, ".git", "info", "exclude")].filter(Boolean).map(rulesIn).join("\n");
  const rules = Object.fromEntries(way.map((_, depth) => [...way.slice(0, depth), ".gitignore"]).map((parts) => [parts.join("/"), rulesIn(path.join(root, ...parts))]));
  return { above: way.join("/"), own, rules };
}

/** Whether git leaves a name out, `(name, isFolder)`, by the rules from `rulesFor` and the .gitignore files in the folder itself, which `read` gives as for `ignoring`. */
export function ignoredBy({ above = "", own = "", rules = {} } = {}, read) {
  const ignored = ignoring((name) => {
    const text = !above ? read(name) : name.startsWith(`${above}/`) ? read(name.slice(above.length + 1)) : rules[name] || "";
    return name === ".gitignore" ? `${own}\n${text}` : text;
  });
  // A folder that its own repository ignores was still given to the chat: then only what lies in it is asked about.
  if (above && ignored(above, true)) return ignoring(read);
  return (name, isFolder) => ignored(above ? `${above}/${name}` : name, isFolder);
}

export const ignoredIn = (folder, home) => ignoredBy(rulesFor(folder, home), (name) => rulesIn(path.join(folder, ...name.split("/"))));
