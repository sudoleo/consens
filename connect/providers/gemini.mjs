/**
 * Gemini through Google's own `agy` (Antigravity CLI) on the person's sign-in,
 * driven as an editor drives it: `agy acp` speaks the Agent Client Protocol,
 * one JSON object per line. This program never sees the sign-in, which `agy`
 * keeps in the system's keychain, and hands it no key of any kind.
 *
 * What stands in no document of Google's is not guessed at: a request nobody
 * here can read is refused, and a step that ran without having asked ends the
 * answer.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { clip, Answer, webSources } from "../answer.mjs";
import { geminiPermission, geminiQuestion } from "../asking.mjs";
import { writeGitLogin } from "../gitlogin.mjs";
import { privateDir, writePrivate } from "../paths.mjs";
import { planOf } from "../plan.mjs";
import { lies } from "../places.mjs";
import { besideProxy, childEnv, geminiEnv, geminiSettings, LONGEST_COMMAND, validEffort, validModel, writeGit } from "../policy.mjs";
import { JsonLines, run } from "../process.mjs";
import { accountKey, maskAccount, shownPath } from "../text.mjs";
import { Unknown } from "../unknown.mjs";
import { VERSION } from "../version.mjs";
import { attachmentsFor } from "./chatgpt.mjs";
import { newEnough } from "./claude.mjs";
import { Retries } from "./retries.mjs";

/** Before it, a session that went on ran its commands in another folder than it was told. */
export const MINIMUM_GEMINI = "1.6.1";
const REQUEST_TIMEOUT = 30_000;
const CANCEL_GRACE = 5000;
/** It writes its record of the chat as it ends by itself. */
const LEAVING = 2000;
const MOST_MODELS = 12;
/** The one in which it asks before it changes a file or runs a command. */
const ASKS = "default";

const refused = (code) => Object.assign(new Error(code), { code });

export async function findGemini({ env = process.env, home = os.homedir() } = {}) {
  const windows = process.platform === "win32";
  const folders = [path.join(home, ".local", "bin"), ...(windows ? [path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "agy", "bin")] : []),
    ...(env.PATH || "").split(path.delimiter).filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin"];
  let old = null;
  for (const file of new Set(folders.map((folder) => path.join(folder, windows ? "agy.exe" : "agy")))) {
    if (!path.isAbsolute(file) || !fs.existsSync(file)) continue;
    const { code, stdout } = await run(file, ["--version"], { env: childEnv(env), cwd: os.tmpdir() });
    if (code !== 0) continue;
    if (newEnough(stdout, MINIMUM_GEMINI)) return { command: file };
    old ||= { command: file, outdated: true };
  }
  return old;
}

/** Whoever it does not name cannot be told from the next one, and then nobody's chats may go on here. */
export async function geminiStatus(command, env = childEnv()) {
  const { code, stdout } = await run(command, ["login", "--status"], { env, cwd: os.tmpdir() });
  const nobody = { account: "", plan: "" };
  if (code === 1) return { ...nobody, state: "signed_out", detail: "signed_out" };
  if (code !== 0) return { ...nobody, state: "error", detail: "provider_error" };
  const [email = ""] = /[^\s<>"'(),;:]+@[^\s<>"'(),;:@]+\.[a-z]{2,}/i.exec(stdout) || [];
  return email ? { ...nobody, state: "ready", detail: "", account: maskAccount(email), owner: accountKey(email) } : { ...nobody, state: "error", detail: "not_eligible" };
}

const optionOf = (said, id) => (Array.isArray(said?.configOptions) ? said.configOptions : []).find((option) => option?.id === id);
/** Options come flat or in groups. */
const valuesOf = (option) => (Array.isArray(option?.options) ? option.options : []).flatMap((entry) => (Array.isArray(entry?.options) ? entry.options : [entry])).filter((entry) => typeof entry?.value === "string");
const effortOf = ({ value }) => ({ extra: "xhigh" }[value.toLowerCase()] || value.toLowerCase());

/** Google's account offers models of other makers as well. A plan stands for one family, or an answer could be checked by the model that wrote it. */
const ofGemini = ({ value, name }) => validModel(value) && /^gemini/i.test(value) && /^gemini/i.test(name || value);

/** The models of the plan and how long each may think. No model is asked. */
export async function readGeminiModels({ command, dir, env = process.env }) {
  const cwd = privateDir(path.join(dir, "empty"));
  const line = new Line({ command, cwd, env: childEnv(env), dir: path.join(dir, "home"), settings: geminiSettings({ review: true }) });
  try {
    await line.begin();
    const session = await line.request("session/new", { cwd, mcpServers: [] });
    const first = optionOf(session, "model");
    const models = [];
    for (const entry of valuesOf(first).filter(ofGemini).slice(0, MOST_MODELS)) {
      const chosen = entry.value === first.currentValue ? session : await line.choose(session.sessionId, "model", entry.value);
      models.push({ id: entry.value, label: clip(entry.name || entry.value, 60), efforts: [...new Set(valuesOf(optionOf(chosen, "thought_level")).map(effortOf))].filter(validEffort), default: entry.value === first.currentValue });
    }
    if (models.length && !models.some((model) => model.default)) models[0].default = true;
    return models;
  } finally {
    line.close();
  }
}

const WORDS = [
  [/quota|RESOURCE_EXHAUSTED|usage limit|limit reached/i, "limit_reached"],
  [/not (?:signed|logged) in|authentication required|unauthenticated/i, "signed_out"],
  [/context window|too (?:large|long)/i, "too_large"],
  [/model\b.*\bnot (?:found|available|supported)/i, "model_unavailable"],
  [/overloaded|unavailable|high demand|try again later/i, "provider_busy"],
];
const NUMBERS = { [-32000]: "signed_out", [-32002]: "session_lost" };

export function geminiFailure(error) {
  if (error?.code && typeof error.code === "string") return error.code;
  const { code, message = "" } = error?.detail || {};
  return NUMBERS[code] || WORDS.find(([pattern]) => pattern.test(String(message)))?.[1] || "provider_error";
}

/**
 * What a folder brings along that `agy` would start by itself. A hook can also
 * say yes in the person's place, so there is no chat in such a folder. It looks
 * up to the root of the repository.
 */
export function startsPrograms(folder) {
  for (let at = folder; ; at = path.dirname(at)) {
    if (["hooks.json", "mcp_config.json", "plugins.json", "plugins"].some((name) => fs.existsSync(path.join(at, ".agents", name)))) return true;
    if (at === path.dirname(at) || fs.existsSync(path.join(at, ".git"))) return false;
  }
}

/** One running `agy acp`. `dir` takes the place of the person's `~/.gemini`: their settings, hooks and rules do not count here. */
class Line {
  constructor({ command, dir, settings, cwd, env, tmp = "", orphans = true, onUpdate = () => {}, onRequest = null, onExit = () => {} }) {
    Object.assign(this, { onUpdate, onRequest, calls: new Map(), next: 0 });
    privateDir(path.join(dir, "antigravity-cli"));
    // Read at every start, and a command of an earlier answer could have left something there.
    for (const name of ["config", "AGENTS.md", "GEMINI.md"]) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    writePrivate(path.join(dir, "antigravity-cli", "settings.json"), JSON.stringify(settings, null, 2));
    this.lines = new JsonLines(command, ["acp", "--gemini-dir", dir, "--disable-telemetry"], {
      cwd, env, tmp, orphans,
      onMessage: (message) => this.message(message),
      onExit: () => {
        for (const { reject } of this.calls.values()) reject(new Error("exit"));
        this.calls.clear();
        onExit();
      },
    });
  }

  message({ id, method, params, result, error }) {
    this.heard = Date.now();
    if (id !== undefined && method) this.serve(id, method, params || {});
    else if (method) this.onUpdate(method, params || {});
    else {
      const call = this.calls.get(id);
      this.calls.delete(id);
      if (error) call?.reject(Object.assign(new Error("rpc"), { detail: error }));
      else call?.resolve(result || {});
    }
  }

  async serve(id, method, params) {
    const result = await this.onRequest?.(id, method, params).catch(() => null);
    this.send(result ? { id, result } : { id, error: { code: -32601, message: "not available" } });
  }

  send(message) {
    return this.lines.send({ jsonrpc: "2.0", ...message });
  }

  request(method, params, limit = REQUEST_TIMEOUT) {
    return new Promise((resolve, reject) => {
      this.next += 1;
      const id = this.next;
      const timer = limit ? setTimeout(() => {
        this.calls.delete(id);
        reject(new Error("timeout"));
      }, limit) : null;
      const settle = (done) => (value) => {
        clearTimeout(timer);
        done(value);
      };
      this.calls.set(id, { resolve: settle(resolve), reject: settle(reject) });
      if (!this.send({ id, method, params })) this.calls.get(id).reject(new Error("exit"));
    });
  }

  async begin() {
    const { protocolVersion } = await this.request("initialize", {
      protocolVersion: 1, clientInfo: { name: "consens-connect", title: "consens", version: VERSION },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
    });
    if (protocolVersion !== 1) throw refused("update_required");
  }

  /** Sets one of its options and makes sure that it holds. */
  async choose(sessionId, configId, value) {
    const said = await this.request("session/set_config_option", { sessionId, configId, value });
    if (optionOf(said, configId)?.currentValue !== value) throw refused("model_unavailable");
    return said;
  }

  close() {
    if (!this.lines.alive) return;
    this.lines.child.stdin.end();
    setTimeout(() => this.lines.kill(), LEAVING).unref();
  }
}

const STATES = { pending: "running", in_progress: "running", completed: "succeeded", failed: "failed" };
const strings = (...values) => [...new Set(values.filter((value) => typeof value === "string" && value))];

/** The files a step names, wherever it names them. */
export const filesOf = ({ rawInput, locations, content }) => strings(
  rawInput?.Path, ...(Array.isArray(locations) ? locations : []).map((place) => place?.path),
  ...(Array.isArray(content) ? content : []).map((part) => (part?.type === "diff" ? part.path : "")),
);
const wordsOf = (content) => (Array.isArray(content) ? content : []).map((part) => (part?.type === "content" && part.content?.type === "text" ? part.content.text : "")).filter(Boolean).join("\n");
/** This program shows its own tools by itself (toolbox.mjs). */
const ownTool = ({ rawInput, title }) => rawInput?.ServerName === "consens" || /^mcp_consens_/.test(title || "");

const CHANGES = ["edit", "delete", "move"];
const kindOf = ({ kind, rawInput }) => (rawInput?.CommandLine !== undefined ? "execute" : kind || "other");

function describe(tool, workspace) {
  const { title, rawInput, rawOutput, content } = tool, kind = kindOf(tool), state = STATES[tool.status] || "running";
  if (ownTool(tool)) return null;
  if (kind === "execute") return { name: "command", state, command: String(rawInput?.CommandLine || title || ""), cwd: null, ...(wordsOf(content) ? { output: wordsOf(content) } : {}) };
  const paths = filesOf(tool).map((file) => shownPath(workspace, file));
  if (CHANGES.includes(kind)) return { name: "edit", state, paths, path: paths.join(", ") };
  if (kind === "read") return { name: "read", state, path: paths[0] || "" };
  if (kind === "search") return { name: "search", state, query: String(rawInput?.query || title || ""), sources: webSources(Array.isArray(rawOutput?.results) ? rawOutput.results : []) };
  if (kind === "fetch") return { name: "fetch", state, url: String(rawInput?.Url || rawInput?.url || "") };
  return kind === "think" ? null : { name: "other", state };
}

/** For the log a reviewer reads: `agy` shows the lines it changed, and only of a new file all of them. */
function wrote({ content, locations }) {
  const lines = (text, mark) => (text ? text.replace(/\n$/, "").split("\n").map((line) => mark + line) : []);
  return (Array.isArray(content) ? content : []).filter((part) => part?.type === "diff" && typeof part.path === "string" && typeof part.newText === "string").map(({ path: file, oldText, newText }) => (
    typeof oldText === "string" ? { path: file, hunks: [{ start: locations?.find?.((place) => place?.path === file)?.line || 1, marked: [...lines(oldText, "-"), ...lines(newText, "+")] }] } : { path: file, was: null, text: newText }));
}

/** Nothing the person or this program has to know. */
const QUIET = new Set(["user_message_chunk", "available_commands_update", "config_option_update", "session_info_update", "notice", "subagent_update"]);

/** One question answered by Gemini. */
class GeminiTurn {
  constructor({ workspace, emit, finish, giveUp, patience, unknown }) {
    Object.assign(this, { workspace, emit, unknown });
    this.answer = new Answer(emit);
    this.retries = new Retries({ emit, giveUp, ...patience });
    this.finish = (event) => { this.retries.over(); finish(event); };
    /** Everything known of a step: an update names only what changed. */
    this.steps = new Map();
    this.since = new Map();
    this.written = new Set();
    /** Questions to the model that are not answered yet: the one that began, and what the person said with a no. */
    this.open = 0;
    this.message = "";
    this.context = null;
  }

  get atWork() {
    return [...this.since.values()].some((since) => Date.now() - since < LONGEST_COMMAND);
  }

  update({ sessionUpdate: kind, ...said }) {
    this.retries.over();
    if (kind === "agent_message_chunk") {
      const id = said.messageId || this.message;
      if (this.message && id !== this.message) this.answer.setAside();
      this.message = id;
      if (said.content?.type === "text") this.answer.add(said.content.text);
    } else if (kind === "agent_thought_chunk") this.emit({ k: "reasoning", id: String(said.messageId || "thought").slice(-100), text: String(said.content?.text || "") });
    else if (kind === "tool_call" || kind === "tool_call_update") this.step(said);
    else if (kind === "plan") this.emit({ k: "plan", items: planOf((Array.isArray(said.entries) ? said.entries : []).map((entry) => ({ content: entry?.content, status: entry?.status }))) });
    else if (kind === "usage_update") this.context = said.used > 0 && said.size > 0 ? { used: said.used, window: said.size } : this.context;
    else if (kind === "compaction_update") this.emit({ k: "compact", state: said.status === "completed" ? "compacted" : "compacting" });
    else if (!QUIET.has(kind)) this.unknown.heard("event", kind);
  }

  /** What is known of a step after `change`, also from the question whether it may run. */
  known(change) {
    const given = Object.fromEntries(Object.entries(change || {}).filter(([, value]) => value !== null && value !== undefined));
    const step = { ...this.steps.get(change?.toolCallId), ...given };
    this.steps.set(change?.toolCallId, step);
    return step;
  }

  step(change) {
    const step = this.known(change);
    if (["completed", "failed"].includes(step.status)) this.since.delete(step.toolCallId);
    else if (!this.since.has(step.toolCallId)) this.since.set(step.toolCallId, Date.now());
    const tool = describe(step, this.workspace);
    if (tool) this.answer.tool(step.toolCallId, tool);
    if (tool?.name === "edit" && step.status === "completed" && !this.written.has(step.toolCallId)) {
      this.written.add(step.toolCallId);
      this.emit({ k: "wrote", steps: wrote(step) });
    }
  }

  done(reason, { model, session }) {
    if (this.stopping || reason === "cancelled") return this.fail("cancelled", session);
    if (reason !== "end_turn") return this.fail({ refusal: "declined", max_tokens: "cut_short", max_turn_requests: "cut_short" }[reason] || "provider_error", session);
    this.answer.settle("succeeded");
    return this.finish({ k: "done", text: this.answer.text, model, session, ...(this.context ? { context: this.context } : {}) });
  }

  fail(code, session) {
    this.answer.settle(code === "cancelled" ? "cancelled" : "failed");
    this.finish({ k: "failed", code, session });
  }
}

/** One running `agy acp` for one chat. */
export class GeminiSession {
  /** `review`: it only reads what stands in the question. With `access` "read" it reads files as well and can change nothing. */
  constructor({ command, dir, workspace, reads = [], tmp, model, effort, instructions, session, commands, access = "own", tools = null, review = false, log = () => {}, env = process.env, patience }) {
    Object.assign(this, { dir, workspace, reads, model, effort, instructions, commands, access, tools, review, log, patience, thread: session || "", resuming: Boolean(session), turn: null });
    this.locked = review || access === "read";
    this.unknown = new Unknown("gemini", log);
    /** Its questions that are still open, with what takes each one back, and the steps that got a yes. */
    this.asked = new Map();
    this.granted = new Set();
    if (startsPrograms(workspace)) throw refused("sandbox_unavailable");
    privateDir(tmp);
    const gitFile = writeGit({ access, tmp });
    const login = access === "folder" && commands && !review ? writeGitLogin({ base: gitFile, dir: path.join(dir, "git"), folder: workspace, env }) : "";
    this.line = new Line({
      command, dir, cwd: workspace, settings: geminiSettings({ commands, access, reads, review }),
      // CONSENS_SESSION is how the next start of this program knows it after a crash (process.mjs, strays).
      env: childEnv(env, { ...geminiEnv({ access, env, file: login || gitFile }), CONSENS_SESSION: tmp, ...(tools ? besideProxy(env) : {}) }),
      tmp: commands ? tmp : "", orphans: access === "own",
      onUpdate: (method, params) => this.update(method, params),
      onRequest: (id, method, params) => this.serve(id, method, params),
      onExit: () => this.turn?.fail(this.turn.stopping ? "cancelled" : this.turn.unanswered ? "provider_busy" : "provider_error", this.thread),
    });
    this.ready = this.open();
    this.ready.catch(() => {});
  }

  get id() { return this.thread; }

  get pid() { return this.line.lines.child.pid || 0; }

  get alive() { return this.line.lines.alive; }

  get gone() { return this.line.lines.gone; }

  get heard() { return this.line.heard; }

  get atWork() { return Boolean(this.turn?.atWork); }

  async open() {
    await this.line.begin();
    const { url, token } = this.tools || {};
    const place = { cwd: this.workspace, mcpServers: url ? [{ type: "http", name: "consens", url, headers: [{ name: "Authorization", value: `Bearer ${token}` }] }] : [] };
    const said = this.resuming ? await this.line.request("session/resume", { sessionId: this.thread, ...place }) : await this.line.request("session/new", place);
    if (!this.resuming) this.thread = String(said.sessionId || "");
    if (!this.thread) throw refused("provider_error");
    // Nothing is asked before it is certain that each step will ask.
    const mode = said.modes?.currentModeId ?? optionOf(said, "mode")?.currentValue;
    if (!mode) throw refused("sandbox_unavailable");
    if (mode !== ASKS) await this.line.request("session/set_mode", { sessionId: this.thread, modeId: ASKS }).catch(() => { throw refused("sandbox_unavailable"); });
    this.settled = true;
    const now = optionOf(said, "model")?.currentValue === this.model ? said : await this.line.choose(this.thread, "model", this.model);
    const level = this.effort && valuesOf(optionOf(now, "thought_level")).find((entry) => effortOf(entry) === this.effort)?.value;
    if (level && optionOf(now, "thought_level").currentValue !== level) await this.line.choose(this.thread, "thought_level", level);
  }

  /** What it was told is not what it does. */
  strayed() {
    this.log("policy_broken", { provider: "gemini" });
    this.turn?.fail("sandbox_unavailable", this.thread);
    this.line.lines.kill("SIGKILL");
  }

  update(method, params) {
    if (method === "$/cancel_request") {
      this.asked.get(params.requestId)?.();
      return;
    }
    if (method !== "session/update") {
      this.unknown.heard("event", method);
      return;
    }
    const { sessionId, update = {} } = params;
    if (update.sessionUpdate === "current_mode_update") {
      // It says so of the mode it began in as well, which `open` changes.
      if (this.settled && update.currentModeId !== ASKS) this.strayed();
      return;
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      // Work nobody asked for would use up the plan unseen.
      if (!this.turn) {
        this.line.lines.kill("SIGKILL");
        return;
      }
      const step = this.turn.known(update);
      if (step.status === "completed" && !this.may(step)) {
        this.strayed();
        return;
      }
    }
    if (sessionId === this.thread) this.turn?.update(update);
  }

  /** Whether a step that is over could be done without a yes, or had one. */
  may(step) {
    const kind = kindOf(step);
    if (this.access === "all" && !this.review) return true;
    if (kind === "read") return !this.review;
    if (![...CHANGES, "execute", "fetch"].includes(kind) || this.granted.has(step.toolCallId)) return true;
    // Its own notes on the chat.
    const files = filesOf(step);
    return !this.locked && CHANGES.includes(kind) && files.length > 0 && files.every((file) => lies(this.dir, file));
  }

  async serve(id, method, params) {
    const { turn } = this;
    const withdrawn = new Promise((resolve) => { this.asked.set(id, resolve); });
    try {
      if (method === "session/request_permission") {
        turn?.retries.over();
        const tool = turn?.known(params.toolCall);
        const given = turn?.hold && !turn.stopping ? await geminiPermission({ kind: kindOf(tool), input: tool.rawInput || {}, title: tool.title, files: filesOf(tool), own: ownTool(tool), options: params.options }, {
          folder: this.workspace, access: this.locked ? "read" : this.access, commands: this.commands, there: turn.there, hold: turn.hold, withdrawn, tell: (text) => this.tell(turn, text),
        }) : null;
        // While a stop goes on, the protocol wants every open question taken back.
        if (!given || turn.stopping) return { outcome: { outcome: "cancelled" } };
        if (given.yes) this.granted.add(tool.toolCallId);
        return { outcome: { outcome: "selected", optionId: given.optionId } };
      }
      if (method === "elicitation/create" && params.mode === "form" && turn?.hold && !turn.stopping && !this.locked) {
        return await geminiQuestion(params, { hold: turn.hold, withdrawn, tell: (text) => this.tell(turn, text) });
      }
      return null;
    } finally {
      this.asked.delete(id);
    }
  }

  /** A question that comes while it works steers the work: that is how the protocol is meant here. */
  tell(turn, text) {
    if (this.turn === turn && !turn.stopping) this.prompt(turn, [{ type: "text", text }]);
  }

  prompt(turn, prompt) {
    turn.open += 1;
    turn.retries.asked();
    this.line.request("session/prompt", { sessionId: this.thread, prompt }, 0).then(({ stopReason }) => {
      turn.open -= 1;
      if (this.turn === turn && (!turn.open || stopReason !== "end_turn")) turn.done(stopReason, { model: this.model, session: this.thread });
    }, (error) => { if (this.turn === turn) turn.fail(turn.stopping ? "cancelled" : geminiFailure(error), this.thread); });
  }

  /** `begin` and `there` as in ClaudeSession.ask. */
  ask(question, emit, { attachments = [], hold, begin = () => null, there = () => true } = {}) {
    const { images, text } = attachmentsFor(attachments, { commands: !this.review });
    return new Promise((resolve) => {
      const finish = (event) => {
        if (this.turn !== turn) return;
        this.turn = null;
        resolve(event);
      };
      const turn = new GeminiTurn({ workspace: this.workspace, emit, finish, unknown: this.unknown, patience: this.patience, giveUp: () => {
        if (this.turn !== turn) return;
        turn.unanswered = true;
        this.line.lines.kill();
      } });
      Object.assign(turn, { hold, there });
      this.turn = turn;
      emit({ k: "status", state: "starting" });
      this.ready.then(async () => {
        if (turn.stopping) return turn.fail("cancelled", this.thread);
        const end = this.turn === turn && await begin();
        if (this.turn !== turn) return undefined;
        if (end) return finish(end);
        if (turn.stopping) return turn.fail("cancelled", this.thread);
        // It has no place of its own for them that Google describes. Said once to each program: what it was told before may have changed.
        const told = this.instructions ? [{ type: "text", text: `The app this chat runs in says, not the person:\n<app_instructions>\n${this.instructions}\n</app_instructions>` }] : [];
        this.instructions = "";
        return this.prompt(turn, [...told, { type: "text", text: question + text }, ...images.map((url) => {
          const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/s.exec(url);
          return { type: "image", mimeType, data };
        })]);
      }).catch((error) => {
        turn.fail(geminiFailure(error), this.thread);
        this.line.lines.kill();
      });
    });
  }

  /** Google's documents do not say when a message has been read. So it waits for the end of the answer, where it cannot get lost. */
  async note() { return false; }

  async hurry() { return false; }

  async shorten() { return { k: "failed", code: "not_shortened", session: this.thread }; }

  stop() {
    const { turn } = this;
    if (!turn || turn.stopping) return;
    turn.stopping = true;
    if (turn.open) this.line.send({ method: "session/cancel", params: { sessionId: this.thread } });
    for (const takeBack of this.asked.values()) takeBack();
    setTimeout(() => {
      if (this.turn === turn) this.line.lines.kill();
    }, CANCEL_GRACE).unref();
  }

  close() {
    this.line.close();
  }
}
