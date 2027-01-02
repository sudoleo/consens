/**
 * One answer in the shapes consens' own agent gives the page: live frames as
 * `POST /agent` sends them and the turn as the conversation route returns it
 * (app/api/routers/agent.py, app/services/chat_store.py turn_detail), so the
 * page draws both without knowing where they came from.
 */
import { createHash } from "node:crypto";

import { TOOL_FIELD_LIMIT } from "./answer.mjs";
import { publicProject } from "./access.mjs";
import { shownOpen } from "./questions.mjs";
import { say } from "./text.mjs";

const NOTE_CHARS = 8000;
const REASONING_CHARS = 16_000;
const REASONING_SHOWN = 4000;
const REASONING_PAUSE = 700;
const GROWS_PAUSE = 200;
const GROWS_WORDS = 3;
const LINE_CHARS = 220;
const MAX_ACTIVITY = 400;
/** Messages between helpers in one entry. */
const SHEET = 20;

/** The page shows its own words for each code; these are for logs and older pages. */
export const FAILURES = {
  device_offline: "The computer was not connected for too long.",
  signed_out: "Not signed in on this computer.",
  account_changed: "Somebody else may be signed in on this computer now.",
  helper_account: "This helper did not start: the user has not confirmed for this task the account it would use. Say in your answer which step is missing because of that. They can confirm the account on the page Scheduled, in this task.",
  task_changed: "The task was changed before this run began.",
  source_unreadable: "Could not read the local Git commit.",
  source_overtaken: "The Git commit changed again before this run began.",
  clock_changed: "The clock was set back before this run could begin.",
  too_late: "The time for this run had passed before it could begin.",
  limit_reached: "The plan's limit is reached.",
  not_eligible: "This plan cannot be used here.",
  model_unavailable: "This model is not available.",
  claude_models_unconfirmed: "Claude Code is signed in, but has not confirmed its models yet. This can pass: try again in a moment.",
  provider_busy: "The provider is busy.",
  checkout_changed: "The pull request or local changes could no longer be confirmed. No attempt was used.",
  provider_error: "The provider reported an error.",
  sandbox_unavailable: "It was not certain that the AI stays within this chat's access: the protection for commands is missing on this computer, or the project brings hooks, servers or plugins that would start without a question.",
  busy: "Another answer is still running on this computer.",
  cancelled: "This response was stopped.",
  hold_timeout: "Stopped, because nobody decided whether the work goes on.",
  interrupted: "The computer stopped while this answer was running.",
  session_uncertain: "The answer broke off. Some steps may have taken effect. Check the current state before repeating any step.",
  update_required: "The program on this computer needs an update.",
  too_large: "This is too large.",
  folder_gone: "This folder cannot be used any more.",
  base_unfit: "No worktree can begin with the branch that was chosen, because it contains other repositories for example. Nothing was sent.",
  base_gone: "The branch that was chosen for the worktree does not exist any more. Nothing was sent.",
  setup_failed: "The setup command of the project failed, so the answer ended there.",
  copy_large: "The project is too large for a separate copy.",
  copy_incomplete: "The project copy was not completed. Create a new copy before sending this message.",
  disk_full: "There is no space left on this computer.",
  program_error: "The program on this computer had a problem.",
  review_unreadable: "The review could not be read.",
  allowance_reached: "The person's daily allowance at consens is used up.",
  program_outdated: "This model needs a newer version of the provider's program.",
  declined: "The provider's safeguards stopped this answer.",
  cut_short: "The answer became too long and was cut off.",
  cloud_busy: "The person's cloud computer is busy with something else right now. It works on one thing at a time.",
  cloud_unavailable: "The person's cloud computer is not available right now.",
  cloud_time_over: "The time the person's cloud computer can run today is used up.",
  not_allowed: "The person did not name this model with @ in this message.",
};

export const turnId = (chat, request) => createHash("sha256").update(`chat-turn\0${chat}\0${request}`).digest("hex").slice(0, 32);

export const iso = (seconds) => (seconds ? new Date(seconds * 1000).toISOString() : null);

const clean = (text) => text.replace(/^\s*(?:[-*•>]+\s+|\d{1,3}[.)]\s+)/, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
const heading = (line) => clean(/^(?:#{1,6}\s+(.+?)\s*#*|\*\*([^*\n]+)\*\*)$/.exec(line.trim())?.slice(1).find(Boolean) || "").replace(/:$/, "");

/** The newest complete thought, short enough for one line; nothing is ever cut in the middle. */
export function reasoningLine(text) {
  for (const line of text.split("\n").reverse()) {
    const title = heading(line);
    if (title && title.length <= LINE_CHARS) return title;
    const sentences = clean(line).split(/(?<=[.!?])(?=\s)/).map((sentence) => sentence.replace(/^[.!?]+/, "").trim());
    const fitting = sentences.filter((sentence) => sentence.length >= 12 && sentence.length <= LINE_CHARS && /[.!?]$/.test(sentence));
    if (fitting.length) return fitting.at(-1);
  }
  return "";
}

export function reasoningSections(text) {
  const sections = [];
  let used = 0;
  for (const line of text.split("\n")) {
    const title = heading(line);
    const words = title || clean(line);
    if (!words) continue;
    used += words.length;
    if (used > REASONING_SHOWN) break;
    if (title && title.length <= LINE_CHARS) sections.push({ title, text: "" });
    else if (!sections.length) sections.push({ title: "", text: words });
    else sections.at(-1).text += `${sections.at(-1).text ? "\n\n" : ""}${words}`;
  }
  return sections;
}

/** A model's name out of what its provider calls it: "claude-opus-5-5" and "gpt-6-luna". */
export function modelName(id) {
  const [family, ...parts] = String(id || "").replace(/\[1m\]$/i, "").slice(0, 60).split("-");
  const words = parts.filter((part) => !/^\d{6,}$/.test(part));
  if (!family) return "";
  if (family !== "claude") return [`${family.length > 3 ? capital(family) : family.toUpperCase()}${/^\d/.test(words[0] || "") ? `-${words.shift()}` : ""}`, ...words.map(capital)].join(" ");
  const version = words.filter((part) => /^\d+$/.test(part)).join(".");
  return ["Claude", ...words.filter((part) => !/^\d+$/.test(part)).map(capital), version, /\[1m\]$/i.test(id) && "1M"].filter(Boolean).join(" ");
}

/** The wire id may omit the context suffix even when it was part of the choice. */
export function claudeName(id, choice = "", chosenLabel = "") {
  if (typeof id !== "string" || !/^claude-(?:[a-z]+-\d{1,2}(?:[-.]\d{1,2})?|\d{1,2}(?:-\d{1,2})?-[a-z]+)(?:-\d{8})?(?:\[1m\])?$/i.test(id)) return "";
  const label = modelName(id.toLowerCase());
  if (!/\[1m\]$/i.test(choice) || /\[1m\]$/i.test(id)) return label;
  const selected = choice.slice(0, -4).toLowerCase();
  const same = selected.startsWith("claude-") ? modelName(selected) === label : label.split(" ")[1].toLowerCase() === selected;
  if (!same || (/^Claude [a-z]+ \d/i.test(chosenLabel) && chosenLabel.replace(/ 1M$/, "") !== label)) return label;
  return label + " 1M";
}

/** An alias, the selected version and a redirect alone cannot identify an answer. */
export function claudeAnswer(id, choice, label) {
  const known = claudeName(id, choice, label);
  if (known) return known;
  // A custom name without a version can stand on its own.
  if (label && /^[a-z]+$/i.test(label) && label.toLowerCase() !== choice) return label;
  const family = /^(?:Claude )?(?:\d+(?:\.\d+)? )?([a-z]+)\b/i.exec(label || modelName(choice))?.[1];
  if (!family || family.toLowerCase() === "claude") return say("model.unknown", undefined, { name: "Claude" });
  const large = /\b1M\b/.test(label) || choice?.toLowerCase() === family.toLowerCase() + "[1m]";
  return "Claude " + capital(family.toLowerCase()) + (large ? " 1M" : "");
}

// Older handoffs could keep the name of the choice without its id.
const carriedClaude = ({ model_id, label, answered_model }) => !model_id &&
  (claudeName(answered_model) || /^Claude (?:[a-z]+ \d+(?:\.\d+)?|\d+(?:\.\d+)? [a-z]+)(?: 1M)?$/i.test(label));

/** One name for the saved chat, other readers and the text handed to the next model. */
export function answerLabel(settings = {}) {
  const { model_id: id, label, several, picked, answered_model: actual } = settings;
  if (several?.length && !picked) return several.filter(one => one.at).map(answerLabel).join(", ");
  if (carriedClaude(settings)) return claudeAnswer(actual, "", label);
  if (id?.startsWith("plan:claude:")) {
    // Columns and carried answers only retain the suffix if the original answer earned it.
    const choice = settings.model || (/ 1M$/.test(label) ? id.slice(12) : "");
    return claudeAnswer(actual, choice, (actual && settings.selection?.label) || label);
  }
  return settings.rerouted?.to || label || "";
}

// Only the column bodies are the model's words. Old comparisons stored the choice in their headings.
export function answerText({ agent_settings: settings, assistant_response: text }) {
  if (!settings?.several || settings.picked || !text) return text;
  return settings.several.filter(one => one.at).map(one => `## ${answerLabel(one)}\n\n${text.slice(...one.at)}`).join("\n\n") || text;
}

const capital = (word) => word.slice(0, 1).toUpperCase() + word.slice(1);

export const TOOLS = {
  command: "vm_exec", read: "vm_read_file", write: "vm_write_file", edit: "vm_edit_file", view: "vm_view_image",
  search: "web_search", fetch: "read_source", own: "own_tool", browse: "browser", simulate: "simulator", operate: "computer", wait: "wait",
};

function toolFields(tool) {
  if (tool.name === "command") {
    return { command: tool.command, ...(tool.purpose ? { purpose: tool.purpose } : {}), ...(tool.output === undefined ? {} : { output: tool.output }), ...(Number.isInteger(tool.exit_code) ? { exit_code: tool.exit_code } : {}) };
  }
  if (tool.name === "search") return { queries: tool.queries || (tool.query ? [tool.query] : []), ...(tool.sources ? { sources: tool.sources, count: 1 } : {}), ...(tool.reason ? { reason: tool.reason } : {}) };
  // What went in and came out can hold anything of the person's. The page shows only which one it was.
  if (tool.name === "own") return { server: tool.server, tool: tool.tool };
  if (tool.name === "fetch") {
    let host = "";
    try {
      host = new URL(tool.url).hostname.replace(/^www\./, "");
    } catch { /* shown without a name */ }
    return { host, ...(tool.state === "succeeded" ? { read: "completed", sources: [{ url: tool.url, title: host }] } : {}) };
  }
  // `view` is the picture's file of the chat, `page` the beginning of what stood there, `pages` what was shown beside the chat (looks.mjs).
  if (tool.name === "browse") return Object.fromEntries(["action", "target", "url", "title", "page", "view", "reason", "sources", "pages"].filter((name) => tool[name]).map((name) => [name, tool[name]]));
  // The same of the simulator, with the app that runs in it as `title` (simulator_tool.mjs).
  if (tool.name === "simulate") return Object.fromEntries(["action", "target", "title", "device", "command", "page", "view", "reason", "app"].filter((name) => tool[name]).map((name) => [name, tool[name]]));
  // The same of the computer itself, with the program that was used as `title` (computer_tool.mjs).
  if (tool.name === "operate") return Object.fromEntries(["action", "target", "title", "page", "view", "reason"].filter((name) => tool[name]).map((name) => [name, tool[name]]));
  if (tool.name === "wait") return { ends_at: tool.ends_at };
  // The display text cannot distinguish a list from a single name containing a comma.
  if (tool.name === "write" || tool.name === "edit") {
    // An empty completion withdraws the preview as proof, but not as a possible attempt.
    if (!tool.path) return tool.state === "succeeded" ? { paths: null } : {};
    if (tool.path.length <= TOOL_FIELD_LIMIT) return { path: tool.path, paths: tool.paths ?? [tool.path] };
    // Only keep complete entries within the same disclosure limit as the label.
    const paths = [];
    let left = TOOL_FIELD_LIMIT;
    for (const name of tool.paths || []) {
      if (name.length > left) break;
      paths.push(name);
      left -= name.length + 2; // The label puts ", " between entries.
    }
    return { path: tool.path, paths };
  }
  return tool.path === undefined ? {} : { path: tool.path };
}

/** Feeds a live buffer and a turn record from a provider's events. */
export class Writer {
  /** `pictures` puts the ones the text names into it (shown.mjs). */
  constructor({ turn, record, clock = Date.now, pictures = null }) {
    Object.assign(this, { turn, record, clock, pictures });
    this.step = 0;
    this.acted = false;
    this.writing = false;
    this.thought = "";
    this.said = "";
    this.saidAt = 0;
    this.grown = "";
    this.grownAt = 0;
    this.tools = new Map();
    /** Commands and attempted writes beyond the visible list still count when attributing changes. */
    this.unsaved = new Map();
    // Absolute working directories are evidence for undo, never part of a live or saved activity.
    this.commandFolders = new Map();
  }

  get id() {
    return `completion:${this.step}`;
  }

  activity(step, id, kind, data) {
    if (kind === "progress" && !data.summary_source) this.sheet = null;
    const event = { version: 1, step_id: step, kind, id: `${step}/${id}`, ...data };
    const { agent_activity: saved } = this.turn;
    const existing = saved.find((item) => item.id === event.id);
    if (existing) Object.assign(existing, event);
    // Helpers and running projects are reached only through their entry, the plan on the page is its newest one, and what the person wrote, an answer the model had ended with, or helpers and chats told each other is never lost. All are few.
    else if (saved.length < MAX_ACTIVITY || kind === "status" || kind === "usage" || data.helpers || data.project || data.messages || data.items || data.ended || data.from_user || data.from_agent || data.from_chat || data.name === "message_chat" || this.firstEdit(event)) saved.push({ ...event });
    else if (data.name === TOOLS.command) this.unsaved.set(event.id, { ...event, output: undefined });
    else if ((data.name === TOOLS.write || data.name === TOOLS.edit) && (data.path || data.paths === null)) {
      // A failure or cancellation can arrive without a path. Keep the attempt even then.
      this.unsaved.set(event.id, { name: data.name, path: data.path, paths: data.paths });
    }
    this.record("activity", { type: "activity", ...event });
  }

  /** Whether a full turn needs this edit: without one entry for each file its change counts as somebody else's and cannot be taken back (runs.mjs `edited`). */
  firstEdit({ name, status, path, paths }) {
    const edits = [TOOLS.write, TOOLS.edit];
    return edits.includes(name) && status === "succeeded" && Boolean(path)
      && !this.turn.agent_activity.some((item) => edits.includes(item.name) && item.status === "succeeded" && item.path === path && JSON.stringify(item.paths) === JSON.stringify(paths));
  }

  status(id, data) {
    this.activity(this.id, id, "status", data);
  }

  accepted() {
    this.record("accepted", { chat_id: this.turn.chat_id, turn_id: this.turn.id });
  }

  /** Waits for its turn; `started` comes when it begins. `short` says what it waits for: "folder", "memory", "easy" where the person spares the computer, or "" for the others. */
  queued(short = "") {
    this.status("queued", { status: "queued", short, clear_response: false });
  }

  /** With each step again, so without what may be long: the words of other chats stand in the turn once. */
  get settings() {
    const { from_chats: _letters, ...settings } = this.turn.agent_settings;
    return settings;
  }

  started() {
    this.record("started", { type: "started", chat_id: this.turn.chat_id, turn_id: this.turn.id });
    this.status("started", { status: "working", settings: this.settings, clear_response: false });
  }

  /** Text or thoughts after a tool belong to the model's next step. */
  advance() {
    if (!this.acted) return;
    this.closeThought();
    this.acted = false;
    this.writing = false;
    this.step += 1;
    this.liveNote = null;
    this.status("started", { status: "working", settings: this.settings, clear_response: !this.turn.assistant_response });
  }

  handle(event) {
    if (event.k === "text") this.text(event.text);
    else if (event.k === "aside") this.aside(event.text, event.ended);
    else if (event.k === "reasoning") this.reasoning(event);
    else if (event.k === "tool") this.tool(event);
    else if (event.k === "drafting") this.drafting(event);
    else if (event.k === "printed") this.printed(event);
    else if (event.k === "thinking") this.thinks();
    else if (event.k === "unstarted") [...event.names.map((name) => ({ name })), ...(event.logins || [])].forEach((one) => this.unstarted(one));
    else if (event.k === "note") {
      this.activity(this.id, `note-${event.id}`, "progress", { text: event.text, ...(event.from_agent ? { from_agent: true, ...(event.from_helper ? { from_helper: event.from_helper } : {}), ...(event.from_chat ? { from_chat: event.from_chat } : {}) } : { from_user: true, ...(event.note_files ? { note_files: event.note_files } : {}), ...(event.dictated ? { dictated: true } : {}) }) });
      this.acted = true;
      if (!event.from_agent) this.preview(this.pictures?.request(event.text));
    } else if (event.k === "hint") this.activity(this.id, `findings-${event.id}`, "progress", { text: event.text });
    else if (event.k === "compact") this.status("compact", { status: event.state });
    else if (event.k === "retry") this.status("retry", { status: event.state === "waiting" ? "retrying" : "working" });
    else if (event.k === "plan") this.plan(event.items);
    else if (event.k === "model") {
      const settings = this.turn.agent_settings;
      if (!settings) return;
      if (settings.selection) settings.selection.label ??= settings.label;
      const label = event.family || claudeAnswer(event.model, settings.model, settings.selection?.label ?? settings.label);
      const unchanged = settings.answered_model === (event.model || undefined);
      if (event.model) settings.answered_model = event.model;
      else delete settings.answered_model;
      const redirected = event.model && this.redirect;
      if (unchanged && label === settings.label && settings.rerouted?.to === (redirected ? label : undefined)) return;
      settings.label = label;
      if (redirected) settings.rerouted = { ...redirected, to: label };
      else delete settings.rerouted;
      this.status(redirected ? "rerouted" : "started", { status: "working", settings: this.settings, clear_response: false });
    } else if (event.k === "rerouted") this.rerouted(event);
    else if (event.k === "usage") this.usage(event);
  }

  preview(picture) {
    if (!picture) return;
    this.activity(`${this.id}:image-${picture.id}`, "note", "progress", { text: "", pictures: [picture] });
  }

  /** Pictures the model shows while it works (show_tool.mjs), under what it said last. */
  shows(pictures) {
    this.closeThought();
    this.acted = true;
    this.shownAt = (this.shownAt || 0) + 1;
    this.activity(`${this.id}:shown-${this.shownAt}`, "note", "progress", { text: "", pictures });
  }

  /** What the model says with its tool (tell_tool.mjs), each time as words of their own. `told`: they stay in view once the answer is there, as a reply does. */
  tells(given) {
    this.closeThought();
    this.acted = true;
    this.toldAt = (this.toldAt || 0) + 1;
    const { text, pictures = [] } = this.pictures ? this.pictures.aside(given) : { text: given };
    this.activity(`${this.id}:told-${this.toldAt}`, "note", "progress", {
      noted_at: new Date(this.clock()).toISOString(), told: true,
      text: text.length > NOTE_CHARS ? `${text.slice(0, NOTE_CHARS - 1).trimEnd()}…` : text, ...(pictures.length ? { pictures } : {}),
    });
  }

  /** Pictures of this answer that no longer hold, by id: they stay where they are and say so. */
  outdate(ids) {
    const marked = (pictures) => pictures?.map((one) => (ids.has(one.id) ? { ...one, outdated: true } : one));
    if (this.liveNote?.pictures) this.liveNote.pictures = marked(this.liveNote.pictures);
    for (const item of this.turn.agent_activity) {
      if (!item.pictures?.some(({ id, outdated }) => ids.has(id) && !outdated)) continue;
      item.pictures = marked(item.pictures);
      this.record("activity", { type: "activity", ...item });
    }
  }

  text(given) {
    this.advance();
    this.closeThought();
    const text = this.pictures ? this.pictures.take(given) : given;
    if (!text) return;
    if (!this.writing) {
      this.writing = true;
      this.status("responding", { status: "responding" });
    }
    this.turn.assistant_response += text;
    this.record("delta", { type: "delta", text });
  }

  /** The text as a whole, where what was heard of it may have a gap or too much. */
  restate(text) {
    const { assistant_response: before } = this.turn;
    if (text.startsWith(before)) {
      if (text.length > before.length) this.text(text.slice(before.length));
      return;
    }
    this.turn.assistant_response = "";
    this.writing = false;
    this.status("retract", { status: "working", clear_response: true });
    if (text) this.text(text);
  }

  aside(given, ended = false) {
    const { text, pictures = [] } = this.pictures ? this.pictures.aside(given) : { text: given };
    this.turn.assistant_response = "";
    this.writing = false;
    this.status("retract", { status: "working", clear_response: true });
    // Between two of them may lie only the task list, which begins no step: the first stays, the next stands under it.
    // Beyond MAX_ACTIVITY a note is only live. An update with the same
    // id replaces it on screen, so keep this step's bounded text here too.
    const before = this.liveNote || this.turn.agent_activity.find(({ id }) => id === `${this.id}/note`);
    const whole = before?.text ? `${before.text}\n\n${text}` : text;
    const shown = [...(before?.pictures || []), ...pictures];
    this.liveNote = {
      noted_at: before?.noted_at || new Date(this.clock()).toISOString(),
      ...(ended || before?.ended ? { ended: true } : {}),
      text: whole.length > NOTE_CHARS ? `${whole.slice(0, NOTE_CHARS - 1).trimEnd()}…` : whole,
      ...(shown.length ? { pictures: shown } : {}),
    };
    this.activity(this.id, "note", "progress", this.liveNote);
  }

  /** A file of this answer is there: the page learns its size before the words that name it. */
  arrived(file) {
    this.record("resources", { files: [file] });
  }

  reasoning({ id, text }) {
    this.advance();
    if (this.part && this.part !== id) this.thought += "\n\n";
    this.part = id;
    this.thought = (this.thought + text).slice(0, REASONING_CHARS);
    if (this.clock() - this.saidAt < REASONING_PAUSE) return;
    const line = reasoningLine(this.thought);
    if (!line && !this.said) this.grows();
    if (!line || line === this.said) return;
    this.said = line;
    this.saidAt = this.clock();
    this.activity(this.id, "thinking", "progress", { text: line, summary_source: "provider_summary" });
  }

  /** The first sentence of a thought as far as it goes, in whole words. Live only: `text` stays empty until there is a whole one. */
  grows() {
    if (this.clock() - this.grownAt < GROWS_PAUSE) return;
    const words = clean(this.thought.trimEnd().split("\n").at(-1)).split(" ");
    if (!/\s$/.test(this.thought)) words.pop();
    if (words.length < GROWS_WORDS) return;
    const whole = words.join(" ");
    const text = whole.length > LINE_CHARS ? `${whole.slice(0, whole.lastIndexOf(" ", LINE_CHARS - 1))}…` : whole;
    if (text === this.grown) return;
    this.grown = text;
    this.grownAt = this.clock();
    this.record("activity", { type: "activity", version: 1, step_id: this.id, kind: "progress", id: `${this.id}/thinking`, text: "", growing: text, summary_source: "provider_summary" });
  }

  /** The model has begun to think. Its thoughts follow only if the provider passes them on. Live only, like `drafting`. */
  thinks() {
    this.advance();
    this.record("activity", { type: "activity", version: 1, step_id: this.id, kind: "status", id: `${this.id}/thinks`, status: "working", thinking: true, clear_response: false });
  }

  closeThought() {
    if (!this.thought) return;
    const sections = reasoningSections(this.thought);
    const line = reasoningLine(this.thought) || this.said || sections[0]?.title || sections[0]?.text.slice(0, LINE_CHARS) || "";
    this.thought = "";
    this.part = "";
    this.said = "";
    this.saidAt = 0;
    this.grown = "";
    if (line) this.activity(this.id, "thinking", "progress", { text: line, sections, summary_source: "provider_summary" });
  }

  /** The step the model is still writing down. Only for whoever watches: the step itself says it once it runs. */
  drafting({ id, name, path, lines }) {
    this.closeThought();
    const step = this.id;
    this.record("activity", {
      type: "activity", version: 1, step_id: step, kind: "status", id: `${step}/drafting-${id}`, status: "working", tool: TOOLS[name] || "other",
      ...(path ? { path } : {}), ...(lines ? { lines } : {}), clear_response: false,
    });
  }

  /** The last lines of a command that still runs (printed.mjs). Live only: its end brings them for the turn. */
  printed({ id, text, cut }) {
    const place = this.tools.get(id);
    if (!place) return;
    place.printed = true;
    (this.tails ||= new Map()).set(`${place.step}/tool`, text);
    this.record("activity", { type: "activity", version: 1, step_id: place.step, kind: "tool", id: `${place.step}/tool`, name: TOOLS.command, status: "running", output: text, output_truncated: cut }, place.step);
  }

  tool(tool) {
    // The end of a command that went on behind the answer (behind.mjs) is no step of its own.
    const later = tool.behind === false;
    if (!later) this.closeThought();
    let place = this.tools.get(tool.id);
    if (!place) {
      place = { step: `${this.id}:${tool.id}`, at: this.clock() };
      this.tools.set(tool.id, place);
    }
    if (!later) this.acted = true;
    if (tool.state !== "running") this.tails?.delete(`${place.step}/tool`);
    if (tool.name === "command" && tool.cwd !== undefined) {
      const key = place.step + "/tool";
      const first = this.commandFolders.get(key);
      this.commandFolders.set(key, first === undefined || first === tool.cwd ? tool.cwd : null);
    }
    this.activity(place.step, "tool", "tool", {
      name: TOOLS[tool.name] || "other", status: tool.state, started_at: new Date(place.at).toISOString(), ...toolFields(tool),
      ...(place.printed && tool.state !== "running" ? { output: tool.output || "", output_truncated: false } : {}),
      ...(tool.behind === undefined ? {} : { behind: tool.behind }),
      ...(tool.state === "running" ? {} : { duration_ms: this.clock() - place.at }),
    });
  }

  /** What consens' agent does in the cloud computer (cloud.mjs), in the fields its own steps have there. */
  elsewhere({ id, name, status, ...fields }) {
    this.closeThought();
    let place = this.tools.get(id);
    if (!place) {
      place = { step: `${this.id}:${id}`, at: this.clock() };
      this.tools.set(id, place);
    }
    this.acted = true;
    this.activity(place.step, "tool", "tool", {
      ...fields, name, status, started_at: new Date(place.at).toISOString(), ...(status === "running" ? {} : { duration_ms: this.clock() - place.at }),
    });
  }

  /** Every state of the list is an entry of its own, as with consens' agent, and the page shows the newest (docs/connect.md). */
  plan(items) {
    const said = JSON.stringify(items);
    // Nothing on the page needs to go where there was no list.
    if ((!items.length && !this.planned) || said === this.planned) return;
    this.planned = said;
    this.closeThought();
    this.acted = true;
    this.lists = (this.lists || 0) + 1;
    this.activity(`${this.id}:plan-${this.lists}`, "tool", "tool", { name: "update_plan", status: "succeeded", started_at: new Date(this.clock()).toISOString(), duration_ms: 0, items });
  }

  /** The provider took another model than the person chose, and that must not happen unsaid. */
  rerouted({ from, to, why }) {
    if (!to || to === from) return;
    const settings = this.turn.agent_settings;
    const first = this.redirect?.from || settings.rerouted?.from || modelName(from) || settings.label;
    // Old pages treat a published destination as proof of a reply.
    if (settings.model_id?.startsWith("plan:claude:") || this.turn.provider === "claude") {
      this.redirect = { from: first, why };
      if (!this.turn.assistant_response) this.handle({ k: "model", model: "" });
      return;
    }
    settings.rerouted = { from: first, to: modelName(to), why };
    this.status("rerouted", { status: "working", settings: this.settings, clear_response: false });
  }

  /** One of the person's servers did not start: the answer goes on without its tools. `login`: until the person has logged in there. */
  unstarted({ name: server, id: login }) {
    this.activity(this.id, `unstarted-${hashOf(server).slice(0, 12)}`, "tool", { name: TOOLS.own, status: "failed", server, tool: "", ...(login ? { login } : {}), started_at: new Date(this.clock()).toISOString(), duration_ms: 0 });
  }

  /** Tasks given to helpers, or a question to several models (`name`): one entry from the beginning of the call to its end, with each helper as it is now. */
  delegated(id, status, helpers, name = "delegate") {
    this.closeThought();
    this.acted = true;
    const place = this.tools.get(id) || { step: `${this.id}:${id}`, at: this.clock() };
    this.tools.set(id, place);
    this.activity(place.step, "tool", "tool", {
      name, status, started_at: new Date(place.at).toISOString(), helpers, ...(status === "running" ? {} : { duration_ms: this.clock() - place.at }),
    });
  }

  /**
   * What one helper told another (together.mjs), or the agent one of them (helpers.mjs, `from` 0). Each entry holds
   * the messages of a while, for it goes out anew with every one of them. After words in the chat a new one begins,
   * or what was said later would stand above them.
   */
  passed(message) {
    const at = new Date(this.clock()).toISOString();
    if (!(this.sheet?.messages.length < SHEET)) this.sheet = { step: this.id, number: this.sheets = (this.sheets || 0) + 1, at, messages: [] };
    const { step, number, messages } = this.sheet;
    messages.push({ ...message, at });
    this.activity(step, `messages-${number}`, "tool", { name: "helper_messages", status: "succeeded", started_at: this.sheet.at, messages: [...messages] });
  }

  /** Another model reads what a helper brought (helper_review.mjs). `label` names that model. */
  reviewed(id, status, { helper, label }) {
    this.closeThought();
    this.acted = true;
    const place = this.tools.get(id) || { step: `${this.id}:${id}`, at: this.clock() };
    this.tools.set(id, place);
    this.activity(place.step, "tool", "tool", {
      name: "review_helper", status, started_at: new Date(place.at).toISOString(), title: helper.title, label, ...(status === "running" ? {} : { duration_ms: this.clock() - place.at }),
    });
  }

  /** What this chat told another one (chats_tool.mjs), each an entry of its own. */
  told({ id, title }, text, delivery) {
    this.beside("message_chat", { chat: { id, title }, text, delivery: { ...delivery } });
  }

  /** A chat that was begun with a task (coordinate.mjs). */
  gave({ id, title }, label) { this.beside("start_chat", { chat: { id, title }, label }); }

  /** The other chats, or one of them, were looked at. */
  looked(name, chat = null) { this.beside(name, chat ? { chat } : {}); }

  /** Something that is over the moment it is called. */
  beside(name, data) {
    this.closeThought();
    this.acted = true;
    this.asides = (this.asides || 0) + 1;
    this.activity(`${this.id}:chats-${this.asides}`, "tool", "tool", { name, status: "succeeded", started_at: new Date(this.clock()).toISOString(), duration_ms: 0, ...data });
  }

  /** A program that goes on after the answer (projects_tool.mjs): the page opens it from here. How it stands now is no part of the turn. */
  project(id, status, { project, command }) {
    this.closeThought();
    this.acted = true;
    const place = this.tools.get(id) || { step: `${this.id}:${id}`, at: this.clock() };
    this.tools.set(id, place);
    this.activity(place.step, "tool", "tool", {
      name: "start_project", status, started_at: new Date(place.at).toISOString(), project, command, ...(status === "running" ? {} : { duration_ms: this.clock() - place.at }),
    });
  }

  /** A picture that is being made (pictures.mjs). `width` and `height` hold its place on the page before it is there. */
  picture(id, status, { width, height, outcome, code }) {
    this.closeThought();
    this.acted = true;
    const place = this.tools.get(id) || { step: `${this.id}:${id}`, at: this.clock() };
    this.tools.set(id, place);
    this.activity(place.step, "tool", "tool", {
      name: "create_image", status, started_at: new Date(place.at).toISOString(), picture: id, ...(width ? { width, height } : {}),
      ...(outcome ? { outcome, code } : {}), ...(status === "running" ? {} : { duration_ms: this.clock() - place.at }),
    });
  }

  /** A change of the person's memory (memory.mjs). What it says is not told here. */
  remembered(id, status, code) {
    this.closeThought();
    this.acted = true;
    const place = this.tools.get(id) || { step: `${this.id}:${id}`, at: this.clock() };
    this.tools.set(id, place);
    this.activity(place.step, "tool", "tool", {
      name: "update_memory", status, started_at: new Date(place.at).toISOString(), ...(code ? { outcome: "failed", code } : {}), ...(status === "running" ? {} : { duration_ms: this.clock() - place.at }),
    });
  }

  /** Something stands in the turn for the person to confirm (planned_tool.mjs, access_tool.mjs). */
  prepared(step = "schedule", name = "prepare_schedule") {
    this.closeThought();
    this.acted = true;
    this.activity(step, "tool", "tool", { name, status: "succeeded" });
  }

  /** What the answer waits for, and later how that ended (holds.mjs). */
  hold(id, data) {
    this.activity("hold", `hold-${id}`, "hold", data);
  }

  shared(file, index) {
    this.activity(`share:${index}`, "tool", "tool", { name: "vm_share_file", status: "succeeded", path: file.name });
  }

  /** `context_tokens`: how much of it was the conversation itself, where searches of their own came on top. */
  usage({ input_tokens, output_tokens, context_tokens }) {
    const usage = { input_tokens, output_tokens, ...(context_tokens === undefined ? {} : { context_tokens }) };
    this.turn.agent_usage = usage;
    this.activity("run", "usage", "usage", { usage });
  }

  end() {
    this.closeThought();
    const rest = this.pictures?.rest();
    if (!rest) return;
    this.turn.assistant_response += rest;
    this.record("delta", { type: "delta", text: rest });
  }

  /** At the end of the answer. Nobody sees it come, for the page draws it in its own way once the answer stands. */
  adds(text) { this.turn.assistant_response += text; }
}

export const hashOf = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** With the text it belongs to, and the one before it was mended: the page draws a review only over exactly that. */
export function publicReview({ agent_review: { first, ...review }, assistant_response: text }) {
  const now = { id: review.answer_version, text, hash: review.answer_hash };
  return { ...review, versions: first === undefined ? [now] : [{ id: 1, text: first, hash: hashOf(first) }, { ...now, corrects: 1 }] };
}

/** The turn as the page gets it. What only this program needs stays here. */
export function publicTurn(turn) {
  const { chat_id: _chat, provider: _provider, begun: _begun, resumed: _resumed, repeats: _repeats, recalled: _recalled, report_session: _reportSession, refused_owner: _refusedOwner, sent: _sent, stopped: _stopped, named: _named, brings: _brings, brought: _brought, attachments, ...shown } = turn;
  const settings = shown.agent_settings;
  if (settings && carriedClaude(settings)) {
    const { rerouted, ...rest } = settings;
    const label = answerLabel(settings);
    shown.agent_settings = { ...rest, label, ...(rerouted && claudeName(settings.answered_model) && { rerouted: { ...rerouted, to: label } }) };
  }
  // The helper window offers to resend only the person's own unread messages.
  if (shown.unread_notes) {
    shown.unread_notes = shown.unread_notes.filter(note => !note.from_agent);
    if (!shown.unread_notes.length) delete shown.unread_notes;
  }
  return {
    ...shown, consensus: turn.assistant_response, model_answers: {},
    ...(turn.agent_review ? { agent_review: publicReview(turn) } : {}),
    ...(attachments ? { attachments: attachments.map(({ placed: _placed, open: _open, ...file }) => file) } : {}),
  };
}

export function chatMeta(chat) {
  return {
    schema_version: 1, id: chat.id, title: chat.title, status: "active", created_at: chat.created_at, updated_at: chat.updated_at,
    turn_count: chat.turn_count, latest_question: chat.query.slice(0, 200), execution_mode: "agent", project: publicProject(chat),
    ...(chat.temporary ? { temporary: true } : {}),
  };
}

export function bookmarkMeta(chat) {
  const open = shownOpen(chat);
  return {
    id: chat.id, query: chat.query, title: chat.title || chat.query, title_source: chat.title_source || "", ...(chat.topic && chat.title_source === "generated" ? { topic: chat.topic } : {}),
    mode: "Agent", model_label: chat.model_label || "", timestamp: chat.updated_at, began: chat.created_at,
    pinned: Boolean(chat.pinned_at), pinned_at: chat.pinned_at || null, project_id: null, archived: Boolean(chat.archived_at), archived_at: chat.archived_at || null,
    has_consensus: chat.answered === true, model_count: 0, source_count: 0, attachment_count: chat.attachment_count || 0,
    provider: chat.provider || "", gist: chat.gist || "", project: publicProject(chat), ...(chat.damaged ? { damaged: true } : {}),
    ...(open.length ? { questions: open } : {}),
    // Why the app gave its last message to this plan (balancer.mjs).
    ...(chat.balance ? { balance: chat.balance } : {}),
    // The one in which a project is coordinated, and one that it began (coordinate.mjs).
    ...(chat.coordinates ? { coordinates: true, orders: (chat.orders || []).map(({ id, text }) => ({ id, text, ...(chat.turns?.[0] === id ? { first: true } : {}) })), order: chat.spree?.order?.id || "" } : {}), ...(chat.started_by ? { task: taskMeta(chat) } : {}),
  };
}

/**
 * Whether changes of a task are only in its copy and wait for the person's
 * click, as known since its last answer. `left` is what was counted there,
 * `files: null` where the folders could not be compared: nothing says then
 * that the project has it. Until that is counted, what was brought over says it.
 */
export function leftIn({ started_by: task, twin, left, brought, turns = [] } = {}) {
  if (!task || !twin || twin.tree) return false;
  const last = turns.at(-1);
  if (left?.turn === last) return left.files !== 0;
  return brought?.turn === last && (brought.state === "failed" || (brought.state === "done" && Boolean(brought.clash || brought.asks)));
}

/** What a chat is that the coordinating one began: for which orders, whether the person has written in it, how its last answer ended, whether its changes wait for them (`left`), the pictures it has shown, what it told while it worked, `pictures` there by their ids, and what the person answered it. */
export function taskMeta(chat) {
  const { started_by: { chat: by, taken }, serves = [], created_at: begun, running, closed, pictures = [], updates = [], decided = [] } = chat;
  return {
    by, serves, begun, ...(taken ? { taken: true } : {}), ...(running ? { state: "running" } : closed || {}), ...(leftIn(chat) ? { left: true } : {}),
    ...(pictures.length ? { pictures: pictures.map(({ id, width, height, title, svg }) => ({ id, width, height, title, ...(svg ? { svg } : {}) })) } : {}),
    ...(updates.length ? { updates } : {}),
    ...(decided.length ? { decided } : {}),
  };
}

const FRAME_BYTES = 800_000;

export function finalFrame(chat, turn) {
  const shown = publicTurn(turn);
  // The answer stands in here three times. A very long one keeps the name every reader uses.
  if (Buffer.byteLength(turn.assistant_response) > FRAME_BYTES / 4) {
    delete shown.assistant_response;
    shown.agent_activity = shown.agent_activity.map(({ output: _output, sections: _sections, ...item }) => item);
  }
  return {
    chat_id: chat.id, turn_id: turn.id, turn: shown, response: turn.assistant_response, execution_mode: "agent",
    bookmark_meta: chat.temporary || chat.parent ? null : bookmarkMeta(chat), google_data: false, google_consent: false, temporary: chat.temporary === true,
  };
}

export function errorFrame(chat, turn) {
  const { code, error, resets_at: resetsAt } = turn.agent_failure;
  const { chat_id, turn_id, turn: saved, response, bookmark_meta, temporary } = finalFrame(chat, turn);
  return {
    error, code, ...(resetsAt ? { resets_at: resetsAt } : {}), recoverable: true, recovery_state: "saved",
    saved_answer: { chat_id, turn_id, turn: saved, response, bookmark_meta, temporary },
  };
}
