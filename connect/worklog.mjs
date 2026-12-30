/**
 * What the AI did for an answer, as the provider program reported it, for the
 * reviewer who is to read the work as well. This program writes it, never the
 * AI. It lives only as long as the answer and its check, in memory, and goes
 * to the chosen provider alone. Keys and passwords are taken out as it is
 * written, so that nothing after this file ever sees them.
 */
import os from "node:os";
import path from "node:path";

import { lineDiff, places } from "./diff.mjs";
import { TOOLS } from "./frames.mjs";
import { onlyLooks } from "./quiet.mjs";
import { cleanUrl, holdsKeys, namesKeyFile, withoutSecrets } from "./secrets.mjs";
import { agentSender, heardWords } from "./spoken.mjs";
import { shownPath, slashed } from "./text.mjs";

const ENTRY_CHARS = 12_000;
const LOG_CHARS = 300_000;
const MAX_ENTRIES = 2000;
/** One check at the end: how much of the work it gets, and how short an entry may become for that. */
const AT_THE_END = 60_000;
const TIERS = [4000, 1500, 500, 160];
const KEPT_BACK = "[left out: this file is there to hold keys]";
const WHOLE_FILE = 400_000;
const TOO_MUCH = "[changed, the lines are not shown]";

/** Beginning and end say most: what it is about and how it went. */
export function shortened(text, limit) {
  if (text.length <= limit) return text;
  const head = Math.ceil(limit * 0.4);
  return `${text.slice(0, head).toWellFormed()}\n[… ${text.length - limit} characters left out …]\n${text.slice(head - limit).toWellFormed()}`;
}

const signed = ([sign, line]) => (sign === "@" ? `@@ line ${line.split(" ")[1]}` : sign + line);

/** Only what changed, with a few lines around it: where that cannot be told, nothing of the file is passed on as new. */
function changedLines({ was, text, hunks }) {
  if (hunks) return hunks.flatMap(({ start, marked }) => [`@@ line ${start}`, ...marked]).join("\n");
  if (text === null) return "";
  if (was !== null) {
    const lines = typeof was === "string" && was.length + text.length < WHOLE_FILE ? lineDiff(was, text, { exact: true }) : null;
    return lines ? places(lines, ENTRY_CHARS * 2).lines.map(signed).join("\n") : TOO_MUCH;
  }
  return text.slice(0, WHOLE_FILE).split(/\r?\n/).map((line) => `+${line}`).join("\n");
}

const plain = (text) => String(text).replace(/\s+/g, " ").trim().toLowerCase();
/** Whether `words` stand in `text`, however they are broken into lines. */
export const says = (text, words) => Boolean(text) && Boolean(plain(words)) && plain(text).includes(plain(words));

/** Where a copied line stands among changed ones, a new one before one that was there or is gone: `{ code, line?, before? }`, empty when it stands nowhere. Behind a part that was left out nobody knows the numbers. */
export function lineOf(lines, code) {
  const wanted = plain(code).replace(/^[+-] ?/, "");
  if (wanted.length < 3) return {};
  let at = lines.startsWith("@@") ? 0 : 1;
  const found = new Map();
  for (const text of lines.split("\n")) {
    const [, start] = /^@@ line (\d+)$/.exec(text) || [];
    if (start || text.startsWith("[… ")) {
      at = Number(start || 0);
      continue;
    }
    const [sign, words] = [text[0], text.slice(1)];
    const exact = plain(words) === wanted;
    const rank = (exact ? 0 : 3) + "+ -".indexOf(sign);
    if ((exact || plain(words).includes(wanted)) && !found.has(rank)) found.set(rank, { code: words.trim(), ...(at ? { line: at } : {}), ...(sign === "-" ? { before: true } : {}) });
    if (at && sign !== "-") at += 1;
  }
  return found.get(Math.min(...found.keys())) || {};
}

/**
 * Finds a folder in any text. Windows does not care for the case, and the same
 * place is written with either slash, doubled in JSON and as `/c/…` in the
 * shell Claude Code uses there.
 */
function everywhere(folder, paths) {
  const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (paths.sep !== "\\") return new RegExp(literal(folder), "g");
  const [first, ...rest] = folder.split(/[\\/]+/).filter(Boolean);
  const [, drive] = /^([a-z]):$/i.exec(first) || [];
  return new RegExp([drive ? `(?:\\b${drive}:|(?<![\\w.])(?:/mnt|/cygdrive)?/${drive}(?=/))` : `[\\\\/]{2,}${literal(first)}`, ...rest.map(literal)].join("[\\\\/]+"), "gi");
}

/** Those that stood under words between two steps, as an answer names them (shown.mjs). */
/** Not those that no longer hold (show_tool.mjs): whoever reads this would pass them on as valid. */
export const namedPictures = (pictures = []) => pictures.filter(({ outdated }) => !outdated).map(({ id, title }) => ` ![${title || ""}](picture:${id.slice(0, 12)})`).join("");

export class WorkLog {
  /** `paths`: how this system writes a path. */
  constructor({ folder, home = os.homedir(), paths = path }) {
    this.folder = folder;
    this.paths = paths;
    /** Where the person's things lie says who they are, and helps no check. */
    this.hidden = [[folder, "."], [home, "~"]].filter(([from]) => from && from !== paths.parse(from).root).map(([from, to]) => [everywhere(from, paths), to]);
    this.entries = [];
    this.tools = new Map();
    this.thoughts = new Map();
    this.chars = 0;
  }

  clean(text, limit = ENTRY_CHARS) {
    let shown = String(text ?? "").slice(0, WHOLE_FILE);
    for (const [from, to] of this.hidden) shown = shown.replaceAll(from, to);
    // What is over the limit still counts for the size, so that a long answer does not fill the memory.
    const kept = shortened(withoutSecrets(shown), this.chars > LOG_CHARS ? TIERS.at(-1) : limit);
    this.chars += kept.length;
    return kept;
  }

  name(file) {
    return shownPath(this.folder, file, this.paths) || ".";
  }

  push(entry) {
    if (this.entries.length >= MAX_ENTRIES) return entry;
    entry.number = this.entries.length + 1;
    this.entries.push(entry);
    return entry;
  }

  /** What a saved turn shows of its work: for an answer whose provider program is long gone. `said`: also its words in between. */
  static of(turn, folder, { said = false } = {}) {
    const log = new WorkLog({ folder });
    for (const { kind, id, name, status, text, items, from_user: added, dictated, from_chat: chat, from_agent, from_helper, pictures, command, output, exit_code, queries, sources, host, server, tool, path: file, action, target, page, url } of turn.agent_activity) {
      const what = Object.keys(TOOLS).find((one) => TOOLS[one] === name);
      if (added) log.add({ k: "note", text: heardWords(text, dictated) });
      else if (chat) log.add({ k: "letter", text: chat.text || text });
      else if (from_agent) log.add({ k: "note", text, from_agent, from_helper });
      else if (said && kind === "progress" && (text || pictures?.length) && /\/note(?:-|$)/.test(id)) log.add({ k: "aside", text: `${text || ""}${namedPictures(pictures)}` });
      else if (name === "update_plan") log.add({ k: "plan", items });
      else if (kind === "tool" && what && !(what === "own" && !tool)) log.add({ k: "tool", id, name: what, state: status === "cancelled" ? "failed" : status, command, output, exit_code, query: queries?.join(", "), url: sources?.[0]?.url || host, server, tool, path: file, ...(["browse", "simulate", "operate"].includes(what) ? { action, target, url, output: page } : {}) });
    }
    return log;
  }

  /**
   * Every event of the provider program (providers/*.mjs) comes by here, also
   * those of a helper with its number (`helper`). Several work at the same
   * time, so nothing of one may be taken for another's.
   */
  add(event) {
    if (event.k === "tool") this.tool(event);
    else if (event.k === "wrote") this.wrote(event);
    else if (event.k === "helper") this.helped(event);
    else if (event.k === "plan" && Array.isArray(event.items)) {
      const completed = event.items.filter((item) => item?.status === "completed").map((item) => this.clean(item.content, 200));
      if (completed.length) this.push({ kind: "step", completed });
    } else if (event.k === "aside") this.push({ kind: "step", said: this.clean(event.text) });
    else if (event.k === "note" && event.from_agent) this.app(`${agentSender(event.from_helper)} wrote: ${this.clean(event.text)}`);
    else if (event.k === "note") this.push({ kind: "user", user_added: this.clean(event.text) });
    else if (event.k === "letter") this.push({ kind: "app", app: `The agent of another chat wrote, not the user: ${this.clean(event.text)}` });
    else if (event.k === "reasoning") this.thought(event);
  }

  /** What this app did to the work in between. */
  app(text) {
    this.push({ kind: "app", app: text });
  }

  thought({ id, text }) {
    let entry = this.thoughts.get(id);
    if (!entry) {
      entry = this.push({ kind: "step", thought: "", raw: "" });
      this.thoughts.set(id, entry);
    }
    if (entry.raw.length < ENTRY_CHARS) entry.raw += text;
    // Only its size counts until somebody reads it (`think`).
    entry.thought = entry.raw;
  }

  /** It comes in pieces, and what has to go may be spread over several: so it is cleaned as a whole, right before it is read. */
  think(entry) {
    // Cut off in the middle, a path or a key would not be known as one.
    const whole = entry.raw.length < ENTRY_CHARS ? entry.raw : entry.raw.replace(/\S*$/, "");
    entry.thought = this.clean(whole);
  }

  /** What a helper was told, or what the agent got back from it. */
  helped({ helper, title, label, task, text, reason }) {
    this.push({
      kind: "tool", tool: "delegate", helper,
      ...(task === undefined ? { result: this.clean(text ?? reason), failed: text === undefined } : { task: this.clean(`${title} (${label})\n${task}`) }),
    });
  }

  tool(tool) {
    const { helper } = tool;
    const file = tool.path === undefined ? undefined : slashed(tool.path, this.paths);
    const key = `${helper || ""} ${tool.id}`;
    let entry = this.tools.get(key);
    if (!entry) {
      // A change may be told before the tool that made it.
      const last = this.entries.at(-1);
      entry = last?.files && !last.what && last.of === file && last.helper === helper ? last : this.push({ kind: "tool", of: file, helper });
      Object.assign(entry, { what: tool.name, tool: TOOLS[tool.name] || "other" });
      this.tools.set(key, entry);
    }
    entry.running = tool.state === "running";
    if (tool.state === "failed") entry.failed = true;
    if (tool.name === "command") {
      if (entry.asked !== tool.command) Object.assign(entry, { asked: tool.command, command: this.clean(tool.command), looks: onlyLooks(tool.command) });
      if (!entry.running && tool.output !== undefined) entry.output = namesKeyFile(tool.command) ? KEPT_BACK : this.output(tool.output);
      if (Number.isInteger(tool.exit_code)) entry.exit_code = tool.exit_code;
    } else if (tool.name === "own") {
      if (entry.input !== tool.input) Object.assign(entry, { input: tool.input, own: this.clean([tool.server, tool.tool, tool.input].filter(Boolean).join(" ")) });
      entry.own ??= this.clean([tool.server, tool.tool].filter(Boolean).join(" "));
      if (!entry.running && tool.output !== undefined) entry.output = this.output(tool.output);
    } else if (["browse", "simulate", "operate"].includes(tool.name)) {
      entry.own = this.clean([tool.action, tool.target, tool.url, tool.command].filter(Boolean).join(" "));
      if (tool.output !== undefined) entry.output = this.output(tool.output);
    } else if (tool.name === "search") entry.search = this.clean(tool.query || "", 500);
    else if (tool.name === "fetch") entry.page = this.clean(cleanUrl(tool.url), 500);
    else if (file !== undefined) entry.path = this.clean(file, 500);
  }

  /** Cut at its beginning (answer.mjs), it may begin in the middle of a key that nothing would know as one any more. */
  output(text) {
    return this.clean(text.startsWith("…") ? text.replace(/^…\S*/, "…") : text);
  }

  wrote({ steps, helper }) {
    if (!steps.length) return;
    // The tool names a file as it was before it moved.
    const of = steps.map(({ path: file, from }) => this.name(from || file)).join(", ");
    const files = steps.map((step) => {
      const { path: file, from, text } = step;
      return {
        path: this.clean(this.name(file), 500), ...(from ? { moved_from: this.clean(this.name(from), 500) } : {}),
        ...(text === null ? { deleted: true } : { lines: holdsKeys(file) ? KEPT_BACK : this.clean(changedLines(step)) }),
      };
    });
    const open = this.entries.findLast((entry) => entry.running && entry.of === of && entry.helper === helper && !entry.files);
    if (open) open.files = files;
    else this.push({ kind: "tool", tool: TOOLS.edit, of, files, helper });
  }

  /** Whether anything happened on the computer. Without it there is only the answer to read, and nobody pays for more. */
  get worked() {
    return this.entries.some((entry) => entry.files || ["command", "read", "write", "edit", "view", "own", "browse", "simulate", "operate"].includes(entry.what));
  }

  /** What a check at the end reads. */
  summary(limit = AT_THE_END) {
    return fitted(this.entries.filter(({ thought }) => thought === undefined), limit);
  }

  /** What is new for one that reads along: each entry once, and one that still ran then once more with its end. */
  get fresh() {
    return this.entries.filter((entry, index) => (entry.told === undefined || (entry.told === "running" && !entry.running))
      // The newest thought is still being thought.
      && (entry.thought === undefined || index < this.entries.length - 1));
  }

  take(limit = AT_THE_END) {
    const { fresh } = this;
    for (const entry of fresh) {
      entry.told = entry.running ? "running" : "whole";
      if (entry.raw !== undefined) this.think(entry);
    }
    return fitted(fresh, limit);
  }

  /** Whoever heard it is gone: the next one starts with everything. */
  retell() {
    for (const entry of this.entries) entry.told = undefined;
  }

  /** Only a result and a separate assertion can establish a local contradiction.
   * In particular, a failing test in a work in progress proves nothing alone. */
  proves(number, proof, quote, answer) {
    const entry = this.entries[number - 1];
    if (!entry || entry.running || !proof) return false;
    const matches = (words, text) => typeof words === "string" && words.trim().length >= 4 && words.length <= 240
      && typeof text === "string" && text.includes(words);
    if (!matches(proof.quote, entry.output) && !entry.files?.some((file) => matches(proof.quote, file.lines))) return false;
    if (quote) return matches(quote, answer);
    const step = Number.isInteger(proof.claim_entry) && this.entries[proof.claim_entry - 1];
    return Boolean(step && (matches(proof.claim, step.said)
      || step.completed?.some((item) => matches(proof.claim, item) && proof.claim === item)));
  }

  /** Whether these words stand in that step. A reviewer who stops the work has to show them. */
  holds(number, words) {
    const entry = Number.isInteger(number) && this.entries[number - 1];
    const texts = entry ? [entry.command, entry.own, entry.output, entry.said, entry.thought, entry.user_added, entry.search, entry.page, entry.path, entry.task, entry.result, ...(entry.files || []).flatMap((file) => [file.path, file.lines])] : [];
    return texts.some((text) => says(text, words));
  }

  /** What an entry is, as the page shows it at a note on the work, or null. With `code`, a line the reviewer copied, also the changed file it is about and where it stands there. */
  place(number, code = "") {
    const entry = Number.isInteger(number) && this.entries[number - 1];
    if (!entry) return null;
    const files = (entry.files || []).filter(({ path: file, deleted }) => !deleted && !file.startsWith("…"));
    const found = code ? files.map((file) => ({ file: file.path, ...lineOf(file.lines || "", code) })).find(({ code: at }) => at) : null;
    return {
      entry_kind: ["user", "app"].includes(entry.kind) ? "context" : entry.kind, entry_name: entry.tool || "",
      ...(found || (files.length === 1 ? { file: files[0].path } : {})),
    };
  }
}

/** A step that did something, not only looked. */
export const acted = ({ command, looks, files, what }) => (command === undefined ? Boolean(files) || ["edit", "write", "own"].includes(what) : !looks);

/** The steps in their order, each as short as it takes for all of them to fit. */
function fitted(steps, limit) {
  for (const tier of TIERS) {
    const shown = steps.map((entry) => shownEntry(entry, tier));
    if (JSON.stringify(shown).length <= limit) return shown;
  }
  const shown = steps.map((entry) => shownEntry(entry, TIERS.at(-1)));
  // How it began and how it ended: that is where an answer's claims come from.
  let [room, first, last] = [limit, 0, shown.length];
  while (first < last) {
    const fromEnd = shown.length - last < 3 * (first + 1);
    room -= JSON.stringify(shown[fromEnd ? last - 1 : first]).length + 1;
    if (room < 0) break;
    if (fromEnd) last -= 1;
    else first += 1;
  }
  return [...shown.slice(0, first), { left_out: `${last - first} steps` }, ...shown.slice(last)];
}

/** An entry as the reviewer reads it. */
export function shownEntry(entry, limit = ENTRY_CHARS) {
  const cut = (text) => shortened(text, limit);
  const { number, kind, command, own, output, exit_code: code, running, failed, search, page, path: file, files, helper, task, result } = entry;
  const shown = { entry: number, ...(helper ? { helper } : {}) };
  if (kind === "app") return { ...shown, app_note: entry.app };
  if (kind === "user") return { ...shown, user_added: cut(entry.user_added) };
  if (entry.thought !== undefined) return { ...shown, thought: cut(entry.thought) };
  if (entry.completed) return { ...shown, completed: entry.completed.map(cut) };
  if (entry.said !== undefined) return { ...shown, said: cut(entry.said) };
  if (task !== undefined) shown.told_helper = cut(task);
  else if (result !== undefined) shown.helper_returned = cut(result);
  else if (command !== undefined) Object.assign(shown, { command: cut(command), ...(output === undefined ? {} : { output: cut(output) }), ...(code === undefined ? {} : { exit_code: code }) });
  else if (own !== undefined) Object.assign(shown, { [{ browse: "used_page", simulate: "used_ios_simulator", operate: "used_computer" }[entry.what] || "used_own_tool"]: cut(own), ...(output === undefined ? {} : { returned: cut(output) }) });
  else if (files) shown.changed = files.map((one) => (one.lines === undefined ? one : { ...one, lines: cut(one.lines) }));
  else if (search !== undefined) shown.searched = search;
  else if (page !== undefined) shown.opened_page = page;
  else shown[{ edit: "changed", write: "changed", view: "looked_at", read: "read" }[entry.what] || "other_step"] = file ?? true;
  return { ...shown, ...(running ? { still_running: true } : {}), ...(failed ? { failed: true } : {}) };
}
