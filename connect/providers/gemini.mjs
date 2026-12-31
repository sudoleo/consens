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
import { fileURLToPath } from "node:url";

import { Answer, clip, liveInput, webSources } from "../answer.mjs";
import { geminiPermission, geminiQuestion, mayWrite, real } from "../asking.mjs";
import { writeGitLogin } from "../gitlogin.mjs";
import { privateDir, writePrivate } from "../paths.mjs";
import { planOf } from "../plan.mjs";
import { lies } from "../places.mjs";
import { besideProxy, childEnv, geminiEnv, geminiSettings, LONGEST_COMMAND, OWN_TOOLS, validEffort, validModel, writeGit } from "../policy.mjs";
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
/** It asks Google, which takes some seconds. */
const USAGE_LIMIT = 20_000;
const GO_ON = "The last step was broken off so that my message above is read at once. Go on with it in mind.";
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
    // Linux hands an empty file to a shell, which has no complaint about it.
    if (code !== 0 || !stdout.trim()) continue;
    if (newEnough(stdout, MINIMUM_GEMINI)) return { command: file };
    old ||= { command: file, outdated: true };
  }
  return old;
}

const ADDRESS = /[^\s<>"'(),;:]+@[^\s<>"'(),;:@]+\.[a-z]{2,}/i;

/** Whoever it does not name cannot be told from the next one, and then nobody's chats may go on here. */
export async function geminiStatus(command, env = childEnv()) {
  const { code, stdout, stderr } = await run(command, ["login", "--status"], { env, cwd: os.tmpdir() });
  const nobody = { account: "", plan: "" };
  if (code === 1) return { ...nobody, state: "signed_out", detail: "signed_out" };
  if (code !== 0) return { ...nobody, state: "error", detail: "provider_error" };
  // Google describes the exit code only, not where the name stands.
  const [email = ""] = ADDRESS.exec(stdout) || ADDRESS.exec(stderr) || [];
  return email ? { ...nobody, state: "ready", detail: "", account: maskAccount(email), owner: accountKey(email) } : { ...nobody, state: "signed_out", detail: "account_unnamed" };
}

/**
 * How much of the plan Google's own models have used up. The account can have a
 * second group for models of other makers, which are not offered here. A free
 * account has no window of five hours.
 */
export function geminiWindows(said) {
  const groups = said?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const windows = new Map();
  for (const { name, buckets } of groups.filter(Boolean)) {
    for (const bucket of Array.isArray(buckets) ? buckets.filter(Boolean) : []) {
      const window = { "5h": "five_hour", weekly: "seven_day" }[bucket.window], left = bucket.remaining_fraction;
      // A share outside of 0 to 1 is counted in some other way than Google describes.
      if (!window || !(left >= 0 && left <= 1) || !/^gemini/i.test(bucket.id || name || "")) continue;
      const used = 1 - left, ends = Date.parse(bucket.reset_time) / 1000;
      // Of two that share a window the fuller one stops the work first. A window nobody has begun names a time long past.
      if (!(windows.get(window)?.used >= used)) windows.set(window, { window, used, resets_at: ends > Date.now() / 1000 ? ends : null });
    }
  }
  return [...windows.values()];
}

/** The plan's windows, or null when `agy` does not say. No model is asked. */
export async function readGeminiUsage({ command, env = childEnv() }) {
  const { code, stdout } = await run(command, ["usage", "--json"], { env, cwd: os.tmpdir(), timeout: USAGE_LIMIT });
  try {
    return code === 0 ? geminiWindows(JSON.parse(stdout)) : null;
  } catch {
    return null;
  }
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
    if (!Array.isArray(first?.options)) throw refused("models_unavailable");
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
  [/not eligible for/i, "not_eligible"],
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

/** Both spellings of the folder count for `agy`. An agent of a project's own can bring its own servers and rules for what may run. */
const STARTS = [...[".agents", ".agent"].flatMap((folder) => ["hooks.json", "mcp_config.json", "plugins.json", "plugins", "sidecars.json", "agents.json", "agents"].map((name) => path.join(folder, name))), path.join(".gemini", "config.json")];

/**
 * What a folder brings along that `agy` would start by itself. A hook can also
 * say yes in the person's place, so there is no chat in such a folder. In a
 * repository everything up to its root counts. Without one it is the folder
 * alone: what lies further up, `~/.agents` for one, belongs to the person.
 */
export function startsPrograms(folder) {
  const way = [folder];
  while (path.dirname(way.at(-1)) !== way.at(-1)) way.push(path.dirname(way.at(-1)));
  const root = way.findIndex((at) => fs.existsSync(path.join(at, ".git")));
  return way.slice(0, Math.max(root, 0) + 1).some((at) => STARTS.some((name) => fs.existsSync(path.join(at, name))));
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
    return new Promise((resolve, reject) => this.call(method, params, resolve, reject, limit));
  }

  // A refused prompt must be settled before a thought on the next line of the same block.
  call(method, params, resolve, reject, limit = 0) {
    const id = ++this.next;
    const timer = limit ? setTimeout(() => {
      this.calls.delete(id);
      reject(new Error("timeout"));
    }, limit) : null;
    const settle = (done) => (value) => {
      clearTimeout(timer);
      done(value);
    };
    const call = { resolve: settle(resolve), reject: settle(reject) };
    this.calls.set(id, call);
    if (!this.send({ id, method, params }) && this.calls.delete(id)) call.reject(new Error("exit"));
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

const partsOf = ({ content }, type) => (Array.isArray(content) ? content : []).filter((part) => part?.type === type);
const NAMES_A_FILE = /(?:path|file|folder|dir|directory|destination)s?$|directories$/i;
/** The last word of a name behind which stand words, or what is looked for, whatever they begin with. */
const PROSE = new Set(["text", "content", "prompt", "query", "command", "commandline", "line", "code", "string", "instruction", "description", "summary", "action", "message", "reason", "title", "url", "pattern", "regex", "term", "include", "exclude"]);
const isProse = (name) => PROSE.has(name.split(/[_-]|(?<=[a-z])(?=[A-Z])/).at(-1).toLowerCase().replace(/s$/, ""));
const IS_FILE = /^file:/i;

/** Whether a value leads somewhere by itself, whatever it is called: one that begins at the root only where its first folder exists, for "/api/users" is no file. */
function isPlace(value) {
  if (IS_FILE.test(value) || /^(?:~|\.\.)(?:[/\\]|$)/.test(value)) return true;
  if (!path.isAbsolute(value)) return false;
  const { root } = path.parse(value), [first] = path.normalize(value).slice(root.length).split(path.sep);
  return !first || fs.existsSync(path.join(root, first));
}

/** Every text in `value`, with the name of its field and whether one above that names files, as in "Files". */
function textsIn(value, name = "", below = false) {
  if (typeof value === "string") return [{ value, name, below }];
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((one) => textsIn(one, name, below));
  // What is handed to a tool of a server is that tool's business and names no file of the step.
  return Object.entries(value).flatMap(([key, one]) => (key === "Arguments" && value.ServerName !== undefined ? [] : textsIn(one, key, below || NAMES_A_FILE.test(name))));
}

/** Where a step leads besides: whatever is a place and not words. Not for what it writes, where a value like that can be what stands in the file. */
export const placesOf = (step) => strings(...textsIn(step.rawInput).filter(({ value, name }) => !isProse(name) && isPlace(value)).map(({ value }) => value));

/** The files a step names, wherever it names them. */
export const filesOf = (step) => strings(
  ...textsIn(step.rawInput).filter(({ value, name, below }) => NAMES_A_FILE.test(name) || (below && !isProse(name) && (path.isAbsolute(value) || isPlace(value)))).map(({ value }) => value),
  ...(Array.isArray(step.locations) ? step.locations : []).map((place) => place?.path), ...partsOf(step, "diff").map((part) => part.path),
  ...partsOf(step, "content").map(({ content }) => content?.uri || content?.resource?.uri).filter((uri) => IS_FILE.test(uri)),
);
const wordsOf = (step) => partsOf(step, "content").map((part) => (part.content?.type === "text" ? part.content.text : "")).filter(Boolean).join("\n");

/** Where a name leads, however it is written and through whatever link, or "" when nobody can tell. */
function leads(workspace, name) {
  try {
    if (IS_FILE.test(name)) return real(fileURLToPath(name));
    return real(/^~(?=[/\\]|$)/.test(name) ? path.join(os.homedir(), name.slice(1)) : path.resolve(workspace, name));
  } catch {
    return "";
  }
}

const CHANGES = ["edit", "delete", "move"];
const KNOWN = new Set([...CHANGES, "read", "search", "execute", "fetch", "think"]);
const addressOf = ({ rawInput }) => String(rawInput?.Url || rawInput?.url || "");

/**
 * The tool a step calls at this program's own server, null for any other step. It goes by the name
 * `agy` gives (since 1.6.5): that is its own word for what runs and not the
 * model's. A tool it has not shown to the model goes through `call_mcp_tool`,
 * and `agy` tells that as "execute" although no command runs.
 */
const namedTool = ({ name, rawInput }) => {
  if (name === "call_mcp_tool") return rawInput?.ServerName === "consens" ? String(rawInput.ToolName) : null;
  return /^mcp_consens_(\w+)$/.exec(name || "")?.[1] ?? null;
};

/** What a step does counts, whatever it calls itself. */
export function kindOf(step) {
  if (step.rawInput?.CommandLine !== undefined) return "execute";
  // What such a tool is given, an address for one, is its own business. One that is not there does nothing: the server refuses it.
  if (namedTool(step) !== null) return "other";
  if (CHANGES.includes(step.kind)) return step.kind;
  if (partsOf(step, "diff").length) return "edit";
  return addressOf(step) ? "fetch" : step.kind || "other";
}

/** This program shows its own tools by itself (toolbox.mjs) and lets them run unasked. Without a name there is only the title, words of `agy`'s: it has to be the whole name of one, and nothing in the step may say that it does something else. */
export function ownTool(step) {
  if (kindOf(step) !== "other") return false;
  if (step.name !== undefined) return OWN_TOOLS.includes(namedTool(step));
  if (filesOf(step).length) return false;
  const { ServerName: server, ToolName: tool } = step.rawInput || {};
  return OWN_TOOLS.includes(server === undefined ? /^mcp_consens_(\w+)$/.exec(step.title || "")?.[1] : server === "consens" && tool);
}

/** Where a command really runs. */
const cwdOf = ({ rawInput }, workspace) => {
  const given = String(rawInput?.Cwd || workspace);
  return leads(workspace, given) || path.resolve(workspace, given);
};

/** What a yes was for. A step that turns into another one afterwards has none. */
const meant = (step, workspace) => JSON.stringify([kindOf(step), step.rawInput?.CommandLine, cwdOf(step, workspace), addressOf(step)]);

/** Its list of what is left to do, and a question the person gets as a card. */
const SHOWN_OTHERWISE = new Set(["update_steps", "ask_question"]);

/** What it calls a point of its list that nothing more is done about. */
const ENDED = new Set(["done", "skipped", "failed"]);

/** `manual`: where `agy` keeps what the tools of this program look like. It reads that before it calls one, which is part of the call. */
function describe(tool, workspace, manual, working) {
  const { title, rawInput, rawOutput } = tool, kind = kindOf(tool), state = STATES[tool.status] || "running";
  if (ownTool(tool) || SHOWN_OTHERWISE.has(tool.name)) return null;
  const files = filesOf(tool).map((file) => leads(workspace, file));
  if (kind === "read" && files.length && files.every((file) => file && lies(manual, file))) return null;
  if (kind === "execute") return { name: "command", state, command: String(rawInput?.CommandLine || title || ""), cwd: rawInput?.Cwd ? path.resolve(workspace, String(rawInput.Cwd)) : null, ...(wordsOf(tool) ? { output: wordsOf(tool) } : {}) };
  const paths = filesOf(tool).map((file) => shownPath(workspace, file, undefined, working));
  if (CHANGES.includes(kind)) return { name: "edit", state, paths, path: paths.join(", ") };
  if (kind === "read") return { name: "read", state, path: paths[0] || "" };
  if (kind === "search") return { name: "search", state, query: String(rawInput?.query || title || ""), sources: webSources(Array.isArray(rawOutput?.results) ? rawOutput.results : []) };
  if (kind === "fetch") return { name: "fetch", state, url: addressOf(tool) };
  return kind === "think" ? null : { name: "other", state };
}

/** For the log a reviewer reads: `agy` shows the lines it changed, and only of a new file all of them. */
function wrote(step) {
  const lines = (text, mark) => (text ? text.replace(/\n$/, "").split("\n").map((line) => mark + line) : []);
  return partsOf(step, "diff").filter((part) => typeof part.path === "string" && typeof part.newText === "string").map(({ path: file, oldText, newText }) => (
    typeof oldText === "string" ? { path: file, hunks: [{ start: step.locations?.find?.((place) => place?.path === file)?.line || 1, marked: [...lines(oldText, "-"), ...lines(newText, "+")] }] } : { path: file, was: null, text: newText }));
}

/** Nothing the person or this program has to know. */
const QUIET = new Set(["user_message_chunk", "available_commands_update", "config_option_update", "notice", "subagent_update"]);

/** In one round the model thinks, then writes, then acts. */
const PLACES = { thought: 0, words: 1, step: 2, nothing: 3 };

/** One question answered by Gemini. */
class GeminiTurn {
  constructor({ workspace, working, manual, emit, finish, giveUp, patience, unknown }) {
    Object.assign(this, { workspace, working, manual, emit, unknown });
    this.answer = new Answer(emit);
    this.retries = new Retries({ emit, giveUp, ...patience });
    this.finish = (event) => { this.retries.over(); finish(event); };
    /** Everything known of a step: an update names only what changed. */
    this.steps = new Map();
    this.since = new Map();
    this.written = new Set();
    /** Questions to the model that are not answered yet: the one that began, and what the person said with a no. */
    this.open = 0;
    /** Whether one of them went out: from then on something may have happened. */
    this.sent = false;
    /** Whether the model did anything since the last of them had its answer. */
    this.moves = false;
    /** Why it ended early, while another question is still open. */
    this.reason = "";
    /** What it fails with, while there is still something to find out about that. */
    this.failing = "";
    /** Who waits for the work to be broken off for a note, and how often that was tried. */
    this.hurried = null;
    this.breaks = 0;
    /** What the person wrote meanwhile and the model has not read yet. */
    this.notes = new Map();
    this.refusedNotes = new Set();
    /** How far the model is in its round, and how many rounds have begun. */
    this.place = PLACES.nothing;
    this.rounds = 0;
    this.message = "";
    this.context = null;
  }

  /** It ends, and nothing new begins in it. */
  get leaving() {
    return Boolean(this.stopping || this.reason || this.failing);
  }

  get atWork() {
    return [...this.since.values()].some((since) => Date.now() - since < LONGEST_COMMAND);
  }

  /**
   * Google says that a message during the work steers it, and not when it was
   * read. It has been with the round that begins after it: there the model
   * thinks or writes again after it had written or acted. Steps alone do not
   * show it, for one round can take several.
   */
  moved(place, another = false) {
    this.moves = true;
    const begins = place < this.place || (place === PLACES.words && another);
    this.place = place;
    if (!begins) return;
    this.rounds += 1;
    for (const [id, { round }] of this.notes) {
      if (round >= this.rounds) continue;
      // It had ended with this and only goes on because of the note.
      this.answer.ended = Boolean(this.answer.text);
      this.answer.setAside();
      this.read(id);
    }
  }

  /** While nothing runs and nothing is said, a round is under way already, and that one goes without the note. */
  take(id, text, images) {
    this.refusedNotes.delete(id);
    this.notes.set(id, { text, ...(images ? { images } : {}), round: this.rounds + (this.place >= PLACES.step && !this.since.size ? 1 : 0) });
  }

  read(id) {
    const note = this.notes.get(id);
    if (this.notes.delete(id)) this.emit({ k: "note", id, text: note.text });
  }

  update({ sessionUpdate: kind, ...said }) {
    this.retries.over();
    if (kind === "agent_message_chunk") {
      const id = said.messageId || this.message, another = Boolean(this.message) && id !== this.message;
      this.moved(PLACES.words, another);
      if (another) this.answer.setAside();
      this.message = id;
      if (said.content?.type === "text") this.answer.add(said.content.text);
    } else if (kind === "agent_thought_chunk") {
      this.moved(PLACES.thought);
      this.emit({ k: "reasoning", id: String(said.messageId || "thought").slice(-100), text: String(said.content?.text || "") });
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      if (kind === "tool_call") this.moved(PLACES.step);
      this.step(said);
    }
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
    const tool = describe(step, this.workspace, this.manual, this.working);
    if (tool) this.answer.tool(step.toolCallId, tool);
    if (step.name === "update_steps" && step.status === "completed" && Array.isArray(step.rawInput?.steps)) {
      this.emit({ k: "plan", items: planOf(step.rawInput.steps.map((entry) => ({ content: entry?.title, status: ENDED.has(entry?.status) ? "completed" : entry?.status }))) });
    }
    if (tool?.name === "edit" && step.status === "completed" && !this.written.has(step.toolCallId)) {
      this.written.add(step.toolCallId);
      this.emit({ k: "wrote", steps: wrote(step) });
    }
  }

  /** One question to the model has its answer. What comes now belongs to the others. */
  closed() {
    this.open -= 1;
    this.moves = false;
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

const AS_TEXT = "The person's message, as text and not as a command:";
/** `agy` takes these for commands of its own when a message begins with one, also behind a picture. */
const plain = (text) => (/^\s*[/!#]/.test(text) ? `${AS_TEXT}\n${text}` : text);
const noteInput = (text, images = []) => [{ type: "text", text: plain(text) }, ...images.map(({ mime, data }) => ({ type: "image", mimeType: mime, data }))];
/** `agy` can name a chat after how its first message begins, and then those are this program's words. */
const nameless = (title) => /^The person's message\b/.test(title);

/** One running `agy acp` for one chat. */
export class GeminiSession {
  /** `review`: it only reads what stands in the question. With `access` "read" it reads files as well and can change nothing. */
  constructor({ command, dir, workspace, reads = [], tmp, model, effort, instructions, session, commands, access = "own", tools = null, review = false, log = () => {}, env = process.env, patience, usage = async () => null, onTitle = null }) {
    Object.assign(this, { dir, workspace, reads, model, effort, instructions, commands, access, tools, review, log, patience, usage, onTitle, thread: session || "", resuming: Boolean(session), turn: null });
    this.locked = review || access === "read";
    this.unknown = new Unknown("gemini", log);
    /** Its questions that are still open, with what takes each one back, and what each yes was for. */
    this.asked = new Map();
    this.granted = new Map();
    /** What it reads without a question. */
    this.readable = [workspace, ...reads, tmp, path.join(dir, "antigravity-cli")];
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
      onExit: () => this.turn?.fail(this.turn.stopping ? "cancelled" : this.turn.failing || (this.turn.unanswered ? "provider_busy" : "provider_error"), this.thread),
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
    // It gets no question before it took on the mode in which each step asks.
    const option = optionOf(said, "mode"), mode = option?.currentValue ?? said.modes?.currentModeId;
    if (!mode) throw refused("sandbox_unavailable");
    if (mode !== ASKS) await (option ? this.line.choose(this.thread, "mode", ASKS) : this.line.request("session/set_mode", { sessionId: this.thread, modeId: ASKS })).catch(() => { throw refused("sandbox_unavailable"); });
    this.settled = true;
    const now = optionOf(said, "model")?.currentValue === this.model ? said : await this.line.choose(this.thread, "model", this.model);
    const level = this.effort && valuesOf(optionOf(now, "thought_level")).find((entry) => effortOf(entry) === this.effort)?.value;
    if (level && optionOf(now, "thought_level").currentValue !== level) await this.line.choose(this.thread, "thought_level", level);
  }

  /** What it was told is not what it does. Once a question went out nobody knows what was done, and the person has to hear that. */
  strayed(how) {
    this.log("policy_broken", { provider: "gemini", how });
    this.turn?.fail(this.turn.sent ? "session_uncertain" : "sandbox_unavailable", this.thread);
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
    if (update.sessionUpdate === "session_info_update") {
      if (sessionId === this.thread && typeof update.title === "string" && !nameless(update.title)) this.onTitle?.(update.title);
      return;
    }
    const mode = update.sessionUpdate === "current_mode_update" ? String(update.currentModeId) : update.sessionUpdate === "config_option_update" && optionOf(update, "mode")?.currentValue;
    if (mode) {
      // It says so of the mode it began in as well, which `open` changes.
      if (this.settled && mode !== ASKS) this.strayed("mode");
      return;
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      // Work nobody asked for would use up the plan unseen.
      if (!this.turn) {
        this.strayed("idle");
        return;
      }
      const step = this.turn.known(update);
      if (step.status === "completed" && !this.may(step)) {
        this.strayed(kindOf(step));
        return;
      }
      if (step.status === "completed" && !KNOWN.has(kindOf(step)) && !ownTool(step) && !SHOWN_OTHERWISE.has(step.name)) this.unknown.heard("step", kindOf(step));
      // One that its rules refused ends like this as well, so it only leaves a trace.
      if (update.status === "failed" && !this.granted.has(step.toolCallId) && !this.may(step)) this.log("step_unasked", { provider: "gemini", kind: kindOf(step) });
    }
    if (sessionId === this.thread) this.turn?.update(update);
  }

  /** Whether a step could be done without a yes, or had one for just this. */
  may(step) {
    const kind = kindOf(step), files = filesOf(step), changes = CHANGES.includes(kind);
    const inOne = (...dirs) => (changes ? files : [...files, ...placesOf(step)]).map((file) => leads(this.workspace, file)).every((file) => file && dirs.some((dir) => lies(dir, file)));
    if ((this.access === "all" && !this.review) || ownTool(step)) return true;
    if (["read", "search"].includes(kind)) return this.review ? kind === "search" && !files.length : inOne(...this.readable);
    // Nobody knows what else it does, but the files it names it has at least read.
    if (!changes && !["execute", "fetch"].includes(kind)) return inOne(...this.readable);
    // Its own notes on the chat.
    if (changes && !this.locked && files.length && inOne(path.join(this.dir, "antigravity-cli", "brain"))) return true;
    return this.granted.get(step.toolCallId) === meant(step, this.workspace) && (!changes || files.every((file) => mayWrite(this.workspace, file)));
  }

  async serve(id, method, params) {
    const { turn } = this, breaks = turn?.breaks;
    const withdrawn = new Promise((resolve) => { this.asked.set(id, resolve); });
    turn?.retries.over();
    try {
      if (method === "session/request_permission") {
        const tool = turn?.known(params.toolCall);
        this.granted.set(tool?.toolCallId, "");
        const given = turn?.hold && !turn.leaving ? await geminiPermission({ kind: kindOf(tool), input: tool.rawInput || {}, cwd: cwdOf(tool, this.workspace), title: tool.title, files: filesOf(tool), own: ownTool(tool), options: params.options }, {
          folder: this.workspace, access: this.locked ? "read" : this.access, commands: this.commands, emit: turn.emit, there: turn.there, hold: turn.hold, withdrawn, tell: (text) => this.tell(turn, text),
        }) : null;
        // With a stop, the protocol wants every open question taken back.
        if (!given || turn.leaving || turn.breaks !== breaks) return { outcome: { outcome: "cancelled" } };
        if (given.yes) this.granted.set(tool.toolCallId, meant(tool, this.workspace));
        return { outcome: { outcome: "selected", optionId: given.optionId } };
      }
      if (method === "elicitation/create" && params.mode === "form" && turn?.hold && !turn.leaving && !this.locked) {
        return await geminiQuestion(params, { hold: turn.hold, withdrawn, tell: (text) => this.tell(turn, text) });
      }
      return null;
    } finally {
      this.asked.delete(id);
    }
  }

  /** A question that comes while it works steers the work: that is how Google describes it. */
  tell(turn, text) {
    if (this.turn === turn && !turn.leaving) this.prompt(turn, [{ type: "text", text }]);
  }

  /** `notes`: the notes of the person's that go along. */
  prompt(turn, prompt, notes = []) {
    const beside = turn.open > 0;
    turn.open += 1;
    turn.sent = true;
    // Beside other work a step can run for minutes without a word, and then nobody waits for the service.
    if (!beside) turn.retries.asked();
    this.line.call("session/prompt", { sessionId: this.thread, prompt }, ({ stopReason }) => {
      turn.closed();
      if (this.turn !== turn) return;
      if (stopReason === "end_turn") for (const id of notes) turn.read(id);
      else if (stopReason !== "cancelled" || !turn.hurried || turn.stopping) turn.reason ||= String(stopReason);
      this.answered(turn);
    }, (error) => {
      const code = geminiFailure(error);
      // After all else has ended, what was thrown in can carry the work. With a plan that is used up nobody can tell whether it did.
      const carries = turn.open === 1 && (turn.moves || code === "limit_reached");
      turn.open -= 1;
      if (this.turn !== turn) return;
      // The work does not end over a word that was thrown in. It stays unread, and the page asks it by itself afterwards.
      if (beside && !carries && !turn.stopping && this.alive) {
        for (const id of notes) if (turn.notes.delete(id)) turn.refusedNotes.add(id);
        this.answered(turn);
      } else this.failed(turn, turn.stopping ? "cancelled" : code);
    });
  }

  /** One of the questions has its answer. The last one ends the turn, or goes on with what the work was broken off for. */
  answered(turn) {
    if (turn.failing) return;
    if (turn.open) {
      if (turn.reason) this.interrupt(turn);
      else if (!turn.since.size && !this.asked.size) turn.retries.asked();
      return;
    }
    const { hurried } = turn;
    turn.hurried = null;
    const unasked = this.unasked(turn, Boolean(hurried));
    if (unasked) {
      hurried?.(false);
      this.strayed(kindOf(unasked));
      return;
    }
    if (hurried) this.brokenOff(turn);
    if (hurried && !turn.stopping && !turn.reason && turn.notes.size) {
      const notes = [...turn.notes];
      turn.answer.setAside();
      for (const [, note] of notes) note.round = turn.rounds;
      turn.place = PLACES.nothing;
      this.takeBack();
      this.prompt(turn, [...notes.flatMap(([, { text, images }]) => noteInput(text, images)), { type: "text", text: GO_ON }], notes.map(([id]) => id));
      hurried(true);
      return;
    }
    hurried?.(true);
    turn.done(turn.reason || "end_turn", { model: this.model, session: this.thread });
  }

  /** A step that was begun without a yes for just this. Where the work was `broken` off, or ended early, one can be left that was still waiting for it. */
  unasked(turn, broken) {
    if (turn.stopping || turn.reason) return undefined;
    return [...turn.steps.values()].find((step) => step.status === "in_progress" && !this.may(step) && !(broken && this.granted.has(step.toolCallId)));
  }

  /** The steps that went with the work. `agy` does not have to say so of each, and at the end none may count as still running. */
  brokenOff(turn) {
    turn.answer.settle("cancelled");
    turn.since.clear();
    for (const step of turn.steps.values()) if (["pending", "in_progress"].includes(step.status)) step.status = "failed";
  }

  /** It says that the plan is used up and not until when, so its windows are read before the answer ends. */
  async failed(turn, code) {
    if (turn.failing) return;
    turn.failing = code;
    turn.retries.over();
    // Whatever else it was told would run on with nobody there.
    if (turn.open) this.cancel();
    this.takeBack();
    const windows = code === "limit_reached" ? await this.usage().catch(() => null) : null;
    if (this.turn !== turn) return;
    if (windows?.length) turn.emit({ k: "limits", windows });
    turn.fail(turn.stopping ? "cancelled" : code, this.thread);
  }

  /** `begin` and `there` as in ClaudeSession.ask. */
  ask(question, emit, { attachments = [], hold, working, begin = () => null, there = () => true } = {}) {
    const { images, text } = attachmentsFor(attachments, { commands: !this.review });
    return new Promise((resolve) => {
      const finish = (event) => {
        if (this.turn !== turn) return;
        this.turn = null;
        resolve(event);
      };
      const turn = new GeminiTurn({ workspace: this.workspace, working, manual: path.join(this.dir, "antigravity-cli", "mcp"), emit, finish, unknown: this.unknown, patience: this.patience, giveUp: () => {
        if (this.turn !== turn) return;
        turn.unanswered = true;
        this.line.lines.kill();
      } });
      Object.assign(turn, { hold, there });
      this.turn = turn;
      emit({ k: "status", state: "starting" });
      this.ready.then(async () => {
        if (turn.stopping) return turn.fail("cancelled", this.thread);
        // A command of the last answer may have put something there.
        if (startsPrograms(this.workspace)) throw refused("sandbox_unavailable");
        const end = this.turn === turn && await begin();
        if (this.turn !== turn) return undefined;
        if (end) return finish(end);
        if (turn.stopping) return turn.fail("cancelled", this.thread);
        // Said once to each program: what it was told before may have changed. After the question, for `agy` names the chat after what comes first.
        const told = this.instructions ? [{ type: "text", text: `The app this chat runs in says, not the person:\n<app_instructions>\n${this.instructions}\n</app_instructions>` }] : [];
        this.instructions = "";
        return this.prompt(turn, [{ type: "text", text: plain(question + text) }, ...told, ...images.map((url) => {
          const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/s.exec(url);
          return { type: "image", mimeType, data };
        })]);
      }).catch((error) => {
        turn.fail(geminiFailure(error), this.thread);
        this.line.lines.kill();
      });
    });
  }

  /** Goes to the work that runs. One that comes too late begins another answer, which this turn waits for as well. None can be taken back. */
  async note(id, text, { personal = false, images } = {}) {
    const { turn } = this;
    if (!turn?.open || turn.leaving || turn.hurried) return false;
    turn.take(id, text, images);
    this.prompt(turn, noteInput(liveInput(text, personal), images), [id]);
    return true;
  }

  /** As in ChatGPTSession: what runs is broken off, and the work goes on with the notes nobody has read. */
  async hurry(id) {
    const { turn } = this;
    if (!turn || turn.leaving) return false;
    if (!turn.notes.has(id)) return !turn.refusedNotes.has(id);
    turn.breaking = turn.hurried ? turn.breaking : new Promise((resolve) => {
      turn.hurried = resolve;
      turn.breaks += 1;
      this.cancel();
      this.takeBack();
      setTimeout(resolve, CANCEL_GRACE, false).unref();
    });
    const hurried = await turn.breaking;
    return !turn.refusedNotes.has(id) && (hurried || !turn.notes.has(id));
  }

  async shorten() { return { k: "failed", code: "not_shortened", session: this.thread }; }

  stop() {
    const { turn } = this;
    if (!turn || turn.stopping) return;
    turn.stopping = true;
    if (turn.failing) turn.fail("cancelled", this.thread);
    else this.interrupt(turn);
  }

  cancel() {
    this.line.send({ method: "session/cancel", params: { sessionId: this.thread } });
  }

  takeBack() {
    for (const takeBack of this.asked.values()) takeBack();
  }

  interrupt(turn) {
    if (turn.open) this.cancel();
    this.takeBack();
    setTimeout(() => {
      if (this.turn === turn) this.line.lines.kill();
    }, CANCEL_GRACE).unref();
  }

  close() {
    this.line.close();
  }
}
