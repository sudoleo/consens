#!/usr/bin/env node
/** consens-connect: what a person types, and what the service and Codex call. */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";

import { runClaudeTerminal } from "./claude_window.mjs";
import { beginAccess } from "./app.mjs";
import { appSetUp, taken, tell } from "./control.mjs";
import { desktop } from "./desktop.mjs";
import { describe, examine, plansOf, serviceProblem } from "./doctor.mjs";
import { ownName } from "./listed.mjs";
import { logger } from "./log.mjs";
import { OwnName, moveService } from "./own_name.mjs";
import { BASE, PAIR_ERRORS, askCode, askTerminal, connectedAs, forgetToken, pair, plainAddress, readDevice, release, unwritten, wasRevoked, yes } from "./pair.mjs";
import { PairQuestions } from "./pair_questions.mjs";
import { localScreen, openPairWindow } from "./pair_window.mjs";
import { changeSettings, locate, readJson } from "./paths.mjs";
import { commandMode } from "./policy.mjs";
import { CATALOG, PROVIDERS } from "./providers/catalog.mjs";
import { RealClaude, sandboxReady, setCommands } from "./providers/index.mjs";
import { findClaude } from "./providers/claude.mjs";
import { ChatGPTAccount } from "./providers/siwc.mjs";
import { Service } from "./service.mjs";
import { forgetHistory } from "./spent.mjs";
import { Terminal } from "./terminal.mjs";
import { language, say } from "./text.mjs";
import { uninstall, countChats } from "./uninstall.mjs";
import { Updater, postponed, supervise } from "./update.mjs";
import { VERSION } from "./version.mjs";
import { ALREADY, work } from "./work.mjs";

/** Longer than the program itself needs to end its answers, shorter than the service waits for us. */
const LAST_WAIT = 8000;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export function options(argv) {
  const words = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const name = /^--(home|base)$/.exec(argv[i])?.[1];
    if (name) {
      flags[name] = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--no-service") flags.service = false;
    else if (/^(-h|--help)$/.test(argv[i])) words.unshift("help");
    else if (argv[i] === "--version") words.unshift("version");
    else words.push(argv[i]);
  }
  return { command: words[0] || "help", rest: words.slice(1), flags };
}

// A successful schtasks /Run only means Windows queued the task. An offline
// reply still proves that the local process started and owns the connection.
export async function startPaired({ service, status, switching = false, previousPid, device, wait }) {
  const installed = await service.install().catch(error => {
    if (service.platform !== "win32" && !switching) throw error;
    return false;
  });
  const windows = service.platform === "win32";
  const pause = wait || service.wait || sleep;
  if (!installed && !switching) return windows ? "foreground" : "no_service";
  // A stop can time out before the old program receives its revocation.
  // Give it time to leave the socket before starting a replacement here.
  let live;
  for (let i = 0; i < (installed ? 60 : 10); i++) {
    if (installed || i) await pause(500);
    const reply = await status();
    live = reply && !reply.stopping && (!previousPid || reply.pid !== previousPid)
      && (!device || reply.device === device) ? reply : null;
    if (live?.online) return "done";
    if (!installed && (!reply || live)) break;
    if (windows && !reply && i >= 19) return "foreground";
  }
  return live ? "waiting" : switching ? "foreground" : "no_service";
}

class Cli {
  constructor({ flags, print = console.log, ask = askTerminal, env = process.env, openPair = ask === askTerminal && localScreen(env) ? openPairWindow : null }) {
    this.paths = locate(flags.home ? { ...env, CONSENS_HOME: flags.home } : env);
    Object.assign(this, { flags, print, ask, env, openPair, lang: language(env) });
    const installed = path.join(this.paths.app, "consens-connect.mjs");
    this.entry = fs.existsSync(installed) ? installed : fs.realpathSync(process.argv[1] || fileURLToPath(import.meta.url));
    const short = path.join(this.paths.home, "bin", process.platform === "win32" ? "consens-connect.cmd" : "consens-connect");
    this.name = fs.existsSync(short) ? short : `node ${this.entry}`;
    this.service = new Service({ paths: this.paths, command: [ownName(process.execPath), this.entry, "run"] });
  }

  say(key, values = {}) {
    this.print(say(key, this.lang, { command: this.name, ...values }));
  }

  async pair([code], installing = false) {
    const interrupted = new AbortController();
    const stop = () => interrupted.abort();
    let questions;
    const ask = async (question) => {
      const answer = await this.ask(question, questions?.signal || interrupted.signal);
      if (answer === null) this.unanswered = true;
      return answer;
    };
    let device;
    let previous;
    let previousPid;
    let waiting = "";
    const told = new Set();
    // The page shows each step; whoever looks at the terminal has to learn the same.
    const waits = (progress) => async (step) => {
      waiting = ["answers", "busy", "updating"].includes(step) ? step : "";
      if (waiting && !told.has(step)) this.say("pair.wait." + step);
      told.add(step);
      await progress(step);
    };
    const ranOut = () => (waiting ? "pair.timeout." + waiting : "error.expired_code");
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    for (const signal of signals) process.once(signal, stop);
    try {
      const desktop = appSetUp(this.paths);
      const running = !desktop && await tell(this.paths, "status", { timeout: 3000 });
      if (desktop || running?.host === "desktop") {
        if (installing) return this.repair();
        return await this.pairInWindow(code, ask, interrupted.signal);
      }
      previousPid = running?.pid;
      previous = readDevice(this.paths);
      const log = previous && logger(this.paths);
      questions = new PairQuestions({
        open: this.openPair, dir: this.paths.computer, lang: this.lang, ask, print: this.print, signal: interrupted.signal,
        decline: reason => { this.declined = reason; return false; },
      });
      device = await pair({ paths: this.paths, code, installing, base: this.flags.base || this.env.CONSENS_BASE || BASE, lang: this.lang, print: this.print, ask,
        guidance: () => questions.timeout?.aborted ? "timeout" : this.declined === "pair.browser_no" ? "mismatch" : "cancelled",
        confirm: (...args) => questions.confirm(...args),
        choose: folders => questions.choose(folders), superseded: stop,
        prepare: async (before, active, progress, remaining) => {
          questions.ending = running?.holding;
          if (!this.openPair) return "";
          const live = await this.waitForWindows(before, active, waits(progress), remaining, running);
          if (typeof live === "string") return live;
          waiting = "";
          questions.ending = live?.holding;
          previousPid = live?.pid;
          return "";
        },
        repair: async (before, active, report, remaining) => {
          const progress = waits(report);
          for (;;) {
            const result = await this.service.repair().catch(() => null);
            if (result?.ok) break;
            if (result?.reason !== "busy") return "repair_failed";
            await progress("busy");
            if (!active() || remaining() <= 1) return "timeout";
            await sleep(1000);
            if (!active()) return "timeout";
          }
          await progress("checking");
          let offline = false;
          for (let i = 0; i < 20 && active() && remaining() > 0; i++) {
            const live = await this.pairedStatus(before);
            if (live?.device && live.device !== before.id) return "repair_failed";
            const running = live?.pid && live.device === before.id && !live.stopping;
            if (running && live.online === true) return true;
            offline = running && live.online === false;
            await sleep(250);
          }
          return offline ? "offline" : "repair_failed";
        },
        current: () => !questions.signal.aborted && !appSetUp(this.paths) });
      if (device?.kept) {
        if (device.online !== undefined) {
          this.say(device.online ? "pair.kept" : device.reason === "timeout" ? ranOut() : "pair." + device.reason);
          return device.online ? 0 : 1;
        }
        this.say("pair.still", { account: plainAddress(previous.account) });
        return this.repair();
      }
      if (device && previous) forgetHistory(this.paths, previous, log);
    } catch (error) {
      this.say(error.code === "expired_code" ? ranOut() : `error.${PAIR_ERRORS.includes(error.code) ? error.code : "network"}`);
      if (installing && ["expired_code", "invalid_code", "used_code", "replaced_code"].includes(error.code)) return this.repair();
      const before = readDevice(this.paths);
      if (before) this.say("pair.still", { account: plainAddress(before.account) });
      return 1;
    } finally {
      for (const signal of signals) process.off(signal, stop);
    }
    if (!device) {
      this.say(questions?.timeout?.aborted ? "error.expired_code" : interrupted.signal.aborted ? "pair.cancelled"
        : this.unanswered ? "pair.no_terminal" : this.declined || "pair.cancelled");
      const kept = readDevice(this.paths);
      if (kept) this.say("pair.still", { account: plainAddress(kept.account) });
      return 1;
    }
    const { level } = device;
    if (previous?.id && connectedAs(this.paths, device)) await this.quiet(previous.id);
    // Before anything connects: what an earlier connection was allowed is over. Without it there is no connection either.
    let failed = "";
    try {
      if (!(installing && previous) && !beginAccess(this.paths, device, level, device.browser, device.consent)) failed = "network";
    } catch (error) {
      failed = unwritten(error).code;
    }
    // Its entry would stand in the list as one more computer that is never there. Only now: a program that still runs
    // for it ends with that, and what starts in its place needs the new access.
    if (previous) await release(previous);
    if (failed) {
      try {
        forgetToken(this.paths, device.token);
      } catch { /* It is taken back at consens, and here it grants nothing. */ }
      await release(device);
      this.say(`error.${failed}`);
      return 1;
    }
    if (!connectedAs(this.paths, device)) return 1;
    const automatic = this.flags.service !== false && this.env.CONSENS_SERVICE !== "off";
    if (!automatic && !questions.shown) this.say("access.now", { level: this.level(level) });
    // This runs in the user's own terminal, whose PATH the service will not have.
    const claude = await findClaude({ hint: readJson(this.paths.settings, {})?.claude });
    if (!connectedAs(this.paths, device)) return 1;
    if (claude) changeSettings(this.paths, (settings) => ({ ...settings, claude: claude.command }));
    if (!automatic) return 0;
    const switching = Boolean(previous);
    const status = () => this.pairedStatus(device, previousPid);
    const result = await startPaired({ service: this.service, switching, previousPid, device: device.id, status });
    if (readDevice(this.paths)?.token !== device.token) return 1;
    if (["foreground", "no_service"].includes(result) && this.service.reason) this.serviceProblem(this.service.reason);
    this.say(`pair.${result}`);
    if (result !== "foreground") return switching && result === "waiting" ? 1 : 0;
    let online = false;
    const exit = await this.supervise(() => {
      if (!online && connectedAs(this.paths, device)) {
        online = true;
        this.say("pair.running");
      }
    }).catch(() => 1);
    if (!exit && online) return 0;
    // The queued task can win the race with the terminal.
    if (exit === ALREADY) {
      const live = await status();
      if (live?.online && !live.stopping && live.pid !== previousPid && live.device === device.id && connectedAs(this.paths, device)) {
        this.say("pair.done");
        return 0;
      }
    }
    this.say("pair.failed");
    return exit || 1;
  }

  // The installed worker owns its restart. Only it can tell when ongoing
  // answers, previews and projects have finished, including during an update.
  async waitForWindows(before, active, progress, remaining, initial) {
    let live = initial;
    if (!live) {
      live = await this.service.status();
      if (!live && !await taken(this.paths)) {
        const { state } = new Updater({ paths: this.paths });
        return postponed(state, VERSION) ? "stopped" : null;
      }
    }
    const since = Date.now();
    while (active() && remaining() > 1) {
      if (live?.host || live?.device && live.device !== before.id) return "repair_failed";
      const update = live?.update;
      const held = update?.holding;
      // What else a worker of this kind holds is named before the switch ends it. An older one cannot tell, so all of it has to end first.
      const busy = live?.localPrompts && live.holding ? live.holding.answers
        : live?.busy || held?.answers || held?.projects?.length || held?.viewing || held?.other;
      if (live?.pid && live.localPrompts && !live.stopping) {
        if (!busy) return live;
      } else if (["deferred", "rolled_back"].includes(update?.result)) return "deferred";
      else if (!busy && (update?.result === "failed" ||
        (Date.now() - since > 15000 && !update?.available && !update?.pending))) return "update";
      await progress(!busy ? "updating" : live?.localPrompts && live.holding ? "answers" : "busy");
      await sleep(750);
      if (!active()) break;
      live = await this.service.status();
      if (live?.localPrompts && !initial?.localPrompts && live.pid !== initial?.pid && !live.busy) await progress("updating");
    }
    return "timeout";
  }

  async pairedStatus(device, previousPid) {
    const ask = command => tell(this.paths, command, { timeout: 2000 });
    const live = await ask("status");
    if (!live?.pid || live.pid === previousPid || live.device || live.host || !live.version) return live;
    // A repair may retain a signed version whose status lacks a device ID.
    // Access.most is empty if that worker no longer owns the stored token.
    const access = await ask('person {"do":"show"}');
    if (!access?.most || !connectedAs(this.paths, device)) return live;
    const again = await ask("status");
    return again?.pid === live.pid ? { ...again, device: device.id } : again;
  }

  /** The app connects, and its window asks whose account it is and what the chats may do. */
  async pairInWindow(given, ask, signal) {
    if (!await this.hosted()) {
      this.say("person.window");
      return 1;
    }
    const code = await askCode({ code: given, ask, print: this.print, lang: this.lang });
    if (!code || signal.aborted) {
      this.say(this.unanswered ? "pair.no_terminal" : "pair.declined");
      return 1;
    }
    const begun = await tell(this.paths, `connect ${JSON.stringify({ code })}`);
    if (!begun?.attempt) {
      this.say(begun?.error === "busy" ? "pair.busy" : "access.old");
      return 1;
    }
    this.say("pair.window");
    let live;
    do {
      await sleep(500);
      if (signal.aborted) {
        await tell(this.paths, `connect ${JSON.stringify({ cancel: begun.attempt })}`, { timeout: 3000 });
        this.say("pair.cancelled");
        return 1;
      }
      live = await tell(this.paths, "status", { timeout: 5000 });
    } while (live?.pairing?.attempt === begun.attempt && live.pairing.state === "open");
    const state = live?.pairing?.attempt === begun.attempt ? live.pairing.state : "network";
    if (state === "done") this.say("pair.done");
    else if (state === "declined") this.say("pair.declined");
    else this.say(`error.${PAIR_ERRORS.includes(state) ? state : "network"}`);
    const { account } = readDevice(this.paths) || {};
    if (state !== "done" && account) this.say("pair.still", { account });
    return state === "done" ? 0 : 1;
  }

  async hosted() { return (await tell(this.paths, "status", { timeout: 3000 }))?.host === "desktop"; }

  level(name) { return say(`level.${name || "none"}`, this.lang); }

  /** The program that still works for the connection before this ends. One that does not is refused by the file (access.mjs). */
  async quiet(device) {
    const result = await tell(this.paths, `stop ${JSON.stringify({ device })}`, { timeout: 5000 });
    if (!result || result.error) return;
    for (let i = 0; i < 100 && await taken(this.paths); i += 1) await sleep(100);
  }

  get terminal() {
    return new Terminal({ paths: this.paths, lang: this.lang, print: this.print, ask: this.ask, command: this.name });
  }

  access(rest) { return this.terminal.access(rest); }

  folder(rest) { return this.terminal.folder(rest); }

  tools(rest) { return this.terminal.tools(rest); }

  asks() { return this.terminal.asks(); }

  devices(rest) { return this.terminal.devices(rest); }

  run() { return this.supervise(); }

  async supervise(onConnected) {
    if (!readDevice(this.paths)) {
      this.say(wasRevoked(this.paths) ? "status.revoked" : "unpaired");
      return 0;
    }
    const other = await tell(this.paths, "status", { timeout: 3000 });
    if (other) {
      if (onConnected) return ALREADY;
      this.say("already");
      // The desktop app stays, so there is nothing to wait for.
      if (other.host === "desktop") return 0;
      // For the service this is no good end: the one still answering may be the old one on its way out.
      return process.stdout.isTTY ? 0 : ALREADY;
    }
    const updater = new Updater({ paths: this.paths, log: logger(this.paths) });
    let child;
    let stopping = false;
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
      stopping = true;
      child?.kill("SIGTERM");
      setTimeout(() => child?.kill("SIGKILL"), LAST_WAIT).unref();
    });
    return supervise({
      updater,
      start: (version, connected) => {
        child = spawn(process.execPath, [version ? updater.file(version) : this.entry, "work", "--home", this.paths.home], { stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true });
        const own = child;
        own.on("message", message => {
          if (message === "welcome") {
            connected();
            onConnected?.();
          }
        });
        const ended = new Promise((resolve) => {
          own.once("error", () => resolve(1));
          own.once("exit", (code) => resolve(stopping ? 0 : code ?? 1));
        });
        return { ended, stop: () => own.kill("SIGKILL") };
      },
    });
  }

  /** Only the desktop app calls this (desktop.mjs). */
  desktop() {
    return desktop({ paths: this.paths, entry: fs.realpathSync(process.argv[1]), base: this.flags.base || this.env.CONSENS_BASE || BASE, service: this.service });
  }

  /** Only the service calls this, to go on under the name of consens (own_name.mjs). */
  async "own-name"() {
    return await moveService({ paths: this.paths, service: this.service, log: logger(this.paths) }) ? 0 : 1;
  }

  work() {
    return work({
      paths: this.paths, entry: fs.realpathSync(process.argv[1]), ownName: new OwnName({ paths: this.paths, service: this.service, entry: fs.realpathSync(process.argv[1]), log: logger(this.paths) }),
      onConnected: () => {
        if (process.connected) process.send("welcome", () => {});
      },
    });
  }

  async status() {
    const device = readDevice(this.paths);
    if (!device) {
      this.say(wasRevoked(this.paths) ? "status.revoked" : "unpaired");
      return 1;
    }
    const live = await tell(this.paths, "status", { timeout: 5000 });
    if (!live) {
      this.say("stopped");
      return 1;
    }
    const off = !live.online && readJson(this.paths.status, {}, { damaged: {} })?.reason === "disabled";
    this.say(live.online ? "status.online" : off ? "status.disabled" : "status.offline", { account: device.account });
    if (live.update?.pending) this.say("status.pending");
    if (live.update?.result === "rolled_back") this.say("doctor.rollback", { version: live.version });
    if (live.update?.result === "failed") this.say("status.failed", { at: new Date(live.update.attemptedAt).toISOString() });
    if (live.update?.confirmedAt != null) this.say("status.confirmed", { at: new Date(live.update.confirmedAt).toISOString(), version: live.update.version });
    const { available, holding } = live.update || {};
    if (available && holding) {
      const { answers, projects, more, viewing, other } = holding, part = (key, values) => say(`status.waits.${key}`, this.lang, values);
      const what = [answers && part("answers", { count: answers }), projects.length && part("projects", { names: projects.join(", ") + (more ? ` +${more}` : "") }), viewing && part("viewing"), other && part("other")].filter(Boolean);
      if (what.length) this.say("status.waits", { version: available, what: what.join(", ") });
    }
    if (live.stopping) this.say("status.stopping");
    for (const id of plansOf(live)) if (live.providers[id] && (!live.allowed.length || live.allowed.includes(id))) this.say(...describe(id, live.providers[id]));
    return 0;
  }

  async login() {
    let live = await tell(this.paths, "status");
    if (!live) {
      this.say(readDevice(this.paths) ? "stopped" : wasRevoked(this.paths) ? "status.revoked" : "unpaired");
      return 1;
    }
    if (!live.allowed.includes("chatgpt")) {
      this.say("login.not_offered");
      return 1;
    }
    if (!await tell(this.paths, "login")) {
      this.say("login.failed");
      return 1;
    }
    let shown = "";
    for (;;) {
      live = await tell(this.paths, "status");
      const { state, detail } = live?.providers.chatgpt || { state: "error", detail: "provider_error" };
      if (state !== shown) {
        if (state === "installing") this.say("login.first");
        if (state === "signing_in") this.say("login.browser");
        shown = state;
      }
      if (!["installing", "signing_in"].includes(state)) {
        if (live?.providers.chatgpt?.attempt) {
          this.say(...describe("chatgpt", live.providers.chatgpt));
          return 1;
        }
        if (state === "ready") this.say(...describe("chatgpt", live.providers.chatgpt));
        // Between the browser's answer and the first look at the plan it is neither.
        else if (state === "signed_out" && !detail) {
          await sleep(500);
          continue;
        } else this.say(detail === "cancelled" ? "login.cancelled" : detail === "not_eligible" ? "state.not_eligible" : "login.failed", { name: CATALOG.chatgpt.name });
        return state === "ready" ? 0 : 1;
      }
      await sleep(500);
    }
  }

  /** Where people sign in themselves, nothing changes. */
  async signInsStay() {
    const { allowed = [] } = await tell(this.paths, "status") || {};
    return () => ["claude", ...allowed.filter((id) => id === "gemini")].forEach((id) => this.say(`logout.${id}`));
  }

  async logout() {
    const stays = await this.signInsStay();
    const live = await tell(this.paths, "logout");
    const revoked = live ? live.revoked : await new ChatGPTAccount(this.paths.chatgpt).signOut().catch(() => false);
    this.say(revoked ? "logout.done" : "logout.local");
    stays();
    return 0;
  }

  async commands([value, only]) {
    const named = plansOf(await tell(this.paths, "status"));
    const ids = only ? [only] : named;
    if ((value && !["on", "off"].includes(value)) || ids.some((id) => !PROVIDERS.includes(id))) {
      this.say("commands.usage", { plans: named.join("|") });
      return 2;
    }
    if (value === "on" && (appSetUp(this.paths) || await this.hosted())) {
      const asked = await this.terminal.tell({ do: "ask", what: "commands", ids });
      if (!asked || !this.terminal.well(asked)) return 1;
      this.say("commands.window");
      return 0;
    }
    const sandbox = await sandboxReady();
    if (value) {
      for (const id of ids) {
        // Only where that yes changes how they run.
        const [usual, agreed] = [undefined, true].map((allowed) => commandMode({ provider: id, sandbox, allowed }));
        const risky = value === "on" && usual !== agreed;
        // Without that yes they are on all the same, and each one asks.
        const alone = !risky || yes(await this.ask(say("commands.warn", this.lang)));
        setCommands(this.paths, id, value === "off" ? false : alone || undefined);
      }
    }
    const own = readJson(this.paths.settings, {})?.commands || {};
    for (const id of new Set([...named, ...(only ? [only] : [])])) {
      this.say({ contained: "commands.on", asks: "commands.asks" }[commandMode({ provider: id, sandbox, allowed: own[id] })] || "commands.off", { name: CATALOG[id].name });
    }
    if (value) this.say("commands.next");
    return 0;
  }

  serviceProblem(reason) {
    const { key } = serviceProblem(reason);
    // When the repair itself failed, suggesting the same command again would lead in circles.
    if (reason === "missing" || reason === "not_running") this.say(`repair.${reason}`);
    else this.say(key === "doctor.manual" ? "repair.failed" : key);
  }

  async repair([code] = []) {
    if (!readDevice(this.paths)) {
      this.say("unpaired");
      return 1;
    }
    if (code) return this.pair([code], true);
    if (appSetUp(this.paths) || await this.hosted()) {
      this.serviceProblem("desktop");
      return 1;
    }
    const result = await this.service.repair().catch(() => null);
    if (result?.ok) {
      this.say("repair.done");
      return 0;
    }
    this.serviceProblem(result?.reason);
    if (!["desktop", "busy"].includes(result?.reason)) this.say("pair.no_service");
    return 1;
  }

  async doctor() {
    const lines = await examine({ paths: this.paths, service: this.service, base: this.flags.base || this.env.CONSENS_BASE || BASE });
    for (const [good, key, values] of lines) {
      const place = values?.place && say(`doctor.${values.place}`, this.lang);
      this.print(`${good === null ? " " : good ? "✓" : "!"} ${say(key, this.lang, { command: this.name, ...values, place })}`);
    }
    return lines.some(([good]) => good === false) ? 1 : 0;
  }

  async uninstall() {
    if (!yes(await this.ask(say("uninstall.confirm", this.lang)))) {
      this.say("cancelled");
      return 1;
    }
    const count = countChats(this.paths);
    const chats = !count || yes(await this.ask(say("uninstall.chats", this.lang, { count })));
    const stays = await this.signInsStay();
    const { signedIn, revoked, listed, serviceFailed, kept } = await uninstall({
      paths: this.paths, service: this.service, account: new ChatGPTAccount(this.paths.chatgpt), claude: new RealClaude({ paths: this.paths }), chats,
    });
    if (serviceFailed) {
      this.say("uninstall.service");
      return 1;
    }
    this.say("uninstall.done");
    if (signedIn) this.say(revoked ? "logout.done" : "logout.local");
    stays();
    if (!chats) this.say("uninstall.kept", { folder: this.paths.accounts });
    if (kept.length) this.say("uninstall.backups", { folders: kept.map((dir) => `  ${dir}`).join("\n") });
    if (fs.existsSync(this.paths.files)) this.say("uninstall.files", { folder: this.paths.files });
    if (listed) this.say("uninstall.listed");
    return 0;
  }

  /** For Codex, which asks here whenever it needs a fresh token. */
  async token([registration] = []) {
    try {
      if (!/^[0-9a-f]{16}$/.test(registration || "")) return 1;
      process.stdout.write(await new ChatGPTAccount(this.paths.chatgpt).accessToken({ registration }));
      return 0;
    } catch (error) {
      process.stderr.write(`${error.code || "provider_error"}\n`);
      return 1;
    }
  }

  version() {
    this.print(VERSION);
    return 0;
  }

  help() {
    this.say("help");
    return 0;
  }
}

const COMMANDS = ["pair", "run", "work", "desktop", "status", "login", "logout", "access", "folder", "tools", "asks", "devices", "commands", "doctor", "repair", "uninstall", "token", "own-name", "version", "help"];

export async function main(argv, more = {}) {
  const { command, rest, flags } = options(argv);
  const cli = new Cli({ flags, ...more });
  if (!COMMANDS.includes(command)) {
    cli.help();
    return 2;
  }
  return cli[command](rest);
}

// Built into one file, this is also what a thread of changes.mjs starts with.
const started = isMainThread && process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (started) {
  const code = process.argv[2] === "--claude-terminal" ? await runClaudeTerminal(process.argv[3])
    : await main(process.argv.slice(2));
  // Written answers first: exit() does not wait for a pipe.
  process.stdout.write("", () => process.exit(code));
}
