/**
 * The program under the desktop app (desktop/). The app is only a symbol and
 * two small windows: it starts this, shows the state it is told and hands over
 * what was clicked, one word per line. Everything that decides is here.
 *
 *   program to app   one JSON object per line, the whole state, on every change
 *   app to program   COMMANDS below, "stop_run <chat>" and "power mains|battery"
 *
 * These lines run over the pipes between the two, not over the socket in
 * ~/.consens, because "confirm" is the person's yes and nobody else's. When the
 * app is gone its pipe closes, and this program ends as well.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

import { App } from "./app.mjs";
import { Arrival } from "./arrival.mjs";
import { listen, tell } from "./control.mjs";
import { logger, survive } from "./log.mjs";
import { PAIR_ERRORS, checkBase, forgetToken, pair, readDevice, release } from "./pair.mjs";
import { readJson, writeJson } from "./paths.mjs";
import { run } from "./process.mjs";
import { findClaude } from "./providers/claude.mjs";
import { setPower } from "./resources.mjs";
import { language } from "./text.mjs";
import { newer } from "./update.mjs";
import { VERSION } from "./version.mjs";
import { ALREADY, openPage, realDrivers, widenPath } from "./work.mjs";

const COMMANDS = ["connect", "confirm", "decline", "pause", "resume", "disconnect", "folder", "web", "signin", "download", "seen", "quit"];
/** Shorter than this a missing line is not worth a word: the server restarts, the computer woke up. */
const PATIENCE = 10_000;
const CHAT = /^[0-9a-f]{32}$/;

export class Desktop {
  constructor({ paths, entry, base, service, drivers, send, open = openPage, log = logger(paths), patience = PATIENCE, app = {} }) {
    Object.assign(this, { paths, base: checkBase(base), service, send, open, log, patience, options: app });
    this.drivers = drivers || realDrivers({ paths, log, entry });
    this.app = null;
    this.attempt = null;
    this.outdated = false;
    this.newest = "";
    this.shown = 0;
    this.revoked = false;
    this.spent = "";
    this.listed = false;
    this.said = "";
    this.ended = new Promise((resolve) => { this.finish = resolve; });
    this.order = Promise.resolve();
  }

  /** Resolves to false when another desktop app is at work here already. */
  async start() {
    const other = await tell(this.paths, "status", { timeout: 3000 });
    if (other?.host === "desktop") {
      // Whoever starts the app a second time wants to see the one that runs.
      await tell(this.paths, "show", { timeout: 3000 });
      return false;
    }
    // An installation from the terminal: from now on the app does its work, with the same chats and the same connection.
    if (this.service.ours()) await this.service.remove();
    if (other) {
      await tell(this.paths, "stop", { timeout: 5000 });
      for (let i = 0; i < 100 && await tell(this.paths, "status", { timeout: 1000 }); i += 1) await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
    this.door = await listen(this.paths, {
      status: () => ({ host: "desktop", pid: process.pid, version: VERSION, online: Boolean(this.app?.link.up), allowed: this.app?.providers.allowed || [], providers: this.app?.providers.states || {} }),
      login: () => { this.app?.providers.login(); return { started: Boolean(this.app) }; },
      logout: async () => ({ revoked: this.app ? await this.app.logout() : false }),
      refresh: async () => { await this.app?.providers.seen(); return {}; },
      // `consens-connect pair` in a terminal has written another connection.
      reload: async () => { await this.close(); this.begin(); return {}; },
      show: () => { this.shown += 1; this.tell(); return {}; },
      stop: () => { setTimeout(() => this.finish(0), 50); return {}; },
    });
    if (!this.door) return false;
    this.log("started", { version: VERSION, host: "desktop" });
    this.begin();
    return true;
  }

  get paused() {
    return readJson(this.paths.settings, {})?.paused === true;
  }

  set paused(value) {
    if (value === this.paused) return;
    const { paused: _, ...settings } = readJson(this.paths.settings, {}) || {};
    writeJson(this.paths.settings, value ? { ...settings, paused: true } : settings);
  }

  /** The line and the plans, if this computer is connected and not paused. */
  begin() {
    const device = readDevice(this.paths);
    this.device = device?.token === this.spent ? null : device;
    this.outdated = false;
    if (this.device && !this.paused && !this.app) {
      this.app = new App({
        paths: this.paths, device: this.device, drivers: this.drivers, log: this.log,
        // The app holds the computer awake itself, which costs no further program.
        awake: { hold: () => () => {} },
        onChange: () => this.tell(), onWelcome: ({ version }) => this.welcome(version), onBye: (reason) => this.bye(reason), ...this.options,
      });
      this.app.start();
      this.lookForClaude();
    }
    this.tell();
  }

  async close(reason = "cancelled") {
    const { app } = this;
    if (!app) return;
    app.runs.stopAll(reason);
    // The page still gets to hear that the answers end.
    for (let i = 0; i < 60 && !app.runs.idle; i += 1) await new Promise((resolve) => { setTimeout(resolve, 50); });
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    app.onChange = () => {};
    await app.stop();
    this.app = null;
  }

  welcome(version) {
    this.outdated = false;
    this.newest = newer(version, VERSION) ? version : "";
    this.tell();
  }

  bye(reason) {
    if (reason === "update_required") this.outdated = true;
    if (reason === "revoked") {
      this.revoked = true;
      this.forget();
      this.then(async () => { await this.close("device_offline"); this.begin(); });
    }
    this.tell();
  }

  /** Over for this program too when the disk does not take it: it must not connect with this token again. */
  forget() {
    this.spent = this.device?.token;
    try {
      forgetToken(this.paths);
    } catch (error) {
      this.log("save_failed", { error: error.code || error.name });
    }
  }

  /** The user's own shell knows places that an app started by the system does not. */
  async lookForClaude() {
    if (process.platform === "win32" || await findClaude({ hint: readJson(this.paths.settings, {})?.claude })) return;
    const { stdout } = await run(process.env.SHELL || "/bin/zsh", ["-ilc", "command -v claude"], { timeout: 5000 });
    const found = stdout.trim().split("\n").at(-1);
    if (!path.isAbsolute(found || "") || !fs.existsSync(found)) return;
    writeJson(this.paths.settings, { ...readJson(this.paths.settings, {}), claude: found });
    this.app?.providers.refresh("claude");
  }

  connection() {
    if (!this.device) return "disconnected";
    if (!this.app) return "paused";
    if (this.outdated) return "update";
    const { link, farewell, downSince, providers } = this.app;
    if (!link.up) {
      if (farewell === "disabled") return "disabled";
      const left = this.patience - (Date.now() - downSince);
      clearTimeout(this.later);
      if (left > 0) this.later = setTimeout(() => this.tell(), left + 20);
      return left > 0 ? "connecting" : "offline";
    }
    const states = providers.allowed.map((id) => (providers.looked[id] ? providers.states[id].state : ""));
    if (states.includes("ready")) return "ready";
    if (states.includes("")) return "connecting";
    return states.includes("limited") ? "limited" : "signed_out";
  }

  state() {
    const { app, attempt } = this;
    const connection = this.connection();
    return {
      version: VERSION, language: language(), connection, account: this.device?.account || "", revoked: !this.device && this.revoked,
      // Disconnected here, but consens could not be told: the person has to take it off the list there.
      listed: !this.device && this.listed,
      // Never connected before: the app may begin by itself.
      fresh: !this.device && !fs.existsSync(this.paths.device),
      running: [...(app?.runs.running.values() || [])].map(({ chat, provider, startedAt }) => {
        const { title, temporary } = app.store.get(chat) || {};
        return { chat, provider, since: startedAt, title: temporary ? "" : title || "" };
      }),
      limited: connection !== "limited" ? null : this.limit(),
      pairing: attempt && { step: attempt.step, account: attempt.account, error: attempt.error },
      newest: this.newest, shown: this.shown,
    };
  }

  /** Which plan is used up, and until when if its provider said so. */
  limit() {
    const { allowed, states } = this.app.providers;
    const used = allowed.filter((id) => states[id].state === "limited").map((id) => {
      const times = states[id].usage.filter((entry) => entry.used >= 1 && entry.resets_at).map((entry) => Date.parse(entry.resets_at));
      return { provider: id, until: times.length ? Math.max(...times) : null };
    });
    return used.sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity))[0] || null;
  }

  tell() {
    if (this.telling) return;
    this.telling = setImmediate(() => {
      this.telling = null;
      const text = JSON.stringify(this.state());
      if (text === this.said) return;
      this.said = text;
      this.send(text);
    });
  }

  /** One after the other: a pause must not meet a connection that is just being made. */
  then(work) {
    this.order = this.order.then(work).catch((error) => this.log("desktop_failed", { error: error.code || error.name }));
    return this.order;
  }

  receive(line) {
    const [command, value] = String(line).trim().split(" ");
    if (command === "stop_run" && CHAT.test(value || "")) {
      const answer = this.app?.runs.running.get(value);
      if (answer) this.app.runs.stop(value, answer.request);
    } else if (command === "power") setPower(value === "mains");
    else if (COMMANDS.includes(command)) return this[command]();
    return undefined;
  }

  /** Opens consens in the browser and waits there for the code. Resolves when the attempt is over. */
  async connect() {
    if (this.device) return;
    if (this.attempt?.step === "browser") {
      await this.open(this.attempt.url);
      return;
    }
    if (this.attempt && this.attempt.step !== "failed") return;
    const arrival = new Arrival({ base: this.base, ...(this.options.lifetime ? { lifetime: this.options.lifetime } : {}) });
    const attempt = { arrival, step: "browser", account: "", error: "", decide: () => {} };
    const now = (change) => { Object.assign(attempt, change); this.tell(); };
    this.attempt = attempt;
    this.revoked = false;
    this.listed = false;
    try {
      attempt.url = await arrival.start();
      this.tell();
      await this.open(attempt.url);
      const code = await arrival.code;
      now({ step: "checking" });
      // Without a readable code there is nobody to ask for one: "" would make `pair` ask in a terminal.
      const device = await pair({
        paths: this.paths, code: code || "-", base: this.base, ask: async () => null,
        confirm: (account) => (this.attempt === attempt ? new Promise((resolve) => { now({ step: "confirm", account, decide: resolve }); }) : false),
      });
      if (this.attempt !== attempt) return;
      if (!device) {
        this.attempt = null;
        arrival.settle({ over: true });
      } else {
        this.log("paired", {});
        this.paused = false;
        await this.then(() => { this.attempt = null; this.begin(); });
        arrival.settle({ to: `${this.base}/app?connect=done` });
      }
    } catch (error) {
      arrival.settle({ over: true });
      if (this.attempt !== attempt) return;
      if (error.code === "over") this.attempt = null;
      else now({ step: "failed", error: PAIR_ERRORS.includes(error.code) ? error.code : "network" });
      this.log("pairing_failed", { code: error.code || error.name });
    }
    this.tell();
  }

  confirm() {
    if (this.attempt?.step !== "confirm") return;
    this.attempt.step = "connecting";
    this.tell();
    this.attempt.decide(true);
  }

  /** Also closes the window after an error, and takes back an attempt that still waits for the browser. */
  decline() {
    const { attempt } = this;
    if (!attempt || attempt.step === "connecting") return;
    this.attempt = null;
    attempt.decide(false);
    attempt.arrival.settle({ over: true });
    this.tell();
  }

  /** Stays until the person ends it, also over a restart. */
  pause() {
    return this.then(async () => {
      if (!this.device) return;
      this.paused = true;
      await this.close();
      this.tell();
    });
  }

  resume() {
    return this.then(() => { this.paused = false; this.begin(); });
  }

  /** Works without consens as well: what is forgotten here cannot connect any more. */
  disconnect() {
    return this.then(async () => {
      if (!this.device) return;
      const { device } = this;
      await this.close();
      this.forget();
      this.begin();
      this.listed = !await release(device);
      this.tell();
    });
  }

  folder() {
    fs.mkdirSync(this.paths.files, { recursive: true, mode: 0o700 });
    return this.open(this.paths.files);
  }

  web() { return this.open(`${this.device?.base || this.base}/app`); }

  /** The page that shows each plan with "ready" or "sign in". */
  signin() { return this.open(`${this.device?.base || this.base}/app?connect=done`); }

  /** The menu is open: what it says about the plans should be true. */
  seen() { return this.app?.providers.seen(); }

  download() { return this.open(`${this.device?.base || this.base}/app?connect=desktop-update`); }

  quit() { this.finish(0); }

  async stop() {
    clearTimeout(this.later);
    this.attempt?.arrival.settle({ over: true });
    await this.app?.stop();
    this.door?.close();
  }
}

/** `consens-connect desktop`: only the app starts it. */
export async function desktop({ input = process.stdin, output = process.stdout, ...options }) {
  widenPath();
  const program = new Desktop({ ...options, send: (text) => output.write(`${text}\n`) });
  output.on("error", () => {});
  if (!await program.start()) return ALREADY;
  const lines = readline.createInterface({ input });
  lines.on("line", (line) => (async () => program.receive(line))().catch((error) => program.log("desktop_failed", { error: error.code || error.name })));
  lines.on("close", () => program.finish(0));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => program.finish(0));
  survive(program.log);
  const code = await program.ended;
  await program.stop();
  program.log("ended", { code });
  return code;
}
