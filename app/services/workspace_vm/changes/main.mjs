/**
 * What an answer changed in the workspace, and taking it back. It runs in the
 * VM as the agent's user, sent there with every call (agent_changes.py), so a
 * workspace needs no setup for it. What is a change, what is shown of it and
 * when a file may go back is decided by the program for the user's own computer
 * (connect/changes.mjs, connect/undo.mjs); here is only what differs: one
 * process before the answer and one after it, repositories beside the chat's
 * folder, and what git knows already.
 *
 *   <base>/last.json                       whose message looked last
 *   <base>/chats/<chat>/job.json           how it was before a message that still works
 *   <base>/chats/<chat>/copies/            files as they were then, until it ends
 *   <base>/chats/<chat>/turns/<turn>.json  the folders an answer changed something in
 *   <base>/chats/<chat>/<folder>/undo/     both versions of what changed (undo.mjs)
 *
 * `globalThis.request` comes in front of the program. Every line it prints is JSON.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import { compare, copy, copyOf, entryOf, LIMITS, list, nobody } from "../../../../connect/changes.mjs";
import { identityOf, sameFolder } from "../../../../connect/identity.mjs";
import { ignoredIn } from "../../../../connect/ignored.mjs";
import { Undo } from "../../../../connect/undo.mjs";

const { request } = globalThis;
const { base, chat, turn, roots } = request;
const home = path.join(base, "chats", chat);
const JOB = path.join(home, "job.json");
const LAST = path.join(base, "last.json");
const COPIES = path.join(home, "copies");
const LISTED = 200;
/** Milliseconds for looking before an answer, for copying beside it and for comparing after it. */
const TIME = { list: 1400, copy: 20_000, end: 8000, git: 2000 };
const DAY = 86_400_000;
/** The commit github_import made of what came (agent_github.IMPORT_REF). */
const IMPORTED = "refs/consens/import";
const NONE = /^0+$/;

const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const read = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.new`, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(`${file}.new`, file);
};
const remove = (place) => fs.rmSync(place, { recursive: true, force: true });
const log = (error) => say({ failed: error.code || error.name });
const posix = (name) => name.split(path.sep).join("/");

/** What git prints, or null. The settings of a repository start no program here that could hold this up. */
function git(folder, args, { input = undefined, room = 32 * 1024 * 1024, time = TIME.git } = {}) {
  const done = spawnSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "--no-optional-locks", "-C", folder, ...args],
    { input, maxBuffer: room, timeout: time, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["pipe", "pipe", "ignore"] });
  return done.status === 0 ? done.stdout : null;
}
const parts = (bytes) => (bytes ? bytes.toString("utf8").split("\0").filter(Boolean) : []);

/** The chat's folder and the repositories beside it, those worked in last first. `key` stands in front of their names in the list. */
function places() {
  const found = [{ key: "", folder: roots.chat }];
  let names = [];
  try {
    names = fs.readdirSync(roots.repos, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
  } catch { /* none yet */ }
  const at = (folder) => Math.max(...[folder, path.join(folder, ".git", "index")].map((name) => fs.lstatSync(name, { throwIfNoEntry: false })?.mtimeMs || 0));
  const repos = names.map((name) => ({ key: `~/repos/${name}/`, folder: path.join(roots.repos, name) }));
  found.push(...repos.map((one) => ({ ...one, at: at(one.folder) })).sort((a, b) => b.at - a.at).map(({ key, folder }) => ({ key, folder })));
  return found.flatMap(({ key, folder }) => {
    try {
      return [{ key, folder: fs.realpathSync(folder) }];
    } catch {
      return [];
    }
  });
}

/** The repositories in a folder, itself included, as names with "/" behind. */
function repositories(folder) {
  const is = (dir) => Boolean(fs.lstatSync(path.join(folder, dir, ".git"), { throwIfNoEntry: false }));
  const below = (dir) => {
    try {
      return fs.readdirSync(path.join(folder, dir), { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules").map(({ name }) => path.join(dir, name));
    } catch {
      return [];
    }
  };
  if (is("")) return [""];
  const first = below("");
  return [...first, ...first.filter((dir) => !is(dir)).flatMap(below)].filter(is).slice(0, 20).map((dir) => `${dir}/`);
}

/** Every file git has exactly like that: its name in `folder` and where git keeps it. Those need no copy. */
function known(folder, repos) {
  const blobs = {};
  for (const repo of repos) {
    const dir = path.join(folder, repo);
    const listed = parts(git(dir, ["ls-files", "-s", "-z"]));
    const different = listed.length ? git(dir, ["diff-files", "--name-only", "-z"]) : null;
    if (different === null) continue;
    const other = new Set(parts(different));
    for (const line of listed) {
      const [, mode, blob, stage, name] = /^(\d+) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(line) || [];
      if (mode?.startsWith("100") && stage === "0" && !other.has(name)) blobs[repo + name] = blob;
    }
  }
  return blobs;
}

/** Writes what git keeps of these files where the copies of the others are. */
function unpack(job, wanted) {
  for (const repo of job.repos) {
    const mine = wanted.filter(([name]) => name.startsWith(repo) && !job.repos.some((other) => other.length > repo.length && name.startsWith(other)));
    if (!mine.length) continue;
    const dir = path.join(job.folder, repo);
    const asked = (some) => some.map(([, blob]) => `${blob}\n`).join("");
    const sizes = (git(dir, ["cat-file", "--batch-check=%(objectsize)"], { input: asked(mine) })?.toString() || "").split("\n").map(Number);
    mine.forEach(([name], index) => { const old = job.before.files.get(path.normalize(name)); if (old.git && sizes[index] >= 0) old.size = sizes[index]; });
    let room = LIMITS.copies;
    const some = mine.filter((_, index) => sizes[index] <= LIMITS.whole && (room -= sizes[index]) >= 0);
    const bytes = some.length ? git(dir, ["cat-file", "--batch"], { input: asked(some), room: LIMITS.copies + 1024 * 1024 }) : null;
    if (!bytes) continue;
    let at = 0;
    for (const [name] of some) {
      const end = bytes.indexOf(10, at);
      const size = Number(bytes.subarray(at, end).toString().split(" ")[2]);
      if (!Number.isSafeInteger(size)) break;
      const full = path.normalize(name);
      fs.writeFileSync(copyOf(job, full, job.before.files.get(full)), bytes.subarray(end + 1, end + 1 + size), { mode: 0o600 });
      at = end + 2 + size;
    }
  }
}

/** The commit a repository began with that came during the answer, or "". What came with it is nobody's change. */
function came(dir) {
  const imported = git(dir, ["rev-parse", "--verify", "-q", IMPORTED])?.toString().trim();
  if (imported) return imported;
  try {
    const [first] = fs.readFileSync(path.join(dir, ".git", "logs", "HEAD"), "utf8").split("\n", 1);
    const [, commit] = /^0+ ([0-9a-f]+) .*\tclone: /.exec(first) || [];
    return commit || "";
  } catch {
    return "";
  }
}

/** Puts a repository that came during the answer into how it was before, as it came. Returns what git has to give for it. */
function arrived(job, repo) {
  const dir = path.join(job.folder, repo);
  const commit = came(dir);
  const listed = commit ? parts(git(dir, ["ls-tree", "-r", "-z", commit])) : [];
  const raw = listed.length ? git(dir, ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-ext-diff", "--no-textconv", commit, "--"], { time: TIME.git * 2 }) : null;
  if (raw === null) return [];
  const different = new Set(parts(raw).filter((part) => !part.startsWith(":")));
  const wanted = [];
  for (const line of listed) {
    const [, mode, blob, name] = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(line) || [];
    if (!mode?.startsWith("100") || NONE.test(blob)) continue;
    const full = path.normalize(repo + name);
    for (let up = path.dirname(full); up !== "." && !job.before.dirs.has(up); up = path.dirname(up)) job.before.dirs.add(up);
    if (different.has(name)) {
      job.before.files.set(full, { git: true, size: 0, mtimeMs: 0, ino: 0, stamp: `git ${blob}`, one: true, mode: Number.parseInt(mode.slice(3), 8), born: 0 });
      wanted.push([repo + name, blob]);
    } else {
      const stat = fs.lstatSync(path.join(job.folder, full), { throwIfNoEntry: false });
      if (stat) job.before.files.set(full, entryOf(stat));
    }
  }
  return wanted;
}

const packed = ({ files, dirs, unseen, aside, inside, whole }) => ({ files: [...files], dirs: [...dirs], unseen: [...unseen], aside: [...aside], inside: inside && [...inside], whole });
const unpacked = ({ files, dirs, unseen, aside, inside, whole }) => ({ files: new Map(files), dirs: new Set(dirs), unseen: new Set(unseen), aside: new Set(aside), inside: inside && new Set(inside), whole });
const placeOf = (key) => path.join(COPIES, hash(key));

/** What is different since the message in `job.json` began. */
function finish(job, edited = []) {
  const until = Date.now() + TIME.end;
  const now = places();
  const files = [];
  const lines = [];
  const changed = [];
  let [more, partial, project] = [0, false, false];
  for (const { key, folder } of now) {
    const old = job.roots.find((one) => one.key === key);
    // Nobody had the time to look at it before, so nobody can say what is new.
    if (old?.late) continue;
    const there = old && sameFolder(old.at, identityOf(folder));
    const dir = path.join(home, hash(key));
    const one = {
      folder, at: identityOf(folder), place: placeOf(key), begun: job.begun, open: true, log, turn: job.turn, shown: path.join(dir, "shown.json"), undo: path.join(dir, "undo"),
      before: there ? unpacked(old.before) : nobody(), left: ignoredIn(folder, path.dirname(roots.repos)), repos: repositories(folder),
      edited: edited.map((name) => path.relative(folder, name)).filter((name) => name && !name.startsWith("..") && !path.isAbsolute(name)),
    };
    for (const place of [one.place, dir]) fs.mkdirSync(place, { recursive: true, mode: 0o700 });
    const wanted = there ? Object.entries(old.blobs).filter(([name]) => {
      const file = one.before.files.get(path.normalize(name));
      const stat = file && fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false });
      return file && (!stat || entryOf(stat).stamp !== file.stamp);
    }) : [];
    for (const repo of one.repos) if (!there || !old.repos.includes(repo)) wanted.push(...arrived(one, repo));
    unpack(one, wanted.slice(0, 2 * LISTED));
    remove(one.shown);
    const found = compare(one, { over: () => Date.now() > until });
    const shown = read(one.shown)?.files || [];
    remove(one.shown);
    if (!found) continue;
    changed.push(key);
    const room = LISTED - files.length;
    files.push(...found.files.slice(0, room).map((file) => ({ ...file, path: key + file.path })));
    lines.push(...found.files.slice(0, room).map((_, index) => shown[index] || null));
    more += found.more + Math.max(0, found.files.length - room);
    partial ||= found.partial === true;
    // A repository that was deleted has no .git to be seen by anymore.
    project ||= Boolean(key) || found.project || Boolean(there && old.repos.some((repo) => found.files.some((file) => file.path.startsWith(repo))));
  }
  if (changed.length) write(path.join(home, "turns", `${job.turn}.json`), changed);
  return files.length ? { files, more, ...(partial ? { partial } : {}), project, lines } : null;
}

/** The way back needs the versions (undo.mjs); how a message began is over with it. */
function over() {
  remove(JOB);
  remove(COPIES);
}

/** What a chat of the program on the user's computer has in its store, for one folder. */
class Taking extends Undo {
  constructor(key, folder) {
    const dir = path.join(home, hash(key));
    const state = { id: chat, turn_count: 0, turns: [], ...read(path.join(dir, "state.json")) };
    super({
      store: { dir, chats: new Map([[chat, state]]), get: () => state, path: (_, name) => path.join(dir, name), findTurn: () => null,
        // Nothing waits here for a disk that is full: this process ends with its answer.
        late: new Map(), waiting: () => undefined, write,
        save: (next) => { for (const name of Object.keys(state)) delete state[name]; Object.assign(state, next); write(path.join(dir, "state.json"), state); } },
      place: () => true, busy: () => null, log: (_, { error }) => log({ code: error }),
    });
    this.folder = folder;
  }

  /** The chat's folder gets another name with its title, and a disk that was asleep or restored may number its folders anew: it is this one wherever it lies. */
  record(id, of) {
    const record = super.record(id, of);
    return record && { ...record, folder: this.folder, at: identityOf(this.folder) };
  }
}

function begin() {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const last = read(LAST);
  const left = read(JOB);
  // Its message ended with the server. With somebody else's in between, not all that is different is its own.
  if (left && left.turn !== turn && last?.chat === chat && last.turn === left.turn) {
    const changes = finish(left);
    if (changes) say({ left: left.turn, changes });
  }
  over();
  const begun = Date.now();
  const late = () => Date.now() - begun > TIME.list;
  const jobs = [];
  for (const { key, folder } of places()) {
    if (late()) { jobs.push({ key, late: true }); continue; }
    const taking = new Taking(key, folder);
    if (taking.store.get().undoing) taking.recover();
    const before = list(folder, { left: ignoredIn(folder, path.dirname(roots.repos)), over: late });
    const repos = late() ? [] : repositories(folder);
    jobs.push({ key, folder, at: identityOf(folder), before, repos, blobs: late() ? {} : known(folder, repos) });
  }
  write(LAST, { chat, turn });
  write(JOB, { turn, begun, roots: jobs.map((job) => (job.late ? job : { ...job, before: packed(job.before) })) });
  let open = jobs.filter((job) => !job.late).length;
  const ready = () => { open -= 1; if (open <= 0) { open = Infinity; say({ ready: true }); } };
  for (const { key, folder, before, blobs, late: skipped } of jobs) {
    if (skipped) continue;
    const others = new Map([...before.files].filter(([name]) => !Object.hasOwn(blobs, posix(name))));
    let told = false;
    const once = () => { if (!told) { told = true; ready(); } };
    try {
      copy({ folder, place: placeOf(key), before: { files: others } }, { over: () => Date.now() - begun > TIME.copy, ready: once });
    } catch (error) {
      log(error);
    }
    once();
  }
  if (open !== Infinity) say({ ready: true });
}

function end() {
  const job = read(JOB);
  if (job?.turn !== turn) return;
  if (!request.drop) say({ changes: finish(job, request.edited) });
  over();
  // Copies of a chat whose message ended with the computer.
  for (const name of fs.readdirSync(path.join(base, "chats"))) {
    const copies = path.join(base, "chats", name, "copies");
    if (Date.now() - (fs.lstatSync(copies, { throwIfNoEntry: false })?.mtimeMs || Date.now()) > DAY) remove(copies);
  }
}

async function undo() {
  const keys = read(path.join(home, "turns", `${turn}.json`)) || [];
  const own = (name) => keys.filter((key) => name.startsWith(key)).sort((a, b) => b.length - a.length)[0] ?? "";
  const files = [];
  let refused = "undo_gone";
  for (const key of keys) {
    const paths = request.paths?.filter((name) => own(name) === key).map((name) => name.slice(key.length));
    if (paths && !paths.length) continue;
    const folder = key ? path.join(roots.repos, key.slice("~/repos/".length, -1)) : roots.chat;
    try {
      const said = await new Taking(key, folder).step(chat, turn, { back: request.back, paths });
      files.push(...said.map((file) => ({ ...file, path: key + file.path })));
    } catch (error) {
      if (!["undo_gone", "folder_gone"].includes(error.code)) throw error;
      refused = error.code;
      const record = read(path.join(home, hash(key), "undo", `${turn}.json`));
      files.push(...(record?.files || []).filter(({ path: name }) => !paths || paths.includes(name)).map((file) => ({ path: key + file.path, back: Boolean(file.back), why: "gone" })));
    }
  }
  say(files.some(({ why }) => why !== "gone") ? { files } : { code: refused });
}

await { begin, end, undo }[request.do]();
