/**
 * Whose a change in a folder is. Others work there while an answer does: the
 * person, their editor, another AI, a `git pull`. An answer's own is what it
 * edited by name (runs.mjs `edited`), and what one of its commands names and
 * changed while it ran. Everything else counts as somebody else's: a change of
 * its own that stays costs a click, one of theirs that goes costs their work.
 */
import fs from "node:fs";
import path from "node:path";

import { gitOf } from "./folder.mjs";
import { folded } from "./workspace.mjs";

/** What the provider's word about a command may be off from what the disk says. */
const SLACK = 2000;
const ENDS = /[\s"'`=<>|;&(),:[\]]/;

/** Changes with every commit, checkout, merge and pull in the repository of this folder. */
export function headOf(folder, home = "") {
  const found = gitOf(folder, home);
  if (!found) return "";
  const said = (file) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; } };
  const head = said(path.join(found.git, "HEAD")), ref = /^ref: (refs\/[^\u0000-\u001f]+)$/.exec(head)?.[1];
  const log = fs.lstatSync(path.join(found.git, "logs", "HEAD"), { throwIfNoEntry: false });
  return [head, ref && !ref.split("/").includes("..") ? said(path.join(found.common, ref)) : "", log ? `${log.size} ${log.mtimeMs}` : ""].join("\n");
}

/** The paths in a command that end in this file name. */
function pathsTo(text, base) {
  const found = [];
  for (let at = text.indexOf(base); at !== -1; at = text.indexOf(base, at + 1)) {
    const next = text[at + base.length];
    if (next && !ENDS.test(next)) continue;
    let from = at;
    while (from > 0 && !ENDS.test(text[from - 1])) from -= 1;
    const dir = text.slice(from, at);
    // "a.js" is not "extra.js".
    if (dir && !dir.endsWith("/")) continue;
    found.push(dir + base);
  }
  return found;
}

/**
 * The files of `changed` ([{name, now}], names as seen from `folder`) that these commands
 * ([{text, from, to}]) name and that changed while they ran. One that is gone has no time.
 * Where a name means several of them, it means none.
 */
export function ranOver(folder, changed, commands) {
  const plain = (name) => folded(name.split(path.sep).join("/"));
  const root = `${plain(folder)}/`;
  const all = changed.map(({ name, now }) => ({ name, now, plain: plain(name) }));
  const texts = commands.map(({ text, ...times }) => ({ ...times, text: folded(text.replaceAll("\\", "/")) }));
  const own = new Set();
  for (const file of all) {
    const base = file.plain.split("/").at(-1);
    for (const { text, from, to } of texts) {
      if (file.now && !(file.now.changed >= from - SLACK && file.now.changed <= to + SLACK)) continue;
      const meant = pathsTo(text, base).some((given) => {
        const whole = given.startsWith("/") || /^[a-z]:\//.test(given);
        if (whole) return given === root + file.plain;
        // What stands in a variable nobody knows; the rest has to say enough.
        const rest = given.split("/").filter((part) => part && part !== ".");
        const known = rest.slice(rest.findLastIndex((part) => part === ".." || part.includes("$") || part === "~") + 1).join("/");
        if (known === file.plain && rest.length === known.split("/").length) return true;
        return file.plain.endsWith(`/${known}`) || known === file.plain ? all.filter((one) => one.plain === known || one.plain.endsWith(`/${known}`)).length === 1 : false;
      });
      if (meant) { own.add(file.name); break; }
    }
  }
  return own;
}
