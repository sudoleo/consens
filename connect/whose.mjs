/**
 * A command naming a changed file can be evidence for one answer or against
 * sole authorship by another. changes.mjs decides what can be taken back:
 * a change of the answer's that stays costs a click, a person's change that
 * goes costs their work.
 */
import fs from "node:fs";
import path from "node:path";

import { BRANCH, gitOf } from "./folder.mjs";
import { onlyLooks, script } from "./quiet.mjs";
import { folded, readPlain } from "./workspace.mjs";

/** What the provider's word about a command may be off from what the disk says. */
const SLACK = 2000;
const ENDS = /[\s"'`=<>|;&(),:[\]]/;
const plain = (name) => folded(name.split(path.sep).join("/"));

/** Changes with every commit, checkout, merge and pull in the repository of this folder. */
export function headOf(folder, home = "") {
  const found = gitOf(folder, home);
  if (!found) return "";
  const said = (file) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; } };
  const head = said(path.join(found.git, "HEAD")), ref = /^ref: (refs\/[^\u0000-\u001f]+)$/.exec(head)?.[1];
  const log = fs.lstatSync(path.join(found.git, "logs", "HEAD"), { throwIfNoEntry: false });
  return [head, ref && !ref.split("/").includes("..") ? said(path.join(found.common, ref)) : "", log ? `${log.size} ${log.mtimeMs}` : ""].join("\n");
}

/** No following a nested repository's pointer elsewhere just for attribution. */
export function nestedHead(folder) {
  try {
    const read = (file, limit = -1) => readPlain(folder, path.join(".git", file), limit);
    const head = read("HEAD", 4096)?.bytes?.toString("utf8").trim();
    if (!head) return null;
    const ref = BRANCH.test(head) ? head.slice(5) : "";
    if (!ref && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return null;
    const stamp = (file) => {
      const found = read(file);
      return found === null ? "" : found.mark;
    };
    const log = stamp("logs/HEAD"), branch = ref ? stamp(ref) : "";
    return log === undefined || branch === undefined ? null : JSON.stringify([head, log, branch]);
  } catch {
    return null;
  }
}

/** A patch can strip any directory. A brace list can be buried in a quoted script or follow an unmatched quote in a comment. */
function competingMentions(text, command) {
  // An escaped quote can delimit a path or be part of the name itself.
  const bare = folded(text.replace(/["'\\]/g, ""));
  const mentions = new Set([command, folded(text.replaceAll("\\", "")), bare]);
  // Neither a header nor a status line proves that a patch command has no other input.
  const appliesPatch = /(?:^|[\s/|;&(`])(?:patch(?:\.exe)?|git(?:\.exe)?(?:-|\s+.*?)\bapply)(?=$|[\s<>|;&()`])/s;
  if (appliesPatch.test(bare) || appliesPatch.test(command)) return { unknown: true };
  const headers = bare.split(/(?:---|\+\+\+|diff\s+--git)[ \t]+/).slice(1);
  const patch = headers.length > 0;
  // A helper can also receive a diff with placeholders or encoded names.
  const unknown = patch && (/\\(?:[0-7]{3}|x[\da-f]{2})/i.test(text) || headers.some(header => {
    const target = header.split(/\s/, 1)[0];
    return !target || target === "/dev/null" || /[$%|;&<>]/.test(target);
  }));
  const open = bare.indexOf("{"), close = bare.lastIndexOf("}");
  const byName = patch || (open >= 0 && close > open && bare.slice(open, close).includes(","));
  if (byName) {
    // printf and here-strings can separate names with literal escapes.
    const lines = text.replace(/\\+[nrt]/g, " ");
    mentions.add(folded(lines.replaceAll("\\", "")));
    mentions.add(folded(lines.replace(/["'\\]/g, "")));
  }
  return { mentions, byName, unknown };
}

/** A shorter piece of a shell argument is never evidence for undo. Leave uncertain words out. */
function argumentsByName(text, competing) {
  const paths = new Map();
  const record = (word) => {
    const base = word.split("/").at(-1);
    if (!base) return;
    if (!paths.has(base)) paths.set(base, []);
    paths.get(base).push(word);
  };
  const add = (word) => {
    if (competing) {
      word = word.replaceAll("\\", "/");
      // A prefix can be part of the basename itself, as in src/test-{a.js,b.js}.
      const list = /^([^{}]*)\{([^{}]*)\}$/.exec(word);
      if (list && list[2].includes(",")) {
        for (const entry of list[2].split(",")) record(list[1] + entry);
      }
    }
    record(word);
  };
  // A read in a compound command can name a different file from its output.
  const reads = /(?:^|[\s;&|()/])(?:echo|printf|cat|head|tail|nl|wc|ls|grep|rg|diff|node|pytest|python[\d.]*|sed(?!\s+-i(?:\s|$)))(?=$|[\s<>|;&()])/;
  const redirectsOnly = !competing && (text.includes("<") || reads.test(text) || reads.test(text.replace(/["'\\]/g, "")));
  let quote = "", word = "", started = false, target = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? " ";
    if (quote) {
      if (ch === quote) quote = "";
      else word += ch;
    } else if (/[\s<>|;&()]/.test(ch)) {
      if (started && (!redirectsOnly || target)) add(word);
      if (started || !/[ \t]/.test(ch)) target = ch === ">";
      started = false;
      word = "";
    } else {
      // A comment can also contain quotes or what looks like a second command.
      if (!competing && !started && ch === "#") return new Map();
      started = true;
      if (ch === "'" || ch === '"') quote = ch;
      // An escaped separator can join a competing path, never establish ownership.
      else if (competing && ch === "\\" && ENDS.test(text[i + 1])) word += text[++i];
      else word += ch;
    }
  }
  if (competing) return paths;
  if (quote) return new Map();
  // A path inside a script can be printed or read. Require an explicit write mode.
  const write = /^(?:\S*\/)?python[\d.]*\s+-c\s+(["'])open\(\s*(["'])(\/[^"'\r\n]+)\2\s*,\s*\2[wax]b?\2\s*\)\1$/.exec(text.trim());
  if (write) add(write[3]);
  return paths;
}

const boundary = ch => !ch || ENDS.test(ch) || /[{}\/]/.test(ch);

/** For competing writers even a possible match must prevent an undo. */
function pathsTo(text, name, found, byName = false) {
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
    const next = text[at + name.length];
    if (byName && boundary(text[at - 1]) && boundary(next)) {
      found.push(name);
      return;
    }
    if (next && !ENDS.test(next)) continue;
    let from = at;
    while (from > 0 && !ENDS.test(text[from - 1])) from -= 1;
    const dir = text.slice(from, at);
    // "a.js" is not "extra.js".
    if (dir && !dir.endsWith("/")) continue;
    found.push(dir + name);
  }
}

/**
 * The files of `changed` ([{name, now}], names as seen from `folder`) that these commands
 * ([{text, from, to}]) name and that changed while they ran. One that is gone has no time.
 * Where a name means several of them, it means none. For a competing command
 * all matches matter: another write can already have replaced its timestamp.
 */
export function ranOver(folder, changed, commands, { competing = false } = {}) {
  const root = `${plain(folder)}/`;
  const all = changed.map(({ name, now }) => ({ name, now, plain: plain(name) }));
  const texts = commands.map(({ text: reported, ...times }) => {
    // A shell's outer quotes surround the script, not a single path. Unknown wrappers cannot prove authorship.
    const inner = script(reported);
    const text = inner || reported;
    let moves = false;
    if (!competing) {
      if ((!inner && /(?:^|\/)\w*sh\s+-\w*c\s/.test(reported)) || onlyLooks(reported)) return null;
      // Do not turn an escaped separator into the beginning of a different path.
      if (/[{}`]|\$\(|<<[^\r\n]*[\r\n]/.test(text)) return null;
      for (let i = 0; i + 1 < text.length; i++) if (text[i] === "\\" && ENDS.test(text[i + 1])) return null;
      // Shell quoting can hide a directory change. Simplified forms may rule out ownership, never identify a path.
      const forms = [text, text.replace(/["']/g, ""), text.replace(/\$?["']|\\/g, "")];
      const changesFolder = /(?:^|\s)(?:-[A-Za-z0-9]*C|(?:--directory|--chdir|--prefix|--work-tree|--cwd|--dir|--git-dir|-exec(?:dir)?)(?:\s|=))|(?:^|[\s;&|(])find\s/;
      if (forms.some(form => changesFolder.test(form))) return null;
      moves = forms.some(form => /(?:^|[\s;&|('"`])(?:cd|chdir|pushd|popd|set-location)(?=$|[\s;&|()<>])/i.test(form));
    }
    const command = folded(text.replaceAll("\\", "/"));
    const evidence = competing ? competingMentions(text, command) : null;
    return { ...times, ...evidence, moves, paths: argumentsByName(competing ? folded(text) : command, competing) };
  }).filter(Boolean);
  if (competing && texts.some(({ unknown }) => unknown)) return new Set(all.map(({ name }) => name));
  const own = new Set();
  for (const file of all) {
    const base = file.plain.split("/").at(-1);
    for (const { mentions, byName, paths, moves, from, to, folder: cwd } of texts) {
      if (!competing && file.now && !(file.now.changed >= from - SLACK && file.now.changed <= to + SLACK)) continue;
      const words = paths.get(base) || [];
      const candidates = competing ? [...words] : words;
      if (competing) for (const text of mentions) {
        if (!text.includes(base)) continue;
        // After a cd the literal in a script may start at any directory, even one containing spaces or brackets.
        for (let suffix = file.plain; ; suffix = suffix.slice(suffix.indexOf("/") + 1)) {
          pathsTo(text, suffix, candidates, byName && suffix === base);
          if (suffix === base) break;
        }
        pathsTo(text, root + file.plain, candidates);
        if (cwd && cwd !== folder) {
          const relative = plain(path.relative(cwd, path.join(folder, file.name)));
          if (relative && relative !== base) pathsTo(text, relative, candidates);
        }
      }
      const meant = candidates.some((given) => {
        const whole = given.startsWith("/") || /^[a-z]:\//.test(given);
        if (competing && plain(path.resolve(cwd || folder, given)) === root + file.plain) return true;
        if (whole) return given === root + file.plain;
        if (!competing && cwd !== undefined) {
          if (!cwd || !path.isAbsolute(cwd) || moves || /[$~]/.test(given) || given.split("/").includes("..")) return false;
          const relative = path.relative(folder, cwd);
          if (path.isAbsolute(relative) || relative.split(path.sep).includes("..")) return false;
          return plain(path.join(relative, given)) === file.plain;
        }
        // What stands in a variable nobody knows; the rest has to say enough.
        const rest = given.split("/").filter((part) => part && part !== ".");
        // For competing commands the matching basename may be literal, even in $OUT/routes/$id.tsx.
        const parts = competing ? rest.slice(0, -1) : rest;
        const known = rest.slice(parts.findLastIndex((part) => part === ".." || part.includes("$") || part === "~") + 1).join("/");
        if (competing) return (root + file.plain).endsWith(`/${known}`);
        // After a directory change a bare name has no preference for the chat root.
        if (known === file.plain && rest.length === known.split("/").length) return !moves;
        return file.plain.endsWith(`/${known}`) || known === file.plain ? all.filter((one) => one.plain === known || one.plain.endsWith(`/${known}`)).length === 1 : false;
      });
      if (meant) { own.add(file.name); break; }
    }
  }
  return own;
}
