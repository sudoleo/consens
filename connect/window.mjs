/**
 * The questions of the page as small windows of the Mac, for whoever connected
 * in the terminal and has no desktop app (desktop/, which has windows of its
 * own): how far the chats may go, a folder, a browser that waits. Whoever
 * clicked on the page looks for something to click here, not for a command to
 * type. The terminal answers the same questions; whichever comes first counts.
 *
 * A script every Mac can run shows them. The window lies above the others and
 * leaves the keyboard where it is, and neither Enter nor a click it opened
 * under gives a yes: nothing is chosen in advance, and an answer within
 * `SURE` seconds shows the question again.
 */
import { execFile } from "node:child_process";

import { LABEL } from "./service.mjs";
import { language, say } from "./text.mjs";

const SURE = 0.6;
/** How often it looks whether the question behind an open window is still one. */
const LOOK = 15_000;

const SCRIPT = `
ObjC.import("AppKit");
function run(given) {
  const { title, text, buttons, folder, sure } = JSON.parse(given[0]);
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1);
  // Without the program that asked, a click here would lead nowhere.
  ObjC.bindFunction("getppid", ["int", []]);
  ObjC.registerSubclass({ name: "Left", methods: { "look:": { types: ["void", ["id"]], implementation() { if ($.getppid() === 1) $.exit(0); } } } });
  const timer = $.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(2, $.Left.alloc.init, "look:", $(), true);
  $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSRunLoopCommonModes);
  const pick = () => {
    const panel = $.NSOpenPanel.openPanel;
    Object.assign(panel, { canChooseFiles: false, canChooseDirectories: true, allowsMultipleSelection: false, canCreateDirectories: true, message: folder.text, prompt: folder.button });
    panel.directoryURL = $.NSURL.fileURLWithPath($.NSHomeDirectory());
    panel.level = 8;
    return Number(panel.runModal) === 1 ? ObjC.unwrap(panel.URL.path) : "";
  };
  if (!buttons) return JSON.stringify({ path: pick() });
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
    return JSON.stringify(folder && button === 0 ? { button, path: pick() } : { button });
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
export const hasScreen = (env = process.env, platform = process.platform) => platform === "darwin" && env.XPC_SERVICE_NAME === LABEL;

export class Windows {
  /** `decide` is App.person, `access` says what is open. */
  constructor({ access, decide, log = () => {}, lang = language(), open = show }) {
    Object.assign(this, { access, decide, log, lang, open });
    /** Whether a question opens one. When that failed, the page names the command instead. */
    this.able = true;
    this.now = null;
    /** Why the folder chosen last could not be taken. */
    this.trouble = "";
  }

  text(key, values) { return say(`window.${key}`, this.lang, values); }

  /** What is open now: the question of the page before the browsers that wait. */
  get next() {
    const { question, waiting: [browser] } = this.access.local();
    if (question === "access" || question === "folder") return { key: question, what: question };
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
    } else if (this.able && this.next) this.put(this.next);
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
    if (what === "whole") return { title: this.text("confirm_all") + "?", text: this.text("whole"), buttons: [this.text("keep"), this.text("confirm_all")] };
    if (what === "device") return { title: this.text("device"), text: this.text("device_text", browser), buttons: [allow, this.text("deny")] };
    return { title: this.text("access"), text: this.text("access_text"), folder, buttons: [this.text("folders"), this.text("all"), this.text("keep")] };
  }

  async answer(what, browser, { button, path }) {
    if (what === "device") return this.decide({ do: button === 0 ? "approve" : "decline", id: browser.id });
    if (what === "access" && button === 1) {
      const question = this.access.question;
      if (!question || !this.isOpen("access")) return;
      const { said, close } = this.open(this.words("whole"));
      this.now = { key: "access", close };
      const answer = await said;
      if (this.access.question !== question || !this.isOpen("access")) return;
      return this.decide(answer?.button === 1 ? { do: "grant", level: "all", confirmed: true } : { do: "decline" });
    }
    this.trouble = "";
    if (!path) return this.decide({ do: "decline" });
    const { error, most } = await this.decide({ do: "folder", path });
    if (error) {
      if (error !== "over") this.trouble = say(`person.${error}`, this.lang);
      return undefined;
    }
    // Who picks a folder here for the chats wants them to work there. What they may already do stays.
    if (most === "all") return what === "access" ? this.decide({ do: "decline" }) : undefined;
    return what === "access" || !most || most === "own" ? this.decide({ do: "grant", level: "folder" }) : undefined;
  }

  close() {
    this.able = false;
    this.now?.close();
  }
}
