/**
 * The programs of Anthropic and Google on this computer: put there when
 * somebody asks for it, and kept up to date. They are put there the way their
 * setup pages tell everybody to: with the maker's own installer, unchanged,
 * from the maker's own address, and only after somebody pressed for it. They
 * land in the person's own folder and need no rights beyond theirs. Signing in
 * stays between the person and the program: into Claude Code they do it
 * themselves, and Google's program is only started for it.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { noSpace, privateDir, readJson } from "./paths.mjs";
import { childEnv } from "./policy.mjs";
import { killTree, POWERSHELL, run, stepBack } from "./process.mjs";
import { findClaude, wingetRoots } from "./providers/claude.mjs";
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
function work(command, args, { env, cwd, signal, apart = false, start = spawn }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = start(command, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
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
  const loaders = [["/usr/bin/curl", ["-fsSL", "--proto", "=https", "--proto-redir", "=https", "-o", file, url]], ["/usr/bin/wget", ["-q", "-O", file, url]]];
  for (const [command, args] of loaders) {
    const { code, said } = await work(command, args, options);
    if (code === 0) {
      // Where the maker does not offer its program, a page answers at that address.
      if (!/^#!.*\b(?:ba)?sh\b/.test(fs.readFileSync(file, "utf8").slice(0, 100))) break;
      return file;
    }
    if (FULL.test(said)) throw failed("disk_full");
    // curl distinguishes name resolution and connection failures from an HTTP refusal.
    if (command === "/usr/bin/curl" && [5, 6, 7].includes(code)) throw failed("network_unreachable");
    if (code !== -1) break;
  }
  throw failed("provider_busy");
}

const powershell = (args, options) => work(POWERSHELL, ["-NoProfile", "-NonInteractive", ...args], options);

async function claudeOfficial(options) {
  if (process.platform === "win32") return powershell(["-Command", `$ErrorActionPreference = 'Stop'; irm ${INSTALLER.win32} | iex`], options);
  return work("/bin/bash", [await fetched(INSTALLER.posix, options)], options);
}

/**
 * Google's installer also puts itself into the person's shell files and takes
 * lines out of them (`agy install`: PATH, older aliases). consens finds the
 * program without that, so it is asked not to: under Windows with the switches
 * Google describes. The other one has none, so it gets a home of its own to
 * work in and is told with its `--dir` where the program belongs.
 */
async function geminiOfficial({ target, ...options }) {
  if (process.platform !== "win32") return work("/bin/bash", [await fetched(GEMINI_INSTALLER.posix, options), "--dir", path.dirname(target)], { ...options, env: { ...options.env, HOME: options.cwd } });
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
      return process.platform === "win32"
        ? path.resolve(command).toLowerCase() === targetOf(this.home).toLowerCase() && fs.lstatSync(command).isFile()
        : fs.realpathSync(command).startsWith(versions + path.sep);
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
  constructor({ home = os.homedir(), env = process.env, run: official, find, start, limit = LIMIT, log = () => {} }) {
    Object.assign(this, { home, env, run: official, find, start, limit, log });
    this.running = null;
  }

  /** Resolves once the program is there and starts. Throws an error whose `code` says why not. Pressed twice, it is one installation. */
  install(update, approved) {
    this.running ||= this.begin(update, approved).finally(() => { this.running = null; this.ending = null; });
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

  async begin(update, approved) {
    this.ending = new AbortController();
    const { signal } = this.ending;
    const { home, env, target } = this;
    await this.tidy();
    // A previous Install click cannot turn into permission to update a program found meanwhile.
    if (update && (!update.installation || this.identify(update) !== update.installation)) throw failed("program_changed");
    const found = await this.find({ home, env, hint: update?.command });
    if (update) {
      if (!found?.outdated || this.identify(found) !== update.installation) throw failed("program_changed");
    } else {
      if (found && !approved) return;
      if (found) throw failed("program_changed");
      if (fs.lstatSync(target, { throwIfNoEntry: false })) throw failed(this.brokenLink?.() ? "claude_broken" : "provider_error");
    }
    // Under root it would belong to root, and the person could not use it.
    if (process.getuid?.() === 0) throw failed("provider_error");
    const timer = setTimeout(() => this.ending?.abort(), this.limit);
    let folder = "";
    try {
      folder = this.folder();
      if (update) {
        const action = this.updateFor(found.command);
        if (!action || this.identify(found, action) !== update.installation) throw failed("program_changed");
        approved?.();
        const [manager, args] = action;
        const result = await this.upgrade(manager, args, { env: childEnv(env), cwd: folder, signal });
        const checked = await this.find({ home, env, hint: found.command });
        if (result.code !== 0 || !checked || checked.outdated) throw failed("update_failed");
        return;
      }
      approved?.();
      const system = process.platform === "win32" ? {} : { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
      const { code, said } = await this.run({ env: childEnv(env, system), cwd: folder, signal, target, start: this.start });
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
  async serve(providers, action = "install", accepted = () => {}, target) {
    const { id } = this, driver = providers.drivers[id], status = providers.states[id];
    const update = action === "update" && id === "claude" && driver.program?.outdated
      && ["update_required", "update_failed"].includes(status.detail) ? driver.program : null;
    const changed = action === "update" ? !update || !this.matches(update, target) : driver.program || status.state !== "absent";
    if (!providers.allowed.includes(id) || this.running || changed) {
      if (update && !this.running && providers.allowed.includes(id)) await providers.refresh(id);
      throw failed("program_changed");
    }
    driver.missed = "";
    providers.settingUp(id, "installing");
    try {
      await this.install(update, () => {
        if (!providers.allowed.includes(id) || this.ending.signal.aborted || (update && (driver.program !== update || !this.matches(update, target)))) throw failed("program_changed");
        accepted();
      });
    } catch (error) {
      if (error.code === "program_changed") throw error;
      const known = ["claude_broken", "provider_busy", "network_unreachable", "disk_full", "cancelled"];
      driver.missed = update ? "update_failed" : known.includes(error.code) ? error.code : "provider_error";
    } finally {
      if (providers.allowed.includes(id)) await providers.refresh(id, { afterSetup: true });
    }
  }

  stop() {
    this.ending?.abort();
  }
}

export class ClaudeInstaller extends Installer {
  id = "claude";

  constructor({ upgrade = work, ...options } = {}) {
    super({ run: claudeOfficial, find: findClaude, ...options });
    this.upgrade = upgrade;
  }

  get target() { return targetOf(this.home); }

  brokenLink() {
    try { return Boolean(fs.lstatSync(this.target, { throwIfNoEntry: false })?.isSymbolicLink() && !fs.existsSync(this.target)); }
    catch { return false; }
  }

  // The page can approve only the installation it saw. Paths stay here.
  offer(program) {
    const installation = program.installation = this.identify(program);
    if (!installation) {
      this.offerFor = null;
      return undefined;
    }
    if (this.offerFor?.installation !== installation || this.offerFor.until <= Date.now()) {
      this.offerFor = { installation, target: randomBytes(16).toString("hex"), until: Date.now() + 15 * 60_000 };
    }
    return this.offerFor.target;
  }

  matches(program, target) {
    return Boolean(target && target === this.offerFor?.target && this.offerFor.until > Date.now()
      && this.offerFor.installation === program.installation);
  }

  /** A path alone says nothing about a link's destination, the package manager or the installed version. */
  identify({ command, version }, action = this.updateFor(command)) {
    if (!action || !version) return null;
    try {
      const mark = file => {
        const { dev, ino, mtimeMs, size } = fs.statSync(file);
        return [fs.realpathSync(file), dev, ino, mtimeMs, size];
      };
      return JSON.stringify([command, version, mark(command), action, mark(action[0]),
        ...(action[1][0]?.endsWith("npm-cli.js") ? [mark(action[1][0])] : [])]);
    } catch { return null; }
  }

  /** /usr/local/bin/claude can belong to Homebrew, npm or neither. Follow the link and keep the package's own prefix and channel. */
  updateFor(command, platform = process.platform) {
    const { env, home } = this;
    try {
      const target = fs.realpathSync(command);
      const within = (file, root) => {
        const relative = path.relative(fs.realpathSync(root), fs.realpathSync(file));
        return relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
      };
      if (!within(target, home)) return null;
      if (new ClaudeKeeper({ home, env }).own(command)) return [command, ["update"]];
      if (platform === "win32") {
        const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
        const winget = path.join(local, "Microsoft", "WindowsApps", "winget.exe");
        for (const [index, root] of wingetRoots(home, env).entries()) {
          const file = path.relative(path.join(root, "Packages"), target).replaceAll("\\", "/");
          if (!index && /^Anthropic\.ClaudeCode_[^/]+\/claude\.exe$/i.test(file) && fs.existsSync(winget) && within(winget, home)) {
            return [winget, ["upgrade", "--id", "Anthropic.ClaudeCode", "--exact", "--scope", "user", "--disable-interactivity"]];
          }
        }
      }
      const normalized = target.split(path.sep).join("/");
      const cask = /^(.+)\/Caskroom\/(claude-code(?:@latest)?)\/[^/]+\/claude$/.exec(normalized);
      if (cask) {
        const brew = path.join(cask[1], "bin", "brew");
        if (fs.existsSync(brew) && within(brew, cask[1])) return [brew, ["upgrade", cask[2]]];
      }
      const npm = /^(.+)\/node_modules\/@anthropic-ai\/claude-code\/(?:bin\/claude(?:\.exe)?|cli\.js)$/.exec(normalized);
      if (!npm) return null;
      const windows = platform === "win32";
      if (!windows && !npm[1].endsWith("/lib")) return null;
      const prefix = path.normalize(windows ? npm[1] : path.dirname(npm[1]));
      const args = ["install", "-g", "--prefix", prefix, "@anthropic-ai/claude-code@latest"];
      const node = windows ? path.join(prefix, "node.exe") : path.join(prefix, "bin", "node");
      const cli = path.join(npm[1], "node_modules", "npm", "bin", "npm-cli.js");
      if (within(node, prefix) && within(cli, prefix)) return [node, [cli, ...args]];
    } catch { /* Installation changed or ownership unknown. Never guess. */ }
    return null;
  }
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
    if (process.platform === "linux" && !options.env.DISPLAY && !options.env.WAYLAND_DISPLAY) return "browser_failed";
    if (this.anew && (await this.run(command, ["logout"], options)).code !== 0 && !signal.aborted) return "provider_error";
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
    if (code === 0) return "";
    this.log("gemini_login_failed", { code });
    if (/\b(?:failed|unable) to (?:open|launch) (?:the |a )?browser\b/i.test(said)) return "browser_failed";
    if (/\b(?:network is unreachable|no route to host|ENETUNREACH|EHOSTUNREACH)\b/i.test(said)) return "network_unreachable";
    return "provider_error";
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
    providers.settingUp("gemini", "signing_in");
    const timer = setTimeout(() => ending.abort(), this.limit);
    // A login in another terminal can have resolved the problem while the dialog was open.
    if (this.anew) {
      const current = await gemini.look().catch(() => null);
      if (this.ending !== ending || ending.signal.aborted || !providers.allowed.includes("gemini")
          || !["account_unnamed", "not_eligible"].includes(current?.detail)) {
        clearTimeout(timer);
        if (this.ending === ending) {
          this.ending = null;
          this.anew = false;
          if (providers.allowed.includes("gemini")) await providers.refresh("gemini", { afterSetup: true });
        }
        return;
      }
    }
    const unsigned = await this.login(gemini.program.command, { signal: ending.signal, repeated }).catch(() => "provider_error");
    clearTimeout(timer);
    if (this.ending !== ending) return;
    this.ending = null;
    gemini.unsigned = ending.signal.aborted ? "login_expired" : unsigned;
    if (providers.allowed.includes("gemini")) await providers.refresh("gemini", { afterSetup: true });
  }

  stop() {
    this.forgetPage();
    const { ending } = this;
    this.ending = null;
    ending?.abort();
  }
}
