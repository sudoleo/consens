/** The commands `access`, `folder`, `tools`, `asks` and `devices`: everything the window of the desktop app asks, for whoever has only a terminal. */
import os from "node:os";
import path from "node:path";

import { accessOf } from "./app.mjs";
import { appSetUp, taken, tell } from "./control.mjs";
import { plainAddress, readDevice } from "./pair.mjs";
import { besides, decideHere, onlyLess } from "./person.mjs";
import { CATALOG } from "./providers/catalog.mjs";
import { say } from "./text.mjs";

const LEVELS = { 1: "all", 2: "folder", 3: "own" };
const YES = /^\s*(j|ja|y|yes)\s*$/i;
const NO = /^\s*(n|nein|no)\s*$/i;
const ALWAYS = /^\s*(i|immer|a|always)\s*$/i;

/** What somebody types or drags into the terminal, as a path. */
export function typedPath(given, { cwd = process.cwd(), home = os.homedir(), platform = process.platform } = {}) {
  let typed = String(given || "").trim();
  const quoted = /^(["'])(.*)\1$/.exec(typed);
  if (quoted) [, , typed] = quoted;
  else if (platform !== "win32") typed = typed.replace(/\\(.)/g, "$1");
  if (!typed) return "";
  return path.resolve(cwd, typed.replace(/^~(?=$|[/\\])/, () => home));
}

export class Terminal {
  /** `say(key, values)` prints, `ask(question)` resolves to null where nobody can answer. */
  constructor({ paths, lang, print, ask = async () => null, command, home, cwd }) {
    Object.assign(this, { paths, lang, print, ask, command, home, cwd });
  }

  say(key, values = {}) { this.print(this.text(key, values)); }

  text(key, values = {}) { return say(key, this.lang, { command: this.command, ...values }); }

  /** The running program decides. Where there is the desktop app, its window decides everything but a no, also while it does not run. Without either the file is written here. */
  async tell(request) {
    const device = readDevice(this.paths);
    if (!device) {
      this.say("unpaired");
      return null;
    }
    const live = await tell(this.paths, `person ${JSON.stringify(request)}`, { timeout: 20_000 });
    if (live?.folders) return live;
    if (live) {
      this.say("access.old");
      return null;
    }
    if (await taken(this.paths)) {
      this.say("access.silent");
      return null;
    }
    const access = accessOf(this.paths, device, { home: this.home });
    const error = appSetUp(this.paths) && (request.do === "ask" || !onlyLess(request, access.most)) ? "window" : await decideHere({ access, paths: this.paths }, request);
    return { ...access.local(), ...besides({ access, paths: this.paths }, request), holds: [], error };
  }

  /** Says why something did not work. Returns whether it did. */
  well({ error }) {
    if (error) this.say(`person.${error}`);
    return !error;
  }

  async access([level]) {
    let wanted = level;
    const device = readDevice(this.paths);
    const now = wanted === undefined || wanted === "all" ? await this.tell({ do: "show" }) : null;
    if ((wanted === undefined || wanted === "all") && !now) return 1;
    if (wanted === undefined) {
      this.print(plainAddress(device?.account));
      this.say("access.now", { level: this.text(`level.${now.most || "none"}`) });
      const answer = await this.ask(this.text("access.question"));
      if (answer === null) return 1;
      if (!answer.trim()) {
        this.say("cancelled");
        return now.question !== "access" || await this.tell({ do: "decline" }) ? 0 : 1;
      }
      wanted = LEVELS[answer.trim()];
    }
    if (!Object.values(LEVELS).includes(wanted)) {
      this.say("access.usage");
      return 2;
    }
    const whole = wanted === "all";
    if (whole && (now.window || appSetUp(this.paths))) {
      this.say("person.window");
      return 1;
    }
    if (whole) this.print(plainAddress(device?.account));
    if (whole && !YES.test(await this.ask(this.text("access.confirm_all")))) {
      this.say("cancelled");
      return 1;
    }
    if (readDevice(this.paths)?.token !== device?.token) return 1;
    const done = await this.tell({ do: "grant", level: wanted, device: device?.id, confirmed: whole, ...(whole && { consent: 2 }) });
    if (!done || !this.well(done)) return 1;
    if (whole && done.full_auto !== true) {
      this.say("access.unconfirmed");
      return 1;
    }
    this.say("access.now", { level: this.text(`level.${wanted}`) });
    if (wanted === "folder" && !done.folders.length) this.say("folder.hint");
    return 0;
  }

  async folder([first, ...more]) {
    if (first === "remove") return this.remove("folders", "remove", more[0]);
    const now = await this.tell({ do: "show" });
    if (!now) return 1;
    let given = [first, ...more].filter(Boolean).join(" ");
    if (!given) {
      this.list("folder", now.folders.map((folder) => folder.path));
      given = await this.ask(this.text("folder.question"));
      if (given === null) return 1;
    }
    const wanted = typedPath(given, { cwd: this.cwd });
    if (!wanted) {
      this.say("cancelled");
      return now.question !== "folder" || await this.tell({ do: "decline" }) ? 0 : 1;
    }
    const done = await this.tell({ do: "folder", path: wanted });
    if (!done || !this.well(done)) return 1;
    this.say("folder.added", { folder: done.folders[0].path });
    if (!["folder", "all"].includes(done.most)) this.say("folder.level");
    return 0;
  }

  /** The person's own skills and servers. A number is the place in the list, a yes always for one of them. */
  async tools([what, number]) {
    if (what !== undefined && !["on", "off"].includes(what)) {
      this.say("tools.usage");
      return 2;
    }
    const now = await this.tell({ do: "tools" });
    if (!now) return 1;
    if (!now.tools) {
      this.say("access.old");
      return 1;
    }
    if (!what) {
      if (!now.tools.length) this.say("tools.none");
      now.tools.forEach((tool, index) => this.print(`  ${String(index + 1).padStart(3)}  ${this.text(tool.on ? "tools.on" : tool.changed ? "tools.changed" : "tools.off")}  ${tool.name}  (${this.origin(tool)})`));
      if (now.tools.length) this.say("tools.usage");
      if (now.most !== "all") this.say("tools.level");
      return 0;
    }
    const tool = now.tools[Number(number) - 1];
    if (!tool) {
      this.say("tools.usage");
      return 2;
    }
    if (what === "off") return this.settle({ do: "disable", id: tool.id }, "tools.is_off", tool);
    if (now.most !== "all") {
      this.say("tools.level");
      return 1;
    }
    // With the desktop app the yes is given in its window.
    if (now.window || appSetUp(this.paths)) return this.settle({ do: "ask", what: "tool", ids: [tool.id] }, "tools.window", tool);
    return await this.putTool(tool) === null ? 1 : 0;
  }

  async settle(request, key, { name }) {
    const done = await this.tell(request);
    if (!done || !this.well(done)) return 1;
    this.say(key, { name });
    return 0;
  }

  origin({ kind, source, place, only }) {
    return [this.text(`tools.${kind}`), { claude: "Claude Code", codex: "Codex" }[source], place, only && this.text("tools.only", { name: CATALOG[only].name })].filter(Boolean).join(", ");
  }

  /** What a yes lets happen, and the yes. Resolves to null where nobody can answer. */
  async putTool(tool) {
    this.say(`tools.ask_${tool.kind}`, { name: tool.name, origin: this.origin(tool), text: tool.text.split("\n").map((line) => `    ${line}`).join("\n") });
    if (tool.given.length) this.say("tools.given", { names: tool.given.join(", ") });
    const answer = await this.ask(this.text("tools.yes"));
    if (answer === null) return null;
    if (!YES.test(answer)) {
      this.say("cancelled");
      return false;
    }
    return await this.settle({ do: "enable", id: tool.id, print: tool.print }, "tools.is_on", tool) === 0;
  }

  async devices([first, number]) {
    if (first === "remove") return this.remove("devices", "forget", number);
    const now = await this.tell({ do: "show" });
    if (!now) return 1;
    this.list("devices", now.devices.map(({ name }) => name));
    if (now.waiting.length) this.say("devices.waiting");
    return 0;
  }

  list(key, rows) {
    if (!rows.length) this.say(`${key}.none`);
    rows.forEach((row, index) => this.print(`  ${index + 1}  ${row}`));
    if (rows.length) this.say(`${key}.remove`);
  }

  async remove(list, what, number) {
    const now = await this.tell({ do: "show" });
    if (!now) return 1;
    const entry = now[list][Number(number) - 1];
    if (!entry) {
      this.say(`${list === "folders" ? "folder" : list}.remove`);
      return 2;
    }
    const done = await this.tell({ do: what, id: entry.id });
    if (!done || !this.well(done)) return 1;
    this.say("person.removed", { name: entry.path || entry.name });
    return 0;
  }

  /** Every open question, one after the other, until none is left that was not put here already. */
  async asks() {
    const put = new Set();
    for (;;) {
      const now = await this.tell({ do: "show" });
      if (!now) return 1;
      const question = now.question && !put.has(now.question) ? now.question : "";
      const device = now.waiting.find(({ id }) => !put.has(id));
      const open = now.holds.find(({ hold }) => !put.has(hold.id));
      if (!question && !device && !open) {
        this.say(put.size ? "asks.done" : "asks.none");
        return 0;
      }
      if (now.window && !put.size) this.say("asks.window");
      put.add(question || device?.id || open.hold.id);
      if (question === "commands") {
        this.say("commands.window");
        continue;
      }
      if (question === "tool") {
        const said = now.window ? this.say("tools.window", now.tool) : await this.putTool(now.tool);
        if (said === null) return 1;
        if (said === false) await this.tell({ do: "decline" });
        continue;
      }
      if (question) {
        if (await this[question]([])) return 1;
        continue;
      }
      const answer = device ? await this.ask(this.text("asks.device", device)) : await this.put(open);
      if (answer === null) return 1;
      const access = !device && open.hold.access;
      if ((access?.setup && !/^[123]$/.test(answer.trim())) || (access?.once && !/^[12]$/.test(answer.trim()))) {
        put.delete(open.hold.id);
        continue;
      }
      if (!answer.trim()) continue;
      const done = await this.tell(device ? { do: YES.test(answer) ? "approve" : "decline", id: device.id }
        : { do: "decide", chat: open.chat, request: open.request, id: open.hold.id, ...decision(open.hold, answer) });
      if (!done) return 1;
      if (this.well(done)) this.say("asks.passed");
      // An answer that was none, such as a number that is not there: once more.
      else if (done.error === "invalid") put.delete(open?.hold.id);
    }
  }

  put({ provider, title, hold: { kind, access, request, options, multiple } }) {
    const values = { name: CATALOG[provider].name, chat: title ? ` („${title}“)` : "" };
    if (kind === "ask") {
      this.say("asks.question", { ...values, request });
      options.forEach(({ label, description }, index) => this.print(`  ${index + 1}  ${label}${description ? `: ${description}` : ""}`));
      return this.ask(this.text(multiple ? "asks.numbers" : "asks.number"));
    }
    if (access.kind === "network") return this.ask(this.text(access.loads ? "asks.loads" : access.page ? "asks.page" : "asks.network", { ...values, host: access.host }));
    if (access.once) return this.ask(this.text("asks.merge", { ...values, text: access.command, target: access.target }));
    if (access.setup) return this.ask(this.text("asks.setup", { ...values, folder: access.folder, text: access.command }));
    this.say("asks.command", { ...values, text: access.command.split("\n").map((line) => `    ${line}`).join("\n") });
    if (access.folder) this.say("asks.folder", { folder: access.folder });
    if (access.why) this.say("asks.why", { why: access.why });
    return this.ask(this.text("asks.allow"));
  }
}

/** The words typed after a question as the answer the program knows. Anything else is a no with these words as the reason. */
function decision({ kind, access, multiple }, answer) {
  if (access?.once) return { action: answer.trim() === "1" ? "continue" : "deny" };
  if (access?.setup) return { action: { 1: "continue", 2: "always", 3: "deny" }[answer.trim()] };
  if (kind === "ask" && /^[\d\s,]+$/.test(answer)) {
    const numbers = answer.split(/[\s,]+/).filter(Boolean).map((number) => Number(number) - 1);
    return multiple ? { action: "choose", choices: numbers } : { action: "choose", choice: numbers.length === 1 ? numbers[0] : -1 };
  }
  if (kind !== "ask" && YES.test(answer)) return { action: access?.whole ? "always" : "continue" };
  if (access?.kind === "command" && ALWAYS.test(answer)) return { action: "always" };
  return NO.test(answer) ? { action: "deny" } : { action: "steer", text: answer.trim() };
}
