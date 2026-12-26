/**
 * Claude Code on this computer: put there when somebody asks for it, and kept
 * up to date. It is put there the way its setup page tells everybody to:
 * with Anthropic's own installer, unchanged, from Anthropic's own address, and
 * only after somebody pressed for it. It lands in the person's own folder and
 * needs no rights beyond theirs. Signing in stays between them and Claude Code.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { noSpace, readJson } from "./paths.mjs";
import { childEnv } from "./policy.mjs";
import { killTree, POWERSHELL, run, stepBack } from "./process.mjs";
import { findClaude } from "./providers/claude.mjs";

export const INSTALLER = { posix: "https://claude.ai/install.sh", win32: "https://claude.ai/install.ps1" };
const LIMIT = 15 * 60_000;
/** The installer says nothing machine-readable. Its words are kept only to tell a full disk from the rest. */
const TAIL = 4000;
const FULL = /no space left|ENOSPC|not enough space|disk (?:is )?full/i;

const failed = (code) => Object.assign(new Error(code), { code });

/** Where the installer puts it. Something that lies there is the person's, also when it does not start. */
export const targetOf = (home, platform = process.platform) => path.join(home, ".local", "bin", platform === "win32" ? "claude.exe" : "claude");

function work(command, args, { env, cwd, signal }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    stepBack(child);
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { said = (said + chunk).slice(-TAIL); });
    const end = () => killTree(child.pid, "SIGKILL");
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
async function fetched(folder, options) {
  const file = path.join(folder, "install.sh");
  const loaders = [["curl", ["-fsSL", "--proto", "=https", "--proto-redir", "=https", "-o", file, INSTALLER.posix]], ["wget", ["-q", "-O", file, INSTALLER.posix]]];
  for (const [command, args] of loaders) {
    const { code, said } = await work(command, args, options);
    if (code === 0) return file;
    if (FULL.test(said)) throw failed("disk_full");
    if (code !== -1) break;
  }
  throw failed("provider_busy");
}

async function official(options) {
  if (process.platform === "win32") return work(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; irm ${INSTALLER.win32} | iex`], options);
  const file = await fetched(options.cwd, options);
  // Where Anthropic does not offer Claude, a page answers at that address.
  if (!/^#!.*\b(?:ba)?sh\b/.test(fs.readFileSync(file, "utf8").slice(0, 100))) throw failed("provider_busy");
  return work("bash", [file], options);
}

const DAY = 24 * 60 * 60_000;
/** One that is too old to be used is a reason to ask more often. */
const SOON = 60 * 60_000;
const OFF = ["DISABLE_AUTOUPDATER", "DISABLE_UPDATES"];
const on = (value) => /^(?:1|true|yes|on)$/i.test(String(value ?? ""));

/**
 * Claude Code updates itself while somebody has it open in a terminal. Whoever
 * uses it through consens alone never does, so new models would stop working
 * one day. This asks Claude Code to do what it does there anyway: its own
 * `claude update`, only for an installation it keeps up to date itself, and
 * never where the person switched updates off. An answer that is going on
 * keeps the version it began with, each lies in a file of its own.
 */
export class ClaudeKeeper {
  constructor({ home = os.homedir(), env = process.env, ask = (command, options) => run(command, ["update"], options), now = Date.now, log = () => {} } = {}) {
    Object.assign(this, { home, env, ask, now, log, due: 0, busy: null });
  }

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
    return OFF.some((name) => on(this.env[name]) || on(own?.[name]));
  }

  /** An answer could not begin because the model wants a newer one. */
  hurry() {
    this.due = Math.min(this.due, (this.asked || 0) + SOON);
  }

  /** `program` as `findClaude` returned it. Resolves to whether there is another version now. */
  keep(program) {
    if (this.busy || !program || this.now() < this.due) return this.busy || Promise.resolve(false);
    this.asked = this.now();
    this.due = this.asked + (program.outdated ? SOON : DAY);
    if (process.getuid?.() === 0 || this.off() || !this.own(program.command)) return Promise.resolve(false);
    this.busy = this.update(program.command).catch((error) => { this.log("claude_update_failed", { error: error.code || error.name }); return false; }).finally(() => { this.busy = null; });
    return this.busy;
  }

  async update(command) {
    const mark = () => { const { mtimeMs, size } = fs.statSync(command); return `${fs.realpathSync(command)} ${mtimeMs} ${size}`; };
    const before = mark();
    const { code } = await this.ask(command, { env: childEnv(this.env), cwd: os.tmpdir(), timeout: LIMIT });
    if (code !== 0) this.log("claude_update_failed", { code });
    return mark() !== before;
  }
}

export class ClaudeInstaller {
  /** `run` does the work and `find` looks for what is there: tests bring their own, so that none of them ever installs anything. */
  constructor({ home = os.homedir(), env = process.env, run = official, find = findClaude, limit = LIMIT, log = () => {} } = {}) {
    Object.assign(this, { home, env, run, find, limit, log });
    this.running = null;
  }

  /** Resolves once Claude Code is there and starts. Throws an error whose `code` says why not. Pressed twice, it is one installation. */
  install() {
    this.running ||= this.begin().finally(() => { this.running = null; this.ending = null; });
    return this.running;
  }

  async begin() {
    this.ending = new AbortController();
    const { signal } = this.ending;
    const { home, env } = this;
    // Never over one that is there, also an old one: how it came here, and how it is kept up to date, is the person's business.
    if (await this.find({ home, env })) return;
    if (fs.lstatSync(targetOf(home), { throwIfNoEntry: false })) throw failed("provider_error");
    // Under root it would belong to root, and the person could not use it.
    if (process.getuid?.() === 0) throw failed("provider_error");
    const timer = setTimeout(() => this.ending?.abort(), this.limit);
    let folder = "";
    try {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), "consens-claude-"));
      const { code, said } = await this.run({ env: childEnv(env), cwd: folder, signal });
      if (signal.aborted) throw failed("cancelled");
      if (await this.find({ home, env })) return;
      this.log("claude_install_failed", { code });
      throw failed(FULL.test(said) ? "disk_full" : "provider_error");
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
    const { claude } = providers.drivers;
    if (!providers.allowed.includes("claude") || providers.states.claude.state === "installing") return;
    // The reason stays with whoever looks next, or it would be gone before the person has read it.
    claude.missed = "";
    providers.set("claude", { state: "installing", detail: "" });
    await this.install().catch((error) => { claude.missed = error.code || "provider_error"; });
    providers.set("claude", { state: "absent", detail: claude.missed });
    await providers.refresh("claude");
  }

  stop() {
    this.ending?.abort();
  }
}
