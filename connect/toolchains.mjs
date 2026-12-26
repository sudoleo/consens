/**
 * Where the programs lie that work on a project, if they lie in the person's
 * own folder: nvm, Volta, pyenv, uv and many an installation by hand put them
 * there. A locked command may read nothing in that folder, so without this it
 * could not start `node` and no test of a project would run.
 *
 * What comes out may be read, never written. It is the installation a program
 * belongs to and the link it is found by, nothing beside them.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { keptBack, realFolder, within } from "./places.mjs";

const NAMES = ["node", "npm", "npx", "corepack", "pnpm", "yarn", "bun", "bunx", "deno", "python", "python3", ...[9, 10, 11, 12, 13, 14, 15].map((minor) => `python3.${minor}`), "pip", "pip3", "uv", "uvx", "poetry", "ruby", "gem", "bundle", "rake", "php", "composer", "java", "mvn", "gradle", "go", "cargo", "rustc", "rustfmt", "dart", "flutter", "dotnet"];
/** Folders of one version manager right in the person's own. Any other there holds more than programs. */
const MANAGERS = new Set([".volta", ".bun", ".deno", ".pyenv", ".rbenv", ".asdf", ".sdkman", ".rustup"]);
/** They hold what many programs keep, logins among it. */
const SHARED = [[".local"], [".local", "share"], [".local", "state"], [".config"], [".cache"], ["library"], ["library", "application support"], ["library", "caches"], ["library", "preferences"]].map((parts) => parts.join("/"));
/** What starts there is a stand-in for the program in the other folder. The first one keeps a login as well. */
const BESIDE = { ".cargo": ".rustup" };
const MOST_LINKS = 8;
/**
 * Where version managers keep every version they installed. PATH names one of
 * them at most, but a project has its own: `venv/bin/python` of uv is a link
 * in there. What the project says of it does not count, a chat can write that.
 */
const STORES = [
  ".local/share/uv/python", ".local/share/mise/installs", ".local/share/fnm/node-versions", "Library/Application Support/fnm/node-versions",
  ".nvm/versions", ".pyenv/versions", ".rbenv/versions", ".asdf/installs", ".volta/tools/image", ".rustup/toolchains", ".sdkman/candidates", ".rye/py",
];

/** Whether a file lies where no chat may work (places.mjs `blocked`). What a chat can write must not name a place for the next one to read. */
function apart(home, file) {
  const [first, second] = path.relative(home, file).toLowerCase().split(path.sep);
  return first.startsWith(".") ? first !== ".." : first === "bin" || (first === "library" && !["mobile documents", "cloudstorage"].includes(second));
}

/** The file a name leads to and every link on the way. */
function wayTo(file) {
  const way = [file];
  for (let at = file; way.length < MOST_LINKS;) {
    let to;
    try {
      to = fs.readlinkSync(at);
    } catch {
      break;
    }
    at = path.resolve(path.dirname(at), to);
    way.push(at);
  }
  try {
    way.push(fs.realpathSync.native(file));
  } catch {
    return [];
  }
  return [...new Set(way)];
}

/** The installation a program lies in: what is above its `bin`. "" where that is no place of its own. */
function installation(home, file) {
  const dir = path.dirname(file);
  if (!["bin", "shims"].includes(path.basename(dir))) return "";
  const root = path.dirname(dir);
  const parts = path.relative(home, root).toLowerCase().split(path.sep);
  const own = parts.length === 1 ? MANAGERS.has(parts[0]) : (parts[0].startsWith(".") || parts[0] === "library") && !SHARED.includes(parts.join("/"));
  return own ? root : "";
}

/** Those that are there, and no link to elsewhere. */
export function stores(home = os.homedir()) {
  const top = realFolder(home);
  return top ? STORES.map((name) => path.join(top, name)).filter((dir) => realFolder(dir) === dir) : [];
}

/** `search`: a PATH. A list of files and folders, all of them in `home`. */
export function toolchains({ home = os.homedir(), search = process.env.PATH || "" } = {}) {
  const top = realFolder(home);
  if (!top || process.platform === "win32") return [];
  const found = new Set(stores(home));
  const dirs = search.split(path.delimiter).filter((dir) => path.isAbsolute(dir));
  for (const name of NAMES) {
    const first = dirs.map((dir) => path.join(dir, name)).find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
    const way = (first ? wayTo(first) : []).filter((file) => within(top, file));
    for (const file of way.every((one) => apart(top, one)) ? way : []) {
      const root = installation(top, file);
      const beside = BESIDE[path.relative(top, file).split(path.sep)[0]];
      for (const one of [file, root, beside && path.join(top, beside)]) if (one && !keptBack(path.relative(top, one))) found.add(one);
    }
  }
  const all = [...found];
  return all.filter((one) => !all.some((other) => other !== one && within(other, one)));
}

/**
 * This PATH with the folders at its end that links in the person's own folder
 * lead to. Codex' sandbox opens what a link names, never the link: `node`
 * found by `~/.local/bin/node` alone would not start. At the end, so that no
 * name starts another program than it does for the person.
 */
export function behindLinks(search, { home = os.homedir() } = {}) {
  const open = toolchains({ home, search });
  const top = realFolder(home);
  const dirs = search.split(path.delimiter);
  const more = new Set();
  for (const link of open.filter((one) => fs.lstatSync(one, { throwIfNoEntry: false })?.isSymbolicLink())) {
    const dir = path.dirname(wayTo(link).at(-1) || "");
    if (within(top, dir) && open.some((one) => within(one, dir)) && !dirs.includes(dir)) more.add(dir);
  }
  return [...dirs, ...more].join(path.delimiter);
}
