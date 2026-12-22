/**
 * The program under the desktop app (desktop/). The app is only a symbol and
 * two small windows: it starts this, shows the state it is told and hands over
 * what was clicked, one word per line. Everything that decides is here.
 *
 *   program to app   one JSON object per line, the whole state, on every change
 *   app to program   COMMANDS below, "confirm <level>", "stop_run <chat> <request>",
 *                    "power mains|battery" and "person <JSON>" (person.mjs)
 *
 * These lines run over the pipes between the two, not over the socket in
 * ~/.consens, because a yes is the person's and nobody else's: the socket
 * answers every program of this user, so over it things are only shown and
 * taken away. When the app is gone its pipe closes, and this program ends as well.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

import { App, accessOf } from "./app.mjs";
import { Arrival } from "./arrival.mjs";
import { listen, tell } from "./control.mjs";
import { logger, survive } from "./log.mjs";
import { PAIR_ERRORS, checkBase, forgetToken, leaving, pair, readDevice, release } from "./pair.mjs";
import { decideHere, onlyLess } from "./person.mjs";
import { readJson, writeJson } from "./paths.mjs";
import { run } from "./process.mjs";
import { findClaude } from "./providers/claude.mjs";
import { setPower } from "./resources.mjs";
import { language } from "./text.mjs";
import { newer } from "./update.mjs";
import { VERSION } from "./version.mjs";
import { ALREADY, openPage, realDrivers, widenPath } from "./work.mjs";

const COMMANDS = ["connect", "confirm", "decline", "pause", "resume", "disconnect", "folder", "web", "signin", "download", "seen", "adopted", "quit"];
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
    this.unfinished = null;
    this.said = "";
    this.ended = new Promise((resolve) => { this.finish = resolve; });
    this.order = Promise.resolve();
    this.decided = null;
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
    if (this.service.ours()) {
      // Written down first: whatever ends this program now, the app still hears that it has to begin with the computer.
      this.set("adopt", true);
      await this.service.remove();
    }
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
      reload: async () => { await this.then(() => this.again()); return {}; },
      show: () => { this.shown += 1; this.tell(); return {}; },
      person: (request) => this.asked(request),
      stop: () => { setTimeout(() => this.finish(0), 50); return {}; },
    });
    if (!this.door) return false;
    this.log("started", { version: VERSION, host: "desktop" });
    this.begin();
    const over = leaving(this.paths);
    if (over) this.then(() => this.leave(over));
    return true;
  }

  is(name) {
    return readJson(this.paths.settings, {})?.[name] === true;
  }

  set(name, value) {
    if (value === this.is(name)) return;
    const { [name]: _, ...settings } = readJson(this.paths.settings, {}) || {};
    writeJson(this.paths.settings, value ? { ...settings, [name]: true } : settings);
  }

  /** The line and the plans, if this computer is connected and not paused. */
  begin() {
    const device = readDevice(this.paths);
    this.device = device?.token === this.spent ? null : device;
    this.outdated = false;
    if (this.device && !this.is("paused") && !this.app) {
      this.app = new App({
        paths: this.paths, device: this.device, drivers: this.drivers, log: this.log,
        // The app holds the computer awake itself, which costs no further program.
        awake: { hold: () => () => {} },
        terminal: false,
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

  /** Over for this program too when the disk does not take it: it must not connect with this token again. Returns whether it is written down. */
  forget(device = this.device) {
    this.spent = device?.token;
    try {
      forgetToken(this.paths);
      return true;
    } catch (error) {
      this.log("save_failed", { error: error.code || error.name });
      return false;
    }
  }

  /** Written down here or taken back at consens: either one is enough for good. Without both a restart would connect again, so the person hears it. */
  async leave(device) {
    const kept = this.forget(device);
    this.listed = !await release(device);
    this.unfinished = kept || !this.listed ? null : device;
    this.tell();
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
      // Disconnected only until the next start: neither this disk nor consens has taken it.
      unfinished: !this.device && Boolean(this.unfinished),
      // The service of a terminal installation began with the computer. The app does so from now on and answers "adopted".
      adopt: Boolean(this.device) && this.is("adopt"),
      // Never connected before: the app may begin by itself.
      fresh: !this.device && !fs.existsSync(this.paths.device),
      running: [...(app?.runs.running.values() || [])].map(({ chat, request, provider, startedAt, holds }) => {
        const { title, temporary } = app.store.get(chat) || {};
        return { chat, request, provider, since: startedAt, title: temporary ? "" : title || "", waiting: Boolean(holds?.open) };
      }),
      // What the person can decide here (app.mjs `local`), and how the last thing they decided went.
      person: app ? app.local() : null, decided: this.decided,
      limited: connection !== "limited" ? null : this.limit(),
      pairing: attempt && { step: attempt.step, account: attempt.account, browser: attempt.browser, error: attempt.error },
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
    const [command, value, request] = String(line).trim().split(" ");
    if (command === "person") return this.person(JSON.parse(String(line).trim().slice(7)));
    if (command === "confirm") return this.confirm(value);
    if (command === "stop_run" && CHAT.test(value || "")) {
      // A chat can have an answer and the review of an earlier one at once. An older app names only the chat.
      const wanted = request || this.app?.runs.of(value)[0]?.request;
      if (wanted) this.app?.runs.stop(value, wanted);
    } else if (command === "power") setPower(value === "mains");
    else if (COMMANDS.includes(command)) return this[command]();
    return undefined;
  }

  /** The connection was made elsewhere. What it may do is asked in the window, whatever the file says. */
  async again() {
    await this.close();
    const device = readDevice(this.paths);
    if (device) accessOf(this.paths, device).begin("", null);
    this.begin();
  }

  get access() { return this.app?.access || (this.device ? accessOf(this.paths, this.device) : null); }

  /** Over the socket. */
  async asked(request) {
    const { access } = this;
    if (!access) return { error: "over" };
    const answer = onlyLess(request, access.most) ? await this.person(request) : { ...await this.person({ do: "show" }), error: "window" };
    return { ...answer, window: true };
  }

  /** `request` as in person.mjs, from the window. A pause takes nothing of this away. */
  async person(request) {
    const { app, device } = this;
    if (!device) return { error: "over" };
    const access = app ? null : accessOf(this.paths, device);
    const now = app ? await app.person(request) : { error: await decideHere({ access }, request), ...access.local(), holds: [] };
    this.decided = { do: String(request?.do || ""), error: now.error, count: (this.decided?.count || 0) + 1 };
    this.tell();
    return now;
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
    const attempt = { arrival, step: "browser", account: "", browser: "", level: "", error: "", decide: () => {} };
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
        paths: this.paths, code: code || "-", verifier: arrival.verifier, base: this.base, ask: async () => null,
        confirm: (account, browser) => (this.attempt === attempt ? new Promise((resolve) => { now({ step: "confirm", account, browser, decide: resolve }); }) : false),
      });
      if (this.attempt !== attempt) return;
      if (!device) {
        this.attempt = null;
        arrival.settle({ over: true });
      } else {
        this.log("paired", {});
        // What an earlier connection was allowed is over.
        accessOf(this.paths, readDevice(this.paths)).begin(attempt.level, device.browser);
        this.set("paused", false);
        this.unfinished = null;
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

  /** `level` is what the person chose in the same window. An app that does not ask leaves it open, and the page asks later. */
  confirm(level = "") {
    if (this.attempt?.step !== "confirm") return;
    this.attempt.step = "connecting";
    this.attempt.level = level;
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
      this.set("paused", true);
      await this.close();
      this.tell();
    });
  }

  resume() {
    return this.then(() => { this.set("paused", false); this.begin(); });
  }

  /** Works without consens as well: what is forgotten here cannot connect any more. Asked again, it goes on where it could not finish. */
  disconnect() {
    return this.then(async () => {
      const device = this.device || this.unfinished;
      if (!device) return;
      // Before the answers have ended: whoever quits or loses power meanwhile has disconnected all the same.
      if (this.device) {
        this.forget();
        this.set("adopt", false);
      }
      await this.close();
      this.begin();
      await this.leave(device);
    });
  }

  adopted() { this.set("adopt", false); this.tell(); }

  folder() {
    fs.mkdirSync(this.paths.files, { recursive: true, mode: 0o700 });
    return this.open(this.paths.files);
  }

  web() { return this.open(`${this.device?.base || this.base}/app`); }

  /** The page that shows each plan with "ready" or "sign in". */
  signin() { return this.open(`${this.device?.base || this.base}/app?connect=done`); }

  /** The menu is open: what it says about the plans should be true. */
  seen() { return !this.device && this.unfinished ? this.disconnect() : this.app?.providers.seen(); }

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
