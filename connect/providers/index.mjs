/**
 * Which plans this computer has and what they can do right now. The state
 * comes from the provider programs themselves; consens never holds a copy.
 */
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { modelName } from "../frames.mjs";
import { Guard, ownProxy } from "../guard.mjs";
import { changeSettings, noSpace, privateDir, readJson, writeJson, writePrivate } from "../paths.mjs";
import { commandMode, passedOn, validModel } from "../policy.mjs";
import { run } from "../process.mjs";
import { accountKey, maskAccount } from "../text.mjs";
import { ClaudeInstaller, ClaudeKeeper, GeminiInstaller, GeminiKeeper, GeminiSignIn } from "../vendor.mjs";
import { CATALOG, PROVIDERS } from "./catalog.mjs";
import { ChatGPTSession, findCodex, readChatGPTModels, readCodexUsage } from "./chatgpt.mjs";
import { ClaudeSession, findClaude, needsClaudeVersion, readClaudeModels, readClaudeUsage } from "./claude.mjs";
import { ClaudeAccount } from "./claude_account.mjs";
import { ClaudeSignIn } from "../claude_window.mjs";
import { findGemini, GeminiSession, geminiFailure, geminiStatus, readGeminiModels, readGeminiUsage } from "./gemini.mjs";
import { lendKeys } from "./server_keys.mjs";
import { ChatGPTAccount, unreachable } from "./siwc.mjs";

const EMPTY = { state: "absent", detail: "", account: "", plan: "", models: [], usage: [], usage_at: "" };
const LOOK_AGAIN = 10_000;
const USAGE_AGAIN = 60_000;
const WINDOWS = ["five_hour", "seven_day"];
const FULL_LOOK = 10 * 60_000;
// Only Unix times in seconds or milliseconds. Refusals without a trustworthy time still count.
function resetMillis(value) {
  const ms = value >= 1e12 ? Number(value) : value * 1000;
  return ms > 0 && ms < 4102444800000 ? ms : 0;
}

const LONGEST_TIMER = 2 ** 31 - 1;
/** Before each time it is asked who is signed in, in ms. A program that is at work keeps touching the files looked at, so there has to be a moment between two of its writes. */
const ASK_AGAIN = [0, 50, 200, 500];
/** In ms. A provider that is slower than that is asked twice and not again. */
const ASKED_ENOUGH = 3000;
/** So often a look begins anew because somebody asked meanwhile who is signed in. */
const LOOKS = 3;
const GONE = ["signed_out", "absent"];
const SETTING_UP = ["installing", "signing_in"];

function withModels(status, models) {
  return { ...status, detail: models.length ? "" : "models_empty", models };
}

function withoutModels(status, error) {
  const offline = error.code === "network_unreachable" || unreachable(error);
  return { ...status, detail: offline ? "network_unreachable" : "models_unavailable", models: [] };
}

function loginFailure(error) {
  // The download wraps a network or filesystem error in the archive's own failure.
  if (noSpace(error) || noSpace(error.cause)) return "disk_full";
  if (unreachable(error) || unreachable(error.cause)) return "network_unreachable";
  if (error.code === "busy") return "cancelled";
  const known = ["plan_permission", "models_empty", "models_unavailable", "cancelled", "not_eligible", "provider_busy", "browser_failed", "login_expired", "network_unreachable", "disk_full"];
  return known.includes(error.code) ? error.code : "provider_error";
}

/** Whose plan it is when nobody can say so. Nothing goes on with it, also not what began with it. */
export const UNKNOWN = "?";
export const UNCONFIRMED = "claude_models_unconfirmed";

/** Linux has a sandbox only where bubblewrap may make one, which some distributions forbid. */
export async function sandboxReady() {
  if (process.platform === "darwin") return fs.existsSync("/usr/bin/sandbox-exec");
  if (process.platform !== "linux") return false;
  const { code } = await run("/usr/bin/bwrap", ["--ro-bind", "/", "/", "--unshare-all", "true"], { timeout: 5000 });
  const { code: socat } = await run("/usr/bin/socat", ["-V"], { timeout: 5000 });
  return code === 0 && socat === 0;
}

/** Where Claude Code notes a sign-in. Only the time of the last change is looked at, never the content. */
function claudeMarks(home = os.homedir()) {
  return [path.join(home, ".claude.json"), path.join(home, ".claude", ".credentials.json")].map((file) => {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return 0;
    }
  }).join(" ");
}

export class RealClaude {
  constructor({ paths, log = () => {}, find = findClaude }) {
    Object.assign(this, { paths, log, find, program: null, guard: new Guard(), accounts: new ClaudeAccount(), signIn: new ClaudeSignIn({ dir: paths.computer }), installer: new ClaudeInstaller({ log, find }), keeper: new ClaudeKeeper({ log }) });
  }

  async look() {
    // `pair` runs in the user's own terminal and knows a PATH the service does not get.
    const hint = readJson(this.paths.settings, {})?.claude;
    const program = this.program = await this.find({ hint });
    if (!program?.outdated) this.installer.offerFor = null;
    // `missed`: why it could not be put here when somebody asked for it (vendor.mjs).
    if (!program) return { ...EMPTY, detail: this.installer.brokenLink() ? "claude_broken" : this.missed || "claude_missing" };
    const { command } = program;
    if (program.outdated) {
      const target = this.installer.offer(program);
      const detail = program.installation ? (this.missed === "update_failed" ? this.missed : "update_required") : "update_manual";
      return { ...EMPTY, path: command, state: "error", detail, ...(target && { target }) };
    }
    this.missed = "";
    const snapshot = {};
    const status = { ...EMPTY, path: command, ...await this.accounts.status(command, { anew: true, snapshot }) };
    if (status.state !== "ready") return status;
    const uncertain = { ...EMPTY, path: command, state: "error", detail: "provider_busy" };
    let found;
    try {
      const models = await readClaudeModels({ command, owner: status.owner, plan: status.plan });
      // initialize alone cannot revoke a sign-in confirmed by auth status. Without models nothing is asked of it.
      if (!models) return { ...status, models: [], detail: UNCONFIRMED };
      found = withModels(status, models);
    } catch (error) {
      if (error.code === "account_changed") return uncertain;
      found = withoutModels(status, error);
    }
    // A cached list is safe after a failed lookup only for the same sign-in.
    return await this.accounts.confirms(command, snapshot, status) ? found : uncertain;
  }

  marks() {
    return claudeMarks();
  }

  /** Who is signed in, without the rest of a look. */
  whose() {
    return this.program && !this.program.outdated ? this.accounts.status(this.program.command) : this.look();
  }

  /** A Claude Code that is running anyway answers for free; another one is started only for this and ends at once. */
  async usage(session, _owner, signal) {
    if (session) return session.usage(undefined, signal);
    return this.program ? readClaudeUsage({ command: this.program.command, signal }) : null;
  }

  async open({ workspace, reads, pictures, tmp, model, effort, commands, access, session, instructions, home, tools, servers, review, side, mend, copy, hears, once, plan, shorten, search, onSuggestion }) {
    if (!this.program) throw Object.assign(new Error("absent"), { code: "signed_out" });
    const proxy = review || access === "all" || ownProxy() ? "" : await this.guard.address().catch(() => "");
    return new ClaudeSession({ command: this.program.command, workspace, reads, pictures, tmp, model, effort, commands, access, session, instructions, review, side, mend, hears: hears && !mend, proxy, home: mend ? copy : home, tools, servers, once, plan, shorten, search, onSuggestion, onSpent: this.onSpent, log: this.log });
  }

  /**
   * Claude Code keeps its own record of every session, in a folder named after
   * the working folder. The user may have worked in any of them with Claude Code
   * themselves, also in a chat's own, so only the sessions this program wrote
   * down go, one by one, and the folder of a chat's own once nothing is left.
   */
  forget(workspace, sessions = [], home = os.homedir()) {
    for (const session of sessions) this.forgetOne(session, home);
    // A folder that was renamed has its records where it had its first name (folder_name.mjs).
    for (const folder of new Set([workspace, ...sessions.map((session) => session?.origin || "")])) {
      if (path.dirname(folder) !== path.dirname(workspace) || !/-[0-9a-f]{8}$/.test(folder)) continue;
      try {
        fs.rmdirSync(path.join(home, ".claude", "projects", recordsOf(folder)));
      } catch { /* never there, or something of the user's in it */ }
    }
  }

  forgetOne(session, home) {
    const { provider = "claude", id = "", origin = "" } = session || {};
    if (provider !== "claude" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || !path.isAbsolute(origin)) return;
    const file = path.join(home, ".claude", "projects", recordsOf(origin), id);
    // What its helpers wrote lies in a folder of the same name, and either may be there without the other.
    for (const own of [`${file}.jsonl`, file]) {
      try {
        fs.rmSync(own, { recursive: true, force: true });
      } catch { /* in use */ }
    }
  }
}

const recordsOf = (folder) => folder.replace(/[^a-zA-Z0-9]/g, "-");

/**
 * Codex asks OpenAI for its model list before the first word and keeps it for
 * minutes, but per CODEX_HOME, of which every chat has its own.
 */
function passOn(from, to) {
  const [ours, theirs] = [from, to].map((file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs || 0);
  if (ours <= theirs) return;
  writePrivate(to, fs.readFileSync(from));
  fs.utimesSync(to, new Date(ours), new Date(ours));
}

/** Codex goes on with a thread it finds under its home. A copy leaves the chat's own record as it is. */
function copyThread(from, to, thread) {
  const name = fs.readdirSync(path.join(from, "sessions"), { recursive: true }).find((file) => file.endsWith(`-${thread}.jsonl`));
  if (!name) throw Object.assign(new Error("session"), { code: "session_lost" });
  const target = path.join(to, "sessions", name);
  privateDir(path.dirname(target));
  writePrivate(target, withoutTools(fs.readFileSync(path.join(from, "sessions", name), "utf8")));
}

/** The record holds the tools of this program the thread began with, at its beginning and wherever Codex shortened the conversation, and Codex offers them again where the thread goes on. */
const withoutTools = (record) => record.split("\n").map((line) => {
  if (!line.includes('"dynamic_tools"')) return line;
  try {
    const { payload, ...rest } = JSON.parse(line);
    delete payload.dynamic_tools;
    delete payload.resume_metadata?.dynamic_tools;
    return JSON.stringify({ ...rest, payload });
  } catch {
    return line;
  }
}).join("\n");

export class RealChatGPT {
  constructor({ paths, program, tokenCommand, openPage, log = () => {} }) {
    Object.assign(this, { paths, program, tokenCommand, openPage, log });
    this.account = new ChatGPTAccount(paths.chatgpt);
    /** Whether the person wants fast answers (fast.mjs). */
    this.fast = () => false;
  }

  async look() {
    if (!this.cleaned) this.cleaned = await this.account.cleanup().catch(() => false);
    const record = this.account.record();
    const { state, detail, email, owner = accountKey(email) } = this.account.status(record);
    const account = maskAccount(email);
    if (state === "signed_out" && this.unsigned) return { ...EMPTY, state, detail: this.unsigned };
    if (state !== "ready") return { ...EMPTY, state, detail: detail === "not_eligible" ? "plan_permission" : detail, account, owner };
    const status = { ...EMPTY, state, account, owner, registration: this.account.registration, local: !record.registration };
    try {
      const confirmed = this.confirmed;
      this.confirmed = null;
      const models = confirmed?.registration && confirmed.registration === this.account.registration
        ? confirmed.models : await readChatGPTModels(await this.account.accessToken());
      return withModels(status, models);
    } catch (error) {
      const code = error.status === 401 ? "signed_out" : error.code || (error.status === 403 ? "not_eligible" : "");
      if (["signed_out", "login_expired"].includes(code)) return { ...status, state: "signed_out", detail: code };
      if (["not_eligible", "plan_permission"].includes(code)) return { ...status, state: "error", detail: code };
      return withoutModels(status, error);
    }
  }

  whose() {
    const { state, email, owner = accountKey(email) } = this.account.status();
    return { state, account: maskAccount(email), owner };
  }

  marks() {
    try {
      return String(fs.statSync(path.join(this.paths.chatgpt, "active.json")).mtimeMs);
    } catch {
      return "";
    }
  }

  async login(progress, beforeCommit) {
    if (!this.program.command) {
      if (progress("installing") === false) return;
      await this.program.ensure();
    }
    if (progress("signing_in") === false) return;
    let models;
    const signed = await this.account.signIn(this.openPage, { another: true, beforeCommit, validate: async token => {
      try {
        models = await readChatGPTModels(token);
      } catch (error) {
        if (error.status === 403) throw Object.assign(error, { code: error.code || "not_eligible" });
        if (unreachable(error)) throw error;
        throw Object.assign(error, { code: error.status === 401 ? "login_expired" : "models_unavailable" });
      }
      if (!models.length) throw Object.assign(new Error("models"), { code: "models_empty" });
    } });
    if (models) this.confirmed = { registration: signed.registration, models };
  }

  reopen() {
    return this.account.reopen(this.openPage);
  }

  cancelLogin() {
    this.account.cancel();
  }

  logout() {
    return this.account.signOut();
  }

  /**
   * An answer's own Codex cannot be asked: with the sign-in for other apps it
   * refuses `account/rateLimits/read` ("codex account authentication
   * required"), and OpenAI offers nothing else.
   */
  async usage(_session, owner, signal) {
    const { user, workspace } = this.account.record() || {};
    if (!user || !workspace) return null;
    const command = await findCodex();
    return command && !signal?.aborted && owner === this.whose().owner ? readCodexUsage({ command, user, workspace, signal }) : null;
  }

  async open({ workspace, reads, project, tmp, model, effort, commands, access, session, instructions, home, tools, servers, memory, review, mend, copy, onIdleLimits, search }) {
    const registration = this.account.registration;
    const command = await this.program.ensure();
    // Asked here so that a sign-in that ended says so, instead of a program that cannot start.
    const token = () => this.account.accessToken({ registration });
    await token();
    const codexHome = path.join(mend ? copy : home, "codex");
    if (mend && session) copyThread(path.join(home, "codex"), codexHome, session);
    const shared = path.join(this.paths.chatgpt, `models-${registration}.json`);
    passOn(shared, path.join(codexHome, "models_cache.json"));
    const takeBack = lendKeys(path.join(this.paths.chatgpt, "servers.json"), codexHome, Boolean(!mend && servers?.length));
    const opened = new ChatGPTSession({
      command, codexHome, workspace: mend ? privateDir(path.join(copy, "empty")) : workspace, tmp, model, effort: mend || review ? passedOn(effort, "") : effort, session, instructions, onIdleLimits, search, onSpent: this.onSpent, tokenCommand: [...this.tokenCommand, registration],
      token, log: this.log,
      ...(mend ? { commands: "", mend } : { commands, access, reads, project, tools, servers, memory, review }),
      ...(mend || review ? {} : { fast: () => this.fast() }),
    });
    opened.ready.then(() => { passOn(path.join(codexHome, "models_cache.json"), shared); takeBack(); }).catch(() => {});
    opened.gone.then(takeBack).catch(() => {});
    return opened;
  }

  forget() { /* its records lie in the chat's own folder and went with it */ }
}

export class RealGemini {
  constructor({ paths, openPage, log = () => {}, find = findGemini }) {
    Object.assign(this, { paths, log, find, program: null, installer: new GeminiInstaller({ dir: paths.gemini, log }), keeper: new GeminiKeeper({ log }), signIn: new GeminiSignIn({ log, openPage }) });
  }

  async look() {
    this.program = await this.find();
    // `missed` and `unsigned`: why it could not be put here, or signed in to, when somebody asked for it (vendor.mjs).
    if (!this.program) return { ...EMPTY, detail: this.missed || "" };
    const { command } = this.program;
    if (this.program.outdated) return { ...EMPTY, path: command, state: "error", detail: "update_required" };
    const status = { ...EMPTY, path: command, ...await geminiStatus(command) };
    if (status.detail === "account_unnamed") this.log("account_unknown", { provider: "gemini" });
    if (status.state !== "ready") {
      if (status.detail !== "signed_out" || !this.unsigned) return status;
      const expired = this.unsigned.startsWith("verification_") && !this.signIn.canVerify;
      return { ...status, detail: expired ? "verification_expired" : this.unsigned };
    }
    this.unsigned = "";
    this.signIn.forgetPage();
    try {
      return withModels(status, await readGeminiModels({ command, dir: this.paths.gemini }));
    } catch (error) {
      const code = geminiFailure(error);
      if (code === "signed_out") return { ...EMPTY, path: command, state: code, detail: code };
      if (code === "not_eligible") return { ...status, state: "error", detail: code };
      this.log("look_failed", { provider: "gemini", code });
      return withoutModels(status, error);
    }
  }

  /** The sign-in lies in the system's keychain, where nothing shows a change. It is asked for before every question anyway (gate.mjs `last`). */
  marks() { return ""; }

  whose() {
    return this.program && !this.program.outdated ? geminiStatus(this.program.command) : this.look();
  }

  /** `agy` answers for whoever is signed in at that moment, so the name is asked for behind it. */
  async usage(_session, owner) {
    if (!this.program || this.program.outdated) return null;
    const { command } = this.program, windows = await readGeminiUsage({ command });
    return windows && (await geminiStatus(command)).owner === owner ? windows : null;
  }

  async open({ owner, workspace, reads, tmp, model, effort, commands, access, session, instructions, home, tools, review, mend, search = true, onTitle }) {
    if (!this.program || this.program.outdated) throw Object.assign(new Error("absent"), { code: "signed_out" });
    // It has no switch for its web search, and a copy of a session that can touch nothing is not built yet. Better none than one that can do more than it should.
    if (mend || !search) throw Object.assign(new Error("policy"), { code: "sandbox_unavailable" });
    return new GeminiSession({ command: this.program.command, dir: path.join(home, "gemini"), workspace, reads, tmp, model, effort, commands, access, session, instructions, tools, review, onTitle, usage: () => this.usage(null, owner), log: this.log });
  }

  forget() { /* its records lie in the chat's own folder and went with it */ }
}

export class Providers {
  /** `session(id, owner)` is a provider program that is running anyway for this account, or null. */
  constructor({ drivers, paths, scope = "", busy = () => false, switched = () => {}, session = () => null, onChange = () => {}, log = () => {} }) {
    Object.assign(this, { drivers, paths, scope, busy, switched, session, onChange, log });
    this.allowed = [];
    /** A computer can have fewer drivers than there are plans. */
    this.ids = PROVIDERS.filter((id) => drivers[id]);
    this.suspended = new Set(this.ids.filter((id) => CATALOG[id].waits));
    this.known = this.remembered();
    this.states = Object.fromEntries(this.ids.map((id) => {
      const { usage = [], usage_at = "" } = this.known[id] || {};
      return [id, { ...EMPTY, usage, usage_at }];
    }));
    this.begun = new Set();
    this.asked = {};
    this.asking = {};
    this.polls = {};
    this.marks = {};
    this.looking = {};
    this.looked = {};
    this.freeAt = {};
    this.resetAt = {};
    this.usedUpAt = {};
    this.acceptedSince = {};
    this.who = {};
    /** The marks under which it was last known who is signed in, and whether they have changed since without anybody saying who. */
    this.sure = {};
    this.unsure = {};
    this.finding = {};
    this.last = {};
    this.turns = {};
    /** Counts the looks: one that began earlier says nothing against a later one. */
    this.looks = 0;
    this.newest = {};
    this.inspected = {};
    this.timers = {};
    this.sandbox = false;
  }

  async start() {
    this.sandbox = await sandboxReady();
    await this.refresh();
  }

  /** The plans whose programs may be started. */
  awake() {
    return this.ids.filter((id) => !CATALOG[id].waits || this.allowed.includes(id));
  }

  // A grant can return before a previous poll or a warm session has answered.
  restrict(allowed) {
    for (const id of this.ids) {
      if (allowed.includes(id)) continue;
      this.suspended.add(id);
      if (!this.allowed.includes(id)) continue;
      this.turns[id] = this.generation(id) + 1;
      this.cancelPoll(id);
      if (id === "chatgpt" && this.signing) {
        this.signing = null;
        this.drivers.chatgpt.cancelLogin?.();
      }
      this.drivers[id].signIn?.stop();
    }
    this.allowed = allowed;
    for (const id of allowed) {
      if (!this.suspended.delete(id)) continue;
      // The account can change during suspension, even within the cache's first minute.
      this.looking[id] = null;
      this.looked[id] = 0;
      const { usage, usage_at } = this.states[id];
      this.states[id] = { ...EMPTY, usage, usage_at };
      this.refresh(id);
    }
  }

  cancelPoll(id) {
    this.polls[id]?.abort();
    delete this.polls[id];
    this.begun.delete(id);
    this.asking[id] = null;
    this.asked[id] = 0;
  }

  stop() {
    this.stopped = true;
    this.restrict([]);
    for (const timer of Object.values(this.timers)) clearTimeout(timer);
  }

  /**
   * Somebody looks, or asks a question: only then is it worth starting the
   * provider programs, and not even then if nothing can have changed.
   */
  async seen(only) {
    await Promise.all((only ? [only] : this.awake()).map((id) => {
      const since = Date.now() - (this.looked[id] || 0);
      const { state, models } = this.states[id];
      const changed = this.drivers[id].marks() !== this.marks[id];
      const settled = ["ready", "limited"].includes(state) && models.length && !this.states[id].models_stale;
      return changed || since > (settled ? FULL_LOOK : LOOK_AGAIN) ? this.refresh(id) : this.looking[id];
    }));
  }

  /** The page gets to know by itself that a used-up plan is free again. */
  freeLater(id) {
    clearTimeout(this.timers[id]);
    const left = this.freeAt[id] - Date.now();
    this.timers[id] = setTimeout(() => {
      if (Date.now() < this.freeAt[id]) this.freeLater(id);
      else if (this.states[id].state === "limited") this.set(id, { state: "ready", detail: "", usage: this.states[id].usage.filter((entry) => Date.parse(entry.resets_at || "") > Date.now()) });
    }, Math.min(Math.max(left, 0), LONGEST_TIMER));
    this.timers[id].unref();
  }

  /** Invalidate an earlier look before it can bring back the last account or reason. */
  settingUp(id, state) {
    this.inspected[id] = this.from(id).look;
    this.set(id, { state, detail: "", attempt: undefined });
  }

  async refresh(only, { afterSetup = false } = {}) {
    await Promise.all((only ? [only] : this.awake()).map((id) => {
      if (!afterSetup && this.looking[id] && this.drivers[id].marks() === this.marks[id]) return this.looking[id];
      const looking = this.look(id, LOOKS, afterSetup).finally(() => { if (this.looking[id] === looking) this.looking[id] = null; });
      this.looking[id] = looking;
      return looking;
    }));
  }

  async look(id, left = LOOKS, afterSetup = false) {
    const before = this.states[id];
    if (this.stopped || (!afterSetup && SETTING_UP.includes(before.state))) return;
    const from = this.from(id);
    this.inspected[id] = from.look;
    this.marks[id] = from.marks;
    let found;
    try {
      found = await this.drivers[id].look();
    } catch (error) {
      this.log("look_failed", { provider: id, error: error.code || error.name });
      found = { ...EMPTY, state: "error", detail: "provider_error" };
    }
    if (this.stopped || from.look < this.inspected[id] || (afterSetup && !this.allowed.includes(id))) return;
    // The local keychain may still report "signed out" just after the browser succeeded.
    // Only re-read status. Never launch another login or retry a refusal.
    if (afterSetup && left > 1 && before.state === "signing_in" && found.detail === "signed_out" && !this.drivers[id].unsigned) {
      await new Promise(resolve => setTimeout(resolve, ASK_AGAIN[LOOKS - left + 1]));
      if (from.look === this.inspected[id] && this.allowed.includes(id)) await this.look(id, left - 1, true);
      return;
    }
    if (from.look < this.newest[id]) {
      // A newer identity check has no models. Ask again, but never publish the overtaken result.
      if (left > 1) await this.look(id, left - 1, afterSetup);
      else if (afterSetup && SETTING_UP.includes(this.states[id].state)) {
        this.looked[id] = 0;
        this.set(id, { ...EMPTY, state: "error", detail: "provider_busy", subscription: "" });
      }
      return;
    }
    // The user's own terminal can finish a login while auth status is answering.
    if (left > 1 && found.state !== "ready" && from.marks !== this.drivers[id].marks()) {
      await this.look(id, left - 1, afterSetup);
      return;
    }
    this.looked[id] = Date.now();
    const changed = this.named(id, found);
    // Two ChatGPT registrations can name the same email in different workspaces.
    const registered = afterSetup && id === "chatgpt";
    if (registered && !changed) this.turns[id] = this.generation(id) + 1;
    const reset = this.sameAccount(id, found, changed || (registered && !found.owner));
    this.told(id, found, from);
    const { owner, local, registration, ...status } = found;
    const stale = Boolean(!reset && (id !== "claude" || before.plan === found.plan) && (owner || found.account) && before.models?.length && found.state === "ready"
      && ["models_unavailable", "network_unreachable"].includes(found.detail));
    if (found.state === "ready" && !found.models?.length && !found.detail) status.detail = found.models ? "models_empty" : "models_unavailable";
    // The local owner stays here. Two consens accounts or two providers cannot compare their tags.
    const subscription = !local && found.state === "ready" ? this.accountTag(id, owner) : "";
    // A successful sign-in can keep the same workspace. The tab may have missed signing_in.
    if (id === "chatgpt") status.sign_in = this.registrationTag(registration);
    // Not by its state before: an answer may have used the plan up during the look, and one look that failed knows nothing of the limit.
    const saved = id === "chatgpt" && found.state === "ready" && owner && !local && this.known.workspaces?.[owner];
    const restoring = saved && (reset || this.workspaceOwner !== owner);
    if (restoring && saved.freeAt > Date.now()) {
      this.freeAt[id] = saved.freeAt;
      this.resetAt[id] = saved.resetAt;
      this.usedUpAt[id] = saved.usedUpAt;
      this.freeLater(id);
    }
    if (id === "chatgpt") this.workspaceOwner = found.state === "ready" && !local ? owner : "";
    const usage = restoring || reset ? saved : this.states[id];
    const limited = found.state === "ready" && (this.freeAt[id] || 0) > Date.now();
    this.set(id, {
      ...EMPTY, ...status, subscription, path: found.path, usage: usage?.usage || [], usage_at: usage?.usage_at || "",
      models: stale ? before.models : found.models || [], models_stale: stale || undefined,
      ...(limited ? { state: "limited", detail: "limit_reached" } : {}),
    });
    this.first(id);
    // One early metadata refresh for a new incomplete list. A newer look, sign-in or shutdown supersedes it.
    if (id === "claude" && found.state === "ready" && needsClaudeVersion(found.models) && (reset || !needsClaudeVersion(before.models))) {
      const generation = this.generation(id);
      setTimeout(() => {
        if (!this.stopped && this.allowed.includes(id) && this.generation(id) === generation && this.inspected[id] === from.look) this.refresh(id);
      }, LOOK_AGAIN).unref();
    }
  }

  /** Each plan's windows as last heard, so that a restart does not empty the overview. */
  remembered() {
    try {
      return readJson(this.paths.usage, {}, { damaged: {} }) || {};
    } catch {
      return {};
    }
  }

  remember(id, entry) {
    if (this.stopped) return;
    this.known[id] = entry;
    // The local owner includes the workspace, or the individual registration
    // when the issuer did not identify one. A masked address is never a key.
    if (id === "chatgpt" && entry?.owner && this.workspaceOwner === entry.owner) {
      this.known.workspaces ||= {};
      this.known.workspaces[entry.owner] = { usage: entry.usage, usage_at: entry.usage_at,
        freeAt: this.freeAt[id], resetAt: this.resetAt[id], usedUpAt: this.usedUpAt[id] };
    }
    try {
      writeJson(this.paths.usage, this.known);
    } catch (error) {
      this.log("save_failed", { error: error.code || error.name });
    }
  }

  /**
   * Right before something goes on with a session or goes out by itself: who is
   * signed in now, also after a change in a terminal that nobody told of. It
   * checks even unchanged marks at handoff: a sign-in may leave them intact. An
   * answer counts when they stood still while it was given, or somebody could
   * have signed in behind it. Is there no such moment, nobody knows who it is.
   */
  async fresh(id, { force = false } = {}) {
    const begun = Date.now();
    const since = this.looks;
    const unconfirmed = () => force && (this.newest[id] || 0) <= since;
    const open = () => this.unsure[id] || this.drivers[id].marks() !== this.sure[id];
    for (const [index, pause] of ASK_AGAIN.entries()) {
      // A newer status lookup can supersede find before it has an answer
      // itself. Check again without waiting for its model list or trusting
      // an identity lookup that started before this handoff.
      const verify = unconfirmed() && (index === 0 || this.inspected[id] > since);
      if ((!verify && !open()) || (index > 1 && Date.now() - begun > ASKED_ENOUGH)) break;
      if (pause) await new Promise((resolve) => { setTimeout(resolve, pause); });
      if (verify) await this.find(id);
      else await (this.finding[id] ||= this.find(id).finally(() => { this.finding[id] = null; }));
    }
    // A failed handoff check must not fall back to a cached identity.
    if (open() || unconfirmed()) this.unsure[id] = true;
  }

  registrationTag(registration) {
    return this.scope && registration
      ? createHmac("sha256", this.scope).update(`chatgpt.login:${registration}`).digest("hex").slice(0, 24) : undefined;
  }

  currentRegistration() {
    const active = this.drivers.chatgpt.account?.registration;
    return !this.drivers.chatgpt.account || Boolean(active && this.states.chatgpt.sign_in === this.registrationTag(active));
  }

  /** A switch in a terminal shows in the files at first. Asked before `unlike`, or it would compare with the account from before. */
  async recheck() {
    await Promise.all(["chatgpt", "claude"].filter((id) => this.allowed.includes(id) && this.drivers[id]).map((id) => this.fresh(id)));
  }

  /**
   * The accounts a page showed at the click, as "<sign-in to ChatGPT>.<account of Claude>", against those here now:
   * "" or the code of the refusal. Only another account is a switch. One that is signed out or refused at the moment
   * gives its own reason where it is used, and no helper gets a later one (`strayed` in runs.mjs).
   * Of a program of before the page knew whose ChatGPT plan it is and not the sign-in: what it wrote down then still
   * holds. `own`: the plan that is asked, named first.
   */
  unlike(shown, own = "") {
    const then = typeof shown === "string" ? shown.split(".") : [];
    const codes = ["chatgpt", "claude"].map((id, at) => {
      if (!this.allowed.includes(id) || !this.drivers[id]) return "";
      const { state, sign_in, subscription } = this.states[id];
      const open = ["ready", "limited"].includes(state) && (id === "chatgpt" ? sign_in : subscription);
      const now = id === "chatgpt" ? this.registrationTag(this.drivers[id].account?.registration) || open : open || this.accountTag(id, this.who[id]);
      if (then[at]) return now && ![now, this.accountTag(id, this.account(id))].includes(then[at]) ? `${id}_account_changed` : "";
      return open ? `${id}_account_new` : "";
    }).filter(Boolean);
    if (own === "claude") codes.reverse();
    return codes.find((code) => code.endsWith("changed")) || codes[0] || "";
  }

  accountTag(id, owner) {
    return this.scope && owner ? createHmac("sha256", this.scope).update(`${id}:${owner}`).digest("hex").slice(0, 24) : "";
  }

  /**
   * What is known of everybody signed in at the moment something is asked for
   * that goes out only later, for `chosen`. Taken before anything waits.
   */
  now() {
    return Object.fromEntries(this.ids.map((id) => {
      const marks = this.drivers[id].marks();
      return [id, { marks, turns: this.generation(id), pending: marks !== this.sure[id] }];
    }));
  }

  /**
   * Only marks already awaiting identification at submission can explain a
   * change of account. Once identified, even unchanged marks cannot excuse a
   * switch. A program touching its files without a switch is harmless.
   */
  async chosen(id, { [id]: then } = this.now()) {
    await this.fresh(id);
    return this.same(id, { [id]: then });
  }

  /** The same without another look, for what is asked about them again before anything goes out. */
  same(id, { [id]: then }) {
    const changes = this.generation(id) - then.turns;
    return changes === 0 || (changes === 1 && then.pending && this.drivers[id].marks() === then.marks) ? this.account(id) : UNKNOWN;
  }

  generation(id) {
    return this.turns[id] || 0;
  }

  /** A different identity counts even if it is only seen between two full looks. */
  named(id, { state, account, owner = account }) {
    const gone = GONE.includes(state) || (state === "ready" && !owner && Boolean(this.last[id]));
    const who = gone ? "" : owner;
    if ((!who && !gone) || who === this.last[id]) return false;
    const changed = id in this.last;
    this.last[id] = who;
    this.turns[id] = this.generation(id) + 1;
    return changed;
  }

  async find(id) {
    const from = this.from(id);
    let found = {};
    try {
      found = await this.drivers[id].whose();
    } catch (error) {
      this.log("look_failed", { provider: id, error: error.code || error.name });
    }
    if (from.look < this.newest[id] || from.look < this.inspected[id]) return;
    this.named(id, found);
    const { state, account, owner = account } = found;
    if (GONE.includes(state) || (owner && owner !== this.who[id])) {
      // Its models and its windows are others as well.
      this.newest[id] = from.look;
      await this.looking[id];
      if (from.look >= (this.inspected[id] || 0)) await this.refresh(id);
    } else this.told(id, found, from);
  }

  from(id) {
    this.looks += 1;
    return { look: this.looks, marks: this.drivers[id].marks() };
  }

  told(id, { state, account, owner = account }, { look, marks }) {
    const said = GONE.includes(state) || Boolean(owner);
    this.unsure[id] = !said && marks !== this.sure[id];
    if (!said) return;
    this.sure[id] = marks;
    this.newest[id] = look;
  }

  /** Whose plan it is, "" when nobody is signed in. */
  account(id) {
    return this.unsure[id] ? UNKNOWN : this.who[id] || "";
  }

  /** What one account has used says nothing about another one. */
  sameAccount(id, { state, account, owner = account }, changed = false) {
    const known = this.known[id];
    const gone = GONE.includes(state) || (state === "ready" && !owner && Boolean(this.who[id] || known?.owner));
    // The one seen last also counts where nothing is known of its windows. Two addresses can look the same with their middle left out.
    const other = Boolean(owner) && ((Boolean(this.who[id]) && owner !== this.who[id])
      || (Boolean(known) && (account !== known.account || owner !== known.owner)));
    if (gone || owner) this.who[id] = gone ? "" : owner;
    if (!gone && !other && !changed) return false;
    this.cancelPoll(id);
    this.freeAt[id] = 0;
    this.resetAt[id] = 0;
    delete this.acceptedSince[id];
    delete this.usedUpAt[id];
    if (known) this.remember(id, undefined);
    return true;
  }

  /** What a provider said about its plan. Unless it is `complete`, a window it leaves out is as it was. */
  report(id, windows, { complete = false } = {}) {
    if (!this.allowed.includes(id) || !windows.length) return;
    const { usage: before, account } = this.states[id];
    const usage = WINDOWS.flatMap((window) => {
      const old = before.find((entry) => entry.window === window);
      const now = windows.find((entry) => entry.window === window);
      if (!now) return old && !complete ? [old] : [];
      const reset = resetMillis(now.resets_at);
      if (reset && reset <= Date.now()) return [];
      const until = reset ? new Date(reset).toISOString() : !complete && Date.parse(old?.resets_at) > Date.now() ? old.resets_at : null;
      return [{ window, used: now.used, resets_at: until }];
    });
    const change = { usage, usage_at: new Date().toISOString() };
    if ((this.freeAt[id] || 0) > Date.now()) {
      const full = usage.filter(row => row.used >= 1).map(row => Date.parse(row.resets_at) || 0);
      const until = Math.max(this.resetAt[id] || 0, ...full);
      if (until > Date.now()) {
        this.freeAt[id] = this.resetAt[id] = until;
        this.freeLater(id);
      }
    }
    this.set(id, change);
    this.remember(id, { account, owner: this.who[id], ...change });
  }

  /** Once after the start and after a sign-in, so that the overview is not empty. From then on only when somebody asks. */
  first(id) {
    if (this.begun.has(id) || !this.maySay(id)) return;
    this.begun.add(id);
    this.askUsage(id);
  }

  maySay(id) {
    return this.allowed.includes(id) && ["ready", "limited"].includes(this.states[id].state) && Boolean(this.drivers[id].usage);
  }

  /** Never fails and at most once a minute, whoever asks: without an answer the last known state stays. */
  async askUsage(only) {
    await Promise.all((only ? [only] : this.awake()).map((id) => {
      if (this.asking[id] || !this.maySay(id)) return this.asking[id];
      const age = Date.now() - Math.max(this.asked[id] || 0, Date.parse(this.states[id].usage_at) || 0);
      if (age >= 0 && age < USAGE_AGAIN) return null;
      this.asked[id] = Date.now();
      // Two addresses can look the same with their middle left out.
      const { account, usage } = this.states[id], owner = this.who[id], generation = this.generation(id);
      const { signal } = this.polls[id] = new AbortController();
      const asking = (async () => {
        try {
          const driver = this.drivers[id];
          if (driver.marks() !== this.sure[id]) await this.fresh(id);
          if (generation !== this.generation(id) || this.unsure[id] || !this.maySay(id)) return;
          const windows = await driver.usage(this.session(id, owner), owner, signal);
          if (signal.aborted) return;
          if (generation === this.generation(id) && driver.marks() !== this.sure[id]) await this.fresh(id);
          // A live report or another sign-in supersedes this poll, even if the same person came back.
          if (generation !== this.generation(id) || this.states[id].usage !== usage) return;
          if (windows && !this.unsure[id] && this.maySay(id) && this.states[id].account === account && this.who[id] === owner) this.report(id, windows, { complete: true });
          else if (!windows) this.log("usage_unknown", { provider: id });
        } catch (error) {
          this.log("usage_unknown", { provider: id, error: error.code || error.name });
        }
      })().finally(() => {
        if (this.asking[id] !== asking) return;
        this.asking[id] = null;
        delete this.polls[id];
      });
      this.asking[id] = asking;
      return asking;
    }));
  }

  set(id, change) {
    const next = { ...this.states[id], ...change };
    // Claude's belongs to the window of its sign-in, and is over with the sign-in itself.
    if (id === "claude") {
      const { signIn } = this.drivers.claude || {};
      if (["ready", "limited"].includes(next.state) && signIn) signIn.attempt = null;
      next.attempt = next.state === "signed_out" ? signIn?.attempt : null;
    }
    if (!next.attempt) delete next.attempt;
    if (id === "chatgpt" && !this.signing) delete next.pending;
    if (!next.pending || !next.downloading) delete next.downloading;
    if (!next.sign_in || !["ready", "limited"].includes(next.state)) delete next.sign_in;
    if (!next.path || next.state === "absent") delete next.path;
    if (!["update_required", "update_failed"].includes(next.detail)) delete next.target;
    if (next.state === "limited" && this.resetAt[id] > Date.now()) next.resets_at = this.resetAt[id];
    else delete next.resets_at;
    if (JSON.stringify(next) === JSON.stringify(this.states[id])) return;
    this.states[id] = next;
    this.onChange();
  }

  /**
   * What an answer told about the plan. Two may run at once: one that began
   * before the plan was used up says nothing about whether it is free again.
   */
  outcome(id, result, since = Date.now()) {
    // A provider can still be installing or waiting for the first sign-in.
    const settingUp = SETTING_UP.includes(this.states[id].state);
    if (result.k === "done") {
      // The limit also holds while a look that failed hides it.
      const limited = this.states[id].state === "limited" || (this.freeAt[id] || 0) > Date.now();
      if (limited && since <= this.usedUpAt[id]) return;
      // A late answer that began before a helper was refused cannot lift its saved limit.
      this.acceptedSince[id] = Math.max(this.acceptedSince[id] || 0, Math.min(since, Date.now()));
      this.freeAt[id] = 0;
      this.resetAt[id] = 0;
      if (!settingUp) this.set(id, { state: "ready", detail: "" });
    } else if (result.code === "limit_reached") {
      this.usedUpAt[id] = Date.now();
      // The half-hour fallback is for local scheduling only. It is not a promise from the provider.
      this.resetAt[id] = (this.freeAgain(id, result.resets_at) || 0) * 1000;
      this.freeAt[id] = this.resetAt[id] || Date.now() + 30 * 60_000;
      if (!settingUp) this.set(id, { state: "limited", detail: "limit_reached" });
      this.freeLater(id);
    } else if (["signed_out", "not_eligible"].includes(result.code)) this.refresh(id);
    else if (result.code === "program_outdated") this.drivers[id].keeper?.hurry();
    if (id === "chatgpt" && this.who[id] && (result.code === "limit_reached" || result.k === "done" && this.known.workspaces?.[this.who[id]]?.freeAt)) {
      const { usage, usage_at, account } = this.states[id];
      this.remember(id, { usage, usage_at, account, owner: this.who[id] });
    }
  }

  /** When the full windows end, in ms. */
  fullUntil(id) {
    return this.states[id].usage.filter(({ used }) => used >= 1).map(({ resets_at: at }) => Date.parse(at) || 0).filter((at) => at > Date.now() && at < 4102444800000);
  }

  /**
   * When a plan that refused is free again, in seconds, or null where nobody
   * knows: as it `said` itself, and not before the last of its full windows.
   * A refusal can come without a time, or name the first of two.
   */
  freeAgain(id, said) {
    const latest = Math.max(resetMillis(said), resetMillis(this.resetAt[id]), ...this.fullUntil(id));
    return latest > Date.now() ? Math.ceil(latest / 1000) : null;
  }

  /** null, or why this plan cannot be used. A used-up one may be tried: only the provider knows when it is free. */
  unready(id) {
    if (!this.allowed.includes(id)) return "not_eligible";
    const { state, detail } = this.states[id];
    if (state === "error") {
      if (detail === "plan_permission") return "not_eligible";
      if (["update_manual", "update_failed"].includes(detail)) return "update_required";
      return detail || "provider_error";
    }
    return ["ready", "limited"].includes(state) ? null : "signed_out";
  }

  /**
   * Until when this plan is known to be used up, because it refused or because a
   * window is full. 0: it is not. The state does not count: a look that failed
   * hides a limit and ends none.
   */
  spentUntil(id) {
    const until = Math.max(this.freeAt[id] || 0, ...this.fullUntil(id));
    return until > Date.now() ? until : 0;
  }

  /** Known to be used up: nothing is asked in vain by itself. */
  usedUp(id) {
    return this.spentUntil(id) > 0;
  }

  /** A helper keeps its own refusal across restarts, unless a newer request succeeded on this account. */
  helperLimited(id, refusedAt = null, manual = false) {
    return (!manual && this.usedUp(id)) || this.states[id].state === "limited"
      || (refusedAt !== null && !(this.acceptedSince[id] > refusedAt));
  }

  /** Signed in, and the provider's program could not say just now which models there are. This passes, and says nothing about any model. */
  unconfirmed(id) {
    return this.states[id].detail === UNCONFIRMED;
  }

  /** null, or why this model cannot be asked. */
  refusal(id, model) {
    const reason = this.unready(id);
    if (reason) return reason;
    const { models } = this.states[id];
    if (this.unconfirmed(id)) return UNCONFIRMED;
    if (!validModel(model) || (models.length && !models.some((entry) => entry.id === model))) return "model_unavailable";
    return null;
  }

  /** Keep the model visible to the agent even when it cannot start another helper. */
  offers() {
    return this.ids.filter((id) => this.allowed.includes(id) && ["ready", "limited"].includes(this.states[id].state))
      .flatMap((id) => this.states[id].models.map((model) => ({ id: `plan:${id}:${model.id}`, label: model.label, limited: this.helperLimited(id), efforts: (model.efforts || []).filter((effort) => passedOn(effort) === effort) })));
  }

  /**
   * The model of this plan that `name` is, "" where it has none. A provider's
   * other apps name a version ("claude-opus-5-6"), which the plan can have as
   * the newest of its kind ("opus"). Another version is another model.
   */
  entry(id, name) {
    if (this.states[id].models_stale) return "";
    const { models } = this.states[id], label = name ? modelName(name) : "";
    return (models.find((entry) => entry.id === name) || models.find((entry) => label && entry.label === label))?.id || "";
  }

  label(id, model) {
    return this.states[id].models.find((entry) => entry.id === model)?.label || model;
  }

  /** Which way this plan's commands go in a chat with this access (policy.mjs). */
  commands(id, access = "own") {
    return commandMode({ provider: id, access, sandbox: this.sandbox, allowed: readJson(this.paths.settings, {})?.commands?.[id] });
  }

  failedLogin(keeping, detail, id) {
    this.log("login_failed", { code: detail });
    const result = detail === "cancelled" ? "canceled" : ["plan_permission", "not_eligible", "provider_busy"].includes(detail) ? "rejected" : "failed";
    const outcome = { result, detail, id, at: Date.now() };
    if (keeping) {
      // Work on this account may have used it up or signed it out in the meantime.
      this.set("chatgpt", { pending: undefined, attempt: outcome });
    } else {
      this.drivers.chatgpt.unsigned = detail;
      this.set("chatgpt", { ...EMPTY, state: "signed_out", detail, subscription: "", pending: undefined, attempt: outcome });
    }
  }

  cancelLogin(id) {
    if (!this.signing || this.signing.id !== id) return;
    const { keeping } = this.signing;
    this.signing = null;
    this.drivers.chatgpt.cancelLogin?.();
    this.failedLogin(keeping, "cancelled", id);
  }

  async login(id = randomBytes(16).toString("hex")) {
    // A page may ask for the next account while the last one is still signed out.
    if (this.leaving) await this.leaving.catch(() => {});
    const { state } = this.states.chatgpt;
    if (!this.allowed.includes("chatgpt")) return;
    if (this.signing) {
      await this.drivers.chatgpt.reopen?.().catch(() => {});
      return;
    }
    // A committed registration is still fetching its models.
    if (SETTING_UP.includes(state)) return;
    const keeping = ["ready", "limited"].includes(state);
    const attempt = this.signing = { id, keeping };
    const check = () => {
      if (this.signing !== attempt) throw Object.assign(new Error("cancelled"), { code: "cancelled" });
      if (this.busy()) throw Object.assign(new Error("busy"), { code: "provider_busy" });
    };
    this.drivers.chatgpt.unsigned = "";
    try {
      check();
      await this.drivers.chatgpt.login((state) => {
        if (this.signing !== attempt) return false;
        // A switch is a second, tentative sign-in alongside the active registration.
        if (!keeping) this.inspected.chatgpt = this.from("chatgpt").look;
        this.set("chatgpt", { ...(!keeping && { state, detail: "" }), pending: id, downloading: state === "installing", attempt: undefined });
        return true;
      }, check);
      if (this.signing !== attempt) return;
    } catch (error) {
      if (this.signing !== attempt) return;
      this.signing = null;
      this.failedLogin(keeping, loginFailure(error), id);
      return;
    }
    this.signing = null;
    // The active registration has changed. Only its own models can make it usable.
    if (keeping) this.settingUp("chatgpt", "signing_in");
    this.switched();
    await this.refresh("chatgpt", { afterSetup: true });
  }

  async logout() {
    this.signing = null;
    this.looking.chatgpt = null;
    const leaving = this.leave();
    this.leaving = leaving;
    try {
      return await leaving;
    } catch (error) {
      if (this.leaving === leaving) {
        this.set("chatgpt", { state: "error", detail: loginFailure(error) });
        await this.refresh("chatgpt");
      }
      throw error;
    } finally {
      if (this.leaving === leaving) this.leaving = null;
    }
  }

  async leave() {
    const revoked = await this.drivers.chatgpt.logout();
    this.drivers.chatgpt.unsigned = "";
    const from = this.from("chatgpt");
    this.inspected.chatgpt = from.look;
    const gone = { ...EMPTY, state: "signed_out", subscription: "" };
    this.named("chatgpt", gone);
    this.sameAccount("chatgpt", gone);
    this.told("chatgpt", gone, from);
    this.set("chatgpt", { ...gone, attempt: undefined });
    return revoked !== false;
  }

  /** For the line: only what the page shows, only the plans the server allows. */
  shown() {
    return Object.fromEntries(this.allowed.map(id => {
      const current = id === "chatgpt" && this.busy() ? { ...this.states[id], busy: true } : this.states[id];
      if (SETTING_UP.includes(current.state)) {
        const download = id === "chatgpt" && current.state === "installing";
        return [id, { ...EMPTY, state: current.state, ...(current.pending && { pending: current.pending, ...(current.downloading && { downloading: true }) }), ...(current.path ? { path: current.path } : {}), ...(download ? { download_mb: 150 } : {}) }];
      }
      return [id, ["ready", "limited"].includes(current.state) ? current : { ...current, subscription: "", usage: [], usage_at: "" }];
    }));
  }
}

export function setCommands(paths, id, value) {
  changeSettings(paths, (settings) => ({ ...settings, commands: { ...settings.commands, [id]: value } }));
}
