/**
 * Programs that keep running for a chat after its answer has ended: the
 * development server of a project, so that the person can look at it. One
 * belongs to this program and to its chat. It ends when somebody stops it, when
 * the chat or a right it needs is gone, with this program, or after a long time
 * in which nobody looked. Nothing in here starts one by itself, also not again.
 *
 * What a chat may do is decided elsewhere (projects_tool.mjs, hosting.mjs). Here it is only
 * whether the program is locked in (`locked`, contained.mjs) or not.
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";

import { LISTEN_HERE, LOCK, lockFor, lockable } from "./contained.mjs";
import { accepted, birthOf, listeners, outward, processes, reach, treeOf } from "./listening.mjs";
import { privateDir, readJson, sweep, writeJson, writePrivate } from "./paths.mjs";
import { childEnv } from "./policy.mjs";
import { ended, endStrays, killTree, run, stepBack, system } from "./process.mjs";
import { plainText } from "./proof.mjs";
import { pluggedIn } from "./resources.mjs";

const GB = 1024 ** 3;
export const MOST_PER_CHAT = 3;
export const MOST = 6;
/** Ended ones a chat still lists, so that the person sees why and can start one again. */
const KEPT = 3;
export const LOG_CHARS = 64 * 1024;
const TITLE_CHARS = 60;
/** Ended after so long without anybody looking and without an answer in the chat. */
const UNSEEN = 2 * 3600_000;
const UNSEEN_ON_BATTERY = 20 * 60_000;
const TICK = 5000;
/** While one has just begun, its port is looked for this often. */
const SOON = 400;
const BEGINNING = 60_000;
const GRACE = 3000;
/** One project may take this share of the memory, and never more than `LARGEST`. A bundler of a large project needs about 2 GB. */
const SHARE = 1 / 4;
const LARGEST = 6 * GB;
const MOST_PROCESSES = 200;
const PATH_FRESH = 10 * 60_000;
const PATH_WAIT = 6000;

/** One nobody uses right now. */
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const unended = ({ state }) => state !== "ended";

/** What the person's shell knows as PATH. A program started by the system gets a bare one, without the runtimes a project needs. */
export async function shellPath({ env = process.env, platform = process.platform, home = os.homedir(), execute = run } = {}) {
  if (platform === "win32") return env.PATH || env.Path || "";
  const mark = randomBytes(6).toString("hex");
  const { stdout } = await execute(env.SHELL || "/bin/sh", ["-ilc", `echo ${mark}; printenv PATH; echo ${mark}`], { env: childEnv(env), cwd: home, timeout: PATH_WAIT });
  const found = stdout.split(mark)[1]?.trim() || env.PATH || "";
  return [...new Set([...found.split(":"), path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].filter((dir) => path.isAbsolute(dir)).join(":");
}

/** Should this program be ended the hard way, nobody else would end `group` before the next start: its input closes with us, and that is the sign. */
export function guard(group) {
  const child = spawn("/bin/sh", ["-c", `read -r _; kill -TERM -${group}; sleep 2; kill -KILL -${group}`], { stdio: ["pipe", "ignore", "ignore"], detached: true });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  return child;
}

/** What the output says about where the server is. */
const announced = (log) => [...log.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1?\]|0\.0\.0\.0):(\d{2,5})/g)].map(([, port]) => Number(port));

export class Running extends EventEmitter {
  /**
   * `file` remembers what runs, for after a crash. `tmp()` is the folder for
   * temporary files. `busy(chat)`: whether an answer is at work there.
   */
  constructor({ file, tmp, busy = () => false, log = () => {}, platform = process.platform, execute = run, home = os.homedir(), env = process.env, total = os.totalmem(), mains = pluggedIn, clock = Date.now, times = {} }) {
    super();
    this.setMaxListeners(100);
    Object.assign(this, { file, tmp, busy, note: log, platform, execute, home, env, total, mains, clock });
    this.times = { tick: TICK, soon: SOON, grace: GRACE, unseen: UNSEEN, unseenOnBattery: UNSEEN_ON_BATTERY, ...times };
    this.largest = Math.min(LARGEST, total * SHARE);
    this.most = total < 12 * GB ? Math.ceil(MOST / 2) : MOST;
    this.entries = new Map();
    this.leaving = new Set();
  }

  // What others see -----------------------------------------------------------

  /** `host` is where on this computer it is reached, which can be another program's place under the name `localhost`. */
  shown({ id, title, port, host, state, code, exit, since, ended }) {
    return { id, title, port, origin: port ? `http://localhost:${port}` : "", host, state, since, ...(state === "ended" ? { code, ended, ...(Number.isInteger(exit) ? { exit } : {}) } : {}) };
  }

  /** Those of a chat, the latest first. */
  of(chat) {
    return [...this.entries.values()].filter((entry) => entry.chat === chat).sort((a, b) => b.since - a.since).map((entry) => this.shown(entry));
  }

  /** The whole entry, for this program only. */
  get(id) { return this.entries.get(id) || null; }

  get active() { return [...this.entries.values()].filter(unended); }

  log(id, { tail = 40 } = {}) {
    return (this.entries.get(id)?.log || "").trimEnd().split("\n").slice(-tail).join("\n");
  }

  // Beginning -----------------------------------------------------------------

  /** Why one more cannot begin in this chat, "" when it can: "many" or "many_here". */
  full(chat) {
    if (this.active.filter((entry) => entry.chat === chat).length >= MOST_PER_CHAT) return "many_here";
    return this.active.length >= this.most ? "many" : "";
  }

  /**
   * Begins `command` in `folder` and returns at once. `ready` says when it can
   * be looked at. `access`, `place`, `device`, `at` and `lies` are the right it
   * began with (runs.mjs `lost`), `apart` says that `folder` is a chat's own copy,
   * and `beside` where that one has its repository, if it is a worktree.
   */
  start({ id = randomBytes(8).toString("hex"), chat, command, folder, title, port = 0, locked = false, access = "own", beside = null, ...right }) {
    const refused = this.shut ? "shut" : this.full(chat);
    if (refused) throw Object.assign(new Error(refused), { code: refused });
    const entry = {
      id, chat, command, folder, title: plainText(title, TITLE_CHARS) || "Project", wanted: port, locked, access, right, beside,
      port: 0, host: "", own: {}, state: "starting", code: "", exit: null, since: this.clock(), ended: 0, log: "", mark: "", pid: 0, birth: "", watching: 0, unseen: 0, kb: 0,
    };
    this.entries.set(entry.id, entry);
    entry.begun = this.launch(entry).catch((error) => {
      this.note("project_failed", { error: error.code || error.name });
      this.over(entry, "failed");
    });
    this.changed(entry.chat);
    this.watch();
    return this.shown(entry);
  }

  /** The same once more, on somebody's click, under its name from before: the answer that began it still leads to it. `right` is the one that holds now. */
  again(id, { locked, access, folder, ...right }) {
    const { chat, command, title, wanted } = this.entries.get(id);
    return this.start({ id, chat, command, folder, title, port: wanted, locked, access, ...right });
  }

  async search() {
    if (!this.found || this.clock() - this.found.at > PATH_FRESH) this.found = { at: this.clock(), path: shellPath(this) };
    return this.found.path;
  }

  async launch(entry) {
    const { folder, command, locked, access, beside } = entry;
    const search = await this.search();
    // The random name is also how whatever got away from its parents is found again (process.mjs `strays`).
    entry.mark = privateDir(path.join(this.tmp(), randomBytes(6).toString("hex")));
    if (entry.state === "ended") return this.clear(entry);
    const quiet = { ...entry.own, TMPDIR: entry.mark, PATH: search, BROWSER: "none", NO_COLOR: "1", NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1" };
    let [program, args, env] = this.platform === "win32" ? [system("cmd"), ["/d", "/s", "/c", `"${command}"`], childEnv(this.env, { TEMP: entry.mark, TMP: entry.mark, BROWSER: "none", NO_COLOR: "1", ...entry.own })]
      : ["/bin/sh", ["-c", command], childEnv(this.env, { ...quiet, ...(this.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: this.env.SSH_AUTH_SOCK } : {}) })];
    if (locked) {
      if (!lockable(this.platform)) throw Object.assign(new Error("lock"), { code: "lock" });
      const profile = path.join(entry.mark, "lock.sb");
      const shim = path.join(entry.mark, "listen.cjs");
      const real = fs.realpathSync(folder);
      writePrivate(profile, lockFor({ folder: real, tmp: fs.realpathSync(entry.mark), access, search, home: this.home, beside }));
      writePrivate(shim, LISTEN_HERE);
      env = { ...Object.fromEntries(["USER", "LOGNAME", "LANG", "TZ"].filter((name) => this.env[name]).map((name) => [name, this.env[name]])), ...quiet, SHELL: "/bin/sh", HOME: entry.mark, NODE_OPTIONS: `--require=${shim}`, npm_config_update_notifier: "false", npm_config_cache: path.join(entry.mark, "npm") };
      [program, args] = [LOCK, ["-f", profile, program, ...args]];
    }
    // Many servers end when their input does, so it stays open and silent. It closes with this program, however that ends.
    const child = spawn(program, args, { cwd: folder, env, stdio: ["pipe", "pipe", "pipe"], detached: this.platform !== "win32", windowsHide: true, windowsVerbatimArguments: this.platform === "win32" });
    entry.child = child;
    entry.pid = child.pid || 0;
    if (entry.pid && this.platform !== "win32") entry.guard = guard(entry.pid);
    stepBack(child);
    child.stdin.on("error", () => {});
    for (const stream of [child.stdout, child.stderr]) {
      const words = new StringDecoder("utf8");
      stream.on("data", (part) => this.said(entry, words.write(part)));
      stream.on("error", () => {});
    }
    child.on("error", (error) => {
      this.said(entry, `${error.message}\n`);
      this.over(entry, "failed");
    });
    child.on("exit", (code) => {
      entry.exit = code;
      entry.left = true;
      // Its last words can still be on their way.
      setTimeout(() => {
        const why = this.reason(entry);
        if (why === "port_taken" && entry.right.apart && !entry.own.PORT) this.elsewhere(entry).catch(() => this.over(entry, "failed"));
        else this.over(entry, why);
      }, 100);
    });
    entry.birth = await birthOf(entry.pid, this);
    this.keep();
    return undefined;
  }

  /**
   * The same project runs from its own folder already, so the one from a chat's
   * copy gets a port of its own, once, the way most servers take one. One that
   * is fixed to its port ends for good, and the AI hears why.
   */
  async elsewhere(entry) {
    const port = await freePort();
    await this.finish(entry);
    if (!unended(entry)) return;
    Object.assign(entry, { own: { PORT: String(port) }, wanted: 0, child: null, left: false, exit: null, log: "" });
    await this.launch(entry);
  }

  said(entry, text) {
    // A line that is drawn again and again (a progress bar) counts once.
    const line = entry.log.lastIndexOf("\n") + 1;
    const lines = (entry.log.slice(line) + stripVTControlCharacters(text)).replace(/\r\n/g, "\n").split("\n");
    // A "\r" at the end may still get its "\n".
    const fresh = lines.map((one) => one.slice(one.slice(0, -1).lastIndexOf("\r") + 1)).join("\n");
    entry.log = (entry.log.slice(0, line) + fresh).slice(-LOG_CHARS);
  }

  /** Why one ended that nobody stopped. */
  reason({ log, port, exit }) {
    if (!port && /EADDRINUSE|address already in use|port \d+ is (?:already )?(?:in use|taken|occupied)/i.test(log)) return "port_taken";
    return port ? "crashed" : exit === 0 ? "finished" : "failed";
  }

  /** Resolves to how it stands once somebody can look at it or it has ended, after `limit` at the latest. */
  ready(id, { limit = 45_000, signal } = {}) {
    const settled = () => ["up", "ended"].includes(this.entries.get(id)?.state) || !this.entries.has(id);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.off("change", look);
        const entry = this.entries.get(id);
        resolve(entry ? this.shown(entry) : null);
      };
      const look = () => { if (settled()) done(); };
      const timer = setTimeout(done, limit);
      this.on("change", look);
      signal?.addEventListener("abort", done, { once: true });
      look();
    });
  }

  // While it runs ----------------------------------------------------------------

  /** One clock for all of them, and none while nothing runs. */
  watch() {
    clearTimeout(this.timer);
    if (this.shut || !this.active.length) return;
    this.timer = setTimeout(async () => {
      await this.tick().catch((error) => this.note("project_look_failed", { error: error.code || error.name }));
      this.watch();
    }, this.active.some(({ state, since }) => state === "starting" && this.clock() - since < BEGINNING) ? this.times.soon : this.times.tick);
    this.timer.unref();
  }

  /** Pages ask for many files at once. Share the work, never a completed port lookup. */
  look() {
    this.seen ||= processes(this).then(async (rows) => ({ rows, open: await listeners({ ...this, rows }) }))
      .finally(() => { this.seen = null; });
    return this.seen;
  }

  async tick() {
    const at = this.clock();
    const { rows, open } = await this.look();
    // Counted in rounds: a computer that slept has not waited.
    const passed = Math.min(at - (this.ticked || at), 2 * this.times.tick);
    this.ticked = at;
    let changed = false;
    for (const entry of this.active) {
      if (!entry.pid || entry.left) continue;
      const tree = treeOf(rows, entry.pid);
      const pids = new Set(tree.map(({ pid }) => pid));
      entry.kb = tree.reduce((sum, { kb }) => sum + kb, 0);
      const mine = open.filter(({ pid }) => pids.has(pid));
      if (entry.locked && mine.some(outward)) this.end(entry, "exposed");
      else if (entry.kb * 1024 > this.largest || tree.length > MOST_PROCESSES) this.end(entry, "memory");
      else changed = this.settle(entry, open, pids, mine) || changed;
      entry.unseen = entry.watching || this.busy(entry.chat) ? 0 : entry.unseen + passed;
    }
    if (changed) this.keep();
    await this.spare(passed);
  }

  /** Where it is reached now. A server that starts anew can come back on another port. Returns whether that changed. */
  settle(entry, open, pids, mine) {
    const ports = [...new Set(mine.map(({ port }) => port))];
    const named = announced(entry.log);
    const port = entry.wanted ? ports.find((one) => one === entry.wanted)
      : ports.find((one) => one === entry.port) || named.find((one) => ports.includes(one)) || ports[0];
    const host = port ? reach(open, pids, port) : "";
    if (!host || (entry.state === "up" && entry.port === port && entry.host === host)) return false;
    Object.assign(entry, { port, host, state: "up" });
    this.changed(entry.chat);
    return true;
  }

  /** What nobody has looked at for long ends. Where the memory gets short before that, relief.mjs decides. */
  async spare(passed) {
    this.rest = (this.rest || 0) + passed;
    if (this.rest < this.times.tick) return;
    this.rest = 0;
    const longest = this.active.reduce((most, { unseen }) => Math.max(most, unseen), 0);
    if (longest >= this.times.unseenOnBattery) {
      const limit = await this.mains() ? this.times.unseen : this.times.unseenOnBattery;
      for (const entry of this.active) if (entry.unseen >= limit) this.end(entry, "unseen");
    }
  }

  /**
   * Where to connect to right now, or null. Asked before every connection: the
   * port must be one that a program of this very start listens on at this
   * moment, never whatever else has it by then.
   */
  async address(id) {
    const entry = this.entries.get(id);
    if (!entry || entry.state !== "up" || entry.left) return null;
    const { rows, open } = await this.look();
    const host = reach(open, new Set(treeOf(rows, entry.pid).map(({ pid }) => pid)), entry.port);
    return host && entry.state === "up" && !entry.left ? { host, port: entry.port } : null;
  }

  async accepts(entry, socket) {
    // TCP can connect before a busy server has accepted the socket. Only the
    // accepted endpoint proves ownership. The overall opening timeout closes the socket.
    const current = () => !socket.destroyed && !entry.left && entry.state === "up" &&
      this.get(entry.id) === entry && entry.port === socket.remotePort;
    for (let delay = 40; current(); delay = Math.min(delay * 2, SOON)) {
      entry.checking ||= processes(this).then(async (rows) => {
        const owners = treeOf(rows, entry.pid).map(({ pid }) => pid);
        return { rows, owners, connections: await accepted(owners, entry.port, this) };
      }).finally(() => { entry.checking = null; });
      const check = await entry.checking;
      if (!current() || !check.owners.length) return false;
      if (check.connections.some(({ host, port, remote, peer }) =>
        host === socket.remoteAddress && port === socket.remotePort && remote === socket.localAddress && peer === socket.localPort)) return true;
      // Do not wait for a replacement server. Share the extra lookup across
      // scripts and styles requested at the same time.
      check.listening ||= listeners({ ...this, rows: check.rows });
      if (!reach(await check.listening, new Set(check.owners), entry.port)) return false;
      await sleep(delay);
    }
    return false;
  }

  /** Somebody looks at it. Returns the function that says they no longer do. */
  viewed(id) {
    const entry = this.entries.get(id);
    if (!entry) return () => {};
    entry.watching += 1;
    entry.unseen = 0;
    let there = true;
    return () => {
      if (there) entry.watching -= 1;
      there = false;
    };
  }

  // The end ---------------------------------------------------------------------

  /** `why`: "stopped" by the person, "ended" by the AI, "access", "memory", … Resolves when nothing of it is left. */
  stop(id, why = "stopped") {
    const entry = this.entries.get(id);
    return entry && unended(entry) ? this.end(entry, why) : entry?.gone || Promise.resolve();
  }

  end(entry, why) {
    if (!unended(entry)) return entry.gone;
    entry.why = why;
    this.over(entry, why);
    return entry.gone;
  }

  /** It is over as soon as that is known; its programs may take a moment longer. */
  over(entry, code) {
    if (!unended(entry)) return;
    Object.assign(entry, { state: "ended", code, ended: this.clock() });
    this.note("project_ended", { code });
    entry.gone = this.finish(entry).catch(() => {});
    this.leaving.add(entry.gone);
    entry.gone.finally(() => this.leaving.delete(entry.gone));
    this.trim(entry.chat);
    this.keep();
    this.changed(entry.chat);
  }

  /** The whole tree, first with a word and then without, and whatever had cut itself loose. */
  async finish(entry) {
    const { child, pid } = entry;
    if (child && pid) {
      const rows = await processes(this).catch(() => []);
      // After its own end too: what it started can still be there under its group.
      const tree = (entry.left ? rows.filter(({ group }) => group === pid) : treeOf(rows, pid)).map((one) => one.pid);
      if (entry.left) for (const one of tree) this.kill(one, "SIGTERM");
      else killTree(pid);
      await ended(tree, this.times.grace);
      for (const one of tree) this.kill(one, "SIGKILL");
      await ended(tree);
      entry.guard?.kill("SIGKILL");
      child.stdin.destroy();
    }
    if (entry.mark) await endStrays({ tmp: entry.mark, workspace: entry.access === "own" ? entry.folder : "", since: entry.since }, this.execute);
    this.clear(entry);
    this.keep();
  }

  kill(pid, signal) {
    try {
      process.kill(pid, signal);
    } catch { /* already gone */ }
  }

  clear(entry) {
    if (entry.mark) sweep(entry.mark);
    entry.mark = "";
    entry.pid = 0;
  }

  trim(chat) {
    const over = [...this.entries.values()].filter((entry) => entry.chat === chat && !unended(entry)).sort((a, b) => b.ended - a.ended);
    for (const entry of over.slice(KEPT)) this.entries.delete(entry.id);
  }

  /** With the chat. Resolves when nothing runs there any more. */
  async forget(chat) {
    const all = [...this.entries.values()].filter((entry) => entry.chat === chat);
    await Promise.all(all.map((entry) => (unended(entry) ? this.end(entry, "stopped") : entry.gone)));
    for (const { id } of all) this.entries.delete(id);
    this.keep();
  }

  /** Whatever may no longer run ends now. `lost` gets an entry and says why it may not, "" when it may. */
  enforce(lost) {
    for (const entry of this.active) if (lost(entry)) this.end(entry, "access");
  }

  /** Resolves when all of them are gone. */
  shutdown() {
    this.shut = true;
    clearTimeout(this.timer);
    for (const entry of this.active) this.end(entry, "restart");
    return Promise.all([...this.leaving]);
  }

  // Over a restart -----------------------------------------------------------------

  changed(chat) { this.emit("change", chat); }

  /** How each one can be started again and, while it runs, how to know its process. No output: that can hold anything. */
  keep() {
    const kept = [...this.entries.values()].map(({ id, chat, command, folder, title, wanted, locked, access, state, code, exit, since, ended, pid, birth, mark }) => (
      { id, chat, command, folder, title, wanted, locked, access, state, code, exit, since, ended, pid, birth, mark }));
    try {
      if (kept.length || fs.existsSync(this.file)) writeJson(this.file, { version: 1, entries: kept });
    } catch (error) {
      this.note("save_failed", { error: error.code || error.name });
    }
  }

  /**
   * After a start of this program. What a former one left behind when it was
   * killed ends, and nothing begins again. A process counts as one of those
   * only by its number and its beginning together, or by the random name.
   */
  async recover(known = () => true) {
    const found = readJson(this.file, {}, { damaged: {} })?.entries;
    const entries = (Array.isArray(found) ? found : []).filter((entry) => entry && typeof entry.id === "string" && typeof entry.chat === "string" && typeof entry.command === "string" && !this.entries.has(entry.id));
    for (const entry of entries) {
      if (!known(entry.chat)) continue;
      const over = entry.state === "ended";
      this.entries.set(entry.id, { ...entry, right: {}, port: 0, host: "", log: "", watching: 0, unseen: 0, kb: 0, state: "ended", code: over ? entry.code : "restart", ended: over ? entry.ended : this.clock(), pid: 0, mark: "" });
    }
    for (const { pid, birth, mark, folder, access, since } of entries.filter((entry) => entry.mark)) {
      if (birth && await birthOf(pid, this) === birth) killTree(pid, "SIGKILL");
      await endStrays({ tmp: mark, workspace: access === "own" ? folder : "", since }, this.execute);
    }
    this.keep();
  }
}
