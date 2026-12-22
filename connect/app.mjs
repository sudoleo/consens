/** The program itself: chats, provider programs and the line to consens, put together. */
import path from "node:path";

import { Access } from "./access.mjs";
import { Api } from "./api.mjs";
import { Awake } from "./awake.mjs";
import { Checks } from "./checks.mjs";
import { Link } from "./link.mjs";
import { LiveRuns } from "./live.mjs";
import { Mender } from "./mend.mjs";
import { decideHere, shownHold } from "./person.mjs";
import { dropTmp, freshTmp, privateDir, readJson, writeJson } from "./paths.mjs";
import { plainText } from "./proof.mjs";
import { Providers } from "./providers/index.mjs";
import { Reviews } from "./review.mjs";
import { Runs, UNLINKED_LIMIT } from "./runs.mjs";
import { ChatStore } from "./store.mjs";
import { Undo } from "./undo.mjs";
import { VERSION } from "./version.mjs";

const CLEAN_EVERY = 10 * 60_000;
const LAST_WAIT = 4000;
export const PLATFORM = { darwin: "mac", win32: "windows" }[process.platform] || "linux";

/** What the chats of `device`'s account may do here. */
export function accessOf(paths, device, more = {}) {
  const now = () => readJson(paths.device, null, { damaged: null });
  const replaced = () => {
    const other = now();
    return Boolean(other) && (other.revoked === true || other.token !== device.token);
  };
  const access = new Access({ file: path.join(device.dir, "access.json"), device: device.id, own: [paths.home, paths.files], replaced, ...more });
  // Connected, and cut off before the file knew of it. Nothing of what the connection before was allowed counts, and nobody is locked out.
  try {
    if (!access.connected && device.token && now()?.token === device.token) access.begin("", null);
  } catch { /* Then it grants nothing until the next start. */ }
  return access;
}

export class App {
  /**
   * `device` = {base, token, name, dir}: where consens is, what identifies
   * this computer there, and the folder of this account's chats.
   */
  constructor({ paths, device, drivers, log = () => {}, awake = new Awake({ log }), onWelcome = () => {}, onBye = () => {}, onChange = () => {}, link = {}, unlinkedLimit = UNLINKED_LIMIT, terminal = true, home }) {
    Object.assign(this, { paths, device, log, onWelcome, onBye, onChange, unlinkedLimit });
    // What a crash left behind; no answer of a former process can still use it. A new one is made for the first question.
    dropTmp(paths);
    let tmp;
    this.store = new ChatStore(privateDir(device.dir), { log });
    this.live = new LiveRuns();
    this.access = accessOf(paths, device, { home, onChange: () => this.onChange(), onLess: () => this.runs.enforce() });
    this.undo = new Undo({ dir: paths.undo, log });
    this.providers = new Providers({ drivers, paths, log, session: (id) => this.runs.session(id), onChange: () => this.changed() });
    this.runs = new Runs({
      store: this.store, live: this.live, drivers, files: paths.files, tmp: () => { tmp ||= freshTmp(paths); return tmp; }, log, awake: () => awake.hold(),
      access: this.access, undo: this.undo, profile: () => this.profile(), commands: (id, access) => this.providers.commands(id, access),
      onOutcome: (id, result, since) => this.providers.outcome(id, result, since), onLimits: (id, windows) => this.providers.report(id, windows), onChange: () => this.onChange(),
    });
    const reviews = new Reviews(this.runs, new Mender(this.runs, this.providers));
    this.checks = this.runs.after = new Checks({ runs: this.runs, reviews, providers: this.providers });
    this.api = new Api({
      store: this.store, live: this.live, runs: this.runs, reviews, checks: this.checks, providers: this.providers, access: this.access, undo: this.undo, terminal, log,
      forgetSessions: (folder, sessions) => Object.values(drivers).forEach((driver) => driver.forget?.(folder, sessions)),
    });
    this.link = new Link({
      url: `${device.base.replace(/^http/, "ws")}/connect/ws`, token: device.token, name: device.name, platform: PLATFORM,
      api: this.api, providers: () => this.providers.shown(), log, ...link,
      on: {
        welcome: (message) => this.welcome(message),
        down: () => { this.downSince = Date.now(); this.note(this.farewell); },
        bye: (reason) => this.bye(reason),
        login: () => this.providers.login(),
        logout: () => this.logout(),
        refresh: () => this.providers.seen(),
      },
    });
    this.downSince = Date.now();
  }

  async start() {
    this.runs.recover();
    // Only where the folder may still be worked in. Otherwise it waits for somebody to press the button again.
    this.undo.resume((record, chat, turn) => this.api.mayTouch(record.folder, chat, turn));
    this.clean();
    this.cleaner = setInterval(() => this.clean(), CLEAN_EVERY);
    this.guard = setInterval(() => { this.checkLink(); this.runs.enforce(); this.store.flush(); this.runs.recover(); }, Math.min(30_000, this.unlinkedLimit));
    this.link.start();
    await this.providers.start();
  }

  welcome({ providers, checks, check_depths: depths, version, minimum_version: minimum }) {
    const allowed = (Array.isArray(providers) ? providers : []).filter((id) => ["claude", "chatgpt"].includes(id));
    this.providers.allowed = allowed;
    this.checks.welcome(checks, depths);
    allowed.forEach((id) => this.providers.first(id));
    for (const run of this.runs.running.values()) if (!allowed.includes(run.provider)) this.runs.stop(run.chat, run.request, "not_eligible");
    this.downSince = 0;
    this.farewell = "";
    this.link.announce();
    this.note();
    this.log("connected", { version });
    this.runs.refreshProfile();
    this.onWelcome({ version, minimum });
  }

  /** A program that is still open would keep using the sign-in it has. Resolves to whether OpenAI confirmed the end. */
  async logout() {
    for (const run of this.runs.running.values()) if (run.provider === "chatgpt") this.runs.stop(run.chat, run.request);
    this.runs.closeWarm();
    try {
      return await this.providers.logout();
    } catch (error) {
      this.log("logout_failed", { code: error.code || error.name });
      return false;
    }
  }

  bye(reason) {
    this.log("goodbye", { reason });
    if (reason === "revoked" || reason === "disabled") this.runs.stopAll("device_offline");
    this.farewell = reason;
    this.note(reason);
    this.onBye(reason);
  }

  changed() {
    this.link?.announce();
    this.note();
  }

  /** For `consens-connect status`, which is another process. A full disk must not end the program over it. */
  note(reason = "") {
    const providers = Object.fromEntries(Object.entries(this.providers?.states || {}).map(([id, { state, detail, account, plan }]) => [id, { state, detail, account, plan }]));
    try {
      writeJson(this.paths.status, { pid: process.pid, version: VERSION, online: Boolean(this.link?.up), reason, at: new Date().toISOString(), providers });
    } catch (error) {
      this.log("save_failed", { error: error.code || error.name });
    }
    this.onChange();
  }

  /** Nobody can press Stop while the line is down, so an answer nobody can reach ends after an hour. */
  checkLink() {
    if (!this.downSince) return;
    for (const run of [...this.runs.running.values()]) {
      // One that waits for the person can be answered at the computer as well, and it uses nothing.
      if (!run.holds?.open && Date.now() - Math.max(this.downSince, run.decidedAt || 0) >= this.unlinkedLimit) this.runs.stop(run.chat, run.request, "device_offline");
    }
  }

  /** What a person at this computer can decide, for its window and its terminal. */
  local() {
    const holds = [...this.runs.running.values()].filter((run) => run.holds?.open && !run.holds.hold.reviewer).map(({ chat, request, provider, holds: { hold, folder } }) => {
      const { title, temporary } = this.store.get(chat) || {};
      return { chat, request, provider, title: temporary ? "" : plainText(title, 120), hold: shownHold(hold, folder) };
    });
    return { ...this.access.local(), holds };
  }

  /** `request` as in person.mjs. Resolves to how things stand after it, with `error` when it did not work. */
  async person(request) {
    const error = await decideHere(this, request);
    return { ...this.local(), error };
  }

  clean() {
    this.undo.clean();
    for (const chat of this.store.expired()) if (!this.runs.of(chat.id).length) this.api.deleteChat(chat.id).catch((error) => this.log("clean_failed", { error: error.code || error.name }));
  }

  async profile() {
    const response = await fetch(`${this.device.base}/connect/profile`, {
      headers: { authorization: `Bearer ${this.device.token}` }, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    return response.ok ? response.json() : null;
  }

  /** Resolves when the provider programs are gone, or a moment later if one will not go. */
  stop() {
    clearInterval(this.cleaner);
    clearInterval(this.guard);
    this.providers.stop();
    const gone = this.runs.shutdown();
    this.link.stop();
    this.note("stopped");
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, LAST_WAIT); });
    return Promise.race([gone, late]).then(() => {
      clearTimeout(timer);
      dropTmp(this.paths);
    });
  }
}
