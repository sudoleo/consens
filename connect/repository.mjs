/**
 * Where a project stands in Git (docs/connect.md, "Stand des Projekts"): its
 * branch beside the one it goes into, what is not committed yet, and every line
 * that would come along with it. Only ever read.
 *
 * Git is asked in a folder of our own that borrows the repository's objects and
 * a copy of its index. A repository can name programs in its settings that Git
 * then runs, and a project somebody unpacked may bring such settings along. So
 * of those only a few plain values are taken over; the person's own settings
 * for all of their Git count as they always do. A repository within another one
 * has settings of its own, by which Git would look into it: so it never does,
 * whoever asks for it (QUIET, DIFF), and such a one is only named.
 */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";

import { copier } from "./clone.mjs";
import { count, difference, textOf } from "./difference.mjs";
import { BRANCH, gitOf, headOf, start } from "./folder.mjs";
import { keptBack, realFolder } from "./places.mjs";
import { childEnv } from "./policy.mjs";
import { stepBack } from "./process.mjs";
import { plainText } from "./proof.mjs";
import { contentOf, markOf, readPlain } from "./workspace.mjs";

const PATIENCE = 20_000;
const MOST_BYTES = 32 * 1024 * 1024;
const REFS_BYTES = 16 * 1024 * 1024;
export const MOST_FILES = 300;
const MOST_COMMITS = 30;
const MOST_TIPS = 500;
/** Of a folder with several repositories in it. */
const MOST_REPOSITORIES = 12;
const MOST_CHOICES = 100;
/** New files are counted by reading them, which nobody waits minutes for. */
const MOST_COUNTED = 200;
const MOST_ASKED = 200;
const FILE_BYTES = 1024 * 1024;
export const COMMIT_CHARS = 160;
/** What `diff` compares with where nothing was ever committed. */
const NOTHING = { sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321" };
export const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Values that say how files are written, never what to run. */
const PLAIN = new Set(["core.autocrlf", "core.eol", "core.safecrlf", "core.filemode", "core.ignorecase", "core.precomposeunicode", "core.symlinks", "core.sparsecheckout", "core.sparsecheckoutcone", "index.sparse", "extensions.objectformat"]);
/** Asked for by none of our questions, but each could start a program or take ages. */
export const QUIET = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.hooksPath=", "-c", "core.checkStat=minimal", "-c", "core.trustctime=false", "-c", "core.quotePath=false", "-c", "submodule.recurse=false", "-c", "status.submoduleSummary=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
const DIFF = ["--no-ext-diff", "--no-textconv", "--no-color", "--submodule=short", "--ignore-submodules=dirty"];

/** Whether calling Git opens a window: on a Mac without Apple's tools `/usr/bin/git` offers to install them. */
export function asksForTools(program) {
  if (process.platform !== "darwin" || fs.realpathSync(program) !== "/usr/bin/git") return false;
  return !["/Library/Developer/CommandLineTools/usr/bin/git", "/Applications/Xcode.app/Contents/Developer/usr/bin/git"].some((file) => fs.existsSync(file)) && !fs.existsSync("/var/db/xcode_select_link");
}

/** A program of the person's by its full path, or "": Windows would look for a bare name in the current folder first. */
export function installed(name, env = process.env) {
  const names = process.platform === "win32" ? [`${name}.exe`] : [name];
  for (const dir of (env.PATH || env.Path || "").split(path.delimiter)) {
    for (const file of dir && path.isAbsolute(dir) ? names.map((one) => path.join(dir, one)) : []) {
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch { /* the next place */ }
    }
  }
  return "";
}

/** Resolves to the program's output, and rejects where it fails, takes too long or says too much. */
export function output(program, args, { cwd, env, patience = PATIENCE, begun = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const input = Buffer.isBuffer(args.at(-1)) ? args.pop() : undefined;
    const child = execFile(program, args, { cwd, env, encoding: "buffer", timeout: patience, killSignal: "SIGKILL", maxBuffer: MOST_BYTES, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Error("git"), { code: "git", exit: error.code, said: String(stderr || "").slice(0, 400), out: stdout?.toString("utf8") || "" }));
      else resolve(stdout.toString("utf8"));
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
    stepBack(child);
    begun(child);
  });
}

const small = (file, most = 64 * 1024) => {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size <= most ? fs.readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
};
/** On a Mac Git says every name composed, and the disk as it was once written. Both name the same file there. */
const spelled = (name) => (process.platform === "darwin" ? name.normalize("NFC") : name);
export const parts = (text) => text.split("\0").slice(0, -1);

// A copied index can still describe a different file of the same size and
// time. Drop the stat cache in one batch, without changing the staged blobs.
// Inspect hidden entries only in the throwaway index. Never write through them.
export async function recheck(ask, selected = null, listed = null) {
  const lines = listed || parts(await ask("ls-files", "-v", "--stage", "-z"));
  // update-index would turn intent-to-add into a staged empty file.
  const intents = new Set(parts(await ask("diff-files", "--no-ext-diff", "--diff-filter=A", "--name-only", "-z")));
  const records = [];
  for (const line of lines) {
    const name = line.slice(line.indexOf("\t") + 1);
    if (intents.has(name) || (selected && !selected.has(name))) continue;
    if (name.includes("\ufffd")) throw new Error("unreadable");
    if (!/^[HhSs] (100644|100755|120000) [0-9a-f]+ 0\t/.test(line) || (selected && !line.startsWith("H "))) {
      if (selected) throw Object.assign(new Error("merge_open"), { code: "merge_open", files: [name] });
      continue;
    }
    records.push(line.slice(2));
  }
  if (records.length) await ask("update-index", "-z", "--index-info", Buffer.from(records.join("\0") + "\0"));
}

/** A tracked directory can become a separate repository. Cache only for one listing. */
function boundary(folder, behindLink) {
  const dirs = new Map();
  return (name) => {
    const parts = name.split("/");
    if (parts.some((part) => !part || part === "." || part === ".." || (path.sep === "\\" && /[\\:]/.test(part)))) return false;
    let dir = folder;
    for (const part of parts.slice(0, -1)) {
      dir = path.join(dir, part);
      if (!dirs.has(dir)) {
        try {
          const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
          // A removed directory, or one replaced by a file, still has a deletion to show.
          if (!stat || stat.isFile()) return true;
          // Git still lists deletions under a replacement link. Only the base commit has their bytes.
          if (stat.isSymbolicLink()) {
            behindLink?.add(name);
            return true;
          }
          dirs.set(dir, stat.isDirectory() && !fs.lstatSync(path.join(dir, ".git"), { throwIfNoEntry: false }));
        } catch {
          dirs.set(dir, false);
        }
      }
      if (!dirs.get(dir)) return false;
    }
    return true;
  };
}

/** Whether a repository keeps its objects itself. Git would also follow a link, or a list of other places, to what was never given to this chat. */
export function selfContained(common) {
  const objects = path.join(common, "objects");
  return !fs.lstatSync(objects).isSymbolicLink() && !fs.existsSync(path.join(objects, "info", "alternates"))
    && ["", "info", "pack"].every((dir) => fs.lstatSync(path.join(objects, dir), { throwIfNoEntry: false }) === undefined || fs.readdirSync(path.join(objects, dir), { withFileTypes: true }).every((entry) => !entry.isSymbolicLink()));
}

// The private Git directory used by inside() deliberately has none of the
// person's operation state. A clean status there cannot rule out a conflict
// they have resolved but have yet to continue or abort. REBASE_HEAD and
// AUTO_MERGE are no sign of one: Git leaves both behind when it is over.
const PENDING = /^(?:CHERRY_PICK_HEAD|REVERT_HEAD|MERGE_HEAD|BISECT_LOG|BISECT_START|rebase-apply|rebase-merge|sequencer|.*\.lock)$/i;
/** The name of what says so, or undefined. */
export const pending = (git) => fs.readdirSync(git).find(name => PENDING.test(name));
// Removing a worktree also removes its private Git directory. A merge into
// that worktree can have left the sole copy of a converted file there.
export const hasRecovery = git => fs.readdirSync(git).some(name => /^consens-(?:merge$|saved-)/i.test(name));
// gitOf resolves the native spelling of a local Git directory on Windows.
// Never resolve a link in place of that directory.
function localGit(place) {
  const dir = path.join(place, ".git");
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return "";
  if (process.platform !== "win32") return dir;
  const git = fs.realpathSync.native(dir);
  return path.dirname(git) === fs.realpathSync.native(place) ? git : "";
}

const indexOf = (git) => {
  const stat = fs.lstatSync(path.join(git, "index"), { throwIfNoEntry: false });
  return stat ? contentOf(git, "index") : "";
};

/** Commits that a reset may have left only in this copy's log. */
function sinceCopy(git, since, name = "HEAD") {
  const log = readPlain(git, path.join("logs", ...name.split("/")), REFS_BYTES);
  if (!log && !since) return [];
  if (!log?.bytes || log.bytes.length < since) return null;
  const commits = new Set();
  for (const line of log.bytes.subarray(since).toString("utf8").split("\n")) {
    if (!line) continue;
    const [from, to] = line.split(" ", 2);
    if (!COMMIT.test(from) || !COMMIT.test(to)) return null;
    for (const commit of [from, to]) if (!/^0+$/.test(commit)) commits.add(commit);
  }
  return [...commits];
}

// A copied worktree record can contain its own staged version. Neither its
// age nor an unchanged HEAD proves that the project still has those bytes.
function sameWorktrees(git, original) {
  const dirs = ["worktrees"];
  if (!fs.lstatSync(path.join(git, "worktrees"), { throwIfNoEntry: false })) return true;
  while (dirs.length) {
    const dir = dirs.pop();
    if (!fs.lstatSync(path.join(git, dir)).isDirectory()) return false;
    for (const entry of fs.readdirSync(path.join(git, dir), { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) dirs.push(file);
      else if (!entry.isFile() || contentOf(git, file) !== contentOf(original, file)) return false;
    }
  }
  return true;
}

// Check raw bytes: a clean status also covers converted line endings.
function stored(folder, name, blob) {
  const file = readPlain(folder, name.split("/").join(path.sep), FILE_BYTES);
  return Boolean(blob && file?.bytes && createHash(blob.length === 64 ? "sha256" : "sha1")
    .update("blob " + file.bytes.length + "\0").update(file.bytes).digest("hex") === blob);
}

/** The names a repository has for its commits, read where Git keeps them. */
export class Names {
  /** Of what `gitOf` found: a worktree shares all but its own HEAD with the repository it belongs to. */
  constructor({ git, common }) {
    Object.assign(this, { git, common });
  }

  get packed() {
    this.known ??= new Map(small(path.join(this.common, "packed-refs"), REFS_BYTES).split("\n").filter((line) => /^[0-9a-f]/.test(line)).map((line) => [line.slice(line.indexOf(" ") + 1), line.slice(0, line.indexOf(" "))]));
    return this.known;
  }

  /** The commit behind `refs/…`, or "". */
  commit(ref, deep = 0) {
    const said = small(path.join(this.common, ...ref.split("/")), 4096).trim();
    const [, other] = /^ref: (refs\/[^\u0000-\u0020]+)$/.exec(said) || [];
    if (other) return deep > 4 || other.includes("..") ? "" : this.commit(other, deep + 1);
    if (COMMIT.test(said)) return said;
    const packed = this.packed.get(ref) || "";
    return COMMIT.test(packed) ? packed : "";
  }

  /** Every name under `refs/<kind>/`, in full. */
  refs(kind) {
    const found = new Set([...this.packed.keys()].filter((ref) => ref.startsWith(`refs/${kind}/`)));
    const dir = path.join(this.common, "refs", kind);
    if (fs.existsSync(dir)) for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (entry.isFile()) found.add(["refs", kind, ...path.relative(dir, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep)].join("/"));
    return found;
  }

  /** Every commit such a name stands for. */
  tips(kind) { return new Set([...this.refs(kind)].map((ref) => this.commit(ref)).filter(Boolean)); }

  /** What every name stands for but those of other repositories: branches, tags, notes and whatever else a program put there. */
  own() {
    const dir = path.join(this.common, "refs");
    const kinds = new Set([...this.packed.keys()].map((ref) => ref.split("/")).filter((ref) => ref.length > 2).map(([, kind]) => kind));
    if (fs.existsSync(dir)) for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) kinds.add(entry.name);
    kinds.delete("remotes");
    return new Set([...kinds].flatMap((kind) => [...this.tips(kind)]));
  }

  get head() {
    const said = start(path.join(this.git, "HEAD")).trim();
    const branch = BRANCH.exec(said)?.[1];
    if (branch) return { branch, commit: this.commit(`refs/heads/${branch}`) };
    return { branch: "", commit: COMMIT.test(said) ? said : "" };
  }

  /** Display can omit a broken ref. A decision to delete cannot. */
  resolved() {
    const packed = readPlain(this.common, "packed-refs", REFS_BYTES);
    if (packed) {
      if (!packed.bytes) return false;
      for (const line of packed.bytes.toString("utf8").split("\n")) {
        if (!line || line.startsWith("#")) continue;
        if (line.startsWith("^") && COMMIT.test(line.slice(1))) continue;
        const [commit, ref, extra] = line.split(" ");
        if (!COMMIT.test(commit) || !ref?.startsWith("refs/") || extra !== undefined) return false;
      }
    }
    const dir = path.join(this.common, "refs");
    if (!fs.lstatSync(dir).isDirectory()) return false;
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      if (!entry.isFile()) return false;
      const name = path.relative(this.common, path.join(entry.parentPath ?? entry.path, entry.name));
      const text = readPlain(this.common, name, 4096)?.bytes?.toString("utf8").trim();
      if (COMMIT.test(text)) continue;
      const [, ref] = /^ref: (refs\/[^\s]+)$/.exec(text) || [];
      if (!ref || ref.includes("..") || !this.commit(ref)) return false;
    }
    return Boolean(this.head.commit);
  }

  /** The branch everything goes into, as `{ name, ref, remote }`, or null. */
  main(remote, wish = "") {
    const there = (name) => (BRANCH.test(`ref: refs/heads/${name}`) && this.commit(`refs/remotes/${remote}/${name}`) ? { name, ref: `refs/remotes/${remote}/${name}`, remote } : null);
    const local = (name) => (BRANCH.test(`ref: refs/heads/${name}`) && this.commit(`refs/heads/${name}`) ? { name, ref: `refs/heads/${name}`, remote: "" } : null);
    // A named target that is missing locally is not evidence for a different branch.
    if (wish) return (remote && there(wish)) || local(wish);
    if (remote) {
      const [, said] = new RegExp(`^ref: refs/remotes/${remote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(\\S+)$`).exec(small(path.join(this.common, "refs", "remotes", ...remote.split("/"), "HEAD"), 4096).trim()) || [];
      if (said) return there(said);
      const found = there("main") || there("master") || there("trunk");
      if (found) return found;
    }
    return local("main") || local("master") || local("trunk");
  }
}

// Even with -z, Git quotes control characters in patch headers. With
// core.quotePath=false non-ASCII letters are already present as UTF-8.
function patchPath(value) {
  const escapes = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r", "\\": "\\", '"': '"' };
  const name = value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1).replace(/\\([abtnvfr"\\]|[0-7]{3})/g, (_, key) => escapes[key] ?? String.fromCharCode(parseInt(key, 8))) : value;
  return name.slice(2);
}

/** Git's own text of several changed files, taken apart: `@@ line 12` and then the lines, for a line's number is counted from there (worklog.mjs `lineOf`). */
export function patched(text) {
  const found = new Map(), lines = text.split("\n");
  let name = "", old = "";
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    const [, was, now] = /^(?:--- (.+?)|\+\+\+ (.+?))\t?\r?$/s.exec(line) || [];
    if (line.startsWith("diff --git ")) name = old = "";
    else if (was) old = was === "/dev/null" ? "" : patchPath(was);
    else if (now) name = now === "/dev/null" ? old : patchPath(now);
    const [, before, start, after] = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line) || [];
    if (!start || !name) continue;
    let gone = Number(before ?? 1), here = Number(after ?? 1);
    const marked = [`@@ line ${start}`];
    // By their number: a changed line can look like a header.
    while ((gone > 0 || here > 0) && at + 1 < lines.length) {
      const one = lines[at += 1];
      if (one.startsWith("\\")) continue;
      if (!one.startsWith("+")) gone -= 1;
      if (!one.startsWith("-")) here -= 1;
      marked.push(one.replace(/\r$/, "") || " ");
    }
    found.set(name, [found.get(name), ...marked].filter(Boolean).join("\n"));
  }
  return found;
}

const stamp = (...values) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

function fileMark(folder, name) {
  try {
    const stat = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false });
    return stat && markOf(stat);
  } catch (error) {
    // A file can replace the folder of a deleted path.
    if (error.code !== "ENOTDIR") throw error;
    return undefined;
  }
}

function comparison({ names, settings, branch, commit }, into) {
  const remotes = [...settings.keys()].map((key) => /^remote\.(.+)\.url$/.exec(key)?.[1]).filter((name) => name && /^[\w./-]+$/.test(name) && !name.includes(".."));
  const said = branch && settings.get(`branch.${branch}.remote`);
  const remote = remotes.includes(said) ? said : remotes.includes("origin") ? "origin" : remotes[0] || "";
  const source = settings.get(`remote.${remote}.url`) || "";
  const address = settings.get("remote.upstream.url") || source;
  const wish = into(address, branch, source);
  const main = names.main(remote, wish);
  const other = main && names.commit(main.ref);
  const basis = stamp(branch, commit, remote, address, source, main?.ref, other, main ? "" : wish);
  return { remote, main, other, basis };
}

export class Repository {
  /** `tmp()`: a folder of ours. `home`: above it no repository is looked for. */
  constructor({ home = "", tmp, git = null, log = () => {}, usable = () => true }) {
    Object.assign(this, { home, tmp, git, log, usable, asking: new Map() });
  }

  get program() {
    if (this.git === null) {
      const found = installed("git");
      this.git = found && !asksForTools(found) ? found : "";
    }
    return this.git;
  }

  /** The repositories of a folder: the one it lies in, or those directly in it. */
  candidates(folder) {
    try {
      if (gitOf(folder, this.home) || fs.lstatSync(path.join(folder, ".git"), { throwIfNoEntry: false })) return [""];
      return fs.readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !keptBack(entry.name) && fs.existsSync(path.join(folder, entry.name, ".git"))).map(({ name }) => name).sort();
    } catch {
      return [];
    }
  }

  within(folder) {
    return this.candidates(folder).slice(0, MOST_REPOSITORIES);
  }

  allowed(folder, repository, candidates = this.candidates(folder)) {
    if (!candidates.includes(repository)) return false;
    const place = path.join(folder, repository);
    try {
      return !repository || (realFolder(place) === place && this.usable(folder, place) && gitOf(place, this.home)?.root === place);
    } catch {
      return false;
    }
  }

  /**
   * How `folder` stands. `into(address, branch, source)` may name another branch than the
   * main one that this one goes into. Two that ask at once get the same answer.
   */
  async state(folder, { into = () => "", repository = null } = {}) {
    if (!this.program) return { repositories: [], missing: "git" };
    const key = JSON.stringify([folder, repository]);
    if (this.asking.has(key)) return this.asking.get(key);
    const work = (async () => {
      const all = this.candidates(folder);
      const selected = repository === null ? all.slice(0, MOST_REPOSITORIES) : all.filter((name) => name === repository);
      const repositories = [];
      for (const name of selected) repositories.push(await this.status(folder, name, into, all));
      const scope = { kind: all[0] === "" ? "folder" : "children", total: all.length, choices: all.slice(MOST_REPOSITORIES, MOST_REPOSITORIES + MOST_CHOICES) };
      return { repositories, scope };
    })();
    this.asking.set(key, work);
    return work.finally(() => this.asking.delete(key));
  }

  async status(folder, name, into, candidates) {
    const found = this.allowed(folder, name, candidates) && await this.one(path.join(folder, name), into).catch((error) => { this.log(`git: ${error.exit ?? error.code ?? error.name}`); return null; });
    return { folder: name, ...(found || { unreadable: true }) };
  }

  /** Does `work(ask, repository)` with a repository of our own that looks at the person's. */
  async inside(folder, work, attributesOf = null) {
    const found = gitOf(folder, this.home);
    if (!found || !selfContained(found.common)) return null;
    const names = new Names(found);
    const { root, git } = found;
    const own = fs.mkdtempSync(path.join(this.tmp(), "git-"));
    try {
      const env = { ...childEnv(), GIT_DIR: own, GIT_WORK_TREE: root, GIT_INDEX_FILE: path.join(own, "index"), GIT_OBJECT_DIRECTORY: path.join(names.common, "objects"), GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", LC_ALL: "C" };
      const settings = await this.settings(names.common, own);
      const { commit, branch } = names.head;
      if (!commit && !branch) return null;
      for (const dir of ["refs", "objects", "info"]) fs.mkdirSync(path.join(own, dir));
      fs.writeFileSync(path.join(own, "HEAD"), commit ? `${commit}\n` : "ref: refs/heads/none\n");
      const plain = [...settings].filter(([key, value]) => PLAIN.has(key) && /^[\w-]{0,20}$/.test(value)).map(([key, value]) => { const at = key.indexOf("."); return `[${key.slice(0, at)}]\n\t${key.slice(at + 1)} = ${value}\n`; });
      fs.writeFileSync(path.join(own, "config"), `[core]\n\trepositoryformatversion = ${settings.has("extensions.objectformat") ? 1 : 0}\n\tbare = false\n${plain.join("")}`);
      const copy = copier();
      for (const [from, name] of [[git, "index"], [names.common, "shallow"], [names.common, "info/exclude"], [names.common, "info/attributes"], [git, "info/sparse-checkout"], ...fs.readdirSync(git).filter((name) => /^sharedindex\.[0-9a-f]+$/.test(name)).map((name) => [git, name])]) {
        try {
          const file = path.join(from, name);
          const stat = fs.lstatSync(file);
          if (!stat.isFile()) throw new Error("git file");
          await copy(file, path.join(own, name), stat.size);
          // Git only trusts what it noted of a file before the index was written: a newer copy would hide a change of the same second.
          if (name === "index") fs.utimesSync(path.join(own, name), new Date(), new Date(Math.floor(stat.mtimeMs / 1000) * 1000));
        } catch (error) {
          if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
        }
      }
      // The person's own settings can name filters as well, and the repository would choose which file goes through one. This place has the last word.
      const run = (place, args) => output(this.program, ["-C", place, ...QUIET, ...args], { cwd: own, env, patience: 120_000 });
      const attributes = attributesOf && await run(root, ["check-attr", "-z", "--stdin", "text", "eol", "working-tree-encoding", "filter", Buffer.from(attributesOf.join("\0") + "\0")]);
      fs.appendFileSync(path.join(own, "info", "attributes"), "\n* -filter\n");
      const ask = async (...args) => {
        if (args[0] === "status") await recheck((...batch) => run(root, batch));
        return run(folder, args);
      };
      return await work(ask, { root, attributes, prefix: path.relative(root, folder).split(path.sep).join("/"), names, settings, branch, commit, nothing: NOTHING[settings.get("extensions.objectformat")] || NOTHING.sha1 });
    } finally {
      fs.rmSync(own, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** The folders of which Git tracks nothing and which a rule ignores as a whole, or null where it does not say. */
  async ignored(folder) {
    if (!this.program || gitOf(folder, this.home)?.root !== folder) return null;
    return this.inside(folder, async (ask) => {
      const listed = parts(await ask("ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z")).filter((name) => name.endsWith("/")).map((name) => name.slice(0, -1));
      // The list also has a folder no rule names, where all that lies in it now is ignored. A new file there need not be.
      const ruled = new Set();
      for (let at = 0; at < listed.length; at += MOST_ASKED) {
        const said = await ask("check-ignore", "--", ...listed.slice(at, at + MOST_ASKED)).catch((error) => {
          if (error.exit === 1) return "";
          throw error;
        });
        // Git writes an unusual name in quotes. Such a folder is not found again here, and so not left out.
        for (const name of said.split("\n")) ruled.add(name);
      }
      return listed.filter((name) => ruled.has(name));
    });
  }

  /** What the repository says of itself, as words: read as a file, nothing in it is put into force. */
  async settings(common, cwd) {
    const file = path.join(common, "config");
    if (!fs.existsSync(file)) return new Map();
    const said = await output(this.program, ["config", "--file", file, "--no-includes", "--null", "--list"], { cwd, env: { ...childEnv(), GIT_DIR: cwd } });
    return new Map(parts(said).map((one) => { const at = one.indexOf("\n"); return at < 0 ? [one, "true"] : [one.slice(0, at), one.slice(at + 1)]; }));
  }

  /** The branch this one goes into and the commit both began with. */
  async against(ask, { names, settings, branch, commit, nothing }, into) {
    const { remote, main, other, basis } = comparison({ names, settings, branch, commit }, into);
    const said = branch && settings.get(`branch.${branch}.remote`);
    let from = "";
    if (commit && other) from = commit === other ? commit : (await ask("merge-base", commit, other).catch(() => "")).trim();
    const [, merged] = /^refs\/heads\/(.+)$/.exec((branch && said === remote && settings.get(`branch.${branch}.merge`)) || "") || [];
    const pushed = branch && remote && [merged, branch].filter(Boolean).map((name) => names.commit(`refs/remotes/${remote}/${name}`)).find(Boolean);
    return { basis, remote, main, other: from ? other : "", pushed: pushed || "", from: from || commit || nothing };
  }

  async one(folder, into) {
    return this.inside(folder, async (ask, about) => {
      const { branch, commit, prefix } = about;
      const { remote, main, other, pushed, from, basis } = await this.against(ask, about, into);
      const files = new Map(), behindLink = new Set(), belongs = boundary(folder, behindLink);
      // Refreshes our copy of the index as well, so that the comparison after it reads no file twice.
      const status = parts(await ask("status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty", "--", "."));
      const named = (name) => (prefix ? (name.startsWith(`${prefix}/`) ? name.slice(prefix.length + 1) : "") : name);
      const open = new Map();
      for (const line of status) {
        const kind = line[0];
        const name = named(kind === "?" ? line.slice(2) : line.split(" ").slice(kind === "u" ? 10 : 8).join(" "));
        if (name && !name.endsWith("/") && belongs(name)) open.set(name, kind);
      }
      // Status (without rename detection) covers every tracked difference against HEAD.
      // An untracked path never appears in git diff; it is counted separately below.
      const unchanged = from === commit && status.every((line) => line.startsWith("? "));
      const said = unchanged ? [] : parts(await ask("diff", ...DIFF, "--raw", "--numstat", "--abbrev=4", "-M", "-z", "--relative", from, "--"));
      const separate = new Map();
      for (let at = 0; at < said.length; at += 1) {
        const raw = /^:\d+ \d+ [0-9a-f.]+ [0-9a-f.]+ ([A-Z])/.exec(said[at]);
        if (raw) {
          const moved = "RC".includes(raw[1]);
          const [first, second] = [said[at + 1], moved ? said[at + 2] : ""];
          at += moved ? 2 : 1;
          const source = belongs(first);
          if (moved && source !== belongs(second)) {
            // Keep the side in this project, with its entire line count instead of a rename delta.
            if (!source) separate.set(second, "added");
            else if (raw[1] === "R") separate.set(first, "deleted");
            continue;
          }
          if (!source) continue;
          files.set(second || first, { kind: raw[1] === "A" || raw[1] === "C" ? "added" : raw[1] === "D" ? "deleted" : "changed", added: 0, removed: 0, ...(raw[1] === "R" ? { from: first } : {}) });
          continue;
        }
        // Only the two counts are tab-delimited. An empty path introduces a rename pair.
        const [, added, removed, name] = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(said[at]);
        const file = files.get(name || said[at + 2]);
        if (!name) at += 2;
        if (file && added !== "-") Object.assign(file, { added: Number(added), removed: Number(removed), lines: true });
      }
      if (separate.size) {
        const counts = parts(await ask("diff", ...DIFF, "--numstat", "--no-renames", "-z", "--relative", from, "--"));
        for (const line of counts) {
          const [, added, removed, name] = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(line);
          const kind = separate.get(name);
          if (kind) files.set(name, { kind, added: Number(added) || 0, removed: Number(removed) || 0, lines: added !== "-" });
        }
      }
      let counted = 0;
      for (const [name, kind] of open) {
        if (kind !== "?" || files.has(name)) continue;
        const plain = counted < MOST_COUNTED ? readPlain(folder, name, FILE_BYTES) : undefined;
        const text = plain?.bytes ? textOf(plain.bytes) : null;
        counted += 1;
        files.set(name, { kind: "added", added: text ? count("", text).added : 0, removed: 0, lines: text !== null, ...(plain === null ? { missing: true } : {}) });
      }
      const order = [...files].sort(([a], [b]) => (a < b ? -1 : 1));
      // Of a folder within a repository only what was done in it, as with the files.
      const here = ["--", ...(prefix ? ["."] : [])];
      const between = async (one, two) => one === two ? [0, 0] : (await ask("rev-list", "--left-right", "--count", `${one}...${two}`, ...here)).trim().split(/\s+/).map(Number);
      const [behind, ahead] = commit && other ? await between(other, commit) : [0, 0];
      const commits = ahead ? parts(await ask("log", "--no-show-signature", "--no-color", "-z", `--max-count=${MOST_COMMITS}`, "--format=%h %s", `${other}..${commit}`, ...here)) : [];
      const unpushed = pushed && commit ? (await between(pushed, commit))[1] : null;
      const shown = order.slice(0, MOST_FILES).map(([name, file]) => {
        const mark = behindLink.has(name) ? undefined : fileMark(folder, name);
        if (!mark && open.get(name) === "?") Object.assign(file, { missing: true, added: 0 });
        const lines = Boolean(file.lines && !file.missing && (file.added || file.removed) && ![name, file.from || ""].some(keptBack));
        // A checkout can preserve file size and timestamps across different commits.
        return { path: name, ...file, lines, seen: stamp(basis, from, mark), ...(open.has(name) ? { open: true } : {}), ...(open.get(name) === "u" ? { clash: true } : {}) };
      });
      return {
        branch: plainText(branch, 200), commit: commit.slice(0, 12), basis, unknown: !other, into: other && (main.name !== branch || main.remote) ? main.name : "", main: Boolean(other && main.name === branch),
        ahead, behind, unpushed, remote: Boolean(remote),
        commits: commits.map((line) => ({ id: line.slice(0, line.indexOf(" ")), title: plainText(line.slice(line.indexOf(" ") + 1), COMMIT_CHARS) })),
        open: open.size, names: new Set(files.keys()), total: order.length, sum: order.reduce(([a, b], [, { added, removed }]) => [a + added, b + removed], [0, 0]),
        files: shown,
      };
    });
  }

  /** The changed lines of `files` (as `state` gives them) with a few around them, as `Map(path -> text)`: all of them in one question. One Git does not know yet, or that is no text, is missing. */
  async changed(folder, repository, files, { into = () => "" } = {}) {
    if (!files.length || !this.allowed(folder, repository)) return new Map();
    const place = path.join(folder, repository), belongs = boundary(place);
    files = files.filter(({ path: name, from }) => belongs(name) && (!from || belongs(from)));
    if (!files.length) return new Map();
    return this.inside(place, async (ask, about) => {
      const { from } = await this.against(ask, about, into);
      return patched(await ask("diff", ...DIFF, "-p", "-U3", "-M", "-z", "--src-prefix=a/", "--dst-prefix=b/", "--relative", from, "--", ...files.flatMap((one) => [one.from, one.path]).filter(Boolean).map((name) => `:(literal)${name}`)));
    });
  }

  /** The checkout can change while a repair waits for a slot. Read HEAD synchronously at dispatch. */
  atHead(folder, repository, branch, commit) {
    const found = this.allowed(folder, repository) && gitOf(path.join(folder, repository), this.home);
    const head = found && new Names(found).head;
    return head?.branch === branch && head.commit === commit;
  }

  /** Read HEAD after the asynchronous settings lookup so its branch and commit belong together. */
  async view(folder, repository, into = () => "") {
    const found = this.program && this.allowed(folder, repository) ? gitOf(path.join(folder, repository), this.home) : null;
    if (!found) return null;
    const names = new Names(found);
    const settings = await this.settings(names.common, this.tmp()).catch(() => new Map());
    const { branch, commit } = names.head;
    const { basis } = comparison({ names, settings, branch, commit }, into);
    const remote = settings.has(`remote.${settings.get(`branch.${branch}.remote`)}.url`) ? settings.get(`branch.${branch}.remote`) : "origin";
    const source = settings.get(`remote.${remote}.url`) || "";
    const origin = branch && source && names.main(remote)?.name !== branch ? { address: settings.get("remote.upstream.url") || source, source, branch, commit } : null;
    return { origin, basis };
  }

  async origin(folder, repository = "") {
    return (await this.view(folder, repository))?.origin || null;
  }

  /** Git refreshes the index's timestamps even on status. Compare the entries, including conflict stages and gitlinks, in isolation. */
  async indexState(folder, known) {
    if (!this.program || known.length > MOST_REPOSITORIES) return null;
    // gitOf resolves a submodule's gitdir natively. Windows can expand an 8.3
    // prefix there even when realpathSync left it on the copy. Still reject links.
    if (fs.realpathSync(folder) !== folder) return null;
    folder = fs.realpathSync.native(folder);
    const hash = createHash("sha256");
    const modules = [], indexes = [];
    for (const name of [...known].sort()) {
      const root = path.dirname(path.join(folder, name));
      const found = gitOf(root, this.home);
      if (found?.root !== root || found.git !== found.common) return null;
      const { git } = found;
      if (!git.startsWith(folder + path.sep) || fs.realpathSync(git) !== git) return null;
      // A submodule keeps its index under the enclosing repository's modules/.
      if (git !== path.join(folder, name)) modules.push(path.relative(folder, root));
      indexes.push(path.relative(folder, path.join(git, "index")));
      const listed = await this.inside(root, async (ask, { names }) => {
        if (names.git !== git) return null;
        return ask("ls-files", "-v", "--stage", "--resolve-undo", "-z");
      });
      if (listed === null || listed.includes("\ufffd")) return null;
      hash.update(JSON.stringify([name, listed]));
      for (const line of parts(listed)) {
        if (!/^(?:. )?160000 /.test(line)) continue;
        const file = line.slice(line.indexOf("\t") + 1);
        if (!file || file.split(/[\\/]/).some(part => !part || part === "." || part === "..") || path.isAbsolute(file)) return null;
        modules.push(path.join(path.dirname(name), file));
      }
    }
    return { entries: hash.digest("hex"), modules, indexes };
  }

  /**
   * What a folder would take along that is nowhere else: null where something
   * was not committed or not pushed, else those of `names`, its changed files,
   * that Git does not keep, and the branch the others are on. What the
   * repository of `original` has, the folder it was copied from, is not lost.
   * `known` are the repositories of the folder, each as the path of its `.git`:
   * null as well where one is not looked at here by itself. With `unchanged`
   * only the state omitted by the fingerprint matters: this cannot exempt
   * any changed file from comparison.
   */
  async alone(folder, names, original, known, { unchanged = false, logs = {} } = {}) {
    if (!known.length || !this.program) return null;
    const left = new Set(names), here = this.within(folder);
    if (here.length !== known.length || known.some((name) => !here.some((repository) => path.join(repository, ".git") === name))) return null;
    let branch = "";
    for (const repository of here) {
      const place = path.join(folder, repository), other = gitOf(path.join(original, repository), this.home);
      // A worktree or a submodule keeps its commits elsewhere.
      const git = localGit(place);
      if (other?.root !== path.join(original, repository) || !git) return null;
      const source = new Names(other);
      if (pending(git) || hasRecovery(git) || !source.resolved() || !sameWorktrees(git, source.common)) return null;
      const index = indexOf(git);
      const inside = repository ? `${repository}/` : "";
      const kept = await this.inside(place, async (ask, { names: refs }) => {
        if (refs.git !== git || !refs.resolved()) return null;
        const listed = parts(await ask("ls-files", "--stage", "-z")).map((line) => [line.slice(0, 6), line.slice(line.indexOf("\t") + 1), line.split(" ", 2)[1]]);
        // What stands in one that Git only names here, nobody has looked at.
        if (listed.some(([mode]) => mode === "160000")) return null;
        // The fingerprint ignores the index: even staging a blob Git already
        // knows can leave every object and working file exactly as it was.
        if (unchanged) {
          if (await ask("diff", ...DIFF, "--cached", "--name-only", "-z")) return null;
          return new Set();
        }
        if (await ask("status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=dirty")) return null;
        const recent = sinceCopy(git, logs[`${inside}.git`] || 0);
        if (!recent) return null;
        const far = refs.tips("remotes");
        const there = new Set([...source.tips("heads"), source.head.commit, source.commit("refs/stash"), ...far]);
        const mine = [...refs.tips("heads"), refs.head.commit, refs.commit("refs/stash"), ...recent].filter((commit) => commit && !there.has(commit));
        if (mine.length > MOST_TIPS || (mine.length && !far.size) || (mine.length && (await ask("rev-list", "--max-count=1", ...mine, "--not", ...[...far].slice(-MOST_TIPS))).trim())) return null;
        return new Map(listed.map(([, name, blob]) => [name, blob]));
      });
      if (!kept || pending(git) || index !== indexOf(git)) return null;
      if (unchanged) continue;
      for (const name of left) if (name.startsWith(inside) && (stored(folder, name, kept.get(name.slice(inside.length))) || !fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false }))) left.delete(name);
      branch ||= headOf(path.join(place, ".git"));
    }
    return { left: [...left], branch };
  }

  /**
   * Whether the repositories of `original` have every commit a copy of that
   * folder names or has stood on since, so that only files can still be
   * missing there. False as well where one cannot be read for certain, where
   * something is unfinished, and where a version is staged that no file has.
   * `compared(name)`: whether the files of the two folders are compared there.
   * Git can know files in a folder that is left out of that (`Pods`).
   */
  async held(folder, original, known, { logs = {}, compared = () => true } = {}) {
    if (!known.length || !this.program) return false;
    const here = this.within(folder);
    if (here.length !== known.length || known.some((name) => !here.some((repository) => path.join(repository, ".git") === name))) return false;
    for (const repository of here) {
      const git = localGit(path.join(folder, repository)), root = path.join(original, repository), other = gitOf(root, this.home);
      if (other?.root !== root || !git) return false;
      const source = new Names(other);
      if (pending(git) || hasRecovery(git) || !source.resolved() || !sameWorktrees(git, source.common)) return false;
      const index = indexOf(git), inside = repository ? `${repository}/` : "";
      const mine = await this.inside(path.join(folder, repository), async (ask, { names: refs }) => {
        if (refs.git !== git || !refs.resolved()) return null;
        if (parts(await ask("ls-files", "--stage", "-z")).some((line) => line.startsWith("160000"))) return null;
        const open = await ask("status", "--porcelain", "-z", "--untracked-files=no", "--no-renames", "--ignore-submodules=dirty");
        if (parts(open).some((line) => /^(?:U.|.U|[^ ][^ ]) /.test(line) || !compared(inside + line.slice(3)))) return null;
        const recent = sinceCopy(git, logs[`${inside}.git`] || 0), stashed = sinceCopy(git, 0, "refs/stash");
        return recent && stashed && [...refs.own(), refs.head.commit, refs.commit("refs/stash"), ...recent, ...stashed].filter(Boolean);
      });
      if (!mine || pending(git) || index !== indexOf(git)) return false;
      const stashes = sinceCopy(source.common, 0, "refs/stash");
      const there = new Set([source.head.commit, ...source.tips("heads"), ...(stashes || []), source.commit("refs/stash"), ...source.own(), ...source.tips("remotes")].filter(Boolean));
      const open = [...new Set(mine)].filter((commit) => !there.has(commit));
      if (open.length > MOST_TIPS) return false;
      // Asked in the original: a commit it does not know is an error there, and so an answer as well.
      const only = open.length ? await this.inside(root, (ask) => ask("rev-list", "--max-count=1", ...open, "--not", ...[...there].slice(0, MOST_TIPS))).catch(() => null) : "";
      if (only === null || only.trim()) return false;
    }
    return true;
  }

  /** Where a copy keeps its state in Git: it has a repository of its own, a worktree that of the project (`other`). "" for anything else. */
  ownGit(place, other) {
    const git = localGit(place);
    if (git) return git;
    const found = gitOf(place, this.home);
    return found?.root === place && other && found.common === other.common ? found.git : "";
  }

  /**
   * Which of `names` a copy has committed and pushed, and from which branch:
   * they reach the folder it was made of through Git, so they must not be
   * written there as well, where they would stand in the way of a pull.
   * `unknown`: gone from the copy, and the project's Git never knew them. No
   * pull takes those away, and Git has no version of them either.
   */
  async pushed(folder, names, original, known) {
    const gone = new Set(), unknown = new Set();
    let branch = "";
    if (!this.program || !known.length) return { names: gone, unknown, branch };
    const inner = known.map((name) => path.dirname(name)).map((name) => (name === "." ? "" : name.split(path.sep).join("/"))).sort((a, b) => b.length - a.length);
    const left = new Set(names);
    for (const repository of inner) {
      const place = path.join(folder, repository), other = gitOf(path.join(original, repository), this.home), git = this.ownGit(place, other);
      const inside = repository ? `${repository}/` : "", mine = [...left].filter((name) => name.startsWith(inside));
      for (const name of mine) left.delete(name);
      if (!mine.length || !other || !git || pending(git)) continue;
      const before = new Names(other).head.commit;
      const kept = await this.inside(place, async (ask, { names: refs }) => {
        const far = [...refs.tips("remotes")], { commit } = refs.head;
        if (refs.git !== git || !commit || commit === before || !far.length || (await ask("rev-list", "--max-count=1", commit, "--not", ...far.slice(-MOST_TIPS))).trim()) return null;
        const open = new Set(parts(await ask("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=dirty")).map((line) => spelled(line.slice(3))));
        const missing = mine.map((name) => name.slice(inside.length)).filter((name) => !fs.lstatSync(path.join(place, name), { throwIfNoEntry: false }));
        const tracked = missing.length ? new Set(parts(await this.inside(path.join(original, repository), (there) => there("ls-files", "-z")).catch(() => null) || "").map(spelled)) : null;
        for (const name of missing) if (!tracked.has(spelled(name)) && !open.has(spelled(name))) unknown.add(inside + name);
        const blobs = new Map(parts(await ask("ls-files", "--stage", "-z")).map(line => [spelled(line.slice(line.indexOf("\t") + 1)), line.split(" ", 2)[1]]));
        const trackedHere = mine.map(name => name.slice(inside.length)).filter(name => stored(place, name, blobs.get(spelled(name))));
        return new Set([...trackedHere, ...missing.filter((name) => !unknown.has(inside + name))].map(spelled).filter((name) => !open.has(name)));
      }).catch(() => null);
      if (!kept) continue;
      for (const name of mine) if (kept.has(spelled(name.slice(inside.length)))) gone.add(name);
      branch ||= headOf(git);
    }
    return { names: gone, unknown, branch };
  }

  /**
   * Of these changed files those with which work would be gone that no commit
   * of the project has: files no commit knows which are gone from the copy,
   * and files that stand in it as they were committed. `git stash -u`, `git clean` and
   * `git checkout .` do that to a copy, which began with what the project had.
   */
  async uncommitted(folder, names, original, known) {
    const lost = new Set(), left = new Set(names);
    if (!this.program || !known.length) return lost;
    const inner = known.map((name) => path.dirname(name)).map((name) => (name === "." ? "" : name.split(path.sep).join("/"))).sort((a, b) => b.length - a.length);
    for (const repository of inner) {
      const place = path.join(folder, repository), inside = repository ? `${repository}/` : "";
      const mine = [...left].filter((name) => name.startsWith(inside)).map((name) => name.slice(inside.length));
      for (const name of mine) left.delete(inside + name);
      if (!mine.length) continue;
      const tree = await this.inside(path.join(original, repository), async (ask, { commit }) => (commit ? ask("ls-tree", "-r", "-z", commit) : "")).catch(() => null);
      const saved = new Map(parts(tree || "").map((line) => {
        const at = line.indexOf("\t"), [mode, , hash] = line.slice(0, at).split(" ");
        return [spelled(line.slice(at + 1)), { mode, hash }];
      }));
      const same = [];
      for (const name of mine) {
        const stat = fs.lstatSync(path.join(place, name), { throwIfNoEntry: false }), kept = saved.get(spelled(name));
        if (!stat && !kept) lost.add(inside + name);
        // With other rights than the commit it was changed after all.
        else if (stat?.isFile() && kept && (process.platform === "win32" || (kept.mode === "100755") === Boolean(stat.mode & 0o100))) same.push(name);
      }
      await this.inside(place, async (ask) => {
        for (let at = 0; at < same.length; at += 100) {
          const some = same.slice(at, at + 100), hashes = (await ask("hash-object", "--", ...some)).trim().split("\n");
          for (const [index, name] of some.entries()) if (hashes[index] === saved.get(spelled(name)).hash) lost.add(inside + name);
        }
      }).catch(() => null);
    }
    return lost;
  }

  /** Whether Git would commit the file with exactly this text: on Windows it writes other line ends into the folder than it keeps, and those are no change. */
  async stores(ask, name, text) {
    const sum = (await ask("hash-object", "--", name).catch(() => "")).trim();
    return sum === createHash(sum.length === 64 ? "sha256" : "sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
  }

  /** The lines of one of these files, or null where there are none to show. */
  async lines(folder, { repository = "", path: name, from = "", seen: expected }, { into = () => "" } = {}) {
    if (!this.program || !this.allowed(folder, repository)) return null;
    const place = path.join(folder, repository), behindLink = new Set(), belongs = boundary(place, behindLink);
    if ([name, from].some((one) => keptBack(one)) || !belongs(name) || (from && !belongs(from))) return null;
    return this.inside(place, async (ask, about) => {
      const { from: base, basis } = await this.against(ask, about, into);
      const was = await ask("cat-file", "blob", `${base}:./${from || name}`).catch(() => "");
      const deleted = behindLink.has(name);
      if (deleted && (from || !was)) return null;
      const now = deleted ? null : readPlain(place, name.split("/").join(path.sep), FILE_BYTES);
      if (now === null && !was) return { missing: true };
      if (expected && expected !== stamp(basis, base, now?.mark)) return null;
      const text = now?.bytes ? textOf(now.bytes) : now === null ? "" : null;
      if (text === null || was.includes("\0") || was.length > FILE_BYTES) return null;
      const plain = was && !was.includes("\r\n") ? text.replaceAll("\r\n", "\n") : text;
      const current = plain !== text && await this.stores(ask, name, plain) ? plain : text;
      if (expected && !deleted && fileMark(place, name) !== now?.mark) return null;
      const names = new Names(about.names);
      if (comparison({ ...about, names, ...names.head }, into).basis !== basis) return null;
      return difference(was, current);
    });
  }
}
