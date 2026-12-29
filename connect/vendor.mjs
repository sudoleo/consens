/**
 * The programs of Anthropic and Google on this computer: put there when
 * somebody asks for it, and kept up to date. They are put there the way their
 * setup pages tell everybody to: with the maker's own installer, unchanged,
 * from the maker's own address, and only after somebody pressed for it. They
 * land in the person's own folder and need no rights beyond theirs. Signing in
 * stays between the person and the program: into Claude Code they do it
 * themselves, and Google's program is only started for it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { noSpace, privateDir, readJson } from "./paths.mjs";
import { childEnv } from "./policy.mjs";
import { killTree, POWERSHELL, run, stepBack } from "./process.mjs";
import { findClaude } from "./providers/claude.mjs";
import { findGemini } from "./providers/gemini.mjs";

export const INSTALLER = { posix: "https://claude.ai/install.sh", win32: "https://claude.ai/install.ps1" };
export const GEMINI_INSTALLER = { posix: "https://antigravity.google/cli/install.sh", win32: "https://antigravity.google/cli/install.ps1" };
const LIMIT = 15 * 60_000;
/** The installer says nothing machine-readable. Its words are kept only to tell a full disk and a dead line from the rest. */
const TAIL = 4000;
const FULL = /no space left|ENOSPC|not enough space|disk (?:is )?full/i;
/** What Google's says when it does not get its own download. */
const UNREACHED = /could not connect|failed to download/i;
/** What Google's needs in between: the download, what it unpacks and the program (measured at 1.6.4: 114, 315 and 315 MB). */
const GEMINI_ROOM = 800e6;

const failed = (code) => Object.assign(new Error(code), { code });

/** Where the installer puts it. Something that lies there is the person's, also when it does not start. */
export const targetOf = (home, platform = process.platform) => path.join(home, ".local", "bin", platform === "win32" ? "claude.exe" : "claude");
export const geminiTarget = (home, env = process.env, platform = process.platform) => (platform === "win32"
  ? path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "agy", "bin", "agy.exe") : path.join(home, ".local", "bin", "agy"));

/** Stop the sign-in alone: the browser it started may be the person's own. */
function work(command, args, { env, cwd, signal, apart = false }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    } catch {
      // A damaged program throws here instead of reporting an error.
      resolve({ code: -1, said: "" });
      return;
    }
    stepBack(child);
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { said = (said + chunk).slice(-TAIL); });
    const end = () => {
      if (!apart) return killTree(child.pid, "SIGKILL");
      // A child of the browser can still have the pipes open.
      child.stdout.destroy();
      child.stderr.destroy();
      child.kill("SIGKILL");
    };
    signal.addEventListener("abort", end, { once: true });
    if (signal.aborted) end();
    const finish = (code) => {
      signal.removeEventListener("abort", end);
      resolve({ code, said });
    };
    child.on("error", () => finish(-1));
    child.on("close", finish);
  });
}

/** Gets the installer whole before any of it runs: a line that broke off must not leave half a script to a shell. */
async function fetched(url, options) {
  const file = path.join(options.cwd, "install.sh");
  const loaders = [["curl", ["-fsSL", "--proto", "=https", "--proto-redir", "=https", "-o", file, url]], ["wget", ["-q", "-O", file, url]]];
  for (const [command, args] of loaders) {
    const { code, said } = await work(command, args, options);
    if (code === 0) {
      // Where the maker does not offer its program, a page answers at that address.
      if (!/^#!.*\b(?:ba)?sh\b/.test(fs.readFileSync(file, "utf8").slice(0, 100))) break;
      return file;
    }
    if (FULL.test(said)) throw failed("disk_full");
    if (code !== -1) break;
  }
  throw failed("provider_busy");
}

const powershell = (args, options) => work(POWERSHELL, ["-NoProfile", "-NonInteractive", ...args], options);

async function claudeOfficial(options) {
  if (process.platform === "win32") return powershell(["-Command", `$ErrorActionPreference = 'Stop'; irm ${INSTALLER.win32} | iex`], options);
  return work("bash", [await fetched(INSTALLER.posix, options)], options);
}

/**
 * Google's installer also puts itself into the person's shell files and takes
 * lines out of them (`agy install`: PATH, older aliases). consens finds the
 * program without that, so it is asked not to: under Windows with the switches
 * Google describes. The other one has none, so it gets a home of its own to
 * work in and is told with its `--dir` where the program belongs.
 */
async function geminiOfficial({ target, ...options }) {
  if (process.platform !== "win32") return work("bash", [await fetched(GEMINI_INSTALLER.posix, options), "--dir", path.dirname(target)], { ...options, env: { ...options.env, HOME: options.cwd } });
  const file = path.join(options.cwd, "install.ps1");
  const { code, said } = await powershell(["-Command", `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; iwr -UseBasicParsing ${GEMINI_INSTALLER.win32} -OutFile $env:CONSENS_INSTALLER`], { ...options, env: { ...options.env, CONSENS_INSTALLER: file } });
  if (code !== 0) throw failed(FULL.test(said) ? "disk_full" : "provider_busy");
  if (/^\s*</.test(fs.readFileSync(file, "utf8"))) throw failed("provider_busy");
  return powershell(["-ExecutionPolicy", "Bypass", "-File", file, "--skip-path", "--skip-aliases"], options);
}

const DAY = 24 * 60 * 60_000;
/** One that is too old to be used is a reason to ask more often. */
const SOON = 60 * 60_000;
const on = (value) => /^(?:1|true|yes|on)$/i.test(String(value ?? ""));

/**
 * Such a program updates itself while somebody has it open in a terminal.
 * Whoever uses it through consens alone never does, so new models would stop
 * working one day. This asks it to do what it does there anyway: its own
 * `update`, only for an installation it keeps up to date itself, and never
 * where the person switched updates off. An answer that is going on keeps the
 * version it began with.
 */
class Keeper {
  constructor({ home = os.homedir(), env = process.env, ask = (command, options) => run(command, ["update"], options), now = Date.now, log = () => {} } = {}) {
    Object.assign(this, { home, env, ask, now, log, due: 0, busy: null });
  }

  /** An answer could not begin because the model wants a newer one. */
  hurry() {
    this.due = Math.min(this.due, (this.asked || 0) + SOON);
  }

  /** `program` as its `find…` returned it. Resolves to whether there is another version now. */
  keep(program) {
    if (this.busy || !program || this.now() < this.due) return this.busy || Promise.resolve(false);
    this.asked = this.now();
    this.due = this.asked + (program.outdated ? SOON : DAY);
    if (process.getuid?.() === 0 || this.off() || !this.own(program.command)) return Promise.resolve(false);
    this.busy = this.update(program.command).catch((error) => { this.log(`${this.id}_update_failed`, { error: error.code || error.name }); return false; }).finally(() => { this.busy = null; });
    return this.busy;
  }

  async update(command) {
    const mark = () => { const { mtimeMs, size } = fs.statSync(command); return `${fs.realpathSync(command)} ${mtimeMs} ${size}`; };
    const before = mark();
    const { code } = await this.ask(command, { env: childEnv(this.env), cwd: os.tmpdir(), timeout: LIMIT });
    if (code !== 0) this.log(`${this.id}_update_failed`, { code });
    return mark() !== before;
  }
}

export class ClaudeKeeper extends Keeper {
  id = "claude";

  /** Homebrew, npm and the like have their own way, and what they put there is not Claude Code's to change. */
  own(command) {
    try {
      const versions = fs.realpathSync(path.join(this.home, ".local", "share", "claude", "versions"));
      // Under Windows the program there is a copy, elsewhere a link to one of them.
      return process.platform === "win32" ? path.resolve(command).toLowerCase() === targetOf(this.home).toLowerCase() : fs.realpathSync(command).startsWith(versions + path.sep);
    } catch {
      return false;
    }
  }

  off() {
    const own = readJson(path.join(this.home, ".claude", "settings.json"), {})?.env;
    return ["DISABLE_AUTOUPDATER", "DISABLE_UPDATES"].some((name) => on(this.env[name]) || on(own?.[name]));
  }
}

/** `agy acp`, the way consens uses it, never looks for a newer one, unlike every other way to start it (measured at 1.6.4). */
export class GeminiKeeper extends Keeper {
  id = "gemini";

  /** Only the file itself where Google puts it: a link leads to something another program sees to. */
  own(command) {
    const target = geminiTarget(this.home, this.env), same = (file) => (process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file));
    return same(command) === same(target) && Boolean(fs.lstatSync(target, { throwIfNoEntry: false })?.isFile());
  }

  off() { return on(this.env.AGY_CLI_DISABLE_AUTO_UPDATE); }
}

class Installer {
  /** `run` does the work and `find` looks for what is there: tests bring their own, so that none of them ever installs anything. */
  constructor({ home = os.homedir(), env = process.env, run: official, find, limit = LIMIT, log = () => {} }) {
    Object.assign(this, { home, env, run: official, find, limit, log });
    this.running = null;
  }

  /** Resolves once the program is there and starts. Throws an error whose `code` says why not. Pressed twice, it is one installation. */
  install() {
    this.running ||= this.begin().finally(() => { this.running = null; this.ending = null; });
    return this.running;
  }

  /** A folder to work in, which goes afterwards. */
  folder() { return fs.mkdtempSync(path.join(os.tmpdir(), "consens-claude-")); }

  /** Why it did not work, by what the installer said. */
  reason(said) { return FULL.test(said) ? "disk_full" : "provider_error"; }

  /** It ended, and what it left does not start. */
  broken() {}

  /** What an earlier one left that was cut off together with this program. */
  async tidy() {}

  /** Resolves once nothing of it is at work any more. */
  async end() {
    this.stop();
    await this.running?.catch(() => {});
  }

  async begin() {
    this.ending = new AbortController();
    const { signal } = this.ending;
    const { home, env, target } = this;
    await this.tidy();
    // Never over one that is there, also an old one: how it came here, and how it is kept up to date, is the person's business.
    if (await this.find({ home, env })) return;
    if (fs.lstatSync(target, { throwIfNoEntry: false })) throw failed("provider_error");
    // Under root it would belong to root, and the person could not use it.
    if (process.getuid?.() === 0) throw failed("provider_error");
    const timer = setTimeout(() => this.ending?.abort(), this.limit);
    let folder = "";
    try {
      folder = this.folder();
      const { code, said } = await this.run({ env: childEnv(env), cwd: folder, signal, target });
      if (await this.find({ home, env })) return;
      this.broken();
      if (signal.aborted) throw failed("cancelled");
      this.log(`${this.id}_install_failed`, { code });
      throw failed(this.reason(said));
    } catch (error) {
      // Ended while it was still loading, that looks like a failed download.
      if (signal.aborted) throw failed("cancelled");
      throw noSpace(error) ? failed("disk_full") : error;
    } finally {
      clearTimeout(timer);
      if (folder) fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  /** The same as the page sees it: at work, then there, or not there with the reason. */
  async serve(providers) {
    const { id } = this, driver = providers.drivers[id];
    if (!providers.allowed.includes(id) || ["installing", "signing_in"].includes(providers.states[id].state)) return;
    // The reason stays with whoever looks next, or it would be gone before the person has read it.
    driver.missed = "";
    providers.set(id, { state: "installing", detail: "" });
    await this.install().catch((error) => { driver.missed = error.code || "provider_error"; });
    providers.set(id, { state: "absent", detail: driver.missed });
    if (providers.allowed.includes(id)) await providers.refresh(id);
  }

  stop() {
    this.ending?.abort();
  }
}

export class ClaudeInstaller extends Installer {
  id = "claude";

  constructor(options = {}) { super({ run: claudeOfficial, find: findClaude, ...options }); }

  get target() { return targetOf(this.home); }
}

export class GeminiInstaller extends Installer {
  id = "gemini";

  /** `dir`: a folder of this program's. It is too much for a temporary folder that lies in memory, as some Linux have it. */
  constructor({ dir, ...options }) {
    super({ run: geminiOfficial, find: findGemini, ...options });
    this.dir = dir;
  }

  get target() { return geminiTarget(this.home, this.env); }

  get place() { return path.join(this.dir, "install"); }

  folder() {
    // Before: its own files take up much of what is measured afterwards.
    this.tight = [this.dir, this.home].some((place) => { const { bavail, bsize } = fs.statfsSync(fs.existsSync(place) ? place : this.home); return bavail * bsize < GEMINI_ROOM; });
    return privateDir(this.place);
  }

  /** The folder only outlives an installation that was cut off, and that one began where nothing lay. */
  async tidy() {
    if (!fs.existsSync(this.place)) return;
    if (!await this.find({ home: this.home, env: this.env })) this.broken();
    fs.rmSync(this.place, { recursive: true, force: true });
  }

  /** It copies the program straight to its place, and half of one would keep the next try away for good. Nothing lay there before. */
  broken() { fs.rmSync(this.target, { force: true }); }

  /** It keeps to itself that the disk was full. */
  reason(said) {
    return FULL.test(said) || this.tight ? "disk_full" : UNREACHED.test(said) ? "provider_busy" : "provider_error";
  }
}

/** So long the page of the maker may stay open. */
const OPEN_FOR = 10 * 60_000;

// Google can finish OAuth and still refuse the plan. Only the separate
// verification page may be opened, never the sign-in URL printed before it.
function verificationPage(said) {
  const match = /Account verification is required[^\r\n]*?\((https:\/\/accounts\.google\.com\/v3\/signin\/continue\?[^\s()]+)\)/i.exec(said);
  if (!match) return "";
  const page = new URL(match[1]);
  const params = page.searchParams;
  if (!params.get("plt") || params.getAll("continue").length !== 1 || page.hash) return "";
  if (params.get("continue") !== "https://developers.google.com/gemini-code-assist/auth/auth_success_gemini") return "";
  return page.href;
}

export class GeminiSignIn {
  #page = "";
  #expiry;

  constructor({ env = process.env, openPage, run: start = (command, args, options) => work(command, args, { ...options, apart: true }), limit = OPEN_FOR, log = () => {} } = {}) {
    Object.assign(this, { env, openPage, run: start, limit, log, ending: null, anew: false });
  }

  get canVerify() { return Boolean(this.#page); }

  forgetPage() {
    clearTimeout(this.#expiry);
    this.#page = "";
  }

  async verify() {
    if (!this.#page) return "verification_expired";
    try {
      await this.openPage(this.#page);
      return "verification_required";
    } catch {
      return "verification_closed";
    }
  }

  /** "" when somebody is signed in, or why not. `anew`: the account that is signed in cannot be used, and Google's program lets go of it first. */
  async login(command, { signal, repeated = false }) {
    const options = { env: childEnv(this.env), cwd: os.tmpdir(), signal };
    // Without a screen no page opens, and it would wait for a code nobody can enter.
    if (process.platform === "linux" && !options.env.DISPLAY && !options.env.WAYLAND_DISPLAY) return "provider_error";
    if (this.anew) await this.run(command, ["logout"], options);
    // Asked again in the middle of it, the next one still has it to do.
    if (!signal.aborted) this.anew = false;
    const { code, said = "" } = signal.aborted ? {} : await this.run(command, ["login"], options);
    if (signal.aborted) return "cancelled";
    const page = code !== 0 && this.openPage && verificationPage(said);
    if (page) {
      this.#page = page;
      // Only this computer can reopen the page. A second request after a
      // successful scan may mean Google has not applied the check yet.
      this.#expiry = setTimeout(() => this.forgetPage(), OPEN_FOR);
      this.#expiry.unref();
      return repeated ? "verification_pending" : this.verify();
    }
    if (code !== 0) this.log("gemini_login_failed", { code });
    return code === 0 ? "" : "provider_error";
  }

  /** As the page sees it. Asked again while it waits, the page opens anew: its tab may be closed. */
  async serve(providers, verify = false) {
    const { gemini } = providers.drivers, { state, detail } = providers.states.gemini;
    if (!providers.allowed.includes("gemini") || !gemini.program || gemini.program.outdated || !["signed_out", "signing_in", "error"].includes(state)) return;
    if (verify) {
      if (state !== "signed_out" || !detail?.startsWith("verification_")) return;
      const before = providers.states.gemini;
      const result = await this.verify();
      if (providers.states.gemini !== before || !providers.allowed.includes("gemini")) return;
      gemini.unsigned = result;
      providers.set("gemini", { state, detail: result });
      return;
    }
    const repeated = this.canVerify;
    this.stop();
    const ending = this.ending = new AbortController();
    if (state !== "signing_in") this.anew = ["account_unnamed", "not_eligible"].includes(detail);
    gemini.unsigned = "";
    providers.set("gemini", { state: "signing_in", detail: "" });
    const timer = setTimeout(() => ending.abort(), this.limit);
    const unsigned = await this.login(gemini.program.command, { signal: ending.signal, repeated });
    clearTimeout(timer);
    if (this.ending !== ending) return;
    this.ending = null;
    gemini.unsigned = unsigned;
    providers.set("gemini", { state: "signed_out", detail: unsigned });
    // Not `refresh`: a look from before the sign-in may still be waiting for its answer.
    if (providers.allowed.includes("gemini")) await providers.look("gemini");
  }

  stop() {
    this.forgetPage();
    const { ending } = this;
    this.ending = null;
    ending?.abort();
  }
}
