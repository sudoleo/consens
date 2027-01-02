/**
 * What an answer waits for: a yes to a command, an address or the cloud computer, the person's
 * word on a question of the AI, or whether the work goes on that a reviewer
 * stopped (pause.mjs). One is open at a time, the others wait behind
 * it. Frames and activities are those of consens' own agent
 * (DelegationLoop.request_hold), so the page draws the same card.
 *
 * Whatever ends a question without a yes is a no.
 */
import { randomBytes } from "node:crypto";

import { heardWords } from "./spoken.mjs";

const TEXT = 4000;
const COMMAND = 20_000;
const REMEMBERED = 200;

/** Below what both provider programs were measured to hold a question open (docs/connect.md). */
export const HOLD_SECONDS = 2400;

/** Stands in `refused` for everything a project loads: whoever says no is not asked for its next address. */
const LOADS = "loads";
/** The same for the cloud computer. */
const CLOUD = "cloud";
/** A site with and without "www." is one to the person who allowed it. */
const sameSite = (one, other) => one.replace(/^www\./, "") === other.replace(/^www\./, "");

const cut = (value, limit) => {
  const text = typeof value === "string" ? value : "";
  return text.length > limit ? `${text.slice(0, limit - 1).toWellFormed()}…` : text;
};

export class Holds {
  /**
   * `show(hold, event)` puts it before the person, `remembered` is what this
   * chat was allowed for good and `remember` writes that down. `signed`: an
   * answer to the AI's own question needs a signature as well. `free` says
   * whether the person switched on Full auto for this chat, `offers` whether
   * they could do so from here. `where`: "copy" for a chat in its own copy of a
   * project, "back" for one that had one and "project" otherwise. What was allowed for good in one of them
   * does not hold in the other, although the folder is called the same.
   * `locked`: why this chat has no command outside the provider's sandbox right now, or "" (runs.mjs `lockOf`).
   */
  constructor({ show, remembered = () => ({}), remember = () => {}, free = () => false, offers = () => false, signed = false, readOnly = false, locked = () => "", seconds = HOLD_SECONDS, where = () => "project", onChange = () => {} }) {
    Object.assign(this, { show, remembered, remember, free, offers, signed, readOnly, locked, seconds, where, onChange });
    this.queue = [];
    this.open = null;
    this.refused = new Set();
    this.over = false;
  }

  /**
   * `{command, why, folder, outside, stays}`, `{host}` that a command wants to reach,
   * `{host, page: true}` the AI wants to read from, with `loads` one a project of the chat loads from,
   * `{cloud: {title, task}}`, an order for the person's cloud computer (cloud.mjs),
   * `{computer: true}`, whether the AI may use this computer itself (computer_leave.mjs),
   * `{command, inside: true}`, one that wants out of a sandbox its provider program cannot open,
   * `{question, options, multiple}`, or `{halt, seconds}` of a reviewer. `stays`: the command
   * goes on after the answer, so each start of it needs a yes of its own.
   * Resolves to `{action, text?, picked?, reason?}`, where only "continue" is a yes.
   * `withdrawn` is a promise for the provider program taking it back.
   */
  ask(request, withdrawn) {
    if (this.over) return Promise.resolve({ action: "over" });
    // Opened inside the sandbox it cannot leave it any more, whatever holds by now.
    if (request.inside) return Promise.resolve({ action: "deny", reason: this.locked() || "task" });
    const known = this.known(request);
    if (known) return Promise.resolve({ action: known, ...(known === "deny" && this.shut(request) ? { reason: this.locked() } : {}) });
    return new Promise((resolve) => {
      const entry = { request, resolve };
      withdrawn?.then(() => this.drop(entry, "over"));
      this.queue.push(entry);
      this.next();
    });
  }

  /**
   * What was decided for this chat or this answer already. A command is known
   * only letter by letter. Asked anew each time, so that Full auto ends with the
   * switch. A question of the AI and a reviewer's halt are never decided by it,
   * nor is the cloud computer: that yes has to reach consens, and with the
   * switch on the message brought it along (cloud.mjs). Whether the AI may use the
   * computer itself is a choice for all chats, so no switch of one of them makes it.
   */
  known({ command, folder = "", host, page, loads, stays, once, setup, cloud, computer }) {
    // A provider cannot turn the parent’s Full auto or a saved grant into extra rights for a reader.
    if (this.readOnly && (command !== undefined || host !== undefined || cloud || computer)) return "deny";
    if (this.shut({ command, once, setup })) return "deny";
    // The branch and the destination of a merge each need the person’s own yes.
    if (computer || once || setup) return "";
    if (cloud) return this.clouded ? "continue" : this.refused.has(CLOUD) ? "deny" : "";
    if ((command !== undefined || host !== undefined) && this.free()) return "continue";
    if (stays) return "";
    const { commands = [], hosts = [], pages = [], loads: all = false } = this.remembered();
    if (command !== undefined) return commands.some((entry) => entry.command === command && entry.folder === folder && (entry.where || "project") === this.where()) ? "continue" : "";
    if (host === undefined) return "";
    if (loads && all) return "continue";
    if (page ? pages.some((other) => sameSite(other, host)) : hosts.includes(host)) return "continue";
    return this.refused.has(loads ? LOADS : host) ? "deny" : "";
  }

  /** No yes to one command opens what is locked. */
  shut({ command, once, setup }) { return command !== undefined && !once && !setup && !this.readOnly && Boolean(this.locked()); }

  /** Full auto was switched on: what waits for a yes has it. */
  settle() {
    if (this.open && this.known(this.open.request) === "continue") this.drop(this.open, "continue");
  }

  next() {
    while (!this.open && this.queue.length) {
      const entry = this.queue.shift();
      const known = this.known(entry.request);
      if (known) {
        entry.resolve({ action: known, ...(known === "deny" && this.shut(entry.request) ? { reason: this.locked() } : {}) });
        continue;
      }
      const { command, why, folder, outside, stays, once, target, setup, host, page, loads, question, options = [], multiple, halt, cloud, computer, seconds = this.seconds } = entry.request;
      const asks = question !== undefined;
      // Cut, it would no longer be what runs, and nobody can judge what they do not see.
      if (command !== undefined && command.length > COMMAND) {
        entry.resolve({ action: "deny", reason: "long" });
        continue;
      }
      entry.hold = {
        id: randomBytes(6).toString("hex"), at: new Date().toISOString(), timeout_seconds: seconds, kind: asks ? "ask" : "access", proof: asks || halt || cloud ? this.signed : true,
        ...(halt || (asks ? { ask: "choice", request: cut(question, TEXT), choices: options.map(({ label }) => cut(label, 200)), options: options.map(({ label, description }) => ({ label: cut(label, 200), description: cut(description, 1000) })), multiple: multiple === true }
          : cloud ? { access: { kind: "cloud", title: cut(cloud.title, 200), task: cut(cloud.task, TEXT) } }
          : computer ? { access: { kind: "computer" } }
          : { ...(!once && !setup && this.offers() ? { auto: true } : {}), access: host === undefined ? { kind: "command", command, why: cut(why, 500), folder: outside ? "" : cut(folder, 500), ...(outside ? { outside } : {}), ...(stays ? { stays } : {}), ...(once ? { once, ...(target ? { target } : {}) } : {}), ...(setup ? { setup: true } : {}) } : { kind: "network", host: cut(host, 300), ...(page ? { page } : {}), ...(loads ? { loads, whole: true } : {}) } })),
      };
      entry.timer = setTimeout(() => this.drop(entry, "timeout"), seconds * 1000);
      entry.timer.unref();
      this.open = entry;
      this.show(entry.hold, { state: "waiting", ...said(entry.hold) });
      this.onChange();
    }
  }

  get hold() { return this.open?.hold || null; }

  /** Where the open command wants to run, also outside. Only for the person at the computer. */
  get folder() { return this.open?.request.folder || ""; }

  /**
   * What a person said. Returns "" or why it does not count: "over", or
   * "invalid" when it is no answer to this question.
   */
  decide(id, { action: given, choice, choices, text = "", dictated }) {
    let action = given;
    const entry = this.open;
    if (!entry || entry.hold.id !== id) return "over";
    const { kind, multiple, choices: offered = [], access } = entry.hold;
    // A no needs no signature, so nothing said with it may reach the AI.
    const words = action === "steer" && typeof text === "string" ? text.trim().slice(0, TEXT) : "";
    let picked;
    if (action === "choose" && kind === "ask") {
      picked = multiple && Array.isArray(choices) ? [...new Set(choices)] : [choice];
      if (!picked.length || !picked.every((index) => Number.isInteger(index) && index >= 0 && index < offered.length)) return "invalid";
    } else if (action === "steer") {
      if (!words) return "invalid";
    } else if (action !== "deny" && !(entry.request.halt && action === "continue") && !(kind === "access" && (action === "continue" || (action === "always" && (access.kind === "command" || access.page))))) return "invalid";
    const { command, folder = "", host, page, loads, stays, once, setup, cloud } = entry.request;
    // A window from before still offers it. This one time is what it can mean here.
    if (action === "always" && (stays || once)) action = "continue";
    if (action === "always" && setup) setup.always();
    else if (action === "always" && command !== undefined) this.remember({ commands: [...this.remembered().commands || [], { command, folder, where: this.where() }].slice(-REMEMBERED) });
    // "always" is for whatever the project loads (`whole`); a page that does not know that yet sends "continue" and means this address.
    if (loads && action === "always") this.remember({ loads: true });
    else if (["continue", "always"].includes(action) && host !== undefined) {
      const list = page ? "pages" : "hosts";
      this.remember({ [list]: [...this.remembered()[list] || [], host].slice(-REMEMBERED) });
    }
    if (cloud) {
      if (action === "continue") {
        this.clouded = true;
        this.remember({ cloud: true });
      } else this.refused.add(CLOUD);
    }
    // The programs try an address again and again. One no is enough for this answer.
    if (["deny", "steer"].includes(action) && host !== undefined) this.refused.add(loads ? LOADS : host);
    this.drop(entry, action, { ...(words ? { text: heardWords(words, dictated === true) } : {}), ...(picked ? { picked } : {}) });
    return "";
  }

  drop(entry, action, more = {}) {
    clearTimeout(entry.timer);
    this.queue = this.queue.filter((other) => other !== entry);
    entry.resolve({ action: action === "always" ? "continue" : action, ...more });
    if (this.open !== entry) return;
    this.open = null;
    const { hold } = entry;
    // A no to the work itself is a Stop, in the words of consens' own agent.
    this.show(null, { id: hold.id, state: entry.request.halt && action === "deny" ? "stop" : action, ...(more.picked ? { choice: more.picked.map((index) => hold.choices[index]).join(", ") } : {}) });
    this.onChange();
    this.next();
  }

  /** The answer ends. Whoever still waits gets a no. `stopped` by the person: that decides a halt as well. */
  close(state = "over", stopped = false) {
    this.over = true;
    const waiting = this.queue;
    this.queue = [];
    for (const entry of waiting) entry.resolve({ action: state });
    if (this.open) this.drop(this.open, stopped && this.open.request.halt ? "deny" : state);
  }
}

/** What stays in the turn of a question. */
const said = ({ kind, access, ask, request, choices, reviewer, reason, entry }) => (reason ? { halt: kind, reviewer, reason, entry } : kind === "ask" ? { halt: kind, ask, request, choices }
  : access.kind === "cloud" ? { halt: kind, access: { kind: "cloud", title: access.title } }
  : { halt: kind, access: access.kind === "command" ? { kind: "command", command: cut(access.command, 2000), folder: access.folder, ...(access.outside ? { outside: true } : {}), ...(access.stays ? { stays: true } : {}) } : access });
