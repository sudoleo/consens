/**
 * The program under the desktop app (desktop/). The app is only a symbol and
 * small windows: it starts this, shows the state it is told and hands over
 * what was clicked, one word per line. Everything that decides is here.
 *
 *   program to app   one JSON object per line, the whole state, on every change
 *   app to program   COMMANDS below, "confirm <level> <id> [confirmation]", "stop_run <chat> <request>",
 *                    "power mains|battery" and "person <JSON>" (person.mjs)
 *
 * These lines run over the pipes between the two, not over the socket in
 * ~/.consens, because a yes is the person's and nobody else's: the socket
 * answers every program of this user, so over it things are only shown and
 * taken away. When the app is gone its pipe closes, and this program ends as well.
 */
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import readline from "node:readline";

import { App, accessOf, beginAccess } from "./app.mjs";
import { Arrival } from "./arrival.mjs";
import { listen, taken, tell } from "./control.mjs";
import { logger, survive } from "./log.mjs";
import { PAIR_ERRORS, checkBase, cleanCode, connectedAs, forgetToken, leaving, pair, readDevice, release, unwritten } from "./pair.mjs";
import { besides, decideHere, onlyLess } from "./person.mjs";
import { changeSettings, readJson } from "./paths.mjs";
import { POWERSHELL, run } from "./process.mjs";
import { show } from "./window.mjs";
import { findClaude } from "./providers/claude.mjs";
import { setPower } from "./resources.mjs";
import { forgetHistory } from "./spent.mjs";
import { waits } from "./tasks.mjs";
import { language } from "./text.mjs";
import { newer } from "./update.mjs";
import { VERSION } from "./version.mjs";
import { ALREADY, openPage, realDrivers, widenPath } from "./work.mjs";

const COMMANDS = ["connect", "confirm", "decline", "pause", "resume", "disconnect", "folder", "web", "signin", "download", "seen", "adopted", "quit"];
/** Shorter than this a missing line is not worth a word: the server restarts, the computer woke up. */
const PATIENCE = 10_000;
/** How often an open question looks whether the page still waits for it, and what says that it does not. */
const ASK_MS = 5000;
const GONE = ["invalid_code", "expired_code", "used_code", "replaced_code"];
const CHAT = /^[0-9a-f]{32}$/;

/** Older services cannot say whether it is safe to stop. Closing the prompt always keeps them. */
async function confirmHandover() {
  const de = language() === "de";
  const title = de ? "Connect in der App übernehmen?" : "Move Connect to the app?";
  const text = de ? "Die Übernahme beendet laufende Antworten und Projekte. Trotzdem jetzt übernehmen?"
    : "Moving now will stop any running replies and projects. Continue?";
  if (process.platform === "darwin") {
    const { said } = show({
      title: de ? "Später zu consens wechseln?" : "Switch to consens later?",
      text: de ? "Connect läuft weiter. Öffne consens erneut, wenn alle Antworten und Projekte fertig sind."
        : "Connect will keep running. Open consens again when all replies and projects have finished.",
      buttons: [de ? "Fenster schließen" : "Close window"],
    });
    await said;
    return false;
  }
  if (process.platform !== "win32") return false;
  const script = `Add-Type -AssemblyName PresentationFramework; [Windows.MessageBox]::Show('${text}', '${title}', 'YesNo', 'Warning', 'No')`;
  const result = await run(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 120_000 });
  return result.code === 0 && result.stdout.trim() === "Yes";
}

/** Only the choice requested by the page has a deadline. The menu can stay open. */
const ACCESS_WAIT = 120_000;

class AccessWindow {
  constructor(access) {
    this.access = access;
    this.result = "ready";
    this.pending = null;
    this.id = "";
  }

  look() {
    const next = this.access.question?.what === "access" ? this.access.question : null;
    if (this.closed || next === this.pending) return;
    clearTimeout(this.timer);
    this.pending = next;
    this.id = next ? randomUUID() : "";
    if (!next) {
      if (this.result === "open") this.result = "ready";
      return;
    }
    this.result = "open";
    this.timer = setTimeout(() => this.expire(next), ACCESS_WAIT).unref();
  }

  expire(pending) {
    if (this.closed || this.access.question !== pending) return;
    this.result = "timeout";
    this.access.unanswered(pending);
  }

  // A sleeping computer may get the next message before the timer runs, and a
  // granted level is saved and told before its question is over.
  check() {
    this.look();
    if (this.pending && this.access.clock() - this.pending.at >= ACCESS_WAIT) this.expire(this.pending);
  }

  get status() { this.check(); return this.result; }
  set status(value) { this.result = value; }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }
}

export class Desktop {
  constructor({ paths, entry, base, service, drivers, send, open = openPage, log = logger(paths), patience = PATIENCE, confirmInterruption = confirmHandover, app = {} }) {
    Object.assign(this, { paths, entry, base: checkBase(base), service, send, open, log, patience, confirmInterruption, options: app });
    this.drivers = drivers || realDrivers({ paths, log, entry });
    this.app = null;
    this.attempt = null;
    this.outdated = false;
    this.newest = "";
    this.autostart = null;
    this.shown = 0;
    this.revoked = false;
    this.spent = "";
    this.listed = false;
    this.unfinished = null;
    this.said = "";
    this.ended = new Promise((resolve) => { this.finish = resolve; });
    this.order = Promise.resolve();
    this.decided = null;
    /** What became of the last code from a terminal: "open", "done", "declined" or an error. */
    this.typed = { attempt: "", state: "" };
  }

  get working() {
    return Boolean(this.app && (!this.app.idle || this.app.running.active.length));
  }

  get busy() {
    return Boolean(this.attempt || this.working);
  }

  /** The step of an open connecting when nothing else holds an installer up: that one the person can settle right away. */
  get connecting() {
    return this.working ? undefined : this.attempt?.step;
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
    const served = this.service.ours();
    if (served && this.service.prepareAdoption && !await this.service.prepareAdoption()) return false;
    if (!other && await taken(this.paths)) return false;
    if (other) {
      const idle = other.busy === false && !other.update?.holding?.answers;
      if (!idle && !await this.confirmInterruption()) return false;
      const reply = await tell(this.paths, `stop ${JSON.stringify({ pid: other.pid, idle })}`, { timeout: 5000 });
      if (reply?.error === "busy" && process.platform === "darwin" && this.confirmInterruption === confirmHandover) await this.confirmInterruption();
      if (!reply || reply.error) return false;
    }
    if (served) {
      // Written down first: whatever ends this program now, the app still hears that it has to begin with the computer.
      this.set("adopt", true);
      try {
        await this.service.remove();
      } catch (error) {
        this.set("adopt", false);
        this.log("handover_failed", { error: error.code || error.name });
        return false;
      }
    }
    // One that ends lets go of its place last, and one that hangs keeps it.
    for (let i = 0; (other || served) && i < 100 && await taken(this.paths); i += 1) await new Promise((resolve) => { setTimeout(resolve, 100); });
    this.door = await listen(this.paths, {
      // A late answer may have started while Finder was copying the app.
      replace: request => {
        if (request?.pid !== process.pid || this.busy) return { error: "busy", connecting: this.connecting };
        this.finish(0);
        return { replacing: true };
      },
      status: () => ({ host: "desktop", busy: this.busy, connecting: this.connecting, parent: process.ppid, autostart: this.autostart, update: { available: this.newest }, pid: process.pid, version: VERSION, online: Boolean(this.app?.link.up), stopping: Boolean(this.app?.runs.consens.stopping), keptOther: this.app?.runs.projects.made?.keptOther, allowed: this.app?.providers.allowed || [], providers: this.app?.providers.shown() || {}, pairing: this.typed }),
      login: () => { this.app?.providers.login(); return { started: Boolean(this.app) }; },
      logout: async () => ({ revoked: this.app ? await this.app.logout() : false }),
      refresh: async () => { await this.app?.providers.seen(); return {}; },
      // `consens-connect pair` in a terminal.
      connect: (request) => {
        if (!request?.cancel) return this.connectWith(cleanCode(request?.code));
        // A terminal can withdraw its own question until the person answers.
        if (this.attempt?.typed?.attempt === request.cancel && this.attempt.step !== "connecting") this.decline();
        return {};
      },
      show: () => { this.shown += 1; this.tell(); return {}; },
      person: (request) => this.asked(request),
      stop: (request) => {
        if (request?.device) return { error: "window" };
        setTimeout(() => this.finish(0), 50);
        return {};
      },
    });
    if (!this.door) return false;
    // From now on a yes is given in this app's window only (control.mjs `appSetUp`).
    try {
      if (this.entry && readJson(this.paths.settings, {})?.app !== this.entry) changeSettings(this.paths, (settings) => ({ ...settings, app: this.entry }));
    } catch (error) {
      this.log("save_failed", { error: error.code || error.name });
    }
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
    changeSettings(this.paths, ({ [name]: _, ...settings }) => (value ? { ...settings, [name]: true } : settings));
  }

  /** The line and the plans, if this computer is connected and not paused. */
  begin() {
    const device = readDevice(this.paths);
    if (device?.token !== this.device?.token) this.decided = null;
    this.device = device?.token === this.spent ? null : device;
    this.outdated = false;
    if (this.device && !this.is("paused") && !this.app) {
      this.app = new App({
        paths: this.paths, device: this.device, drivers: this.drivers, log: this.log, openPage: (url) => this.open(url),
        // The app holds the computer awake itself, which costs no further program.
        awake: { hold: () => () => {} },
        terminal: false, windows: access => new AccessWindow(access),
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
    app.providers.stop();
    app.spent.stop();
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
      this.cancelPairing();
      this.revoked = true;
      this.forget();
      this.then(async () => { await this.close("device_offline"); this.begin(); });
    }
    this.tell();
  }

  /** Over for this program too when the disk does not take it: it must not connect with this token again. Returns whether it is written down. */
  forget(device = this.device) {
    this.spent = device?.token;
    if (this.app && this.app.device.token === device?.token) this.app.spent.stop();
    forgetHistory(this.paths, device, this.log);
    try {
      forgetToken(this.paths, device?.token);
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
    changeSettings(this.paths, (settings) => ({ ...settings, claude: found }));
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
    if (states.some((state) => ["", "installing", "signing_in"].includes(state))) return "connecting";
    return states.includes("limited") ? "limited" : "signed_out";
  }

  state() {
    const { app, attempt } = this;
    app?.windows.check();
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
      // Helpers are part of the task they help and end with it.
      running: [...(app?.runs.running.values() || [])].filter((run) => !run.parent).map((run) => {
        const { chat, request, provider, startedAt } = run;
        const { title, temporary } = app.store.get(chat) || {};
        return { chat, request, provider, since: startedAt, title: temporary ? "" : title || "", waiting: waits(run) };
      }),
      // What the person can decide here (app.mjs `local`), and how the last thing they decided went.
      person: app ? { ...app.local(), device: app.device.id, access_request: app.windows.id } : null, decided: this.decided,
      limited: connection !== "limited" ? null : this.limit(),
      pairing: attempt && { id: attempt.id, step: attempt.step, account: attempt.account, browser: attempt.browser, number: attempt.number, folders: attempt.folders, error: attempt.error },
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
    return this.next(work).catch((error) => this.log("desktop_failed", { error: error.code || error.name }));
  }

  /** The same for whoever has to know when it went wrong. */
  next(work) {
    const done = this.order.then(work);
    this.order = done.catch(() => {});
    return done;
  }

  receive(line) {
    const [command, value, request, confirmation] = String(line).trim().split(" ");
    if (command === "person") return this.person(JSON.parse(String(line).trim().slice(7)));
    if (command === "confirm") return this.confirm(value, request, confirmation);
    if (command === "decline") return this.attempt?.id === value && this.decline(request === "window" ? "window" : "");
    if (command === "autostart") {
      this.autostart = value === "on" ? true : value === "off" ? false : null;
      return;
    }
    if (command === "stop_run" && CHAT.test(value || "")) {
      // A chat can have an answer and the review of an earlier one at once. An older app names only the chat.
      const wanted = request || this.app?.runs.of(value)[0]?.request;
      if (wanted && this.app && !this.app.runs.stop(value, wanted)) this.app.later.halted(value, wanted);
    } else if (command === "power") setPower(value === "mains");
    else if (COMMANDS.includes(command)) return this[command]();
    return undefined;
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
    app?.windows.check();
    if (request?.access_request && request.access_request !== app?.windows.id) return { error: "over" };
    if (app?.windows.id && request?.do === "decline" && !request.id) app.windows.status = "cancelled";
    const access = app ? null : accessOf(this.paths, device);
    const now = app ? await app.person(request) : { error: await decideHere({ access, paths: this.paths }, request), ...access.local(), ...besides({ access, paths: this.paths }, request), holds: [] };
    this.decided = { do: String(request?.do || ""), error: now.error, count: (this.decided?.count || 0) + 1 };
    this.tell();
    return now;
  }

  /** Opens consens in the browser and waits there for the code. Resolves when the attempt is over. */
  async connect() {
    if (this.device) {
      if (this.attempt?.step === "failed") this.decline();
      return undefined;
    }
    if (this.attempt?.step === "browser") return this.open(this.attempt.url);
    if (this.attempt && this.attempt.step !== "failed") return undefined;
    const arrival = new Arrival({
      base: this.base, lifetime: this.options.lifetime,
      onExpire: () => { if (this.attempt?.arrival === arrival) this.cancelPairing(false, "timeout"); },
    });
    return this.pairing({ arrival, step: "browser" }, async (now) => {
      const url = await arrival.start();
      now({ url });
      await this.open(url);
      const code = await arrival.code;
      now({ step: "checking" });
      return { code, verifier: arrival.verifier };
    });
  }

  /**
   * A code somebody typed or was sent. It goes through the same window, also
   * where the computer is connected already: then the connection it has ends
   * only with the yes. No browser is approved with it, for nobody knows whose
   * it is, and the window names none.
   */
  connectWith(code) {
    if (!code) return { error: "invalid" };
    if (this.attempt && this.attempt.step !== "failed") return { error: "busy" };
    const typed = { attempt: randomUUID(), state: "open" };
    this.typed = typed;
    this.pairing({ step: "checking", typed }, async () => ({ code }));
    return { attempt: typed.attempt };
  }

  /** `source` resolves to the code. */
  async pairing(more, source) {
    const attempt = { id: randomUUID(), arrival: null, step: "", account: "", browser: "", level: "", error: "", decide: () => {}, ...more };
    const now = (change) => { Object.assign(attempt, change); this.tell(); };
    const { arrival, typed } = attempt;
    const previous = this.device;
    const over = (state) => { if (typed) typed.state = state; };
    this.attempt = attempt;
    this.tell();
    try {
      const { code, verifier } = await source(now);
      if (this.attempt !== attempt) return;
      // Without a readable code there is nobody to ask for one: "" would make `pair` ask in a terminal.
      const pending = pair({
        paths: this.paths, code: code || "-", verifier, base: this.base, ask: async () => null,
        current: () => this.attempt === attempt,
        superseded: () => { if (this.attempt === attempt) attempt.decide(false); },
        showFolders: true, reason: () => attempt.reason,
        confirm: async (account, browser, { number, folders, report }) => {
          if (this.attempt !== attempt) return false;
          if (arrival && !arrival.matches(code, account, number)) {
            attempt.reason = "mismatch";
            return false;
          }
          // Whoever gives up on the page must not be asked here any longer.
          const wanted = setInterval(() => report("window").catch(error => {
            if (GONE.includes(error.code) && attempt.step === "confirm" && this.attempt === attempt) this.cancelPairing();
          }), this.options.ask || ASK_MS);
          try {
            return await new Promise(resolve => now({ step: "confirm", account, folders, browser: typed ? "" : browser, number: typed ? "" : number, decide: resolve }));
          } finally { clearInterval(wanted); }
        },
      });
      attempt.pending = pending;
      const device = await pending;
      if (!device) over("declined");
      else forgetHistory(this.paths, previous, this.log);
      if (this.attempt !== attempt) return;
      if (!device) {
        this.attempt = null;
        arrival?.settle();
      } else {
        const paired = await this.next(async () => {
          if (this.attempt !== attempt || this.device?.token !== previous?.token || !connectedAs(this.paths, device)) {
            if (this.attempt === attempt) this.decline();
            if (connectedAs(this.paths, device)) this.forget(device);
            await release(device);
            return;
          }
          await this.close();
          // Otherwise it stays in the list at consens as one more computer, which is never there.
          if (previous) release(previous);
          if (this.attempt !== attempt) {
            await this.leave(device);
            return;
          }
          try {
            // Connected anew somewhere else meanwhile: that one goes on, and what was chosen here is over.
            if (!beginAccess(this.paths, device, attempt.level, typed ? null : device.browser, attempt.consent)) throw Object.assign(new Error("replaced"), { code: "network" });
            this.set("paused", false);
          } catch (error) {
            // Without what was chosen there is no connection either: nobody would know what holds.
            await this.leave(device);
            this.begin();
            throw error.code === "network" ? error : unwritten(error);
          }
          this.unfinished = null;
          this.revoked = false;
          this.listed = false;
          this.log("paired", {});
          this.begin();
          this.attempt = null;
          this.tell();
          return true;
        });
        if (!paired) return;
        over("done");
        arrival?.settle();
      }
    } catch (error) {
      arrival?.settle();
      if (this.attempt !== attempt) return;
      over(PAIR_ERRORS.includes(error.code) ? error.code : "network");
      if (error.code === "over") this.attempt = null;
      else now({ step: "failed", error: PAIR_ERRORS.includes(error.code) ? error.code : "network" });
      this.log("pairing_failed", { code: error.code || error.name });
    }
    this.tell();
  }

  confirm(level, id, confirmation) {
    if (this.attempt?.step !== "confirm" || this.attempt.id !== id) return;
    if (!["own", "folder", "all"].includes(level)) return;
    const digits = this.attempt.number?.replace(" ", "") || "";
    const expected = level === "all" ? (digits ? "confirmed-2:" + digits : "confirmed-2") : digits;
    if ((confirmation || "") !== expected) return;
    if (this.attempt.arrival && !this.attempt.arrival.live()) return this.decline();
    this.attempt.step = "connecting";
    this.attempt.level = level;
    this.attempt.consent = level === "all" ? 2 : 0;
    this.tell();
    this.attempt.decide(true);
  }

  /** Also closes the window after an error, and takes back an attempt that still waits for the browser. */
  decline(reason) {
    this.cancelPairing(true, reason);
  }

  // A disconnect also ends a yes whose answer is still on its way.
  cancelPairing(dismissError = false, reason = "cancelled") {
    const { attempt } = this;
    if (!attempt || (!dismissError && attempt.step === "failed")) return;
    this.attempt = null;
    attempt.reason = reason || "cancelled";
    if (attempt.typed?.state === "open") attempt.typed.state = "declined";
    attempt.decide(false);
    attempt.arrival?.settle();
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
    this.cancelPairing();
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
    const pending = this.attempt?.pending;
    this.cancelPairing();
    await Promise.allSettled([pending, this.app?.stop()]);
    this.door?.close();
  }
}

/** The Mac shell sets this only for its Node. Projects and provider programs keep their own allocator defaults. */
export function restoreAllocator(env) {
  if (env.CONSENS_OWN_MALLOC !== "1") return;
  delete env.CONSENS_OWN_MALLOC;
  if (env.MallocSpaceEfficient === "1") delete env.MallocSpaceEfficient;
}

/** `consens-connect desktop`: only the app starts it. */
export async function desktop({ input = process.stdin, output = process.stdout, ...options }) {
  restoreAllocator(process.env);
  widenPath();
  const program = new Desktop({ ...options, send: (text) => output.write(`${text}\n`) });
  output.on("error", () => {});
  // On a full disk the start waits. What the app says meanwhile waits as well, and when it goes this program does.
  const begun = program.start();
  const lines = readline.createInterface({ input });
  lines.on("line", (line) => begun.then((mine) => (mine ? program.receive(line) : undefined)).catch((error) => program.log("desktop_failed", { error: error.code || error.name })));
  lines.on("close", () => program.finish(0));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => program.finish(0));
  const over = await Promise.race([begun.then((mine) => (mine ? null : ALREADY)), program.ended]);
  if (over !== null) return over;
  survive(program.log);
  const code = await program.ended;
  await program.stop();
  program.log("ended", { code });
  return code;
}
