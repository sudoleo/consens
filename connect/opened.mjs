/**
 * A run of a scheduled task of Claude's app, opened here as a chat
 * (docs/connect.md, "Einen Lauf als Chat öffnen"). Claude Code keeps a record of
 * every session it ran, the app's own among them. It is read once, in the shapes
 * a live answer comes in, so the chat shows the same steps as one that ran here.
 *
 * Nothing goes back: the session stays the app's, and a message written here
 * begins one of its own, with what was said as its past (carried.mjs).
 *
 * The record is somebody else's format. What cannot be read is left out, and a
 * record without a single question is no chat.
 */
import fs from "node:fs";
import readline from "node:readline";

import { Refusal } from "./access.mjs";
import { MOST_TURNS } from "./carried.mjs";
import { FAILURES, Writer, modelName, turnId } from "./frames.mjs";
import { plainText } from "./proof.mjs";
import { ClaudeTurn } from "./providers/claude.mjs";
import { say } from "./text.mjs";

/** The largest record seen was a tenth of it. */
const RECORD_BYTES = 64 * 1024 * 1024;
/** The page gets whole messages, and all of them with their steps have to pass the line (store.mjs). */
const TURN_BYTES = 500_000;
const TEXT_CHARS = 200_000;
const NOTE_CHARS = 8000;
/** A record nobody wrote to for so long belongs to nobody at work. */
const QUIET = 30 * 60_000;
/** The app's bookkeeping about its own list of sessions, not what Claude did. */
const APPS_OWN = /^mcp__ccd_turn__/;
const TOLD = /"type":\s*"(?:user|assistant|attachment|system)"/;
/** What a message the person never wrote begins with: of the app, of a command, of a stop. */
const NOT_SAID = /^\s*(?:<[a-z]|\[Request interrupted|Caveat:)/;
const STOPPED = /^\s*\[Request interrupted/;

const list = (value) => (Array.isArray(value) ? value.filter((one) => one && typeof one === "object") : []);
const said = (content) => (typeof content === "string" ? content : list(content).map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : "")).filter(Boolean).join("\n\n"));

/** What the person gave the task to do, without what the app writes around it for Claude. */
export function promptOf(text) {
  const inside = /^\s*<scheduled-task\b[^>]*>\r?\n([\s\S]*?)(?:\r?\n<\/scheduled-task>\s*)?$/.exec(text)?.[1];
  if (inside === undefined) return text.trim();
  const intro = /^[^\n]*scheduled task[^\n]*(?:\r?\n[^\n]+)*\r?\n\r?\n/i.exec(inside);
  return (intro ? inside.slice(intro[0].length) : inside).trim();
}

/** Servers as the record names them: there is nobody here who set them up. */
const servers = {
  titles: new Map(),
  split(name) {
    const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) || [];
    // A connector of claude.ai can stand there as a bare id, and the app's own servers say nothing to anybody.
    if (!server || /^ccd_/.test(server) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(server)) return null;
    return { server: plainText(server.replace(/^claude_ai_/, "").replace(/[_-]+/g, " "), 80), tool: plainText(tool, 80) };
  },
};

/** One question with its answer, written by the same two that write a live one. */
class Replay {
  constructor({ run, question, at, first, index }) {
    this.now = at;
    this.model = "";
    const planned = first ? { planned: { task: run.task, due: new Date(run.at).toISOString() } } : {};
    const id = turnId(`claude-app:${run.session}`, String(index));
    this.turn = {
      schema_version: 1, id, provider: "claude", status: "completed", brings: true, question, mode: "Agent", execution_mode: "agent", deep_search: false,
      selected_models: [], consensus_model: "", created_at: this.iso, updated_at: this.iso, client_request_id: id, assistant_response: "", agent_activity: [], agent_reasoning_truncated: false,
      agent_settings: { model_id: "", label: "", reasoning_effort: "default", file_ids: [], ...planned },
    };
    this.writer = new Writer({ turn: this.turn, record: () => {}, clock: () => this.now });
    this.claude = new ClaudeTurn({ workspace: run.cwd || "/", emit: (event) => this.writer.handle(event), finish: () => {}, servers });
    this.writer.started();
    this.left = new Set();
    this.kept = [];
    this.ended = false;
    this.notes = 0;
  }

  get iso() { return new Date(this.now).toISOString(); }

  stream(event) { this.claude.message({ type: "stream_event", event }); }

  assistant(line) {
    const { message } = line;
    if (line.error || line.isApiErrorMessage) {
      this.claude.message({ type: "assistant", error: line.error || "unknown", api_error_status: line.apiErrorStatus, message: { ...message, content: list(message.content) } });
      this.ended = true;
      return;
    }
    // It was tried again, and that worked.
    this.claude.error = "";
    if (typeof message.model === "string" && !message.model.startsWith("<")) this.model = message.model;
    // One message of the model is several lines of the record.
    if (message.id !== this.message) this.claude.thought = false;
    this.message = message.id;
    // The record holds finished blocks. Text and thoughts are only taken from the pieces they come in live.
    for (const block of list(message.content)) {
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) this.block({ type: "text", text: "" }, { type: "text_delta", text: block.text });
      else if (block.type === "thinking" && !block.thinking) this.claude.thought = true;
      else if (block.type === "thinking") this.block({ type: "thinking" }, { type: "thinking_delta", thinking: block.thinking });
      else if (block.type === "tool_use" && APPS_OWN.test(block.name)) this.left.add(block.id);
      else if (block.type === "tool_use") this.claude.message({ type: "assistant", message: { id: message.id, content: [block] } });
      if (block.type === "tool_use") this.ended = false;
      else if (block.type === "text") this.ended = message.stop_reason !== "tool_use";
    }
    if (message.stop_reason === "max_tokens") this.claude.error = "cut_short";
    if (message.stop_reason === "refusal") this.claude.error = "declined";
  }

  block(begins, delta) {
    this.stream({ type: "content_block_start", index: 0, content_block: begins });
    this.stream({ type: "content_block_delta", index: 0, delta });
    this.stream({ type: "content_block_stop", index: 0 });
  }

  results(line) {
    const content = list(line.message.content).filter((block) => block.type === "tool_result" && !this.left.has(block.tool_use_id));
    if (content.length) this.claude.message({ type: "user", message: { content }, tool_use_result: line.toolUseResult });
  }

  /** Something came in after Claude was done, and it goes on: what it had said stays the answer. */
  again() {
    if (!this.ended || !this.claude.answer.text.trim()) return;
    this.kept.push(this.claude.answer.text.trim());
    this.claude.answer.text = "";
    this.turn.assistant_response = "";
    Object.assign(this.writer, { writing: false, acted: true });
    this.ended = false;
  }

  note(text) {
    this.notes += 1;
    this.claude.answer.setAside();
    this.writer.handle({ k: "note", id: String(this.notes), text: text.slice(0, NOTE_CHARS).toWellFormed() });
  }

  /** `known` finds the plan's own entry for a model. Returns whether anything came of the question. */
  close(run, known) {
    const { claude, writer, turn } = this;
    const code = this.stopped ? "cancelled" : claude.error || (this.ended ? "" : "interrupted");
    claude.answer.settle(code ? "cancelled" : "succeeded");
    claude.finish({});
    writer.end();
    const id = this.model ? `plan:claude:${known(this.model) || this.model}` : "";
    const label = this.model ? modelName(this.model) : say("model.unknown", undefined, { name: "Claude" });
    const effort = run.effort || "default";
    Object.assign(turn, { selected_models: [id], consensus_model: id, updated_at: this.iso, assistant_response: [...this.kept, turn.assistant_response.trim()].filter(Boolean).join("\n\n").slice(0, TEXT_CHARS).toWellFormed() });
    Object.assign(turn.agent_settings, { model_id: id, label, reasoning_effort: effort, selection: { model_id: id, reasoning_effort: effort }, ...(this.model && { answered_model: this.model }) });
    if (code) {
      Object.assign(turn, { status: "failed", failed_at: this.iso, error_code: code, agent_failure: { code, error: FAILURES[code], ...(turn.agent_settings.planned ? { planned: true } : {}) } });
    } else Object.assign(turn, { completed_at: this.iso, agent_finish_reason: "stop" });
    return fitted(turn);
  }
}

/** The newest steps say most about how it ended, so the first ones lose what they printed. */
function fitted(turn) {
  let over = Buffer.byteLength(JSON.stringify(turn)) - TURN_BYTES;
  for (const item of turn.agent_activity) {
    if (over <= 0) break;
    for (const key of ["output", "sections", "sources"]) {
      if (item[key] === undefined) continue;
      over -= Buffer.byteLength(JSON.stringify(item[key]));
      delete item[key];
    }
  }
  return turn;
}

/** The questions and answers of one record, oldest first. `lines` as they stand in the file. */
export async function readRun(lines, run, { known = () => "", now = Date.now() } = {}) {
  const turns = [];
  let current = null, index = 0, at = run.at;
  const begin = (question) => {
    if (current) turns.push(current.close(run, known));
    current = question ? new Replay({ run, question: question.slice(0, TEXT_CHARS).toWellFormed(), at, first: !index, index }) : null;
    index += 1;
  };
  for await (const raw of lines) {
    if (!TOLD.test(raw)) continue;
    let line;
    try {
      line = JSON.parse(raw);
    } catch {
      continue; // cut off in the middle
    }
    if (!line || line.isSidechain) continue;
    const time = Date.parse(line.timestamp);
    // A line can be older than the one before it, and no step takes less than no time.
    if (time > at) at = time;
    if (current) current.now = at;
    if (line.type === "user" && line.message) {
      const { content } = line.message, text = said(content), { kind, subkind } = line.origin || {};
      if (list(content).some(({ type }) => type === "tool_result")) current?.results(line);
      else if (STOPPED.test(text)) {
        if (current) current.stopped = true;
      } else if (line.isMeta || line.isCompactSummary) continue;
      else if (subkind === "scheduled-trigger" || /^\s*<scheduled-task\b/.test(text)) begin(promptOf(text));
      else if (kind === "human" || (!kind && !NOT_SAID.test(text))) {
        if (text.trim()) begin(text.trim());
      } else current?.again();
    } else if (line.type === "assistant" && line.message) current?.assistant(line);
    else if (line.type === "attachment" && line.attachment?.type === "queued_command") {
      const { origin, prompt } = line.attachment;
      if (origin?.kind === "human" && said(prompt).trim()) current?.note(said(prompt).trim());
    } else if (line.type === "system" && line.subtype === "compact_boundary") current?.claude.message(line);
  }
  if (!current) return turns;
  // Somebody may just be going on with it in the app: that question is not answered yet.
  if (!current.ended && !current.stopped && now - at < QUIET) {
    current.claude.finish({});
    return turns;
  }
  begin("");
  return turns;
}

export class Opened {
  constructor({ carried, schedules, access, providers, log = () => {} }) {
    Object.assign(this, { carried, schedules, access, providers, log });
  }

  /** The chat of this run: the one there is, or a new one. */
  async open({ task, run: id, title }) {
    const run = await this.schedules.openable(task, id);
    if (!run) throw new Refusal(404, "run_unknown", { recoverable: false });
    // Gone on with in the app since, it is another conversation.
    const request = `claude-app-${id}-${run.turns}`;
    const made = this.carried.made(request);
    if (made) return made;
    const turns = (await this.read(run)).slice(-MOST_TURNS);
    if (!turns.length) throw new Refusal(409, "run_unreadable", { recoverable: false });
    const place = this.placeOf(run.cwd);
    return this.carried.begin({ request, title, temporary: false, turns }, true, {
      // What Claude read may stand in it, as in a chat that worked in a folder (access.mjs `keyed`).
      keyed: true, provider: "claude", answered: turns.some(({ assistant_response: answer }) => answer), title_source: title ? "user" : "", updated_at: turns.at(-1).updated_at, ...(place ? { project: place } : {}),
    });
  }

  async read(run) {
    try {
      if ((await fs.promises.stat(run.file)).size > RECORD_BYTES) return [];
      const model = (name) => this.providers.entry("claude", name);
      return await readRun(readline.createInterface({ input: fs.createReadStream(run.file, "utf8"), crlfDelay: Infinity }), run, { known: model });
    } catch (error) {
      this.log("run_unreadable", { error: error.code || error.name });
      return [];
    }
  }

  /** The folder it worked in, where chats may work in it too. The person can still choose another one. */
  placeOf(cwd) {
    const folder = this.access.places.find(({ path: place }) => place === cwd);
    if (!folder) return null;
    try {
      const { id, name, access } = this.access.place({}, { id: folder.id, access: "folder" });
      return { id, name, access };
    } catch (error) {
      if (error instanceof Refusal) return null;
      throw error;
    }
  }
}
