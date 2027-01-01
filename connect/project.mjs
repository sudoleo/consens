/**
 * Copies of a folder of the person's, and what is different in them: which
 * files somebody changed there that the project does not have, and whether the
 * project has changed at the same places. Only copies are written here, never
 * the project.
 *
 * Next to every copy lies what it began with (`base`), except for large files.
 * Without it nobody could tell who changed what, so it stays as it was for good.
 * What the project got since is noted beside it (`handled`). A chat can go on in
 * its copy after the project got something of it: then a layer over `base` says
 * what both have in common by now (`layer`), and goes again when that is undone.
 *
 * Of a project with Git the copy is a worktree (`tree`, tree.mjs): what was
 * last committed, on a branch of its own. What stands in a commit there is in
 * the project's own Git, so only what is not committed holds such a one back.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";

import { cloned, copyNew } from "./clone.mjs";
import { count, difference, join, MAX_TEXT, textOf } from "./difference.mjs";
import { made } from "./engines.mjs";
import { look as fileOf } from "./exchange.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { ignoring } from "./ignored.mjs";
import { keptBack } from "./places.mjs";
import { noSpace, privateDir, readJson, sweepUnfinished, writeJson } from "./paths.mjs";
import { hasRecovery, parts } from "./repository.mjs";
import { slug, Trees } from "./tree.mjs";
import { contentBlocks, contentOf, copyPlain, createTree, createWorkspace, folded, lodges, markOf, openNoLinks, openPlain, openWorkspace, readPlain, recoveryDir, removeWorkspace, retiredBefore, written } from "./workspace.mjs";

/** Of the project's own files. A folder with more is no project but a whole disk, and copying it would take minutes. */
const MAX_FILES = 100_000;
const AT_ONCE = 64;
/** So much of a copy nobody uses any more is kept when it goes (`setAside`). One that has more only for itself stays whole. */
export const MOST_KEPT = 300;
const KEPT_BYTES = 50 * 1024 * 1024;
export const keepWhole = rest => rest.filter(file => !file.gone).length > MOST_KEPT
  || rest.reduce((sum, file) => sum + file.bytes, 0) > KEPT_BYTES;
/** Belong to a computer and not to a project: in the copy, because programs need them, but never compared. */
const HEAVY = new Set([".git", ".hg", ".svn", "node_modules", "bower_components", "__pycache__", "venv", ".venv", "site-packages", ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".gradle", ".next", ".nuxt", ".turbo", ".cache", ".parcel-cache", "Pods", "DerivedData"]);
/** Say what a program or an agent may do from now on, so no agent takes them over. */
const PROTECTED = /^(?:\.git|git~\d+|\.gitmodules|\.githooks|\.husky|\.envrc|\.vscode|\.cursor|\.claude|\.codex|\.gemini|\.agents?|claude(?:\.local)?\.md|agents(?:\.override)?\.md|gemini\.md|\.mcp\.json)$/i;
/** What Git ignores in a folder with more than this stays out of a copy (`leftOut`). */
const SMALL_FILES = 200;
const SMALL_BYTES = 20 * 1024 * 1024;
/** Ignored as well, but a program does not start without them. */
const NEEDED = new Set(["vendor", "Carthage", ".yarn", ".pnpm-store", ".bundle", ".dart_tool", "deps", "env", ".direnv", ".terraform"]);
/** What builds and installs make, by the name of its folder. Only counts where Git ignores it. */
const REBUILT = /^(?:build|_build|\.build|dist|out|target|bin|obj|coverage|\.nyc_output|htmlcov|playwright-report|storybook-static|_site|vendor|carthage|deps|\.output|\.svelte-kit|\.vercel|\.netlify|\.expo|\.angular|\.vite|\.docusaurus|\.dart_tool|\.terraform|\.yarn|\.pnpm-store|\.bundle|\.eggs|.+\.egg-info)$/i;
/** So much of the disk stays free, whatever is copied. */
const SPARE = 1024 ** 3;
const LOOK_EVERY = 200;
/** With more files that no commit has nobody is told which the worktree lacks. */
const MOST_BEHIND = 5000;
/** macOS overlooks these letters in a name. */
const UNSEEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

export const guarded = (name) => name.split("/").some((part) => PROTECTED.test(part.normalize("NFC").replace(UNSEEN, "").replace(/[. ]+$/, "")));
/** What git goes by in a folder, however a disk lets it be written. */
const GIT = new RegExp(`^${["", "\\.", "g", "i", "t", ""].join(`${UNSEEN.source}*`)}$`, "i");

const readPart = promisify(fs.read);
const posix = (name) => name.split(path.sep).join("/");
const native = (name) => name.split("/").join(path.sep);
const problem = (code) => Object.assign(new Error(code), { code });
const runs = ({ mode }) => (mode & 0o111) !== 0;
const sameRights = (a, b) => process.platform === "win32" || runs(a) === runs(b);
/** Whether both are the same file, or both none. A large one that nobody has looked into is only the same as itself. */
function same(a, b) {
  if (a?.mode === undefined || b?.mode === undefined) return a === null && b === null;
  return Boolean(a.bytes ? b.bytes?.equals(a.bytes) : a.print && a.print === b.print) && sameRights(a, b);
}

// Git for Windows can check out CRLF even when the project still has LF.
// Compare only uniform text in the project's line endings. Mixed endings,
// binary data and the originals used for a rollback must remain byte-exact.
function joinedText(texts, checkout) {
  if (texts.includes(null)) return null;
  if (checkout) {
    const [base, mine, there] = texts;
    const uniform = (text) => !/\r(?!\n)/.test(text) && !(text.includes("\r\n") && /(?<!\r)\n/.test(text));
    if (there.includes("\n") && base.includes("\r\n") && mine.includes("\n") && texts.every(uniform)) {
      const ending = there.includes("\r\n") ? "\r\n" : "\n";
      const match = (text) => text.replace(/\r?\n/g, ending);
      return join(match(base), match(mine), there);
    }
  }
  return join(...texts);
}

/** Only these say that nothing is there, or nothing anybody may see. After any other error nobody knows, and no change may be made out of that. */
const absent = ({ code }) => ["ENOENT", "ENOTDIR"].includes(code);
const barred = ({ code }) => ["EACCES", "EPERM", "ELOOP"].includes(code);

const statOf = (folder, name) => {
  try {
    return fs.lstatSync(path.join(folder, native(name)));
  } catch (error) {
    if (absent(error) || barred(error)) return null;
    throw error;
  }
};
/** So long a worktree without a chat can be missing before nobody waits for it any more. */
const MISSED = 30 * 24 * 60 * 60_000;
/** Whether something that is no folder stands where `name` would need one. */
function blocked(folder, name) {
  for (let dir = path.posix.dirname(name); dir !== "."; dir = path.posix.dirname(dir)) if (statOf(folder, dir)?.isDirectory() === false) return true;
  return false;
}
function linkOf(folder, name) {
  try {
    return fs.readlinkSync(path.join(folder, native(name)));
  } catch (error) {
    if (absent(error) || barred(error) || error.code === "EINVAL") return null;
    throw error;
  }
}

/** At most `AT_ONCE` of them at the same time; the first failure ends it, once none is at work any more. That something of somebody else's was in the way outweighs the others. */
async function each(items, work) {
  let next = 0;
  const failed = [];
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
    while (next < items.length && !failed.length) await work(items[next++]).catch((error) => { failed.push(error); });
  }));
  if (failed.length) throw failed.find(({ code }) => code === "EEXIST") || failed[0];
}

/**
 * Every file of the project with what tells whether it changed. Links are named,
 * never followed; so is a folder nobody may look into. `repositories` gets the
 * names of those in it, `aside` the folders that are left out because an engine
 * fills them (engines.mjs); what is in it already stays out. One in which
 * `marks` knows a file is looked at all the same, for otherwise that file would
 * seem to be deleted.
 */
async function look(folder, { repositories = [], skipped, aside = new Set(), marks = null, check } = {}) {
  const files = new Map();
  let holds = null;
  const known = (name) => {
    holds ||= new Set(Object.keys(marks || {}).flatMap((file) => file.split("/").slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join("/"))));
    return holds.has(name);
  };
  let dirs = [""];
  while (dirs.length) {
    const below = [];
    await each(dirs, async (dir) => {
      check?.();
      const entries = await fs.promises.readdir(path.join(folder, dir), { withFileTypes: true }).catch((error) => {
        if (!dir || !(absent(error) || barred(error))) throw error;
        if (["EACCES", "EPERM"].includes(error.code)) files.set(posix(dir), { plain: false, shut: true, mark: "shut" });
        return [];
      });
      const found = [];
      const { again } = made(entries.map(({ name }) => name));
      for (const entry of entries) {
        const name = path.join(dir, entry.name);
        if (GIT.test(entry.name)) repositories.push(name);
        if (entry.isDirectory()) {
          if (again.has(entry.name) && !known(posix(name))) aside.add(posix(name));
          if (!heavy(entry.name) && !worktrees(name) && !aside.has(posix(name))) below.push(name);
          else if (skipped && !GIT.test(entry.name)) skipped.push(name);
        }
        else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name !== ".DS_Store" && !heavy(entry.name)) found.push(name);
      }
      if (files.size + found.length + below.length > MAX_FILES) throw problem("project_large");
      await Promise.all(found.map(async (name) => {
        const stat = await fs.promises.lstat(path.join(folder, name)).catch((error) => {
          if (absent(error)) return null;
          if (!barred(error)) throw error;
          return { shut: true };
        });
        if (stat?.shut) files.set(posix(name), { plain: false, shut: true, mark: "shut" });
        else if (stat) files.set(posix(name), { size: stat.size, mode: stat.mode & 0o777, plain: stat.isFile() && stat.nlink === 1, mark: markOf(stat) });
      }));
    });
    dirs = below;
  }
  return files;
}

/** Where a folder lies while it is being removed. */
const asideOf = (folder) => path.join(path.dirname(folder), `.${path.basename(folder)}.leaving`);
/** Whether somebody deleted what was in a worktree, and at most a program that still ran there has filled its own folder again. */
const hollow = (folder) => {
  const stat = fs.lstatSync(folder);
  return stat.isDirectory() && fs.readdirSync(folder).every((name) => name === ".DS_Store" || (HEAVY.has(name) && !/^\.(?:git|hg|svn)$/.test(name)));
};
const heavy = (name) => HEAVY.has(name) || GIT.test(name);

// A build may replace files that the initial copy already contained. Only
// treat an output folder as such when the original project ignored the folder
// itself. A rule for individual files (e.g. *.log) is not enough.
function output(name, ignored, marks) {
  if (Object.hasOwn(marks, "firebase.json") && /^(?:firebase|firestore)-debug\.log$/.test(name)) return ignored(name);
  for (let dir = path.posix.dirname(name); dir !== "."; dir = path.posix.dirname(dir)) {
    if (/^(?:build|\.build|test-results|playwright-report)$/.test(path.posix.basename(dir)) && ignored(dir, true)) return true;
  }
  return false;
}

/** Whole copies of the project that others work in. */
const WORKTREES = path.join(".claude", "worktrees");
const worktrees = (name) => name === WORKTREES;

/** Whether an ignored folder is worth leaving out: too much for a copy, and no repository somebody works in. */
async function bulky(folder) {
  const repository = (dir) => fs.lstatSync(path.join(dir, ".git"), { throwIfNoEntry: false })?.isDirectory();
  const first = await fs.promises.readdir(folder, { withFileTypes: true });
  if (repository(folder) || first.some((entry) => entry.isDirectory() && repository(path.join(folder, entry.name)))) return false;
  let count = 0, bytes = 0;
  for (const dirs = [folder]; dirs.length;) {
    const dir = dirs.pop();
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) dirs.push(file);
      else bytes += (await fs.promises.lstat(file)).size;
      if ((count += 1) > SMALL_FILES || bytes > SMALL_BYTES) return true;
    }
  }
  return false;
}

/** A skipped directory may contain work. Verify each file against the project. */
async function hasUnique(copy, root, known = [], matches = null, keepDirectory = false) {
  const { folder, project } = copy;
  let visited = 0;
  for (const dirs = [root]; dirs.length;) {
    const dir = dirs.pop();
    for (const entry of await fs.promises.readdir(path.join(folder, dir), { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (++visited % 64 === 0) await setImmediate();
      if (known.includes(file)) continue;
      if (GIT.test(entry.name)) return true;
      if (entry.isDirectory()) dirs.push(file);
      else if (!keepDirectory) {
        if (!entry.isFile() || !straight(project, file)) return true;
        const there = statOf(project, posix(file));
        if (!there?.isFile() || there.nlink !== 1 || contentOf(folder, file) !== contentOf(project, file)) return true;
        matches?.push(posix(file));
      }
    }
  }
  return false;
}

/** Copies of its own for each of the entries, file by file. */
async function copyEach(source, target, names, wanted, { check, base } = {}) {
  let dirs = [];
  const files = [];
  const put = async (name, entry) => {
    check?.();
    if (!wanted(name, entry)) return;
    // Git may release this process-local lock between readdir and copyFile.
    if (entry.isFile() && entry.name === "maintenance.lock" && /(?:^|\/)\.git\/(?:modules\/.+\/)?objects\/maintenance\.lock$/.test(posix(name))) return;
    if (entry.isDirectory()) {
      await fs.promises.mkdir(path.join(target, name));
      dirs.push(name);
    } else files.push([name, entry]);
  };
  const known = new Map((await fs.promises.readdir(source, { withFileTypes: true })).map((entry) => [entry.name, entry]));
  for (const name of names) if (known.has(name)) await put(name, known.get(name));
  while (dirs.length) {
    const now = dirs;
    dirs = [];
    await each(now, async (dir) => {
      for (const entry of await fs.promises.readdir(path.join(source, dir), { withFileTypes: true })) await put(path.join(dir, entry.name), entry);
    });
  }
  // Keep the same filters for the comparison copy and leave room for
  // cancellation and folder checks between batches.
  const share = base && process.platform === "darwin";
  const batch = share ? 1024 : files.length;
  for (let at = 0; at < files.length; at += batch) {
    const part = files.slice(at, at + batch);
    let done = [];
    if (share) {
      check();
      const pairs = part.map(([name]) => [path.join(source, name), path.join(target, name)]);
      done = await cloned(pairs, { bytes: part.reduce((total, [name]) => total + base.get(posix(name)).size, 0) });
      check();
    }
    await each(part.filter((_, index) => !done[index]), async ([name, entry]) => {
      check?.();
      const [from, to] = [path.join(source, name), path.join(target, name)];
      if (entry.isSymbolicLink()) await fs.promises.symlink(await fs.promises.readlink(from), to);
      else if (entry.isFile()) {
        await copyNew(from, to);
        const { atime, mtime } = await fs.promises.stat(from);
        await fs.promises.utimes(to, atime, mtime);
      }
    });
  }
}

/**
 * Takes every way to a repository outside of the copy out of it: a commit there
 * would be one in the person's own. It looks at the copy itself, in every
 * folder, for programs in node_modules follow such a file as well. `mine` throws
 * once another folder lies in the place of the copy.
 */
async function cutOff(folder, mine) {
  const repositories = [];
  let dirs = [""];
  while (dirs.length) {
    const below = [];
    await each(dirs, async (dir) => {
      for (const entry of await fs.promises.readdir(path.join(folder, dir), { withFileTypes: true }).catch((error) => {
        if (absent(error) || barred(error)) return [];
        throw error;
      })) {
        const name = path.join(dir, entry.name);
        if (GIT.test(entry.name)) {
          const own = ownRepository(folder, name);
          mine();
          if (own) repositories.push(name);
          else if (straight(folder, name)) await fs.promises.rm(path.join(folder, name), { recursive: true, force: true });
        } else if (entry.isDirectory()) below.push(name);
      }
    });
    dirs = below;
  }
  return repositories;
}

/** No folder on the way to it is a link that leads somewhere else. */
function straight(folder, name) {
  const dir = path.dirname(path.join(folder, name));
  return fs.realpathSync(dir) === dir;
}

/** A submodule's `.git` names a folder of the copied repository, that of a worktree one of the person's. */
function ownRepository(folder, name) {
  const real = (dir, target) => {
    const full = fs.realpathSync(path.resolve(dir, target));
    if (!full.startsWith(folder + path.sep)) throw new Error("outside");
    return full;
  };
  const said = (file) => (fs.statSync(file).size <= 4096 ? fs.readFileSync(file, "utf8") : "");
  try {
    let dir = real(folder, name);
    if (!fs.statSync(dir).isDirectory()) {
      const [, target = ""] = /^gitdir: (.+?)\s*$/.exec(said(dir)) || [];
      if (!target || dir !== path.join(folder, name)) return false;
      dir = real(path.dirname(dir), target);
    }
    if (fs.existsSync(path.join(dir, "commondir"))) dir = real(dir, said(path.join(dir, "commondir")).trim());
    // Of another working folder git would write into that one.
    for (const config of ["config", "config.worktree"].map((part) => path.join(dir, part)).filter((file) => fs.existsSync(file))) {
      for (const [, tree] of fs.readFileSync(config, "utf8").matchAll(/^[ \t]*(?:\[[^\]\n]*\][ \t]*)?worktree[ \t]*=[ \t]*"?(.+?)"?[ \t\r]*$/gim)) real(dir, tree);
    }
    for (const part of ["HEAD", "refs", "objects", "config"]) if (fs.lstatSync(path.join(dir, part), { throwIfNoEntry: false })?.isSymbolicLink()) real(dir, part);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where the repositories in a copy stand, in a word. What was committed, staged
 * or stashed there can be all that is left of some work, and each of it leaves
 * an object behind, also after a reset. The index alone says nothing: git
 * writes it anew when somebody only looks. Nor does its log, but a branch can
 * have such a name. Whether a hook may run and where a link leads count too.
 */
function standing(folder, repositories) {
  const hash = createHash("sha256");
  const add = (name, only, refs = false) => {
    const file = path.join(folder, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      for (const entry of fs.readdirSync(file).sort()) if (refs || !["index", "logs"].includes(entry)) add(path.join(name, entry), only || (!refs && entry === "objects"), refs || entry === "refs");
    } else if (stat?.isSymbolicLink()) hash.update(`${name} ${fs.readlinkSync(file)}\n`);
    else if (stat) hash.update(`${name}${runs(stat) ? " runs" : ""}\n`).update(only || !stat.isFile() || stat.size > MAX_TEXT ? String(stat.size) : fs.readFileSync(file));
  };
  for (const name of [...repositories].sort()) add(name, false);
  return hash.digest("hex");
}

const linkTarget = (file, stat) => stat.isSymbolicLink() ? fs.readlinkSync(file, { encoding: "buffer" }) : null;

function fingerprint(name, stat, target) {
  const record = JSON.stringify(stat.isDirectory()
    ? [name, "dir", String(stat.ino), String(stat.mode)]
    : [name, String(stat.ino), String(stat.mode), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]);
  return target ? Buffer.concat([Buffer.from(record), target]) : record;
}

/**
 * A discard includes even what the file comparison omits. Keep only a digest
 * of the names, disk identities and contents. A link counts in its own right. Never accept a partial traversal.
 */
function* scan(folder, roots = [""], indexes = new Set(), repositories = null, { entries, sums } = {}) {
  const hash = createHash("sha256");
  const index = createHash("sha256");
  let count = 0, size = 0;
  const start = new Set(roots);
  const todo = [...start].sort();
  while (todo.length) {
    const name = todo.pop();
    const file = path.join(folder, name);
    if (name && start.has(name) && (!file.startsWith(folder + path.sep) || !straight(folder, name))) throw problem("folder_gone");
    const stat = fs.lstatSync(file, { bigint: true });
    if (name) {
      const link = linkTarget(file, stat);
      const record = fingerprint(name, stat, link);
      const target = indexes.has(name) && stat.isFile() ? index : hash;
      target.update(record);
      const bytes = stat.isFile() ? yield* contentBlocks(folder, name) : "";
      if (bytes) {
        target.update(bytes);
        size += Number(stat.size);
        if (sums && sums.size < MAX_FILES) sums.set(posix(name), bytes);
      }
      if (entries) entries.push({ name, record, bytes, directory: stat.isDirectory(), linked: stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1n) });
    } else if (!stat.isDirectory()) throw problem("folder_gone");
    if (stat.isDirectory()) {
      if (fs.realpathSync(file) !== file) throw problem("folder_gone");
      for (const entry of fs.readdirSync(file).sort()) {
        if (entry.includes("\ufffd")) throw problem("unreadable");
        const child = path.join(name, entry);
        if (repositories && GIT.test(entry)) {
          if (!repositories.has(child)) throw problem("changed");
        } else todo.push(child);
      }
    }
    if (++count % 48 === 0) yield;
  }
  return { tree: hash.digest("hex"), index: index.digest("hex"), bytes: size };
}

async function treeState(...args) {
  const steps = scan(...args);
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return step.value;
    await setImmediate();
  }
}

/** Only the bounded set of files in a Rest folder is checked synchronously. */
function currentTree(folder) {
  const steps = scan(folder);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value.tree;
}

const sameFiles = (again, now) => again.size === now.size && [...again].every(([name, { mark }]) => now.get(name)?.mark === mark);
const always = () => true;
/** A disk that does not say so has room until it refuses. */
function freeAt(dir) {
  try {
    const { bavail, bsize } = fs.statfsSync(dir);
    return bavail * bsize;
  } catch {
    return Infinity;
  }
}
const full = () => Object.assign(new Error("disk"), { code: "ENOSPC" });

/** How far each repository's own record of what was done in it reaches. */
function logsOf(folder, repositories) {
  return Object.fromEntries(repositories.map((name) => [posix(name), statOf(folder, posix(path.join(name, "logs", "HEAD")))?.size || 0]));
}
/** The newest layer that knows this file. */
const layerOf = ({ layers = [] }, name) => layers.findLast(({ files, off }) => Object.hasOwn(files, name) && !off.includes(name));
/** What tells of each file whether somebody has touched it since `base` was the same. */
function marksOf(copy) {
  if (!copy.layers?.length) return copy.marks;
  const marks = { ...copy.marks };
  for (const { files, off } of copy.layers) for (const [name, { mark, gone }] of Object.entries(files)) {
    if (off.includes(name)) continue;
    if (gone) delete marks[name];
    else marks[name] = mark;
  }
  return marks;
}

const textIn = (file) => (file === null ? "" : file.bytes ? textOf(file.bytes) : null);
/** A version in a word: what is in it and whether it may run, not when it was written. */
const stateOf = (file) => (file && typeof file === "object" ? `${runs(file)} ${file.print || createHash("sha256").update(file.bytes).digest("hex")}` : String(file));

const restOf = ({ folder }, files) => files.map(({ name, mine }) => ({ name, gone: mine === null, bytes: mine === null ? 0 : statOf(folder, name)?.size ?? 0 }));
const markAt = (folder, name) => {
  const stat = statOf(folder, name);
  return stat?.isFile() ? contentOf(folder, native(name)) : stat ? markOf(stat) : "";
};

/** The name of the list beside files that are kept, which none of them may have. */
function unused(names) {
  const taken = new Set(names.map((name) => folded(name.split("/")[0])));
  for (let at = 1; ; at += 1) {
    const name = `deleted-files${at === 1 ? "" : `-${at}`}.txt`;
    if (!taken.has(folded(name))) return name;
  }
}

export class Copies {
  /** `dir`: where the beginnings are kept, private to this program. `files`: where folders for work are (~/consens). */
  constructor({ dir, files, log = () => {}, free = freeAt, clone = cloned, repository, worktrees = true }) {
    Object.assign(this, { dir: fs.realpathSync(privateDir(dir)), files, log, free, clone, repository, worktrees, trees: repository ? new Trees(repository) : null, nexts: new Map() });
  }

  /** Whether the disk has room for one more copy. */
  roomy() { return this.free(this.dir) > SPARE; }

  path(id, ...rest) {
    if (!/^[0-9a-f]{16}$/.test(id)) throw problem("copy_unknown");
    return path.join(this.dir, id, ...rest);
  }

  /**
   * A folder with everything the project has right now. Throws `project_large`
   * for one that is too much to copy, `cancelled` as soon as `over` says that
   * nobody waits for it any more, and `folder_gone` when another folder has
   * come to its place or to that of the copy: nothing of that one may reach a
   * model, or be changed. Of a project with Git it is a worktree, wherever it
   * can have one. `resume` is one that went, to go on with (`unsaved`), and
   * `base` a branch to begin with instead of the one the project is on. With
   * `carry` it begins with just what the project has, also what nobody has
   * committed there.
   */
  async make(project, title, over = () => false, authorized = () => true, { resume = null, carry = false, base = "", main = false } = {}) {
    const check = () => { if (over()) throw problem("cancelled"); };
    check();
    const source = fs.realpathSync(project);
    const at = identityOf(source);
    const on = () => {
      check();
      if (!this.here({ project: source, at })) throw problem("folder_gone");
    };
    const root = path.resolve(this.files);
    if (`${root}${path.sep}`.startsWith(source + path.sep)) throw problem("project_large");
    const planted = this.worktrees ? await this.plant({ source, at, title, resume, carry, base, main }, { over, on, authorized }) : null;
    if (planted) return planted;
    // Somebody chose a branch, and a copy of the project would begin with another one without a word.
    if (base) throw problem("base_unfit");
    const left = await this.leftOut(source);
    const files = await look(source, { aside: new Set(left) });
    on();
    // The full check can read a large copy.json. Keep it outside the per-file loop.
    if (!authorized()) throw problem("cancelled");
    const id = randomBytes(8).toString("hex");
    privateDir(this.path(id));
    const folder = createWorkspace(this.files, title);
    // Written down first: should this program die in between, `tidy` finds what is half there.
    const copy = { id, project: source, at, folder, made: identityOf(folder), root: identityOf(path.dirname(folder)), left, large: {}, marks: {}, handled: {} };
    this.save(copy);
    const mine = () => { if (!sameFolder(copy.made, identityOf(folder))) throw problem("folder_gone"); };
    let entries = 0;
    const both = () => {
      on();
      mine();
      if ((entries += 1) % LOOK_EVERY === 0 && !this.roomy()) throw full();
      return true;
    };
    try {
      if (!this.roomy()) throw full();
      // Each entry goes over in one piece, except a folder that holds something which stays out.
      const out = new Set([WORKTREES, ...left.map(native)]);
      const split = new Set([...out].flatMap((name) => name.split(path.sep).slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join(path.sep))));
      const names = [], opened = [];
      const steady = () => {
        both();
        // What lies in a folder is only the project's while no link has come to its place.
        for (const [dir, was] of opened) if (!sameFolder(was, identityOf(dir)) || fs.realpathSync(dir) !== dir) throw problem("folder_gone");
      };
      for (const dirs = [""]; dirs.length;) {
        const dir = dirs.pop();
        for (const entry of fs.readdirSync(path.join(source, dir), { withFileTypes: true })) {
          const name = path.join(dir, entry.name);
          if (out.has(name)) continue;
          if (entry.isDirectory() && split.has(name)) {
            both();
            const from = path.join(source, name);
            opened.push([from, identityOf(from)]);
            fs.mkdirSync(path.join(folder, name), { mode: (fs.lstatSync(from).mode & 0o777) | 0o700 });
            dirs.push(name);
          } else names.push(name);
        }
      }
      steady();
      const whole = await this.clone(names.map((name) => [path.join(source, name), path.join(folder, name)]), { whole: true });
      steady();
      const rest = new Map();
      for (const name of names.filter((_, index) => !whole[index])) {
        const dir = path.dirname(name);
        if (!rest.has(dir)) rest.set(dir, []);
        rest.get(dir).push(path.basename(name));
      }
      for (const [dir, some] of rest) await copyEach(path.join(source, dir), path.join(folder, dir), some, both);
      steady();
      // No callback may exchange the folder while unlink or recursive Git removal is still in flight.
      const [links, apart] = await Promise.allSettled([this.unlink(copy, files, mine), cutOff(folder, mine)]);
      for (const { reason } of [links, apart]) if (reason) throw reason;
      both();
      const compared = await this.begin(copy, files, () => { check(); mine(); });
      both();
      const initial = await this.initial(copy, apart.value).catch(() => null);
      both();
      // From here on somebody can work in it, so it only goes when this program is told to (`leaving`).
      this.save({ ...copy, ready: true, initial, git: standing(folder, compared), logs: logsOf(folder, compared) });
      return { id, folder, made: copy.made };
    } catch (error) {
      // Somebody else put a file there already, so it is not this program's alone: also not for `tidy`, should this program die now.
      const theirs = error.code === "EEXIST";
      try {
        if (theirs) this.save({ ...copy, ready: true });
      } catch { /* on a full disk what is written down about it can still go */ }
      await this.sweep(id, theirs ? null : copy);
      throw error;
    }
  }

  /** A worktree of the project, or null where it can have none and gets a copy instead. */
  async plant({ source, at, title, resume, carry, base, main }, { over, on, authorized }) {
    const given = ({ code }) => ["cancelled", "folder_gone", "base_gone", "base_unfit", "EEXIST"].includes(code) || noSpace({ code });
    const failed = (error) => {
      if (given(error)) throw error;
      this.log("tree_failed", { error: error.exit ?? error.code ?? error.name });
      return null;
    };
    const wish = base || resume?.from?.base || "";
    const fit = await this.trees?.fit(source).catch(failed);
    on();
    if (!fit) return null;
    // An answer beside others begins with what the chat has, and that need not be what a server has.
    // A chat that branches off begins with just the commits it has seen, also where their branch has moved on or is gone.
    const seen = !base && await this.trees.has(fit.common, resume?.from?.commit) ? resume.from.commit : "";
    let missed = false;
    const from = seen ? { commit: seen, ref: wish ? `refs/heads/${wish}` : "", name: "", lacks: 0 } : carry ? { commit: fit.commit, ref: "", name: "", lacks: 0 } : await this.trees.from(fit, { base: wish, main, over })
      // One the chat began with once can be gone by now, deleted after a merge for example. One that was chosen just now is told of.
      .catch((error) => {
        if (error.code !== "base_gone" || base) throw error;
        missed = true;
        return this.trees.from(fit, { main, over });
      }).catch(failed);
    on();
    if (!from) return null;
    const begins = { there: fit.commit, from: { ref: from.ref, name: resume?.from?.into || from.name, ...(resume?.from?.into ? { into: resume.from.into } : {}), ...(from.lacks ? { lacks: from.lacks } : {}), ...(from.far && !resume?.from?.into ? { far: from.far } : {}), ...(wish && !missed ? { base: wish } : {}), ...(seen ? { commit: seen } : {}) } };
    if (!authorized()) throw problem("cancelled");
    if (!this.roomy()) throw full();
    const id = randomBytes(8).toString("hex");
    privateDir(this.path(id));
    let copy = null;
    try {
      const folder = createTree(this.files, source, slug(title), resume?.name);
      if (path.basename(folder) === resume?.name) this.nexts.set(folder, identityOf(folder));
      copy = { id, project: source, at, folder, made: identityOf(folder), root: identityOf(this.files), tree: { common: fit.common, at: identityOf(fit.common), ...begins }, left: [], large: {}, marks: {}, handled: {} };
      this.save(copy);
      const both = () => {
        on();
        if (!sameFolder(copy.made, identityOf(folder))) throw problem("folder_gone");
      };
      copy.tree = await this.trees.add({ ...fit, commit: from.commit }, folder, { title, id, resume, over, on: (tree) => {
        both();
        if (fs.readdirSync(folder).length) throw problem("EEXIST");
        copy.tree = { ...copy.tree, ...tree };
        this.save(copy);
      } });
      // One that goes on where it stood still lacks what the project got since it first began.
      Object.assign(copy.tree, { at: identityOf(fit.common), ...begins, ...(copy.tree.base || !resume?.there ? {} : { there: resume.there }) });
      both();
      const { open: behind = null, nested } = await this.trees.apart(source, fit.commit) || {};
      copy.behind = behind && behind.length <= MOST_BEHIND ? Object.fromEntries(behind.map((name) => [name, markAt(source, name)])) : null;
      if (carry) {
        if (!copy.behind || nested) throw problem("worktree");
        for (const name of behind) {
          both();
          await this.carry(source, folder, name);
        }
        copy.behind = {};
      }
      const compared = await this.begin(copy, new Map(), both);
      // From here on somebody can work in it, so it only goes when this program is told to (`leaving`).
      const { keep: _keep, ...tree } = copy.tree;
      this.save({ ...copy, tree, ready: true, fresh: true, initial: { known: compared }, git: standing(folder, compared), logs: {} });
      return { id, folder, made: copy.made, tree: { ...tree } };
    } catch (error) {
      // Somebody else put a file there already, so it is not this program's alone.
      if (copy && error.code === "EEXIST") this.save({ ...copy, ready: true });
      await this.sweep(id, error.code === "EEXIST" ? null : copy);
      if (given(error)) throw error;
      this.log("tree_failed", { error: error.exit ?? error.code ?? error.name });
      return null;
    }
  }

  /** What a worktree of this project can begin with (tree.mjs `branches`), or null where it gets a copy. */
  async branches(project) {
    const source = fs.realpathSync(project), fit = this.worktrees && await this.trees?.fit(source).catch(() => null);
    return fit ? this.trees.branches(fit) : null;
  }

  /** Brings one file of the project into a new worktree as it is now. Whatever is odd about it throws, and then there is a copy instead. */
  async carry(source, folder, name) {
    const [from, to] = [source, folder].map((root) => path.join(root, native(name))), stat = statOf(source, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (!straight(folder, native(name)) || !straight(source, native(name))) throw problem("worktree");
    if (statOf(folder, name)) fs.unlinkSync(to);
    if (stat?.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
    else if (stat) {
      await copyPlain(source, native(name), to, Infinity);
      fs.chmodSync(to, stat.mode & 0o777);
    }
  }

  /**
   * The folders of a project with Git that its copy does without: Git ignores
   * all of it, and it is more than a few files. That is what a new worktree
   * would not have either. What programs and agents need to run comes along,
   * and so does a small folder, which can hold settings. Where Git cannot say
   * it, nothing is left out.
   */
  async leftOut(source) {
    const found = await this.repository?.ignored(source).catch(() => null) || [];
    const left = [], slow = new Map();
    let spelled;
    for (const name of found) {
      const own = path.posix.basename(name), folder = path.join(source, native(name)), dir = path.dirname(folder);
      if (name.split("/").some((part) => heavy(part) || NEEDED.has(part)) || (guarded(name) && own !== "worktrees") || worktrees(native(name))) continue;
      try {
        // Under another spelling than that of the disk it would not be found again, and through a link it is none of the project's.
        spelled ??= fs.realpathSync.native(source);
        if (path.relative(spelled, fs.realpathSync.native(folder)) !== native(name)) continue;
        if (!slow.has(dir)) slow.set(dir, made(fs.readdirSync(dir)).slow);
        if (slow.get(dir).has(own) || fs.existsSync(path.join(folder, "pyvenv.cfg"))) continue;
        if (await bulky(folder)) left.push(name);
      } catch { /* It changes right now or nobody may read it: treated like any other folder. */ }
    }
    return left;
  }

  async unlink({ folder }, files, mine) {
    // A second name may be that of a file from elsewhere, which is none of the project's.
    await each([...files].filter(([, { plain }]) => !plain), async ([name]) => {
      const file = path.join(folder, native(name));
      // A folder that became a link before it was copied leads out of the copy.
      if (!statOf(folder, name)?.isFile() || !straight(folder, native(name))) return;
      mine();
      await fs.promises.unlink(file);
    });
  }

  /** Notes what the copy began with. Resolves to its repositories. `files`: the project, looked at before it was copied. */
  async begin(copy, files, check) {
    const { id, folder } = copy;
    const repositories = [];
    const aside = new Set();
    const own = await look(folder, { repositories, aside, check });
    // Kept, for what tells such a folder can be gone from the copy later.
    copy.aside = [...aside];
    fs.mkdirSync(this.path(id, "base"));
    const small = ({ size, plain }) => plain && size <= MAX_TEXT;
    await copyEach(folder, this.path(id, "base"), fs.readdirSync(folder), (name, entry) => {
      return entry.isDirectory() ? !heavy(entry.name) && !worktrees(name) && !aside.has(posix(name)) : entry.isFile() && small(own.get(posix(name)) || {});
    }, { check, base: own });
    let done = 0;
    for (const [name, file] of own) {
      if (++done % 64 === 0) await setImmediate();
      copy.marks[name] = file.plain && small(file) ? contentOf(this.path(id, "base"), native(name)) + ":" + runs(file) : file.mark;
      if (file.plain && !small(file)) {
        const print = contentOf(folder, native(name));
        copy.marks[name] = print + ":" + runs(file);
        copy.large[name] = { mode: file.mode, print, mark: files.get(name)?.mark || "" };
      }
    }
    return repositories;
  }

  /** The actual repositories in the copy, after links out of it were removed. */
  async initial(copy, known) {
    const { folder } = copy;
    const staged = known.length && this.repository ? await this.repository.indexState(folder, known).catch(() => null) : null;
    const modules = staged?.modules || known
      .filter(name => path.dirname(name) !== "." && !fs.lstatSync(path.join(folder, name)).isDirectory())
      .map(name => path.dirname(name));
    const indexes = staged?.indexes || [];
    const raw = await treeState(folder, known, new Set(indexes));
    // A submodule can hold work under .venv etc. With no readable index
    // we cannot identify its roots, so include all otherwise skipped files.
    const extra = await this.moduleState(copy, known, modules, !staged);
    return { ...raw, known, entries: staged?.entries, indexes, modules, extra };
  }

  async moduleState(copy, known, modules, unknown) {
    if (!known.length) return "";
    const roots = [];
    if (unknown) {
      await look(copy.folder, { skipped: roots, aside: new Set(copy.aside), marks: copy.marks });
    }
    for (const name of modules) {
      const file = path.join(copy.folder, name);
      if (fs.lstatSync(file, { throwIfNoEntry: false })) roots.push(name);
    }
    return (await treeState(copy.folder, roots)).tree;
  }

  /** A choice of answer does not prove that the others have no unique files. */
  async inherited(copy, proof) {
    const { initial, folder } = copy;
    if (!initial || !copy.answer) return false;
    // What was committed stays on its branch.
    if (copy.tree) {
      const lost = await this.unsaved(copy.id, always, true, true);
      if (lost.git || lost.files || copy.answer !== (await treeState(folder, [""], new Set(), new Set(initial.known))).tree) return false;
      proof.matches = lost.matches;
      proof.snapshot = lost.snapshot;
      return true;
    }
    const { known } = initial;
    const other = copy.chosen && this.get(copy.chosen);
    if (other && (other.project !== copy.project || other.at !== copy.at || other.going || other.id === copy.id)) return false;
    if (await hasUnique(other ? { folder, project: other.folder } : copy, "", known, proof.matches).catch(() => true)) return false;
    if (other && !this.ours(other)) return false;
    const extra = await this.moduleState(copy, known, initial.modules, !initial.entries);
    if (extra !== initial.extra) return false;
    const indexes = new Set(initial.indexes);
    const raw = await treeState(folder, known, indexes);
    if (raw.tree !== initial.tree) return false;
    if (raw.index === initial.index) return copy.answer === (await treeState(folder, [""], new Set(), new Set(known))).tree;
    if (!initial.entries || !this.repository) return false;
    const staged = await this.repository.indexState(folder, known);
    if (staged?.entries !== initial.entries) return false;
    const last = await treeState(folder, known, indexes);
    return last.tree === raw.tree && last.index === raw.index && copy.answer === (await treeState(folder, [""], new Set(), new Set(known))).tree;
  }

  /** The folder this is a copy of still lies where it did. */
  here({ project, at }) {
    return sameFolder(at, identityOf(project));
  }

  /** Whether what a copy that goes belongs to is still there. Of a worktree that is the repository: its project can have been one itself and be gone. */
  stands(copy) {
    return copy.tree?.at ? sameFolder(copy.tree.at, identityOf(copy.tree.common)) : this.here(copy);
  }

  /** The folder is still the one made for this copy, whatever its name says. */
  ours({ folder, made }) {
    return openWorkspace(this.files, folder) && sameFolder(made, identityOf(folder));
  }

  /** Only a missing directory on a known volume is a candidate. An unreadable
   * folder, a link and an interrupted removal all have to stay attached. */
  absent({ twin, folder, folder_at: at }, project) {
    try {
      const copy = readJson(this.path(twin.id, "copy.json"));
      if (!copy?.ready || copy.going || copy.id !== twin.id || copy.folder !== twin.folder || copy.made !== twin.at) return null;
      if (copy.project !== project || !this.here(copy)) return null;
      const root = fs.realpathSync(this.files);
      if (!lodges(root, copy.folder)) return null;
      // Older records have only the chat's own attachment folder as a witness.
      if (copy.root ? !sameFolder(copy.root, identityOf(root)) : !at || !openWorkspace(root, folder, at)) return null;
      if (fs.lstatSync(asideOf(copy.folder), { throwIfNoEntry: false })) return null;
      // The next one stands at the same place, and while it is made the old one is as gone as before.
      const next = this.nexts.get(copy.folder);
      if (fs.lstatSync(copy.folder, { throwIfNoEntry: false }) && (!next || !sameFolder(next, identityOf(copy.folder))) && !(copy.tree && hollow(copy.folder))) return null;
      return copy;
    } catch {
      return null;
    }
  }

  /** The project a copy was made of, "" where nothing is known of it. */
  projectOf(id) { return readJson(this.path(id, "copy.json"))?.project || ""; }

  save(copy) {
    writeJson(this.path(copy.id, "copy.json"), copy);
  }

  get(id) {
    const copy = readJson(this.path(id, "copy.json"));
    if (!copy?.ready || copy.id !== id || !this.ours(copy)) throw problem("copy_unknown");
    return copy;
  }

  /** The files of the copy as they are now, without the folders that were left out when it was made. */
  async look(copy, repositories = [], skipped, sums) {
    const marks = marksOf(copy);
    const files = await look(copy.folder, { repositories, skipped, aside: new Set([...copy.aside || [], ...await this.generated(copy, marks)]), marks });
    let done = 0;
    for (const [name, file] of files) {
      if (++done % 64 === 0) await setImmediate();
      if (!file.plain) continue;
      try {
        const sum = sums?.get(name) || (file.size > 1024 * 1024 ? await this.print(copy.folder, name, file.mark) : contentOf(copy.folder, native(name)));
        file.mark = sum + ":" + runs(file);
      }
      catch { file.shut = true; file.mark = "shut"; }
    }
    return files;
  }

  /** Folders in a worktree that Git ignores and that a build or an install fills again: no worktree begins with one, and nobody misses it. Any other ignored one counts, for it can hold what took somebody hours. */
  async generated(copy, marks) {
    const found = copy.tree ? await this.repository.ignored(copy.folder).catch(() => null) || [] : [];
    const made = [];
    for (const name of found) {
      if (Object.keys(marks).some((file) => file.startsWith(`${name}/`))) continue;
      const folder = path.join(copy.folder, native(name));
      // A few pictures there can be drafts somebody still wants to see, a whole run of tests is none.
      const run = path.posix.basename(name) === "test-results" && (fs.readdirSync(folder).every((one) => one === ".last-run.json") || await bulky(folder).catch(() => false));
      if (run || REBUILT.test(path.posix.basename(name))) made.push(name);
    }
    return made;
  }

  /**
   * Only a warning, never a reason to update either folder or to grant access.
   * Start on the project side so a file untouched in the copy counts too.
   * A difference confined to the copy is the work to be tested.
   */
  async projectChange(copy, may) {
    const check = () => {
      if (!may() || !this.here(copy) || !this.ours(copy)) throw problem("folder_gone");
    };
    check();
    const marks = marksOf(copy);
    // A file from there that both have by now is compared like any other.
    const shared = new Set(copy.left?.length ? Object.keys(marks).flatMap((name) => name.split("/").slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join("/"))) : []);
    const left = (copy.left || []).filter((dir) => !shared.has(dir));
    const apart = copy.tree ? await this.apart(copy) : null;
    if (copy.tree && !apart) return "unchecked";
    const files = apart || await look(copy.project, { aside: new Set([...copy.aside || [], ...left]), marks, check });
    const ignored = ignoring((name) => {
      const file = this.base(copy, name);
      return file?.bytes ? textOf(file.bytes) || "" : "";
    });
    let count = 0, uncertain = false;
    for (const name of apart ? apart.keys() : new Set([...Object.keys(marks), ...files.keys()])) {
      if (count++ % LOOK_EVERY === 0) {
        await setImmediate();
        check();
      }
      const entry = files.get(name);
      if (keptBack(name) || (!Object.hasOwn(marks, name) && ignored(name))) continue;
      if (entry?.shut) { uncertain = true; continue; }
      const base = this.base(copy, name);
      if (base === "other") continue;
      if (entry && !entry.plain) {
        if (base) uncertain = true;
        continue;
      }
      const there = entry ? await this.version(copy.project, name) : null;
      if (entry && (!there?.mark || there.mark !== entry.mark)) { uncertain = true; continue; }
      if (same(base, there)) continue;
      const mine = await this.version(copy.folder, name);
      if (same(mine, there)) continue;
      if ((mine !== null && !mine.mark) || (mine?.large && there?.large)) { uncertain = true; continue; }
      check();
      return "changed";
    }
    check();
    return uncertain ? "unchecked" : "";
  }

  /** The files of the project that are not as the worktree began, and were not like this even then: name to what `look` says of one, or undefined where it is gone. */
  async apart({ project, tree, behind }) {
    const found = behind && await this.trees.apart(project, tree.there || tree.commit);
    return found && new Map([...new Set([...found.open, ...found.since])].filter((name) => behind[name] !== markAt(project, name)).map((name) => {
      const stat = statOf(project, name);
      return [name, stat ? { plain: stat.isFile() && stat.nlink === 1, mark: markOf(stat) } : undefined];
    }));
  }

  /** What both had in common last: like `version`, or "other" for what was no file to read even then. */
  base(copy, name) {
    const layer = layerOf(copy, name);
    if (layer) {
      const { large, gone } = layer.files[name];
      return large ? { large: true, ...large } : gone ? null : readPlain(this.path(copy.id, `layer-${layer.id}`), native(name), MAX_TEXT) || "other";
    }
    if (Object.hasOwn(copy.large, name)) return { large: true, ...copy.large[name] };
    const file = readPlain(this.path(copy.id, "base"), native(name), MAX_TEXT);
    return file?.bytes ? file : Object.hasOwn(copy.marks, name) ? "other" : null;
  }

  /** A file of the project as it was when the copy was made, and as it is now, both without `bytes` where they are too large (`limit` for that of now). */
  versions(id, name, limit) {
    const copy = this.get(id);
    return { base: this.base(copy, name), now: readPlain(copy.project, native(name), limit) };
  }

  /** A file as it is now. Of a large one `print` stands for its content, so that it never has to be in memory. */
  async version(folder, name) {
    const file = readPlain(folder, native(name), MAX_TEXT);
    return file?.large ? { ...file, print: await this.print(folder, name, file.mark) } : file;
  }

  async print(folder, name, mark) {
    const hash = createHash("sha256");
    let handle;
    try {
      handle = openPlain(folder, native(name));
      const part = Buffer.allocUnsafe(1024 * 1024);
      for (let got, at = 0; (got = (await readPart(handle, part, 0, part.length, at)).bytesRead) > 0 && markOf(fs.fstatSync(handle)) === mark; at += got) hash.update(part.subarray(0, got));
      if (markOf(fs.fstatSync(handle)) !== mark) throw new Error("changed");
    } catch {
      // Somebody is at it right now. Equal to nothing, so nobody decides on it.
      return randomBytes(16).toString("hex");
    } finally {
      if (handle !== undefined) fs.closeSync(handle);
    }
    return hash.digest("hex");
  }

  /**
   * What the copy has that the project does not, and what can become of it:
   * `how` is "take" (nobody else touched it), "join" (both did, at different
   * places), "clash", or "unreadable" for a link, a file with a second name and
   * one nobody may read. `both`: what the project has just like this. `past`:
   * what it got before (`handled`) and has another version of by now, or none:
   * nothing to bring over again, but the copy may be the only place that has it.
   * `now`: the files of the copy, as they were looked at.
   *
   * `may` says whether the project may be looked at right now. Where not, the
   * copy is compared with its own beginning (`closed`).
   */
  async changed(copy, may = always, inventory = {}) {
    const marks = marksOf(copy);
    const open = () => may() && this.here(copy);
    const now = inventory.preview || await this.look(copy, inventory.repositories, inventory.skipped, inventory.sums);
    const rules = ignoring((name) => {
      const file = this.base(copy, name);
      return file?.bytes ? textOf(file.bytes) || "" : "";
    });
    // Git can also ignore by rules outside of the project's files.
    const left = copy.left || [];
    const ignored = (name, folder) => left.some((dir) => name === dir || name.startsWith(`${dir}/`)) || rules(name, folder);
    const gone = new Set(Object.keys(marks).filter((name) => !now.has(name)));
    const names = [...now].filter(([name, { mark }]) => !Object.hasOwn(marks, name) || marks[name] !== mark).map(([name]) => name);
    // Where a disk takes `a` and `A` for one name, a file that got the other one is still that file.
    let endings;
    const converts = async name => (endings ??= await this.trees.converts(copy.folder, copy.project, names)).has(name);
    const before = new Map([...gone].map((name) => [folded(name), name]));
    const respelled = new Map();
    for (const name of names) {
      const was = before.get(folded(name));
      if (!was || Object.hasOwn(marks, name) || !statOf(copy.folder, was)) continue;
      respelled.set(name, was);
      gone.delete(was);
    }
    const found = [];
    const both = [];
    const past = [];
    const aside = [];
    let done = 0;
    for (const name of [...names, ...gone].sort()) {
      if (++done % 48 === 0) await setImmediate();
      const was = respelled.get(name) || name;
      const base = this.base(copy, was);
      const file = now.get(name)?.shut ? "other" : await this.version(copy.folder, name);
      const mine = file === "folder" ? null : file;
      if (was === name && same(base, mine)) {
        // A legacy mark describes the inode. The base comparison has just
        // established which of those files have unchanged bytes.
        inventory.unchanged?.add(name);
        continue;
      }
      const closed = !open();
      const there = closed ? base : await this.version(copy.project, was);
      const called = closed ? was : posix(written(copy.project, native(was)));
      const one = { name, was, kind: mine === null ? "deleted" : base ? "changed" : "added", base, mine, there, spelled: called === name, ...(closed ? { closed } : {}) };
      // Where a file went and a folder came, both can have that by now.
      // One that is new on both sides is only the same under the same spelling.
      const alike = one.spelled || (was === name && Boolean(base));
      if ((same(mine, there) || (file === "folder" && there === file)) && alike) {
        both.push(one);
        continue;
      }
      if (copy.handled[name] === stateOf(mine) && (closed || !same(base, there))) {
        past.push(one);
        continue;
      }
      if (!closed && mine === "other" && linkOf(copy.folder, name) !== null && linkOf(copy.folder, name) === linkOf(copy.project, name)) continue;
      // A file where the other side has a folder by now, or the person gave it another name: neither goes with the other.
      const apart = (mine === null ? file === "folder" || blocked(copy.folder, name) : !closed && blocked(copy.project, name)) || (called !== was && called !== name) || (called !== was && mine === null);
      if (mine === "other" || (mine === null && base === "other")) one.how = "unreadable";
      else if (apart) one.how = "clash";
      else if (same(base, there)) one.how = "take";
      else {
        const texts = [base, mine, there].map((side) => (side?.bytes ? textOf(side.bytes) : null));
        // Only a CRLF checkout of LF text may account for the difference.
        // An explicit attribute or a deliberate change in the answer wins.
        // The project can already have exactly the committed LF text,
        // checked out by Git as CRLF. Count that only for display.
        if (!inventory.repositories && !closed && copy.tree && alike && sameRights(mine, there) && texts[1]?.includes("\n") && !texts[1].includes("\r")
          && texts[1].replaceAll("\n", "\r\n") === texts[2] && await converts(name)) {
          both.push({ ...one, joined: texts[2] });
          continue;
        }
        const checkout = copy.tree && texts[0]?.includes("\r\n") && texts[1]?.includes("\n") && texts[2]?.includes("\n") && !texts[2].includes("\r")
          && await converts(name);
        const joined = joinedText(texts, checkout);
        one.how = joined?.text != null ? "join" : "clash";
        one.joined = joined?.text ?? null;
        // Somebody brought this change over and left what else the project had.
        if (!inventory.repositories && one.joined !== null && one.joined === texts[2] && sameRights(mine, there) && alike) {
          both.push(one);
          continue;
        }
      }
      // Outputs stay protected against disposal, but aren't offered or
      // automatically applied to the project. Real moves are matched below.
      const generated = base && output(was, ignored, marks) && (was === name || output(name, ignored, marks));
      if (generated || (!base && ignored(name))) aside.push(one);
      else found.push(one);
    }
    if (!this.ours(copy)) throw problem("copy_unknown");
    // Somebody took the project away, or put another one there, while it was compared.
    if (found.concat(both, past, aside).some(({ closed }) => !closed) && !open()) return this.changed(copy, () => false);
    // Under its old name the project had it, and would lose it with that.
    const deleted = found.filter(other => other.mine === null && other.there?.mode !== undefined);
    const moved = aside.filter(({ mine }) => mine && deleted.some(other => same(other.there, mine)));
    found.push(...moved);
    found.sort((a, b) => (a.name < b.name ? -1 : 1));
    return { found, both, past, aside: aside.filter((one) => !moved.includes(one)), left: aside.length - moved.length, now, closed: !open() };
  }

  /** Both versions as they are now, in one word: so whoever looks again can tell whether it is still the same. */
  stamp(copy, { name, was, mine, there, closed }) {
    const hash = createHash("sha256");
    for (const [folder, at, file] of [[copy.folder, name, mine], [copy.project, was, there]]) {
      const stat = file && !(closed && folder === copy.project) ? statOf(folder, at) : null;
      hash.update(file?.mode === undefined ? `${file} ${stat ? markOf(stat) : ""}\n` : `file ${runs(file)} ${file.print || file.bytes.length}\n`);
      if (file?.bytes) hash.update(file.bytes);
    }
    return hash.digest("hex").slice(0, 32);
  }

  // This listing can miss an edit with matching timestamps. It only fills
  // the waiting view. Approval always requires the complete inventory.
  async preview(copy) {
    const names = await this.repository.inside(copy.folder, async (ask, { commit }) => {
      const status = parts(await ask("-c", "core.trustctime=true", "-c", "core.checkStat=default", "status", "--porcelain", "--no-renames", "-z", "--untracked-files=all"));
      const start = copy.tree.start;
      const since = start && start !== commit ? parts(await ask("diff", "--no-renames", "--no-ext-diff", "--name-only", "-z", start, commit, "--")) : [];
      return new Set([...status.map(line => line.slice(3)), ...since]);
    });
    const files = new Map(Object.entries(marksOf(copy)).map(([name, mark]) => [name, { mark }]));
    for (const name of names || []) {
      if (!name || name.split("/").some(part => !part || part === "." || part === ".." || heavy(part) || (process.platform === "win32" && (part.includes(path.sep) || part.includes(":"))))) continue;
      if (statOf(copy.folder, name)) files.set(name, { mark: "preview" });
      else files.delete(name);
    }
    return files;
  }

  /** For the page and the agent. `left`: ignored differences kept only in the copy. */
  async changes(id, may = always, checkPushed = false, { preview = false } = {}) {
    const copy = this.get(id);
    const quick = preview && copy.tree ? await this.preview(copy) : null;
    const { found, left, now, closed } = await this.changed(copy, may, { preview: quick });
    // A previous push is only a hint. Suppress the decision only if Git still
    // accounts for every outstanding change and the copy has not moved on.
    const safe = !quick && checkPushed && !closed && may() && await this.checked(copy, now, found.map(one => one.name));
    const gone = safe?.left?.length === 0 ? found.filter(({ mine }) => mine === null).map(({ name }) => name) : [];
    const published = safe?.left?.length === 0 && !(await this.pushed(id, gone)).unknown.size;
    return { files: found.map((one) => ({ ...this.shown(one), seen: this.stamp(copy, one) })), left,
      ...(published && may() ? { published: true } : {}) };
  }

  /** The project's file as it is now, and as it would be with this change. */
  sides({ how, joined, mine, there }) {
    return [textIn(there), how === "join" ? joined : textIn(mine)];
  }

  /** `open` says why it waits for the person. One that is guarded can clash as well. */
  why({ how, name, was }) {
    if (how === "unreadable") return { open: how };
    if (guarded(name) || guarded(was)) return { open: "guarded", ...(how === "clash" ? { clash: true } : {}) };
    return how === "clash" ? { open: how } : {};
  }

  shown(one) {
    const [before, after] = this.sides(one);
    const lines = before !== null && after !== null;
    return { path: one.name, kind: one.kind, ...(lines ? count(before, after) : { added: 0, removed: 0 }), lines, ...this.why(one) };
  }

  /** `seen` stands for exactly the two versions these lines are from, as in `changes`. */
  async difference(id, name, may = always) {
    const copy = this.get(id);
    const one = (await this.changed(copy, may)).found.find((other) => other.name === name);
    if (!one) throw problem("change_unknown");
    const [before, after] = this.sides(one);
    if (before === null || after === null) throw problem("change_unknown");
    return { path: name, kind: one.kind, seen: this.stamp(copy, one), ...difference(before, after) };
  }

  /**
   * What an agent has to know to bring the changes over. `text`: the lines,
   * against the project's file as it is now, or against what both began with
   * where the two clash, for the first `most` files and in `room` characters
   * for all together. `were`: how the project's files are now, for `arrived`.
   * `theirs`: those of them that have changes of their own (kept.mjs).
   * `state` and `now` as there; null where the project may not be looked at.
   */
  async missing(id, may = always, { most = Infinity, room = Infinity } = {}) {
    const copy = this.get(id);
    const { found, both, past, left, now, closed } = await this.changed(copy, may);
    if (closed) return null;
    this.note(copy, both);
    let free = room;
    const files = found.map((one, index) => {
      const { open: why = one.how === "join" ? "join" : "" } = this.why(one);
      let text = "";
      // That a file is gone says it all, and its lines would take the room of the others.
      if (index < most && free > 0 && why !== "unreadable" && (one.kind !== "deleted" || one.how === "clash")) {
        const [before, after] = one.how === "clash" ? [one.base, one.mine].map(textIn) : this.sides(one);
        const { lines = [], from, cut = true } = before !== null && after !== null ? difference(before, after) : {};
        text = cut ? "" : [`@@ ${from} @@`, ...lines.map(([sign, words]) => (sign === "@" ? `@@ ${words.split(" ")[0]} @@` : sign + words))].join("\n");
        if (text.length > free) text = "";
        free -= text.length;
      }
      return { path: one.name, ...(one.was === one.name ? {} : { was: one.was }), kind: one.kind, why, program: Boolean(one.mine?.mode && runs(one.mine) && !(one.there?.mode && runs(one.there))), text };
    });
    return { state: this.state({ found, past, left }), folder: copy.folder, files, left, now, were: new Map(found.map(({ name, there }) => [name, stateOf(there)])), theirs: found.filter(({ base, there }) => there?.mode !== undefined && !same(base, there)).map(({ was }) => was) };
  }

  /**
   * Looks again after the agent had its turn. What the project has just like
   * this is done, and so is a file that the agent is known to have `worked` on
   * and that is another one now, for example because both sides had changes
   * there. A person can have been at any other. `worked` is null for an agent
   * that did not come to its end.
   *
   * `state`: "open" while something is missing, "gone" when the project has all
   * of it right now, and "kept" when the copy may have a version that is
   * nowhere else.
   */
  async arrived(id, were, worked = null, may = always) {
    const copy = this.get(id);
    const { found, both, past, left, now, closed } = await this.changed(copy, may);
    if (closed) return { state: "open", now };
    const other = worked ? found.filter(({ how, name, there, spelled }) => spelled && how !== "unreadable" && (there === null || there?.mode !== undefined) && were.has(name) && were.get(name) !== stateOf(there) && worked(name)) : [];
    this.note(copy, both, other);
    return { state: this.state({ found: found.filter((one) => !other.includes(one)), past: past.concat(other), left }), now };
  }

  /** Writes down what the project has by now: `both` just like the copy, `other` in the agent's own way. */
  note(copy, both, other = []) {
    if (!both.length && !other.length) return;
    // It was compared for a while, and may have got a layer meanwhile.
    const now = this.get(copy.id);
    for (const { name, mine } of both.concat(other)) now.handled[name] = copy.handled[name] = stateOf(mine);
    this.save(now);
  }

  state({ found, past, left }) {
    if (found.length) return "open";
    return left || past.length ? "kept" : "gone";
  }

  /**
   * Whether nothing that was done in the copy would be lost with it, looked at
   * right now. A file that is in the project together with what somebody else
   * changed in it is not there as it is here. Layers say what was brought over
   * once, not that the project has it now, so they do not count.
   */
  async needless(id, may = always) {
    const { layers: _layers, ...copy } = this.get(id);
    const { closed, now, ...rest } = await this.changed(copy, may);
    return !closed && this.state(rest) === "gone" && rest.both.every(({ joined }) => joined === undefined) && await this.untouched(copy, now) && may() && this.here(copy);
  }

  /**
   * Lays down what the project and the copy are about to have in common, for
   * the files of `versions` (name to a version as from `version`, null for none).
   * `marks` are those of the files in the copy that are just like this. It
   * counts only for the files `among` names later.
   */
  layer(id, key, versions, marks = new Map()) {
    const copy = this.get(id);
    const dir = this.path(id, `layer-${key}`);
    fs.rmSync(dir, { recursive: true, force: true });
    privateDir(dir);
    const files = {};
    for (const [name, one] of versions) {
      if (one === null) files[name] = { gone: true };
      else if (one.bytes && one.bytes.length <= MAX_TEXT) {
        const file = path.join(dir, native(name));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, one.bytes);
        fs.chmodSync(file, 0o600 | (runs(one) ? 0o100 : 0));
        files[name] = { mark: marks.get(name) || "" };
      } else files[name] = { mark: marks.get(name) || "", large: { mode: one.mode, print: one.print || createHash("sha256").update(one.bytes).digest("hex") } };
    }
    const layers = [...(copy.layers || []).filter((other) => other.id !== key), { id: key, files, off: Object.keys(files) }];
    this.save({ ...copy, layers });
  }

  /** From now on this layer holds for exactly these files. One that holds for none goes, and what the project had of the others counts as open again. */
  among(id, key, wanted) {
    const copy = this.get(id);
    const layer = copy.layers?.find((other) => other.id === key);
    if (!layer) return;
    const names = Object.keys(layer.files);
    layer.off = names.filter((name) => !wanted.has(name));
    for (const name of layer.off) delete copy.handled[name];
    const none = layer.off.length === names.length;
    if (none) copy.layers = copy.layers.filter((other) => other !== layer);
    this.save(copy);
    if (none) fs.rmSync(this.path(id, `layer-${key}`), { recursive: true, force: true });
  }

  /** The branch of a worktree and how many commits were made in it, or null for a copy. */
  async tree(id) {
    const { tree, project } = this.get(id);
    return tree ? this.trees.own(tree, project) : null;
  }

  /** How a worktree stands for the way into the project: `{branch, commit, commits, brings, open, seen, into, head, to, lacks, remote}`. `into` and `head` are where the project is now, `to` the branch a pull request would go into, the one it began with where the server has that, `brings` the commits a merge would bring there, more than its own `commits` where it began with another branch, `open` counts what nobody has committed here, and `seen` stands for just these changes. Null for a copy. */
  async stood(id) {
    const { tree, folder, project } = this.get(id);
    if (!tree) return null;
    const [{ commits: own }, open, there] = [await this.trees.own(tree, project), await this.trees.changes(folder), this.trees.place(project)];
    const { branch, commit } = this.trees.head(tree), { remotes } = await this.trees.servers(tree.common).catch(() => ({ remotes: [] }));
    const { commits: brings = own, same = false } = commit && there?.commit && commit !== there.commit ? await this.trees.brings(tree.common, commit, there.commit) : {}, commits = same ? 0 : own;
    return { ...(remotes.length ? { remote: true } : {}), ...(remotes.length ? { to: [tree.from?.far || tree.from?.name, there?.branch].find((name) => this.trees.shared(tree.common, name)) || "" } : {}), ...(brings > commits ? { brings } : {}), branch, commit, commits, open: new Set(open.map(([, name]) => name)).size, seen: this.trees.stamp(folder, open), into: there?.branch || "", head: there?.commit || "", ...(tree.from?.lacks ? { lacks: tree.from.lacks } : {}) };
  }

  /** How many commits were made in the copy. They stay there: the project's repository is another one, unless it is a worktree. */
  commits(id) {
    const { folder, logs = {}, tree } = this.get(id);
    if (tree) return 0;
    return Object.entries(logs).reduce((sum, [name, since]) => {
      const said = readPlain(folder, native(`${name}/logs/HEAD`), MAX_TEXT)?.bytes;
      return sum + (said ? said.subarray(since).toString("utf8").split("\n").filter((line) => /\tcommit\b/.test(line)).length : 0);
    }, 0);
  }

  // The index and branch of a linked worktree live outside its folder.
  // A new staging operation must invalidate even an otherwise identical tree.
  discardMark(copy, tree) {
    if (!copy.tree) return tree;
    const { git, common } = copy.tree;
    if (common && fs.lstatSync(path.join(common, "consens-merge"), { throwIfNoEntry: false })) throw problem("changed");
    if (fs.lstatSync(path.join(git, "index.lock"), { throwIfNoEntry: false }) || fs.lstatSync(path.join(git, "consens-merge"), { throwIfNoEntry: false })) throw problem("changed");
    const { branch, commit } = this.trees.head(copy.tree);
    return createHash("sha256").update(JSON.stringify([tree, branch, commit, contentOf(git, "index"), hasRecovery(git)])).digest("hex");
  }

  /**
   * What would be gone with the copy because the project does not have it right
   * now: how many files, the `names` of those that are known, and whether its
   * repositories have something new. Layers do not count, as in `needless`:
   * what was brought over can have been undone there since. `automatic`:
   * nobody was asked, so what Git has only counts as kept where the project's
   * own Git has it, and `rest` names every file, also those Git ignores. A
   * file of a worktree that is committed is not lost: `grown` says where it
   * stands if the project lacks it, `{branch, commit, name, made}`, and with
   * `open` that some of it was not pushed either.
   */
  async unsaved(id, may = always, final = false, automatic = false) {
    const { layers: _layers, ...copy } = this.get(id);
    // The opening scan already read the bytes. Its sums are valid only
    // for this comparison and only if a second complete scan agrees.
    const sums = new Map();
    const start = this.discardMark(copy, (await treeState(copy.folder, [""], new Set(), null, { sums })).tree);
    const matches = [], inventory = { repositories: [], skipped: [], matches, sums, unchanged: new Set() };
    const { found, past, both, aside, closed, now } = await this.changed(copy, may, inventory);
    if (closed) throw problem("folder_gone");
    // A matching project file can change independently right up to removal.
    for (const { name, mine } of both) if (mine?.mode !== undefined) matches.push(name);
    // A folder copy may be the last place with an uncommitted draft the
    // project has changed since the chat began. It is not a proposed edit.
    if (!copy.tree) {
      let checked = 0;
      for (const [name, file] of now) {
        if (!file.plain || (copy.marks[name] !== file.mark && !inventory.unchanged.has(name))) continue;
        if (checked++ % 64 === 0) {
          await setImmediate();
          if (!may() || !this.here(copy)) throw problem("folder_gone");
        }
        const there = await this.version(copy.project, name);
        const sum = there?.bytes ? createHash("sha256").update(there.bytes).digest("hex") : there?.print;
        if (!sum || !file.mark.startsWith(sum + ":")) {
          aside.push({ name, was: name, mine: await this.version(copy.folder, name), there });
        } else matches.push(name);
      }
    }
    const names = [...found, ...past].map(({ name }) => name);
    const safe = await this.checked(copy, now, automatic ? null : names, automatic, inventory);
    const hash = createHash("sha256");
    for (const one of [...found, ...past, ...both, ...aside]) hash.update(JSON.stringify([one.name, this.stamp(copy, one)]));
    // Those that are open in a folder nobody compares can change as well.
    for (const name of safe?.open || []) hash.update(JSON.stringify([name, markAt(copy.folder, name)]));
    const comparison = hash.digest("hex");
    const { tree, bytes } = await treeState(copy.folder);
    const snapshot = this.discardMark(copy, tree);
    if (start !== snapshot) throw problem("changed");
    if (!this.ours(copy) || !may() || !this.here(copy)) throw problem("folder_gone");
    if (copy.tree) {
      const loose = (one) => !safe?.committed(one.name, one.mine === null, one.mine), known = new Set([...found, ...past, ...both, ...aside].map(({ name }) => name.normalize("NFC")));
      // Just like the project, and still a change to what is committed on its branch: one taken back there for example.
      {
        // Undoing a commit can reproduce the project exactly, but differ from
        // the worktree's starting file just by Git's checkout line endings.
        for (const { name, base, mine } of both) {
          if (!base?.bytes || !mine?.bytes) continue;
          const original = textOf(base.bytes), current = textOf(mine.bytes);
          if (original !== null && current !== null && original.replaceAll("\r\n", "\n") === current.replaceAll("\r\n", "\n")) known.delete(name.normalize("NFC"));
        }
      }
      const back = (safe?.open || []).filter((name) => !known.has(name.normalize("NFC"))).map((name) => ({ name, mine: statOf(copy.folder, name) ? "open" : null }));
      const missing = [...[...found, ...past].filter(loose), ...back], more = aside.filter(loose);
      const grown = safe ? names.filter((name) => !missing.some((one) => one.name === name)) : [];
      const sent = grown.length ? (await this.pushed(id, grown)).names : new Set(), open = grown.some((name) => !sent.has(name));
      // No file shows what was committed and taken back or changed since. What the project has of it by now, as one commit for example, needs no going on.
      const there = safe && this.trees.place(copy.project)?.commit, own = safe ? (await this.trees.own(copy.tree, copy.project)).commits : 0;
      const goes = grown.length > 0 || Boolean(own && !(there && (await this.trees.brings(copy.tree.common, safe.commit, there)).same));
      return { files: missing.length + more.length, names: missing.map(({ name }) => name), git: !safe, snapshot, tree, bytes, ...(inventory.dependencies ? { dependencies: true } : {}), comparison, matches, rest: restOf(copy, [...missing, ...more]),
        ...(goes ? { grown: { branch: safe.branch, commit: safe.commit, name: path.basename(copy.folder), made: copy.tree.made && safe.branch === copy.tree.branch, ...this.trees.owner(copy.tree, safe.branch), ...this.roots(copy.tree), open } } : own ? { stands: safe.branch } : {}) };
    }
    if (safe?.left) {
      const remaining = new Set(safe.left);
      return { files: safe.left.length + aside.length, names: safe.left, git: false, pushed: safe.branch, snapshot, tree, bytes, comparison, matches, rest: restOf(copy, [...found, ...past].filter(one => remaining.has(one.name)).concat(aside)) };
    }
    return { files: names.length + aside.length, names, git: !safe, snapshot, tree, bytes, ...(inventory.dependencies ? { dependencies: true } : {}), comparison, matches, rest: restOf(copy, [...found, ...past, ...aside]) };
  }

  /** What the next worktree has to know of where this one began. */
  roots({ start, there, from }) { return { ...(start ? { start } : {}), ...(there ? { there } : {}), ...(from ? { from } : {}) }; }

  /** Those of these files that the copy has committed and pushed (repository.mjs `pushed`). */
  async pushed(id, names) {
    const copy = this.get(id), repositories = [];
    if (!this.repository || !names.length) return { names: new Set(), unknown: new Set(), branch: "" };
    await this.look(copy, repositories);
    return this.repository.pushed(copy.folder, names, copy.project, repositories);
  }

  /** Of these changes those that would take work out of the project which Git does not have either (repository.mjs `uncommitted`). What this chat brought there itself is not meant, nor a file that only has another name now. */
  async uncommitted(id, names) {
    const copy = this.get(id), repositories = [];
    const began = names.filter((name) => Object.hasOwn(copy.marks, name) && !layerOf(copy, name));
    if (!this.repository || !began.length) return new Set();
    await this.look(copy, repositories);
    const lost = await this.repository.uncommitted(copy.folder, began, copy.project, repositories);
    const fresh = names.filter((name) => !Object.hasOwn(copy.marks, name));
    const sum = (folder, name) => fileOf(folder, name)?.sum;
    for (const name of lost) {
      const was = statOf(copy.folder, name) ? undefined : sum(copy.project, name);
      if (was && fresh.some((other) => sum(copy.folder, other) === was)) lost.delete(name);
    }
    return lost;
  }

  /**
   * Puts the few files only this copy has into a folder of their own, so that
   * the rest of it can go, and beside them a list of those that were deleted
   * in it and nowhere else. Resolves to that folder ("" for no files) and its
   * identity, or to null where one of them could not be copied whole: then
   * nothing is left of it.
   */
  async setAside(id, rest, title) {
    const copy = this.get(id), files = rest.filter(({ gone }) => !gone), deleted = rest.filter(({ gone }) => gone);
    if (keepWhole(rest)) return null;
    if (!rest.length) return { folder: "", made: null };
    const folder = createWorkspace(this.files, title), made = identityOf(folder);
    try {
      let room = KEPT_BYTES;
      for (const { name } of files) {
        const to = path.join(folder, native(name));
        fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
        room -= await copyPlain(copy.folder, native(name), to, room);
        const [was, is] = [await this.version(copy.folder, name), await this.version(folder, name)];
        if (!was || !same({ ...was, mode: is?.mode }, is)) throw problem("folder_gone");
      }
      if (deleted.length) fs.writeFileSync(path.join(folder, unused(files.map(({ name }) => name))), `${deleted.map(({ name }) => name).join("\n")}\n`, { flag: "wx", mode: 0o600 });
      return { folder, made, tree: currentTree(folder), files: files.map(({ name }) => name) };
    } catch (error) {
      this.log("copy_kept", { copy: id, error: error.code || error.name });
      await removeWorkspace(this.files, folder, made, this.recovery());
      return null;
    }
  }

  /** A backup can change independently of the copy, including after a restart. */
  secured(kept, source) {
    if (!kept?.folder) return true;
    try {
      return sameFolder(kept.made, identityOf(kept.folder)) && kept.tree === currentTree(kept.folder)
        && (!source || kept.files.every(name => contentOf(source, native(name)) === contentOf(kept.folder, native(name))));
    } catch { return false; }
  }

  /** Gives commits of a worktree that no branch has one, so that it can go. Resolves to its name, which stays with the copy (`pinned`), or to "". */
  async pin(id) {
    const { folder, tree } = this.get(id);
    const { loose = [] } = (tree && await this.trees.state(folder, tree, { pins: true })) || {};
    if (loose.length) {
      const pinned = await this.trees.pin(tree.common, loose, tree.branch), copy = this.get(id);
      this.save({ ...copy, tree: { ...copy.tree, pinned } });
    }
    return this.pinned(id);
  }

  pinned(id) { return this.get(id).tree?.pinned || ""; }

  /**
   * Lets Git forget a worktree whose folder somebody deleted, so that its
   * branch is free again and the next one can go on in the same place. Commits
   * that only this record leads to get a branch first. Only for one `absent`
   * has found to be gone. With `keep` its branch stays even with nothing on
   * it, for the next one. Resolves to whether nothing of it is in the way.
   */
  async release(id, { keep = false } = {}) {
    const copy = readJson(this.path(id, "copy.json"));
    if (!copy?.tree || !this.stands(copy) || !sameFolder(copy.root, identityOf(this.files)) || fs.lstatSync(copy.folder, { throwIfNoEntry: false })) return false;
    // An interrupted removal goes on first, and what it still holds is told by its record.
    if (fs.lstatSync(asideOf(copy.folder), { throwIfNoEntry: false }) || await this.trees.holds(copy.tree, copy.folder)) return false;
    await this.trees.rescue(copy.tree);
    await this.trees.forget({ ...copy.tree, ...(keep ? { keep: true } : {}) }, copy.folder, id);
    return true;
  }

  /** Nothing of it is there any more but what this program wrote down. */
  async strike(id) { await fs.promises.rm(this.path(id), { recursive: true, force: true, maxRetries: 3 }); }

  /** Where a worktree stood whose folder is missing, for the next one to go on there, or null. */
  went(id) {
    try {
      const { tree, folder } = readJson(this.path(id, "copy.json")), { branch, commit } = this.trees.last(tree);
      return commit ? { branch, commit, name: path.basename(folder), made: tree.made === true && branch === tree.branch, ...this.trees.owner(tree, branch), ...this.roots(tree) } : null;
    } catch {
      return null;
    }
  }

  /** Inert until the chat durably gives up this exact copy. `keep`: this branch stays, because the chat goes on there or the person was told of it. */
  prepareDiscard(id, snapshot, keep = "", backup = null, matches = []) {
    if (!/^[0-9a-f]{64}$/.test(snapshot)) throw problem("folder_gone");
    const copy = this.get(id);
    this.save({ ...copy, snapshot, backup, matches, ...(copy.tree ? { tree: { ...copy.tree, keep: Boolean(keep) && keep === copy.tree.branch } } : {}) });
  }

  // Record the destination before the rename. Until the chat gives up its
  // claim, a restart puts the very same directory back.
  park(id, lost) {
    const copy = this.get(id);
    if (!this.stands(copy) || !this.secured(copy.backup, copy.folder)
      || this.discardMark(copy, lost.tree) !== lost.snapshot) throw problem("changed");
    const slot = fs.mkdtempSync(path.join(this.recovery(), "copy-"));
    const removing = { made: copy.made, tree: lost.tree, slot, ...(copy.tree ? { git: this.discardMark(copy, "") } : {}) };
    this.save({ ...copy, removing });
    this.archive(copy, copy.folder, slot, lost.tree, lost.bytes);
  }

  unpark(id) {
    const copy = readJson(this.path(id, "copy.json"));
    const slot = copy?.removing?.slot;
    if (!slot || copy.going || copy.id !== id || path.dirname(slot) !== this.recovery() || fs.realpathSync(slot) !== slot) return;
    const saved = path.join(slot, "files");
    if (sameFolder(copy.made, identityOf(saved)) && !fs.lstatSync(copy.folder, { throwIfNoEntry: false })
      && sameFolder(copy.root, identityOf(this.files)) && lodges(this.files, copy.folder)
      && fs.realpathSync(path.dirname(copy.folder)) === path.dirname(copy.folder)) fs.renameSync(saved, copy.folder);
    if (this.ours(copy)) {
      const { removing, snapshot, backup, matches, ...active } = copy;
      this.save(active);
      try {
        const receipt = path.join(slot, "record.json");
        if (!fs.existsSync(saved) && readJson(receipt)?.id === id) fs.unlinkSync(receipt);
        fs.rmdirSync(slot);
      } catch { /* a changed or inaccessible slot stays */ }
    }
  }

  archive(copy, source, slot, tree, bytes) {
    const { id, made, folder, project, at, backup } = copy, target = path.join(slot, "files");
    writeJson(path.join(slot, "record.json"), { id, made, folder, project, at, backup, tree, bytes, worktree: !!copy.tree, saved: Date.now() });
    if (!this.ours({ ...copy, folder: source }) || !this.stands(copy) || fs.lstatSync(target, { throwIfNoEntry: false })) throw problem("changed");
    fs.renameSync(source, target);
    if (!sameFolder(made, identityOf(target))) throw problem("changed");
  }

  /** For automatic removal even a pushed commit is a reason to keep the copy. */
  async untouched(copy, now) {
    return Boolean(await this.checked(copy, now));
  }

  /** Only an explicit discard (with `names`) may discount work Git keeps elsewhere, `held` only what the project's own Git has. */
  async checked(copy, now, names = null, held = false, inventory = null) {
    const { folder, project, logs } = copy;
    // unsaved() brackets this inventory and the Git calls with two complete
    // content snapshots. Other callers must re-read the files themselves.
    const { repositories, skipped } = inventory || { repositories: [], skipped: [] };
    const again = inventory ? now : await this.look(copy, repositories, skipped);
    if ((!inventory && now && !sameFiles(again, now)) || !this.ours(copy) || !this.here(copy)) return null;
    const before = standing(folder, repositories);
    const unchanged = copy.git === before;
    // It stays out of every copy, so what is there came later, and `look` does not see it.
    if (!names && statOf(folder, posix(WORKTREES)) && fs.readdirSync(path.join(folder, WORKTREES)).some((name) => name !== ".DS_Store")) return null;
    if ([...again.values()].some(file => file.shut) || (copy.tree && (!unchanged || repositories.length !== 1))) return null;
    for (const name of skipped) {
      // The entire directory stays in recovery. A nested repository still
      // needs attention, irrespective of how its parent is named.
      const keep = Boolean(inventory && path.basename(name) === "node_modules");
      if (await hasUnique(copy, name, [], inventory?.matches, keep).catch(() => true)) return null;
      if (keep) inventory.dependencies = true;
    }
    if (!repositories.length) return unchanged ? {} : null;
    if ((!unchanged && !names && !held) || !this.repository) return null;
    const aside = new Set(copy.aside);
    const compared = (name) => name.split("/").every((part, at, parts) => !heavy(part) && !aside.has(parts.slice(0, at + 1).join("/")));
    const safe = await (copy.tree ? this.trees.state(folder, copy.tree, { compared }) : held
      ? this.repository.held(folder, project, repositories, { logs, compared }).then((all) => (all ? {} : null))
      : this.repository.alone(folder, names || [], project, repositories, { unchanged, logs })).catch(() => null);
    if (!safe) return null;
    // The Git subprocesses can take seconds. A new file or operation in
    // the meantime invalidates their answer.
    if (!inventory) {
      const latest = [];
      const files = await this.look(copy, latest);
      if (!this.ours(copy) || !this.here(copy) || !sameFiles(files, again) || standing(folder, latest) !== before) return null;
    }
    return unchanged && !copy.tree ? {} : safe;
  }

  /**
   * Copies no chat knows of. This program died while it made them, so nobody
   * has worked in them, or while they went (`going` or the chat already
   * recorded that it gave up its copy). The folder of any other
   * stays: somebody's work may be in it.
   */
  async tidy(known, discarded = new Set(), now = Date.now()) {
    await this.collect(now).catch(() => { this.keptOther = true; });
    let ids;
    try { ids = fs.readdirSync(this.dir); }
    catch (error) {
      this.log("sweep_failed", { error: error.code || error.name });
      return;
    }
    for (const id of ids) {
      if (!/^[0-9a-f]{16}$/.test(id)) continue;
      try {
        if (known.has(id)) {
          this.unpark(id);
          this.spare(id);
          continue;
        }
        const copy = readJson(this.path(id, "copy.json"));
        if (copy && (copy.id !== id || !copy.folder || !copy.made)) throw problem("damaged");
        // It outlives its chat (`leave`). With its folder deleted by hand only the record is left, and what Git knows of it. Somebody can also have moved it: then Git still has to know it.
        if (copy?.orphan && !copy.going) {
          if (fs.lstatSync(copy.folder, { throwIfNoEntry: false })) continue;
          const { missing } = copy.orphan;
          if (!missing) this.save({ ...copy, orphan: { ...copy.orphan, missing: now } });
          else if (now - missing > MISSED && await this.release(id).catch(() => false)) await this.strike(id);
          continue;
        }
        if (copy?.ready && !copy.going && discarded.has(id)) {
          copy.going = true;
          this.save(copy);
        }
        await this.sweep(id, copy);
      } catch (error) {
        this.log("sweep_failed", { copy: id, error: error.code || error.name });
      }
    }
  }

  /** A worktree whose chat is gone and that stays for what is in it. */
  leave(id, title) {
    // One of several answers was made from the worktree of its chat, which goes as well.
    const copy = this.get(id), project = this.origin(id);
    this.save({ ...copy, ...(project === copy.project ? {} : { project, at: identityOf(project) }), orphan: { at: Date.now(), title: title || "" } });
  }

  /** What was written down of that, or null once somebody took it away. */
  orphan(id) {
    try {
      return this.get(id).orphan || null;
    } catch {
      return null;
    }
  }

  abandoned() {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter((id) => /^[0-9a-f]{16}$/.test(id)).map((id) => ({ id, orphan: this.orphan(id) })).filter(({ orphan }) => orphan).sort((a, b) => a.orphan.at - b.orphan.at);
  }

  /**
   * Whether nothing was set up in this worktree yet (setup.mjs): null, or
   * `{begun}`. `begin`: which step of which answer does it from now on, so that
   * it never happens twice, not even after a power cut. `done`: it needs no more.
   */
  fresh(id, { done = false, begin = null } = {}) {
    try {
      const { fresh, begun = null, ...copy } = this.get(id);
      if (fresh && (done || begin)) this.save({ ...copy, ...(done ? {} : { fresh, begun: begin }) });
      return fresh === true ? { begun } : null;
    } catch {
      return null;
    }
  }

  /** The person's own folder, also where this is a copy of a copy. */
  origin(id) {
    let copy = this.get(id);
    for (let deep = 0; deep < 5; deep += 1) {
      const above = copy.project.startsWith(fs.realpathSync(this.files) + path.sep) && fs.readdirSync(this.dir).find((one) => { try { return this.get(one).folder === copy.project; } catch { return false; } });
      if (!above) break;
      copy = this.get(above);
    }
    return copy.project;
  }

  /** Whether its removal has begun. */
  goes(id) {
    try {
      return readJson(this.path(id, "copy.json"))?.going === true;
    } catch {
      return false;
    }
  }

  /** What a program that died left beside a copy and nothing refers to. */
  spare(id) {
    sweepUnfinished(this.path(id));
    const copy = readJson(this.path(id, "copy.json"), null, { damaged: null });
    if (!copy) return;
    const layers = new Set((copy.layers || []).map((layer) => `layer-${layer.id}`));
    for (const name of fs.readdirSync(this.path(id))) if (name.startsWith("layer-") && !layers.has(name)) fs.rmSync(this.path(id, name), { recursive: true, force: true });
  }

  /** Written down before anything of it goes, so that the next start can go on with it. */
  async leaving(id, chosen = "") {
    const copy = readJson(this.path(id, "copy.json"));
    if (!copy || copy.going) return;
    if (!copy.snapshot && copy.initial && this.ours(copy)) {
      try {
        const known = new Set(copy.initial.known);
        copy.answer = (await treeState(copy.folder, [""], new Set(), known)).tree;
      }
      catch { /* an incomplete record can never authorize removal */ }
    }
    this.save({ ...copy, going: true, ...(chosen ? { chosen } : {}) });
  }

  /** What only existed to compare goes. With `folder` the copy goes as well. */
  async drop(id, { folder = true, checked = false } = {}) {
    if (folder) await this.leaving(id);
    await this.sweep(id, folder ? readJson(this.path(id, "copy.json")) : null, checked);
  }

  /** Leave a durable reminder for doctor and the next start, even after the chat is gone. */
  defer(copy, reason) {
    if (["other", "changed", "unreadable"].includes(reason)) this.keptOther = true;
    if (copy.pending === reason) return;
    if (reason === "other") this.log("copy_folder_changed", { copy: copy.id });
    else this.log("copy_kept", { copy: copy.id, error: reason });
    this.save({ ...copy, pending: reason });
  }

  /** Only the hidden folder can be partway through removal. A name alone never proves that. */
  async removeReady(copy, checked) {
    const aside = asideOf(copy.folder);
    const moved = { ...copy, folder: aside };
    const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
    const current = this.ours(copy) ? copy : moved;
    if (!this.ours(current)) {
      // A disconnected drive and a completed removal can both leave just the record.
      if (!sameFolder(copy.root, identityOf(this.files))) return "folder_gone";
      if (copy.removing?.slot && !sameFolder(copy.made, identityOf(path.join(copy.removing.slot, "files")))) return "changed";
      return exists(copy.folder) || exists(aside) ? "other" : null;
    }
    if (!copy.going) return "unclaimed";
    if (!this.secured(copy.backup, copy.removing ? null : current.folder)) return "changed";
    if (!this.stands(copy) || (copy.root && !sameFolder(copy.root, identityOf(this.files)))) return "folder_gone";

    const other = !copy.tree && copy.chosen ? this.get(copy.chosen) : null;
    if (other && (other.project !== copy.project || other.at !== copy.at || other.going || other.id === copy.id)) return "changed";
    const backed = (root, name) => (other ? this.ours(other) : this.here(copy))
      && contentOf(root, name) === contentOf(other?.folder || copy.project, name);
    // A partial removal from another format has no complete witness.
    if (copy.removing && !copy.removing.tree) return "changed";
    const before = (await treeState(current.folder)).tree;
    if (!copy.snapshot) copy.matches = [];
    const safe = copy.snapshot ? this.discardMark(copy, before) === copy.snapshot : checked || await this.inherited(current, copy);
    if (!safe) return "changed";
    for (const [i, name] of (copy.matches || []).entries()) {
      if (i % 64 === 63) await setImmediate();
      if (!backed(current.folder, native(name))) return "changed";
    }
    if (!this.ours(current) || !this.stands(copy)) return "folder_gone";
    if (current === copy) {
      if (exists(aside)) return "other";
      fs.renameSync(copy.folder, aside);
      if (!this.ours(moved)) {
        if (!exists(copy.folder)) fs.renameSync(aside, copy.folder);
        return "other";
      }
    }
    const { tree, bytes } = await treeState(aside);
    if (tree !== before || (copy.snapshot && this.discardMark(copy, tree) !== copy.snapshot)) return "changed";
    if (!this.ours(moved) || !this.stands(copy) || !this.secured(copy.backup, aside)) return "changed";
    const removing = { made: copy.made, tree, ...(copy.tree ? { git: this.discardMark(copy, "") } : {}) };
    this.save({ ...copy, removing });
    copy.removing = removing;
    // Keep the entire directory, including hard links and open handles.
    // The durable receipt is outside both the chat and Git's worktree record.
    const slot = fs.mkdtempSync(path.join(this.recovery(), "copy-"));
    this.archive(copy, aside, slot, tree, bytes);
    if (exists(copy.folder) || exists(aside)) return "other";
    return null;
  }

  recovery() { return recoveryDir(this.dir); }

  // A time limit by itself cannot close a handle. Only consider a private
  // archive after a later boot, and only while each counterpart still exists.
  async collect(now) {
    const dir = path.join(path.dirname(this.dir), "recovery");
    if (!fs.existsSync(dir) || fs.realpathSync(dir) !== dir) return;
    const before = retiredBefore(now);
    for (const name of fs.readdirSync(dir)) {
      if (!/^(copy|exchange)-[a-zA-Z0-9]{6}$/.test(name)) continue;
      await setImmediate();
      const slot = path.join(dir, name);
      try {
        if (fs.realpathSync(slot) !== slot) continue;
        if (name.startsWith("exchange-")) {
          this.collectExchange(slot, before);
          continue;
        }
        const receipt = path.join(slot, "record.json"), record = readJson(receipt);
        if (!(record?.saved > 0 && record.saved < before) || fs.existsSync(this.path(record.id))) continue;
        if (!await this.collectOne(slot, record)) {
          this.keptOther = true;
          continue;
        }
        fs.unlinkSync(receipt);
        fs.rmdirSync(slot);
      } catch { this.keptOther = true; }
    }
  }

  // Only an undo record in this account can vouch for a saved exchange.
  collectExchange(slot, before) {
    const file = path.join(slot, "name.json"), record = readJson(file);
    if (!record || !(record.saved > 0 && record.saved < before)) return;
    const { chat, turn, sum } = record;
    if (![chat, turn].every(id => /^[0-9a-f]{32}$/.test(id)) || !/^[0-9a-f]{64}$/.test(sum)) return;
    const undo = path.join(path.dirname(this.dir), "chats", chat, "undo");
    if (fs.realpathSync(undo) !== undo || contentOf(undo, turn + "." + sum) !== sum) return;
    const saved = path.join(slot, "saved"), stat = fs.lstatSync(saved);
    if (!stat.isFile() || stat.nlink !== 1 || contentOf(slot, "saved") !== sum) return;
    fs.unlinkSync(saved);
    fs.unlinkSync(file);
    fs.rmdirSync(slot);
  }

  async collectOne(slot, record) {
    const folder = path.join(slot, "files"), { project, backup } = record;
    const valid = () => fs.realpathSync(folder) === folder && sameFolder(record.made, identityOf(folder))
      && this.here(record) && fs.realpathSync(project) === project;
    if (!valid()) return false;
    const entries = [];
    if ((await treeState(folder, [""], new Set(), null, { entries })).tree !== record.tree) return false;
    const saved = new Set(backup?.files);
    const matches = ({ name, bytes, directory }) => {
      if (directory || (record.worktree && name === ".git" && bytes)) return true;
      if (!bytes) return false;
      const other = saved.has(posix(name)) ? backup.folder : project;
      if (other !== project && !sameFolder(backup.made, identityOf(other))) return false;
      return straight(other, name) && bytes === contentOf(other, name);
    };
    // Finish the inventory before touching a single entry. A missing file,
    // a symlink or an unverified repository leaves the archive intact.
    for (const [i, entry] of entries.entries()) {
      if (i % 48 === 47) await setImmediate();
      if (entry.linked || !valid() || !matches(entry)) return false;
    }
    for (const [i, entry] of entries.reverse().entries()) {
      if (i % 48 === 47) await setImmediate();
      const { name, bytes, directory } = entry;
      if (!valid() || !straight(folder, name)) return false;
      const file = path.join(folder, name), stat = fs.lstatSync(file, { bigint: true });
      if (stat.isSymbolicLink() || fingerprint(name, stat, null) !== entry.record || !matches(entry)) return false;
      if (directory) fs.rmdirSync(file);
      else if (bytes && stat.nlink === 1n && contentOf(folder, name) === bytes) fs.unlinkSync(file);
      else return false;
    }
    if (!valid()) return false;
    fs.rmdirSync(folder);
    return true;
  }

  /** The copy first: as long as it is written down, `tidy` finds what could not go. */
  async sweep(id, copy, checked = false) {
    try {
      if (copy?.ready) {
        const reason = await this.removeReady(copy, checked);
        if (reason) return this.defer(copy, reason);
      } else if (copy) {
        const current = this.ours(copy) ? copy : { ...copy, folder: asideOf(copy.folder) };
        if (this.ours(current)) {
          const slot = fs.mkdtempSync(path.join(this.recovery(), "unfinished-"));
          if (!this.ours(current)) return this.defer(copy, "other");
          fs.renameSync(current.folder, path.join(slot, "files"));
        }
        if (fs.existsSync(copy.folder) || fs.existsSync(asideOf(copy.folder))) return this.defer(copy, "other");
      }
      // One nobody let go of is only missing, and can come back: Git still has to know it then.
      if (copy?.tree && (!copy.ready || copy.going)) {
        if (copy.ready && fs.existsSync(copy.tree.git) && copy.removing?.git !== this.discardMark(copy, "")) return this.defer(copy, "changed");
        await this.trees.forget(copy.tree, copy.folder, copy.id);
        // The last one of the project takes the folder they lay in along.
        try { fs.rmdirSync(path.dirname(copy.folder)); } catch { /* others lie there */ }
      }
      await fs.promises.rm(this.path(id), { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      this.log("sweep_failed", { copy: id, error: error.code || error.name });
      if (copy?.ready) this.defer(copy, "unreadable");
    }
  }
}
