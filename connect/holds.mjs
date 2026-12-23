/**
 * What an answer waits for: a yes to a command or an address, the person's
 * word on a question of the AI, or whether the work goes on that a reviewer
 * stopped (pause.mjs). One is open at a time, the others wait behind
 * it. Frames and activities are those of consens' own agent
 * (DelegationLoop.request_hold), so the page draws the same card.
 *
 * Whatever ends a question without a yes is a no.
 */
import { randomBytes } from "node:crypto";

const TEXT = 4000;
const COMMAND = 20_000;
const REMEMBERED = 200;

/** Below what both provider programs were measured to hold a question open (docs/connect.md). */
export const HOLD_SECONDS = 2400;

const cut = (value, limit) => {
  const text = typeof value === "string" ? value : "";
  return text.length > limit ? `${text.slice(0, limit - 1).toWellFormed()}…` : text;
};

export class Holds {
  /**
   * `show(hold, event)` puts it before the person, `remembered` is what this
   * chat was allowed for good and `remember` writes that down. `signed`: an
   * answer to the AI's own question needs a signature as well.
   */
  constructor({ show, remembered = () => ({}), remember = () => {}, signed = false, seconds = HOLD_SECONDS, onChange = () => {} }) {
    Object.assign(this, { show, remembered, remember, signed, seconds, onChange });
    this.queue = [];
    this.open = null;
    this.refused = new Set();
    this.over = false;
  }

  /**
   * `{command, why, folder, outside, stays}`, `{host}` that a command wants to reach,
   * `{host, page: true}` the AI wants to read from, with `loads` one its own page loads from,
   * `{question, options, multiple}`, or `{halt, seconds}` of a reviewer. `stays`: the command
   * goes on after the answer, so each start of it needs a yes of its own.
   * Resolves to `{action, text?, picked?}`, where only "continue" is a yes.
   * `withdrawn` is a promise for the provider program taking it back.
   */
  ask(request, withdrawn) {
    if (this.over) return Promise.resolve({ action: "over" });
    const known = this.known(request);
    if (known) return Promise.resolve({ action: known });
    return new Promise((resolve) => {
      const entry = { request, resolve };
      withdrawn?.then(() => this.drop(entry, "over"));
      this.queue.push(entry);
      this.next();
    });
  }

  /** What was decided for this chat or this answer already. A command is known only letter by letter. */
  known({ command, folder = "", host, page, stays }) {
    if (stays) return "";
    const { commands = [], hosts = [], pages = [] } = this.remembered();
    if (command !== undefined) return commands.some((entry) => entry.command === command && entry.folder === folder) ? "continue" : "";
    if (host !== undefined) return (page ? pages : hosts).includes(host) ? "continue" : this.refused.has(host) ? "deny" : "";
    return "";
  }

  next() {
    while (!this.open && this.queue.length) {
      const entry = this.queue.shift();
      const known = this.known(entry.request);
      if (known) {
        entry.resolve({ action: known });
        continue;
      }
      const { command, why, folder, outside, stays, host, page, loads, question, options = [], multiple, halt, seconds = this.seconds } = entry.request;
      const asks = question !== undefined;
      // Cut, it would no longer be what runs, and nobody can judge what they do not see.
      if (command !== undefined && command.length > COMMAND) {
        entry.resolve({ action: "deny", text: "This command is too long to be shown to the person. Put it into a script in the working folder." });
        continue;
      }
      entry.hold = {
        id: randomBytes(6).toString("hex"), at: new Date().toISOString(), timeout_seconds: seconds, kind: asks ? "ask" : "access", proof: asks || halt ? this.signed : true,
        ...(halt || (asks ? { ask: "choice", request: cut(question, TEXT), choices: options.map(({ label }) => cut(label, 200)), options: options.map(({ label, description }) => ({ label: cut(label, 200), description: cut(description, 1000) })), multiple: multiple === true }
          : { access: host === undefined ? { kind: "command", command, why: cut(why, 500), folder: outside ? "" : cut(folder, 500), ...(outside ? { outside } : {}), ...(stays ? { stays } : {}) } : { kind: "network", host: cut(host, 300), ...(page ? { page } : {}), ...(loads ? { loads } : {}) } })),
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
  decide(id, { action: given, choice, choices, text = "" }) {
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
    const { command, folder = "", host, page, stays } = entry.request;
    // A window from before still offers it. This one time is what it can mean here.
    if (action === "always" && stays) action = "continue";
    if (action === "always" && command !== undefined) this.remember({ commands: [...this.remembered().commands || [], { command, folder }].slice(-REMEMBERED) });
    if (["continue", "always"].includes(action) && host !== undefined) {
      const list = page ? "pages" : "hosts";
      this.remember({ [list]: [...this.remembered()[list] || [], host].slice(-REMEMBERED) });
    }
    // The programs try an address again and again. One no is enough for this answer.
    if (["deny", "steer"].includes(action) && host !== undefined) this.refused.add(host);
    this.drop(entry, action, { ...(words ? { text: words } : {}), ...(picked ? { picked } : {}) });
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
  : { halt: kind, access: access.kind === "command" ? { kind: "command", command: cut(access.command, 2000), folder: access.folder, ...(access.outside ? { outside: true } : {}), ...(access.stays ? { stays: true } : {}) } : access });
