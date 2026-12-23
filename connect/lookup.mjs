/**
 * Finds files and folders of the folder a chat works in by a few letters of
 * their name, for the list behind an "@" on the page. It only reads names, and
 * never one that git ignores, that is there to hold keys, or behind a link.
 *
 * A thread of its own per folder keeps the list for as long as somebody types:
 * walking a large project would hold up every answer here. Whatever it does
 * not get to in time is missing, the folders further up come first.
 */
import fs from "node:fs";
import path from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

import { ignoring } from "./ignored.mjs";
import { KEYS, plainName } from "./places.mjs";
import { holdsKeys } from "./secrets.mjs";

export const LIMITS = { names: 60_000, depth: 40, walk: 1500, answer: 3000, shown: 20, words: 120, fresh: 3000, idle: 60_000, threads: 3 };
/** Belong to a computer and not to a project, also where no .gitignore says so. */
const HEAVY = new Set(["node_modules", "bower_components", "__pycache__", "venv", ".venv", "site-packages", ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".gradle",
  ".next", ".nuxt", ".turbo", ".cache", ".parcel-cache", "pods", "deriveddata", ".hg", ".svn", ".ds_store", ".cc-writes"]);
const RULES_BYTES = 256 * 1024;
/** The page writes a path into a message in quotes, so one with a quote or a line break in it could not be told from the words around it. */
const UNWRITABLE = /[\p{Cc}\p{Cf}\u2028\u2029"]/u;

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
function ignores(folder, home) {
  const root = repositoryOf(folder, home);
  const above = path.relative(root, folder).split(path.sep).filter(Boolean).join("/");
  const own = [home && path.join(home, ".config", "git", "ignore"), path.join(root, ".git", "info", "exclude")].filter(Boolean).map(rulesIn).join("\n");
  const ignored = ignoring((name) => `${name === ".gitignore" ? `${own}\n` : ""}${rulesIn(path.join(root, ...name.split("/")))}`);
  // A folder that its own repository ignores was still given to the chat: then only what lies in it is asked about.
  if (above && ignored(above, true)) return ignoring((name) => rulesIn(path.join(folder, ...name.split("/"))));
  return (name, isFolder) => ignored(above ? `${above}/${name}` : name, isFolder);
}

/** `[{path, folder?: true}]`, the folders further up first. `whole`: nothing was left out for want of time or room. */
export function names(given, { home = "", limits = LIMITS, clock = Date.now } = {}) {
  const until = clock() + limits.walk;
  // A link above it is the person's way of naming the place, the folder itself is never one.
  const folder = path.join(fs.realpathSync.native(path.dirname(given)), path.basename(given));
  const left = ignores(folder, home);
  const found = [];
  let whole = true;
  let level = [""];
  for (let depth = 0; level.length; depth += 1) {
    const next = [];
    for (const dir of level) {
      if (clock() > until || depth > limits.depth) return { names: found, whole: false };
      const here = path.join(folder, ...dir.split("/"));
      let entries;
      try {
        // Exchanged for a link since its name was read, it would lead out of here.
        if (fs.realpathSync.native(here) !== here) continue;
        entries = fs.readdirSync(here, { withFileTypes: true });
      } catch {
        whole = false;
        continue;
      }
      for (const entry of entries) {
        const isFolder = entry.isDirectory();
        const plain = plainName(entry.name);
        if ((!isFolder && !entry.isFile()) || UNWRITABLE.test(entry.name) || HEAVY.has(plain) || KEYS.has(plain) || holdsKeys(entry.name)) continue;
        const name = dir ? `${dir}/${entry.name}` : entry.name;
        if (left(name, isFolder)) continue;
        if (found.length >= limits.names) return { names: found, whole: false };
        found.push(isFolder ? { path: name, folder: true } : { path: name });
        if (isFolder) next.push(name);
      }
    }
    level = next;
  }
  return { names: found, whole };
}

const fold = (text) => text.normalize("NFC").toLowerCase();
const START = /[^\p{L}\p{N}]/u;

/** How many letters lie between the first and the last one of `words` in `text`, -1 when they are not all there in this order. */
function spread(text, words) {
  let at = -1, first = -1;
  for (const letter of words) {
    at = text.indexOf(letter, at + 1);
    if (at < 0) return -1;
    if (first < 0) first = at;
  }
  return at - first + 1 - words.length;
}

/** The higher the better, 0 for no match: the name before the path, whole words before letters. */
export function score(file, words) {
  const whole = fold(file);
  const base = whole.slice(whole.lastIndexOf("/") + 1);
  const depth = whole.split("/").length;
  const near = (points) => points - Math.min(90, base.length / 2 + depth * 3);
  if (!words.includes("/")) {
    if (base === words || base.replace(/\.[^.]+$/, "") === words) return near(1000);
    if (base.startsWith(words)) return near(900);
    const inside = base.indexOf(words);
    if (inside > 0) return near(START.test(base[inside - 1]) ? 800 : 700);
  }
  const at = whole.indexOf(words);
  if (at >= 0) return near(words.includes("/") && (!at || whole[at - 1] === "/") ? 600 : 500);
  const loose = words.includes("/") ? -1 : spread(base, words);
  if (loose >= 0) return near(300) - Math.min(90, loose * 4);
  const scattered = spread(whole, words);
  return scattered < 0 ? 0 : near(200) - Math.min(100, scattered * 2);
}

/** The best of `list` for these words; without any, what lies at the top. */
export function best(list, words, most = LIMITS.shown) {
  const wanted = fold(words).replace(/\s+/g, "").replace(/^\.?\//, "");
  const found = [];
  for (const one of list) {
    const points = wanted ? score(one.folder && wanted.endsWith("/") ? `${one.path}/` : one.path, wanted) : one.path.includes("/") ? 0 : one.folder ? 2 : 1;
    if (points > 0) found.push({ one, points });
  }
  found.sort((a, b) => b.points - a.points || (a.one.path < b.one.path ? -1 : 1));
  return { files: found.slice(0, most).map(({ one }) => one), more: found.length > most };
}

/** What the thread does: the list once, then an answer to every question. */
function serve({ folder, home, limits }) {
  let list = null, at = 0, took = 0, end = null;
  const read = () => {
    const begun = Date.now();
    try {
      list = names(folder, { home, limits });
    } catch {
      list = { names: [], whole: false };
    }
    at = Date.now();
    took = at - begun;
  };
  const rest = () => { clearTimeout(end); end = setTimeout(() => parentPort.close(), limits.idle); };
  parentPort.on("message", ({ id, words }) => {
    const old = !list || Date.now() - at > limits.fresh;
    // A small project is read again at once, for a large one the answer does not wait.
    const later = old && list && took > 200;
    if (old && !later) read();
    const { files, more } = best(list.names, words, limits.shown);
    parentPort.postMessage({ id, files, more: more || !list.whole });
    if (later) read();
    rest();
  });
  rest();
}

if (!isMainThread && workerData?.lookup) serve(workerData.lookup);

/** Built into one file with the rest, this is that file: cli.mjs does nothing there in a thread. */
const thread = (data) => new Worker(new URL(import.meta.url), { workerData: data });
const NOTHING = { files: [], more: false };

export class Lookup {
  constructor({ home = "", limits = {}, log = () => {}, start = thread } = {}) {
    Object.assign(this, { home, limits: { ...LIMITS, ...limits }, log, start });
    this.threads = new Map();
    this.asked = 0;
  }

  /** Resolves to `{files, more}`, empty when it takes too long. Never rejects. `folder` is a real path somebody may work in right now. */
  find(folder, words) {
    const one = this.of(folder);
    if (!one) return Promise.resolve(NOTHING);
    const id = this.asked += 1;
    return new Promise((resolve) => {
      const timer = setTimeout(() => one.answer(id, NOTHING), this.limits.answer);
      one.open.set(id, (found) => { clearTimeout(timer); resolve(found); });
      one.worker.postMessage({ id, words: String(words).slice(0, this.limits.words) });
    });
  }

  of(folder) {
    const known = this.threads.get(folder);
    if (known) {
      this.threads.delete(folder);
      this.threads.set(folder, known);
      return known;
    }
    const open = new Map();
    const answer = (id, found) => { const done = open.get(id); open.delete(id); done?.(found); };
    const failed = (error) => this.log("lookup_failed", { error: error.code || error.name });
    try {
      const worker = this.start({ lookup: { folder, home: this.home, limits: this.limits } });
      const one = { worker, open, answer };
      worker.on("message", ({ id, files, more }) => answer(id, { files, more }));
      worker.on("error", failed);
      worker.on("exit", () => {
        if (this.threads.get(folder) === one) this.threads.delete(folder);
        for (const id of [...open.keys()]) answer(id, NOTHING);
      });
      worker.unref();
      this.threads.set(folder, one);
      if (this.threads.size > this.limits.threads) this.end([...this.threads.keys()][0]);
      return one;
    } catch (error) {
      failed(error);
      return null;
    }
  }

  end(folder) {
    const one = this.threads.get(folder);
    this.threads.delete(folder);
    one?.worker.terminate();
  }

  stop() { for (const folder of [...this.threads.keys()]) this.end(folder); }
}
