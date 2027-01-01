/** Local questions for installations that use the background service. Access
 * uses the setup controls. Folder requests use the system picker. */
import { execFile } from "node:child_process";

import { PairQuestions } from "./pair_questions.mjs";
import { localScreen, openPairWindow } from "./pair_window.mjs";
import { plainAddress } from "./pair.mjs";
import { LABEL } from "./service.mjs";
import { language, say } from "./text.mjs";

const SURE = 0.6;
/** How often it looks whether the question behind an open window is still one. */
const LOOK = 15_000;

const SCRIPT = `
ObjC.import("AppKit");
function run(given) {
  const { title, text, buttons, sure } = JSON.parse(given[0]);
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1);
  // Without the program that asked, a click here would lead nowhere.
  ObjC.bindFunction("getppid", ["int", []]);
  ObjC.registerSubclass({ name: "Left", methods: { "look:": { types: ["void", ["id"]], implementation() { if ($.getppid() === 1) $.exit(0); } } } });
  const timer = $.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(2, $.Left.alloc.init, "look:", $(), true);
  $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSRunLoopCommonModes);
  const alert = $.NSAlert.alloc.init;
  alert.icon = $.NSImage.imageNamed("NSComputer");
  alert.messageText = title;
  alert.informativeText = text;
  for (const words of buttons) alert.addButtonWithTitle(words).keyEquivalent = "";
  for (;;) {
    const from = Date.now();
    const button = Number(alert.runModal) - 1000;
    if (Date.now() - from < sure * 1000) continue;
    alert.window.orderOut(null);
    return JSON.stringify({ button });
  }
}`;

/** Resolves to what was clicked, or to null when no window could be shown or it was taken away. */
export function show(question) {
  let child;
  const said = new Promise((resolve) => {
    child = execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", SCRIPT, JSON.stringify({ sure: SURE, ...question })], (error, out) => {
      try {
        resolve(error ? null : JSON.parse(out));
      } catch {
        resolve(null);
      }
    });
  });
  return { said, close: () => child.kill() };
}

/** Only the service of somebody who is logged in has a screen to show them on: over SSH there is none, and a program started by hand has its terminal. */
export const hasScreen = (env = process.env, platform = process.platform) =>
  platform === "win32" ? localScreen(env, platform) : platform === "darwin" && env.XPC_SERVICE_NAME === LABEL;

export class Windows {
  /** `decide` is App.person, `access` says what is open. */
  constructor({ access, decide, account, dir, platform = process.platform, openPair = openPairWindow,
    active = () => false, wait = 120_000, log = () => {}, lang = language(), open = show }) {
    Object.assign(this, { access, decide, account, dir, platform, openPair, active, wait, log, lang, open });
    this.status = "ready";
    this.folderStatus = "ready";
    /** Whether a question opens one. When that failed, the page names the command instead. */
    this.able = platform === "darwin";
    this.now = null;
    /** Why the folder chosen last could not be taken. */
    this.trouble = "";
  }

  text(key, values) { return say(`window.${key}`, this.lang, values); }

  /** What is open now: the question of the page before the browsers that wait. */
  get next() {
    const { question, waiting: [browser] } = this.access.local();
    if (question === "access") return { key: question, what: question };
    if (question === "folder") return this.terminal === this.access.question ? null : { key: question, what: question };
    if (!this.able) return null;
    return browser ? { key: browser.id, what: "device", browser } : null;
  }

  isOpen(key) {
    const { question, waiting } = this.access.local();
    return key === question || waiting.some(({ id }) => id === key);
  }

  /** After every change. One window at a time, and none for what is over. */
  look() {
    if (this.now) {
      if (!this.isOpen(this.now.key)) this.now.close();
    } else if (!this.closed) {
      const next = this.next;
      if (next?.what === "access") this.choose();
      else if (next?.what === "folder") this.folder();
      else if (next) this.put(next);
    }
  }

  async choose() {
    const { access, lang, dir } = this;
    const pending = access.question;
    const cancel = new AbortController();
    const timeout = AbortSignal.timeout(this.wait);
    const signal = AbortSignal.any([cancel.signal, timeout]);
    const current = () => access.asking === "access" && access.question === pending && access.connected;
    this.now = { key: "access", close: () => cancel.abort() };
    this.status = "opening";
    const timer = setInterval(() => { if (!current()) cancel.abort(); }, 500);
    let answered = false;
    try {
      const q = new PairQuestions({
        lang, dir, signal, running: this.active(), changing: true, account: plainAddress(this.account), most: access.most, auto: access.fullAuto,
        open: this.openPair, print() {}, report: () => { this.status = "open"; },
      });
      const folders = access.state.folders.filter(folder => !folder.removed).map(folder => folder.path);
      let level = q.account && await q.choose(folders);
      if (cancel.signal.aborted || !current()) return;
      if (!q.running && (level === "own" || level === "folder") && this.active(level)) {
        if (await q.show("restrict", level) !== "restrict") level = "";
        if (cancel.signal.aborted || !current()) return;
      }
      const missed = timeout.aborted ? "timeout" : q.failure || (!q.account ? "failed" : "");
      if (missed) {
        answered = true;
        this.status = missed;
        access.unanswered(pending);
        return;
      }
      const request = level ? {
        do: "grant", device: access.device, level: level === "auto" ? "folder" : level,
        ...(level === "auto" || (level === "folder" && q.most === "folder") ? { folder_auto: level === "auto" } : {}),
        ...(["auto", "all"].includes(level) && { confirmed: true, consent: 2 }),
      } : { do: "decline" };
      this.status = level ? "ready" : "cancelled";
      answered = true;
      const result = await this.decide(request);
      if (result?.error) this.status = "failed";
    } catch (error) {
      answered = true;
      this.status = "failed";
      access.unanswered(pending);
      this.log("window_failed", { error: error.code || error.name });
    } finally {
      clearInterval(timer);
      if (access.question === pending) access.question = null;
      if (!answered && cancel.signal.aborted) this.status = "ready";
      this.now = null;
      this.look();
    }
  }

  async folder() {
    const { access, dir } = this;
    const pending = access.question;
    const cancel = new AbortController();
    const timeout = AbortSignal.timeout(this.wait);
    const signal = AbortSignal.any([cancel.signal, timeout]);
    const current = () => access.asking === "folder" && access.question === pending && access.connected;
    this.now = { key: "folder", close: () => cancel.abort() };
    this.folderStatus = "opening";
    const timer = setInterval(() => { if (!current()) cancel.abort(); }, 500);
    try {
      const picked = await this.openPair(this.words("folder"), { dir, signal, changing: true, ready: () => { this.folderStatus = "open"; } });
      if (cancel.signal.aborted || !current()) return;
      if (timeout.aborted || picked === "away" || picked === "failed") {
        this.folderStatus = timeout.aborted ? "timeout" : picked;
        access.unanswered(pending);
      } else if (picked === null) {
        this.folderStatus = "terminal";
        this.terminal = pending;
      } else {
        this.folderStatus = picked?.path ? "ready" : "cancelled";
        await this.answer("folder", null, picked);
      }
    } catch (error) {
      this.folderStatus = "failed";
      access.unanswered(pending);
      this.log("window_failed", { error: error.code || error.name });
    } finally {
      clearInterval(timer);
      this.now = null;
      this.look();
    }
  }

  async put({ key, what, browser }) {
    const { said, close } = this.open(this.words(what, browser));
    this.now = { key, close };
    const timer = setInterval(() => this.look(), LOOK);
    try {
      const given = await said;
      if (given) await this.answer(what, browser, given);
      else if (this.isOpen(key)) {
        this.able = false;
        this.log("window_failed");
      }
    } catch (error) {
      this.able = false;
      this.log("window_failed", { error: error.code || error.name });
    }
    clearInterval(timer);
    this.now = null;
    this.look();
  }

  words(what, browser) {
    const allow = this.text("allow");
    const folder = { text: [this.trouble, this.text("folder")].filter(Boolean).join(" "), button: allow };
    if (what === "folder") return { folder };
    return { title: this.text("device"), text: this.text("device_text", browser), buttons: [allow, this.text("deny")] };
  }

  async answer(what, browser, { button, path }) {
    if (what === "device") return this.decide({ do: button === 0 ? "approve" : "decline", id: browser.id });
    this.trouble = "";
    if (!path) return this.decide({ do: "decline" });
    const { error, most } = await this.decide({ do: "folder", path });
    if (error) {
      if (error !== "over") this.trouble = say(`person.${error}`, this.lang);
      return undefined;
    }
    // Who picks a folder here for the chats wants them to work there. What they may already do stays.
    return !most || most === "own" ? this.decide({ do: "grant", level: "folder" }) : undefined;
  }

  close() {
    this.closed = true;
    this.able = false;
    this.now?.close();
  }
}
