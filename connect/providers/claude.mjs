/** Claude through the user's own Claude Code: `claude -p` with stream-json in both directions. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { claudePermission } from "../asking.mjs";
import { Answer, TEXT_LIMIT, clip, liveInput, webSources } from "../answer.mjs";
import { Awaited } from "../awaited.mjs";
import { Behind, inFront } from "../behind.mjs";
import { FINDINGS_OPEN } from "../corrections.mjs";
import { Drafts } from "../drafting.mjs";
import { claudeName, modelName } from "../frames.mjs";
import { writeGitLogin } from "../gitlogin.mjs";
import { proxyEnv } from "../guard.mjs";
import { privateDir, writePrivate } from "../paths.mjs";
import { ClaudeTasks, TASK_TOOLS } from "../plan.mjs";
import { realFolder } from "../places.mjs";
import { TELL_TOOL, accessEnv, besideProxy, childEnv, claudeArgs, claudeMendArgs, claudeMendSettings, claudeReadsOnly, claudeReviewArgs, claudeReviewSettings, claudeSettings, claudeTools, validEffort, validModel, writeCommandStart, writeGit } from "../policy.mjs";
import { JsonLines, run } from "../process.mjs";
import { OwnServers, START_WAIT } from "../servers.mjs";
import { accountKey, maskAccount, say, shownPath } from "../text.mjs";
import { Unknown } from "../unknown.mjs";
import { claudeWrote } from "../wrote.mjs";
import { claudeEnd, claudeFault } from "./faults.mjs";
import { Retries } from "./retries.mjs";

/** Older ones silently ignore settings that keep file tools and commands inside the chat folder. */
export const MINIMUM_CLAUDE = "2.1.345";

const INTERRUPT_GRACE = 5000;
const ACCOUNT_LIMIT = 30_000;
const USAGE_LIMIT = 10_000;
const WITHDRAW_LIMIT = 10_000;
/** Claude Code knows it without asking anybody. */
const CONTEXT_LIMIT = 1000;

const freePlan = (plan) => /^(?:claude )?free$/i.test(plan);
/** Whether Claude Code itself says that the plan pays. With any kind of key each word would cost money nobody agreed to. */
const paidByPlan = (account) => Boolean(account?.subscriptionType) && !freePlan(account.subscriptionType) && (!account.apiKeySource || account.apiKeySource === "none") && (account.apiProvider || "firstParty") === "firstParty";
const billedToKey = (event) => event.type === "system" && event.subtype === "init" && event.apiKeySource && event.apiKeySource !== "none";

export function newEnough(version, minimum = MINIMUM_CLAUDE) {
  const parts = /(\d+)\.(\d+)\.(\d+)/.exec(version || "");
  if (!parts) return false;
  const wanted = minimum.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if (Number(parts[i + 1]) !== wanted[i]) return Number(parts[i + 1]) > wanted[i];
  return true;
}

export function wingetRoots(home, env) {
  const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const system = env.ProgramFiles || env.PROGRAMFILES;
  return [path.join(local, "Microsoft", "WinGet"), ...(system ? [path.join(system, "WinGet")] : [])];
}

/** launchd and systemd start us with a bare PATH, so the usual places are looked up as well. */
export function* claudePrograms({ env = process.env, home = os.homedir(), hint = "", platform = process.platform } = {}) {
  const windows = platform === "win32", name = windows ? "claude.exe" : "claude";
  const prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX;
  const folders = [path.join(home, ".local", "bin"), path.join(home, ".claude", "local"),
    ...(env.PATH || env.Path || "").split(windows ? ";" : ":").filter(Boolean)];
  if (prefix) folders.push(windows ? prefix : path.join(prefix, "bin"));
  if (windows) {
    folders.push(path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "npm"));
    for (const root of wingetRoots(home, env)) {
      folders.push(path.join(root, "Links"));
      // WinGet can put the package directory on PATH instead of creating a link.
      const packages = path.join(root, "Packages");
      try {
        for (const folder of fs.readdirSync(packages)) {
          if (/^Anthropic\.ClaudeCode_/i.test(folder)) folders.push(path.join(packages, folder));
        }
      } catch { /* not installed here */ }
    }
  } else folders.push("/opt/homebrew/bin", "/usr/local/bin");
  const files = [
    ...(typeof hint === "string" && hint ? [hint] : []),
    ...folders.map(folder => path.join(folder, name)),
  ];
  // npm puts a script beside its packages there, which only a shell can start; the program itself lies in the package.
  if (windows) for (const folder of folders) {
    const dir = path.join(folder, "node_modules", "@anthropic-ai", "claude-code");
    files.push(path.join(dir, "bin", name), path.join(dir, "cli.js"));
  }
  for (const file of new Set(files)) {
    if (path.isAbsolute(file) && fs.existsSync(file)) yield file;
  }
}

// npm's .cmd wrapper needs a shell. Start the package entry with Connect's own Node instead.
export const claudeLaunch = (command, args) => /[\\/]@anthropic-ai[\\/]claude-code[\\/]cli\.js$/i.test(command)
  ? [process.execPath, [command, ...args]] : [command, args];

/** `outdated` marks one that is too old to be locked in. */
export async function findClaude({ env = process.env, ...options } = {}) {
  let old = null;
  for (const file of claudePrograms({ env, ...options })) {
    const { code, stdout } = await run(...claudeLaunch(file, ["--version"]), { env: childEnv(env) });
    const version = /^(?:Claude Code )?(\d+\.\d+\.\d+)\b/.exec(stdout.trim())?.[1];
    if (code !== 0 || !version) continue;
    const found = { command: file, version };
    if (newEnough(version)) return found;
    old ||= { ...found, outdated: true };
  }
  return old;
}

async function reportedAccount(command, env) {
  const { stdout } = await run(...claudeLaunch(command, ["auth", "status", "--json"]), { env, cwd: os.tmpdir() });
  try { return JSON.parse(stdout); } catch { return undefined; }
}

// An unusable account (for example a free one) can still be signed in.
export async function claudeSignedOut(command, env = childEnv()) {
  const status = await reportedAccount(command, env);
  return status?.loggedIn === false && (!status.apiKeySource || status.apiKeySource === "none");
}

/**
 * Only a Claude plan counts. An API key or a Console login works in Claude Code
 * too, but would bill the user per request without them having chosen that.
 */
export async function claudeStatus(command, env = childEnv()) {
  const status = await reportedAccount(command, env);
  if (status === undefined) return { state: "error", detail: "provider_error", account: "", plan: "" };
  const plan = status?.loggedIn && status.authMethod === "claude.ai" && status.subscriptionType;
  const api = status?.loggedIn && (["console", "api_key", "api_key_helper"].includes(status.authMethod)
    || (status.apiKeySource && status.apiKeySource !== "none"));
  if (!plan || api || freePlan(plan)) {
    const expired = !status?.loggedIn && Date.parse(status?.loginExpiresAt) <= Date.now();
    const detail = api ? "claude_api" : freePlan(plan) ? "claude_free" : status?.loggedIn ? "claude_plan_unknown" : expired ? "login_expired" : "signed_out";
    return { state: "signed_out", detail, account: "", plan: "" };
  }
  return { state: "ready", detail: "", account: maskAccount(status.email), owner: accountKey(status.email), plan: clip(String(plan), 40) };
}

/** ModelInfo.value stays the choice. displayName can be only "Opus" even when resolvedModel is present. */
function claudeLabel({ value, resolvedModel, displayName, description }) {
  const resolved = claudeName(resolvedModel, value) || claudeName(value);
  const family = resolved ? resolved.split(" ")[1].toLowerCase() : value.replace(/\[1m\]$/i, "").toLowerCase();
  // Only the leading model name counts. Descriptions can also quote prices and compare other releases.
  for (const text of [displayName, description]) {
    const name = clip(text).trim().split(" · ", 1)[0].replace(/^Claude /i, "").replace(/ \(recommended\)$/i, "");
    const context = / (?:1M|\(1M(?: context)?\))$/i;
    const words = name.replace(context, "").toLowerCase().split(" ");
    if (words.length !== 2 || !words.includes(family)) continue;
    const version = words[words[0] === family ? 1 : 0];
    if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(version)) continue;
    const label = claudeName(`claude-${family}-${version}`, value);
    if (resolved && resolved !== label) return resolved;
    return context.test(name) && !label.endsWith(" 1M") ? label + " 1M" : label;
  }
  return resolved;
}

// Keep the retry decision local. Names are translated and the wire format has no version flag.
const unversioned = new WeakSet();
export const needsClaudeVersion = (models = []) => models.some(model => unversioned.has(model));

export function claudeModels(entries, lang) {
  const byModel = new Map();
  for (const entry of entries || []) {
    const id = entry?.value;
    if (!validModel(id) || id === "default") continue;
    const model = {
      id, label: claudeLabel(entry),
      efforts: (entry.supportedEffortLevels || []).filter(validEffort), default: false,
    };
    if (!model.label) {
      const name = (clip(entry.displayName, 42).trim() || modelName(id)).replace(/^Claude /i, "");
      const suffix = /\[1m\]$/i.test(id) && !/\b1m\b/i.test(name) ? " 1M" : "";
      model.label = say("model.unknown", lang, { name: `Claude ${name}${suffix}` });
      unversioned.add(model);
    }
    byModel.set(id, model);
  }
  const models = [...byModel.values()].slice(0, 30);
  const first = models.find((model) => model.id === "opus") || models[0];
  if (first) first.default = true;
  return models;
}

/** The program itself shows what became of the tasks it was given (helpers.mjs). */
const OWN_TOOL = /^mcp__consens__/;
/** What stands beside a call that only saves a memory is the answer already. */
const BESIDE = "mcp__consens__update_memory";
const TELLS = `mcp__consens__${TELL_TOOL}`;
const TOOL_NAMES = { Bash: "command", Read: "read", Write: "write", Edit: "edit", WebSearch: "search", WebFetch: "fetch" };

function toolInput(name, input, workspace, working) {
  if (name === "Bash") return { command: String(input.command || ""), purpose: String(input.description || "") };
  if (name === "WebSearch") return { query: String(input.query || "") };
  if (name === "WebFetch") return { url: String(input.url || "") };
  // Paths leave this computer only relative to the chat's folder.
  return { path: shownPath(workspace, input.file_path, undefined, working) };
}

export const windowsFrom = (info) => Object.entries(info?.unifiedWindows || {})
  .filter(([window, value]) => ["five_hour", "seven_day"].includes(window) && Number.isFinite(value?.utilization))
  .map(([window, value]) => ({
    window, used: Math.min(1, Math.max(0, value.utilization)), resets_at: Number(value.resetsAt) || null,
  }));

/**
 * What the Agent SDK's `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`
 * sends. Claude Code asks for it itself and no model is involved. Without
 * `skip_behaviors` it would first read every transcript of the last week.
 */
const GET_USAGE = { subtype: "get_usage", skip_behaviors: true };

/** The windows out of its answer, in percent there, or null: the shape may change, and then the last known state stays. */
export function windowsOf(answer) {
  const windows = ["five_hour", "seven_day"].flatMap((window) => {
    const { utilization, resets_at: resetsAt } = answer?.rate_limits?.[window] || {};
    return Number.isFinite(utilization) ? [{ window, used: Math.min(1, Math.max(0, utilization / 100)), resets_at: Date.parse(resetsAt) / 1000 || null }] : [];
  });
  return windows.length ? windows : null;
}

/** How full the chat is, in the model's own measure: at `window` Claude Code sums up what was said. No request goes out for it. */
export function contextOf(answer) {
  const { totalTokens: used, maxTokens, autoCompactThreshold, isAutoCompactEnabled } = answer || {};
  const window = (isAutoCompactEnabled !== false && autoCompactThreshold) || maxTokens;
  return Number.isFinite(used) && used >= 0 && window > 0 ? { used, window } : null;
}

/** What it says of itself and nobody here has to know. Whatever is neither here nor handled goes into the log by name. */
const QUIET = new Set([
  "command_lifecycle", "tool_progress", "tool_use_summary", "prompt_suggestion", "keep_alive", "auth_status", "control_response",
  "system background_tasks_changed", "system thinking_tokens", "system commands_changed", "system ui_invalidate", "system informational",
  "system hook_started", "system hook_progress", "system hook_response", "system session_state_changed", "system files_persisted",
  "system model_refusal_no_fallback", "system task_started", "system task_progress", "system task_updated", "system task_notification",
  "system vcs_state_changed", "system code_change_published",
]);

/**
 * Claude Code asks this program after each step. What it is told then goes to
 * the model with the step's result, marked as context, where a message would
 * count as the person's own word and could start the answer again.
 */
const AFTER_A_STEP = Object.fromEntries(["PostToolUse", "PostToolUseFailure"].map((event) => [event, [{ matcher: null, hookCallbackIds: [event] }]]));

/** Claude Code words every move as the person's, and only this program asks for one (behind.mjs). */
const MOVED = '"Manually backgrounded by user" on a command means that the app moved it so that you could read a message, not the person. You are told when it is over. Reply to the person before waiting for that result. `run_in_background` has no effect here: a command always holds your answer until it ends or its time is up. Do not start a watcher or a long wait that way. Do it last, with a short `timeout`, or look once and say what is still open.';

/** Before each step, for `inFront` and for what must not begin while a message waits (behind.mjs). */
const BEFORE_A_STEP = { PreToolUse: [{ matcher: null, hookCallbackIds: ["PreToolUse"] }] };

/** A message has waited long enough then for the next call of the same step to be given back. */
const OVERDUE = 3000;

/** More than an answer keeps of any output, however many bytes a letter takes. */
const OUTPUT_END = 64 * 1024;

/** The end of an output that Claude Code put into a file of its own, or null. */
function endOf(file) {
  let fd = null;
  try {
    if (path.basename(path.dirname(file)) !== "tool-results") return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const found = fs.fstatSync(fd);
    if (!found.isFile()) return null;
    const end = Buffer.alloc(Math.min(OUTPUT_END, found.size));
    return end.toString("utf8", 0, fs.readSync(fd, end, 0, end.length, found.size - end.length));
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * What a command printed. The words of its result are meant for the model:
 * they say so where there was no output, and of a long one they bring the
 * beginning and where on this computer the rest lies. A failed command has
 * nothing but the words. The folder it is back in is no output either.
 */
function outputOf(words, result) {
  const whole = result?.persistedOutputPath && endOf(String(result.persistedOutputPath));
  const output = whole || (typeof result?.stdout !== "string" ? words : result.isImage ? "" : [result.stdout, result.stderr].filter(Boolean).join("\n"));
  const end = output.trimEnd(), last = end.lastIndexOf("\n") + 1;
  return end.startsWith("Shell cwd was reset to ", last) ? end.slice(0, last).trimEnd() : output;
}

// A version has to account for every retained part, including parts with no id.
function textOrigin(prior, model = "") {
  const name = claudeName(model);
  let family = name.split(" ").slice(0, 2).join(" ");
  if (prior?.family) family = family && family !== prior.family ? "Claude" : prior.family;
  return { family, model: name && (!prior || prior.model === model) ? model : "" };
}

/** One question answered by Claude Code. Fed with its messages, it emits ours and resolves at the end. */
export class ClaudeTurn {
  constructor({ workspace, working, emit, finish, review = false, servers = new OwnServers(), ask = async () => null, limit, tasks = new ClaudeTasks(), unknown = new Unknown("claude"), giveUp, patience }) {
    this.workspace = workspace;
    this.working = working;
    Object.assign(this, { servers, tasks, unknown });
    tasks.fresh();
    this.emit = emit;
    // Claude may acknowledge receipt and then start another long command
    // without saying anything. Let one such command run alongside the reply.
    this.replyDue = false;
    this.imageReads = new Map();
    this.awaited = new Awaited();
    this.answer = new Answer(event => {
      if (event.k === "aside") {
        this.wrote = false;
        this.publish(this.kept);
      } else if (event.k === "text" && !this.wrote && event.text.trim()) {
        // Answer.add has already clipped the delta. A replay also has room taken by earlier paragraphs.
        if (this.room === undefined || this.answer.text.trimStart().length - event.text.trimStart().length < this.room) {
          this.wrote = true;
          this.before = this.origin;
          this.answeredBy(this.messageModel);
        }
      }
      emit(event);
    });
    // Reviews run without partial messages. The last text block alone can be just the sources.
    this.report = review ? { text: "" } : null;
    this.behind = new Behind({
      ask, limit,
      // Reports and other automatic notes need a receipt too, but only the person's words take priority.
      wanted: () => !this.stopping && !this.hurried && (this.replyDue || [...this.waiting.values()].some((note) => note?.personal)),
      overdue: () => !this.stopping && !this.hurried && [...this.waiting.values()].some((note) => note?.personal && Date.now() - note.at >= OVERDUE),
      changed: (id, change) => {
        if (change.behind) this.replyDue = false;
        if (this.answer.tools.has(id)) this.answer.tool(id, change);
      },
      free: () => this.release(),
    });
    this.retries = new Retries({ emit, giveUp, ...patience });
    this.finish = (event) => {
      this.behind.close();
      this.retries.over();
      finish(event);
    };
    this.drafts = new Drafts({ emit, shown: (file) => shownPath(workspace, file, undefined, working) });
    this.waiting = new Map();
    this.session = "";
    this.error = "";
    this.resetsAt = null;
    /** The current step is being broken off for a note. */
    this.hurried = false;
    /** How many notes are being taken back right now, and the end of a step that came meanwhile. */
    this.withdrawing = 0;
    this.held = null;
    this.thinking = 0;
    /** This message of the model already held a thinking block. */
    this.thought = false;
    /** Index of the update being written, and whether it stands alone in the answer. */
    this.update = null;
  }

  /** Claude Code repeats each message once read, including the initial prompt (no note) and automatic reports. */
  expect(uuid, note = null) {
    this.waiting.set(uuid, note);
  }

  /** Claude Code said whether it gave the note back. */
  withdrawn(uuid, given) {
    this.withdrawing -= 1;
    if (given) this.waiting.delete(uuid);
    if (this.withdrawing && this.waiting.size) return;
    this.release();
  }

  /** What Claude Code had ended with counts now, unless something else still keeps it open. */
  release() {
    const { held } = this;
    if (!held) return;
    this.keep(null);
    this.result(held);
  }

  keep(event) {
    this.held = event;
    this.behind.hold(Boolean(event));
  }

  message(event) {
    const written = event.type === "user" ? claudeWrote(event.tool_use_result) : [];
    if (written.length) this.emit({ k: "wrote", steps: written });
    if (event.parent_tool_use_id) return;
    // It went on all the same, with a note or with what became of a command.
    if (this.held && (["user", "assistant", "stream_event"].includes(event.type) || (event.type === "system" && event.subtype === "init"))) {
      this.keep(null);
      // What it says of the command goes under the answer that stands. A message of the person's begins a new one.
      if (this.waiting.size) this.answer.setAside();
    }
    if (event.type === "system") this.system(event);
    else if (event.type === "stream_event") this.stream(event.event || {});
    else if (event.type === "assistant") this.assistant(event);
    else if (event.type === "user") this.user(event);
    else if (event.type === "rate_limit_event") this.limits(event.rate_limit_info || {});
    else if (event.type === "result") this.result(event);
    else if (!QUIET.has(event.type)) this.unknown.heard("event", event.type);
  }

  system(event) {
    this.behind.system(event);
    if (event.subtype === "init") {
      this.session = event.session_id || this.session;
      if (this.session) this.emit({ k: "session", id: this.session });
      const states = new Map((event.mcp_servers || []).map(({ name, status }) => [name, status]));
      for (const name of this.servers.titles.keys()) this.servers.became(name, { connected: "up", "needs-auth": "login" }[states.get(name)] || "down");
      this.servers.tell(this.emit);
    } else if (event.subtype === "status") {
      if (event.status === "requesting") this.retries.asked();
      else this.retries.over();
      if (event.status === "compacting") this.emit({ k: "compact", state: "compacting" });
      // It goes on with the chat as it was.
      else if (event.compact_result === "failed") this.emit({ k: "compact", state: "working" });
    } else if (event.subtype === "compact_boundary") this.emit({ k: "compact", state: "compacted" });
    else if (event.subtype === "api_retry") this.retries.again({ attempt: event.attempt, pause: event.retry_delay_ms });
    else if (["model_fallback", "model_refusal_fallback"].includes(event.subtype)) {
      this.source();
      this.emit({ k: "rerouted", from: String(event.original_model || ""), to: String(event.fallback_model || ""), why: event.subtype === "model_fallback" ? "unavailable" : "declined" });
    } else if (!QUIET.has(`system ${event.subtype}`)) this.unknown.heard("system", event.subtype);
  }

  // A stream start can name a whole message. A completed tool block cannot name its successor.
  source({ id, model } = {}) {
    this.wrote = false;
    this.messageId = id;
    this.messageModel = claudeName(model) ? model : "";
    this.lastText = "";
  }

  // A finished block may supply the id missing from its stream. Combine it only
  // with earlier messages, never with the provisional attribution of this one.
  answeredBy(model = "") {
    this.publish(textOrigin(this.wrote && this.before, model));
  }

  publish(origin) {
    const { model = "", family = "" } = origin || {};
    const changed = model !== this.origin?.model || family !== this.origin?.family;
    this.origin = origin;
    if (changed && !this.report) this.emit({ k: "model", model, ...(!model && family && { family }) });
  }

  stream(event) {
    if (event.type === "message_start") {
      this.source(event.message);
      this.retries.over();
      this.behind.writes(event.message?.id || "message");
      this.thought = false;
      this.update = null;
    }
    else if (event.type === "message_stop") this.behind.writes("");
    if (event.type === "content_block_start") {
      if (event.content_block?.type === "text") {
        // What it wrote beside its list is the answer only where nothing is left to do.
        if (this.listed && this.tasks.open()) this.answer.setAside();
        this.listed = false;
        this.answer.paragraph();
      }
      if (event.content_block?.type === "tool_use") {
        if (event.content_block.name !== BESIDE && !TASK_TOOLS.includes(event.content_block.name)) this.answer.setAside();
        if (!OWN_TOOL.test(event.content_block.name) && !TASK_TOOLS.includes(event.content_block.name)) this.drafts.begin(event.index, "json", TOOL_NAMES[event.content_block.name] || "");
      }
      if (event.content_block?.type === "thinking") {
        // Claude writes its progress updates to the person as thinking blocks too, unmarked beside summaries.
        // A message thinks in one block, and an update comes after it, so the second one is said, not thought.
        // An update without a thought before it cannot be told apart and stays a passing line.
        if (this.thought) {
          this.update = { index: event.index, alone: !this.answer.text.trim() };
          this.answer.paragraph();
        } else {
          this.thought = true;
          this.thinking += 1;
          this.emit({ k: "thinking" });
        }
      }
    } else if (event.type === "content_block_delta") {
      if (event.delta?.type === "text_delta") {
        if (event.delta.text?.trim()) this.replyDue = false;
        this.answer.add(event.delta.text);
      }
      if (event.delta?.type === "thinking_delta" && event.delta.thinking) {
        if (this.update && this.update.index === event.index) this.answer.add(event.delta.thinking);
        else this.emit({ k: "reasoning", id: `r${this.thinking}`, text: event.delta.thinking });
      }
      if (event.delta?.type === "input_json_delta") this.drafts.add(event.index, event.delta.partial_json);
    } else if (event.type === "content_block_stop") {
      this.drafts.end(event.index);
      if (this.update && this.update.index === event.index) {
        // It never is the answer, also where only the task list follows. What was the answer before it stays that.
        if (this.update.alone) this.answer.setAside();
        this.update = null;
      }
    }
  }

  assistant(event) {
    const message = event.message;
    const streamed = message?.id && message.id === this.messageId;
    if (!streamed) this.source();
    this.retries.over();
    // A plan that Claude Code itself called used up is that, whatever words the end comes in.
    if (event.error && this.error !== "limit_reached") this.error = claudeFault(event);
    if (this.report && this.report.id !== event.message?.id) this.report = { id: event.message?.id, text: "" };
    for (const block of message?.content || []) {
      if (block.type === "text" && block.text?.trim() && !event.error && !event.is_api_error_message) {
        this.lastText = block.text;
        if (claudeName(message.model)) this.messageModel = message.model;
        if (streamed && this.wrote && this.answer.text.endsWith(block.text)) this.answeredBy(this.messageModel);
      } else if (block.type === "tool_use") this.lastText = "";
      if (this.report) {
        // A draft before a search, a tool result or a thinking block cannot stand in for the final verdict.
        if (block.type === "tool_use" || block.type === "server_tool_use" || block.type === "web_search_tool_result") this.report = { id: message.id, text: "" };
        else if (block.type === "text" && typeof block.text === "string") {
          const start = this.report.text.length;
          this.report.text = clip(this.report.text + block.text, TEXT_LIMIT);
          if (this.report.text.slice(start, TEXT_LIMIT).trim()) this.report.origin = textOrigin(this.report.origin, message.model);
        }
      }
      if (block.type !== "tool_use") continue;
      if (block.name === TELLS) this.replyDue = false;
      this.behind.called(block.id, block.name, block.input, event.message.id);
      this.tasks.called(block.id, block.name, block.input);
      if (TASK_TOOLS.includes(block.name)) this.listed = true;
      if (OWN_TOOL.test(block.name) || TASK_TOOLS.includes(block.name)) continue;
      if (this.inspected && block.name === "Read" && block.input?.file_path) this.imageReads.set(block.id, block.input.file_path);
      const own = this.servers.split(block.name);
      this.answer.tool(block.id, own ? { name: "own", ...own, input: JSON.stringify(block.input || {}) } : { name: TOOL_NAMES[block.name] || "other", ...toolInput(block.name, block.input || {}, this.workspace, this.working) });
    }
  }

  user(event) {
    const note = event.uuid && this.waiting.get(event.uuid);
    if (note) {
      this.hurried = false;
      if (note.personal) this.replyDue = /[?？؟]/u.test(note.text);
      this.emit({ k: "note", id: note.id, text: note.text });
    }
    if (event.uuid) this.waiting.delete(event.uuid);
    const content = event.message?.content;
    for (const block of Array.isArray(content) ? content : []) {
      // Claude Code answers at once for a command it moved. What became of it comes later.
      if (block.type === "tool_result" && !this.behind.returned(block.tool_use_id)) continue;
      const plan = block.type === "tool_result" && this.tasks.returned(block.tool_use_id, block.is_error ? null : event.tool_use_result);
      if (plan) this.emit({ k: "plan", items: plan });
      const tool = block.type === "tool_result" && this.answer.tools.get(block.tool_use_id);
      if (!tool) continue;
      const parts = Array.isArray(block.content) ? block.content : [{ text: block.content }];
      const output = parts.map((part) => part?.text || "").join("\n");
      // What Claude Code says of a step it broke off is meant for the model alone.
      if (this.behind.gaveBack(block.tool_use_id) || (block.is_error && (this.hurried || this.stopping))) {
        this.answer.tool(block.tool_use_id, { state: "cancelled" });
        continue;
      }
      const change = { state: block.is_error ? "failed" : "succeeded" };
      if (tool.name === "command") {
        const code = /^Exit code (\d+)\n?/.exec(output);
        // A command that ran and failed is a finished step with an exit code, not a broken tool.
        if (code) change.state = "succeeded";
        change.exit_code = code ? Number(code[1]) : block.is_error ? undefined : 0;
        change.output = outputOf(code ? output.slice(code[0].length) : output, event.tool_use_result);
      }
      if (tool.name === "own") change.output = output;
      if (tool.name === "search") {
        const hits = (event.tool_use_result?.results || []).flatMap((result) => result?.content || []);
        change.sources = webSources(hits);
      }
      this.answer.tool(block.tool_use_id, change);
      const read = this.imageReads.get(block.tool_use_id);
      this.imageReads.delete(block.tool_use_id);
      if (read && !block.is_error) this.inspected(read);
    }
  }

  limits(info) {
    this.emit({ k: "limits", windows: windowsFrom(info) });
    if (info.status === "rejected") {
      this.error = "limit_reached";
      this.resetsAt = Number(info.resetsAt) || null;
      // Where the person lets it go on beyond the plan, the answer does.
      if (!info.isUsingOverage) this.emit({ k: "spent", resets_at: this.resetsAt });
    }
  }

  result(event) {
    // Broken off for a note, which Claude Code now takes up by itself.
    if (event.is_error && this.hurried && this.waiting.size && !this.stopping && !this.error) {
      this.hurried = false;
      this.answer.settle("cancelled");
      this.answer.setAside();
      return;
    }
    const end = claudeEnd(event);
    if (end) {
      this.fail(this.error || (this.stopping && end === "aborted" ? "cancelled" : end === "aborted" ? "provider_error" : end));
      return;
    }
    this.answer.ended = Boolean(this.answer.text);
    if (this.waiting.size) {
      // Whether this was the last step is known once Claude Code says what became of the note.
      if (this.withdrawing) this.keep(event);
      else this.answer.setAside();
      return;
    }
    if (this.behind.busy) {
      if (this.stopping) this.fail("cancelled");
      else this.keep(event);
      return;
    }
    const usage = event.usage || {};
    const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
    this.emit({ k: "usage", input_tokens: input, output_tokens: usage.output_tokens || 0 });
    this.answer.settle("succeeded");
    const result = clip(event.result, TEXT_LIMIT);
    // Use the full message only when it agrees with the end Claude Code returned.
    const report = this.report?.text.trimEnd();
    const matched = report && report.endsWith(result.trim());
    const text = matched ? report : this.answer.text || result;
    if (matched) this.publish(this.report.origin);
    else if (!this.answer.text) this.answeredBy(result.trim() && this.lastText?.trim() === result.trim() ? this.messageModel : "");
    this.finish({ k: "done", text, model: this.origin?.model || "", session: this.session });
  }

  fail(code) {
    this.answer.settle(code === "cancelled" ? "cancelled" : "failed");
    const limit = code === "limit_reached" && this.resetsAt ? { resets_at: this.resetsAt } : {};
    this.finish({ k: "failed", code, session: this.session, ...limit });
  }
}

const missingRecord = (message, session) => session && typeof message === "string" && message.trim() === `No conversation found with session ID: ${session}`;

/** What went wrong before Claude Code could answer at all, read from its exit. */
export function startFailure(stderr, resuming) {
  if (resuming && stderr.split("\n").some(line => missingRecord(line, resuming))) return "session_lost";
  if (/sandbox/i.test(stderr)) return "sandbox_unavailable";
  if (/log ?in|authenticat|credential/i.test(stderr)) return "signed_out";
  if (/model/i.test(stderr) && /not (found|available|exist)/i.test(stderr)) return "model_unavailable";
  return "provider_error";
}

/** Until Claude Code knows the page to log in at a server, and how often it is asked whether that worked. */
const LOGIN_START = 60_000;
const LOGIN_LOOK = 700;

/**
 * On a plan Claude Code has its whole question kept for an hour, which counts
 * more than keeping it for five minutes. Whatever is asked once and ends needs
 * the hour for nothing.
 */
const SHORT_CACHE = { FORCE_PROMPT_CACHING_5M: "1" };

/**
 * What Claude Code's commands find around them. `dir` is where the chat's
 * records are, "" for a Claude Code that sends nothing to anybody. A push needs
 * the person's login (gitlogin.mjs): where the sandbox keeps commands in, only
 * one that was let out finds it, and elsewhere each command was allowed.
 */
export function commandsEnv({ access, commands, tmp, proxy = "", env = process.env, folder, dir = "", userHome }) {
  const file = writeGit({ access, tmp, home: userHome });
  const login = access === "folder" && commands && commands !== "confined" && dir ? writeGitLogin({ base: file, dir, folder, env, home: userHome }) : "";
  const inside = commands === "contained" ? login : "";
  return {
    ...accessEnv({ access: commands === "confined" ? "own" : access, env, file: inside ? file : login || file }),
    ...(proxy ? proxyEnv(proxy) : {}),
    ...(commands && (proxy || inside) ? writeCommandStart({ tmp, login: inside }) : {}),
  };
}

/** One running Claude Code for one chat. It stays usable for further questions until closed. */
export class ClaudeSession {
  constructor({ command, workspace, reads = [], pictures = "", tmp, model, effort, instructions, session, commands, access = "own", review = false, side = false, mend = false, hears = false, once = false, proxy = "", home = "", tools = null, servers = [], plan = [], log = () => {}, env = process.env, onExit = () => {}, overrides = {}, accountLimit = ACCOUNT_LIMIT, commandLimit, patience, shorten = false, search = true, onSuggestion = null, onSpent = null }) {
    this.turn = null;
    this.record = review ? "" : session;
    // Side questions stream their answer. Titles and suggestions run without search.
    this.review = review && !side && search;
    this.checkRead = !review && !mend;
    this.reads = pictures ? [...reads, pictures] : reads;
    if (access === "read" && (commands || tools)) throw Object.assign(new Error("policy"), { code: "sandbox_unavailable" });
    Object.assign(this, { workspace, access, commands, commandLimit, patience, onSuggestion, onSpent, spent: {} });
    this.servers = new OwnServers(review || mend ? [] : servers, access);
    /** Whether anybody asks here again. */
    this.lasts = !review && !mend;
    this.tasks = new ClaudeTasks(plan);
    this.unknown = new Unknown("claude", log);
    /** Its questions that are still open, with what takes each one back. */
    this.asked = new Map();
    privateDir(tmp);
    const settingsFile = path.join(tmp, "claude-settings.json");
    const promptFile = instructions ? path.join(tmp, "claude-instructions.txt") : "";
    writePrivate(settingsFile, JSON.stringify(review ? claudeReviewSettings({ search }) : (mend ? claudeMendSettings : claudeSettings)({ workspace: realFolder(workspace) || workspace, tmp, commands, access, reads, pictures, hears, delegate: Boolean(tools) })));
    if (promptFile) writePrivate(promptFile, commands && !review ? `${instructions}\n${MOVED}` : instructions);
    // Not in `tmp`, which commands may read, but where the chat's records are.
    const toolsFile = tools ? path.join(home, "claude-tools.json") : "";
    if (tools) writePrivate(toolsFile, JSON.stringify(claudeTools(tools)));
    const args = review ? claudeReviewArgs({ settingsFile, promptFile, model, effort, side, search })
      : (mend ? claudeMendArgs : claudeArgs)({ settingsFile, promptFile, toolsFile, model, effort, session, commands, access, reads, pictures, shorten, pages: Boolean(proxy) || access === "all" });
    this.lines = new JsonLines(...claudeLaunch(command, args), {
      cwd: workspace,
      env: childEnv(env, {
        CLAUDE_CODE_TMPDIR: tmp, DISABLE_AUTOUPDATER: "1", ...(review || !commands ? { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } : {}), ...(once ? SHORT_CACHE : {}), ...(this.servers.any ? { MCP_TIMEOUT: String(START_WAIT * 1000) } : {}), ...(proxy ? {} : tools ? besideProxy(env) : {}), ...commandsEnv({ access, commands, tmp, proxy, env, folder: workspace, dir: review || mend ? "" : home }), ...overrides,
      }),
      tmp: commands || this.servers.any ? tmp : "", orphans: access === "own",
      onMessage: (event) => this.receive(event),
      onExit: (_code, stderr) => {
        const code = startFailure(stderr, this.record);
        if (code === "session_lost") this.lost = true;
        this.turn?.fail(this.turn.error || (this.turn.stopping ? "cancelled" : code));
        this.settle();
        onExit();
      },
    });
    this.replies = new Map();
    // Asked before the first question: afterwards the first words would already be paid for.
    this.checked = new Promise((resolve) => { this.settle = resolve; });
    this.limit = setTimeout(() => this.lines.kill(), accountLimit);
    this.limit.unref();
    /** Whether no step of it begins before `permit` has let it. Only where its settings leave hooks on for certain (policy.mjs `privateFor`). */
    this.asksBeforeSteps = !review && !mend && Boolean(hears || commands);
    const hooks = review || mend ? {} : { ...BEFORE_A_STEP, ...(hears || commands ? AFTER_A_STEP : {}) };
    this.lines.send({ type: "control_request", request_id: "account", request: { subtype: "initialize", ...(Object.keys(hooks).length ? { hooks } : {}), ...(onSuggestion && this.lasts ? { promptSuggestions: true } : {}) } });
  }

  /** Whether a command of its runs within its time. Claude Code says nothing meanwhile. */
  get atWork() { return Boolean(this.turn?.behind.atWork); }

  receive(event) {
    this.heard = Date.now();
    // A failed --resume can send its result before initialize, even before ask.
    // After dispatch only an exact failure for our record counts, never a tool's text.
    if (this.lasts && this.turn && event.type === "system" && event.subtype === "init" && !event.parent_tool_use_id && event.session_id) this.record = event.session_id;
    if (event.type === "result" && !event.parent_tool_use_id && event.subtype === "error_during_execution" && event.is_error === true
        && Array.isArray(event.errors) && event.errors.length === 1 && missingRecord(event.errors[0], this.record)) {
      this.lost = true;
      if (this.turn && !this.turn.stopping) this.turn.error ||= "session_lost";
    }
    if (event.type === "result" && !this.lasts) this.spend(event);
    if (event.type === "system" && event.subtype === "init") {
      if (this.access === "read" && !claudeReadsOnly(event)) {
        this.lines.kill("SIGKILL");
        this.turn?.fail("sandbox_unavailable");
        return;
      }
      this.sendsNow = (event.capabilities || []).includes("interrupt_send_now_v1");
    }
    if (event.type === "control_response" && event.response?.request_id === "account") {
      clearTimeout(this.limit);
      if (paidByPlan(event.response.response?.account)) this.connect();
      else this.refuse();
    } else if (event.type === "control_response" && this.replies.has(event.response?.request_id)) this.replies.get(event.response.request_id)(event.response.response);
    else if (event.type === "control_request") this.permit(event);
    else if (event.type === "control_cancel_request") this.asked.get(event.request_id)?.();
    else if (billedToKey(event)) this.refuse();
    else if (this.turn && !this.turn.over) this.turn.message(event);
    // After the answer, and only where it was asked for: an older Claude Code does not know the wish and says nothing.
    else if (event.type === "prompt_suggestion") this.onSuggestion?.(String(event.suggestion || ""));
    // Claude Code went to work on its own, for example because a command of the last answer ended. Nobody asked for that.
    else if (["assistant", "stream_event"].includes(event.type) || (event.type === "system" && event.subtype === "init")) this.lines.kill("SIGKILL");
  }

  /** Claude Code writes nothing down about these runs, so the page Usage hears of them here (spent.mjs). It says the sums since it began. */
  spend({ usage, modelUsage }) {
    const { ephemeral_5m_input_tokens: five = 0, ephemeral_1h_input_tokens: hour = 0 } = usage?.cache_creation || {};
    for (const [model, now] of Object.entries(modelUsage || {})) {
      const [input, read, written, output] = [now.inputTokens, now.cacheReadInputTokens, now.cacheCreationInputTokens, now.outputTokens]
        .map((value, index) => Math.max(0, (value || 0) - (this.spent[model]?.[index] || 0)));
      this.spent[model] = [now.inputTokens, now.cacheReadInputTokens, now.cacheCreationInputTokens, now.outputTokens];
      this.onSpent?.(model, hour > five ? [input, read, 0, written, output] : [input, read, written, 0, output]);
    }
  }

  /**
   * The person's own servers (extras.mjs) go in through the pipe, so what they
   * need of keys stands in no file and in no argument. Claude Code answers once
   * each has started or run out of time.
   */
  connect() {
    if (!this.servers.any) return this.settle();
    this.replies.set("servers", () => { this.replies.delete("servers"); this.servers.settle(); });
    this.servers.started().then(this.settle);
    return this.lines.send({ type: "control_request", request_id: "servers", request: { subtype: "mcp_set_servers", servers: this.servers.configs } });
  }

  /** Claude Code asks and waits, without a limit of its own. */
  async permit({ request_id: id, request = {} }) {
    const { turn } = this;
    // A server of the person's wants something typed in. There is no form for that here.
    if (request.subtype === "elicitation") {
      this.lines.send({ type: "control_response", response: { subtype: "success", request_id: id, response: { action: "decline" } } });
      return;
    }
    if (request.subtype === "hook_callback" && request.callback_id === "PreToolUse") {
      const { tool_name: name, tool_input: given, tool_use_id: call } = request.input || {};
      const input = name === "Bash" && inFront(given);
      // Until it is known what was in the folder. Also after Stop, for a step can still get through before Claude Code reads that.
      await turn?.noted?.();
      // On a computer that runs out of memory it begins a moment later (relief.mjs), long before Claude Code would stop waiting for this.
      if (name === "Bash") await turn?.waits?.();
      const why = await turn?.behind?.refused(call, name);
      const said = why ? { permissionDecision: "deny", permissionDecisionReason: why } : input && { updatedInput: input };
      this.lines.send({ type: "control_response", response: { subtype: "success", request_id: id, response: said ? { hookSpecificOutput: { hookEventName: "PreToolUse", ...said } } : {} } });
      return;
    }
    if (request.subtype === "hook_callback") {
      // Not to a helper of its own: the notes are about the answer.
      const own = !request.input?.agent_id && !turn?.stopping;
      let confirm;
      const hint = own && turn?.hints?.((done) => { confirm = done; }), behind = own && turn?.tasks.behind(request.input?.tool_name);
      // Never echo an untrusted file name into instructions.
      const photo = own && turn?.inspected && request.callback_id === "PostToolUse" && request.input?.tool_name === "Read"
        && (request.input.tool_response?.type === "image" || /\.(?:png|jpe?g|gif|webp|svg)$/i.test(request.input.tool_input?.file_path));
      const preview = photo && `If the person asked to see this item or each picture as you go, show it now ${turn.shows ? "with `show_pictures`" : "with ![description](path) in your visible update"} before the next step. Use the actual path you just read. Skip unrelated or already shown images.`;
      const awaited = own ? turn?.awaited?.news() : null;
      const told = [awaited?.words, preview, hint && `${FINDINGS_OPEN}\n${hint}`, behind].filter(Boolean).join("\n\n");
      const sent = this.lines.send({ type: "control_response", response: { subtype: "success", request_id: id, response: told ? { hookSpecificOutput: { hookEventName: request.callback_id, additionalContext: told } } : {} } });
      confirm?.(sent);
      awaited?.confirm(sent);
      return;
    }
    const withdrawn = new Promise((resolve) => { this.asked.set(id, resolve); });
    const response = turn?.hold && request.subtype === "can_use_tool"
      ? await claudePermission(request, { access: this.access, commands: this.commands, folder: this.workspace, reads: this.reads, checkRead: this.checkRead, there: turn.there, hold: turn.awaited.through(turn.hold), withdrawn, emit: turn.emit }).catch(() => null) : null;
    this.asked.delete(id);
    this.lines.send({ type: "control_response", response: { subtype: "success", request_id: id, response: response || { behavior: "deny", message: "Not available here." } } });
  }

  refuse() {
    this.refused = true;
    this.lines.kill("SIGKILL");
    this.turn?.fail("signed_out");
    this.settle();
  }

  get pid() { return this.lines.child.pid || 0; }

  get alive() {
    return this.lines.alive;
  }

  get gone() {
    return this.lines.gone;
  }

  /** What Claude Code calls its record of this chat, while it answers. */
  get id() {
    return this.turn?.session || "";
  }

  /**
   * Resolves with the closing event, `done` or `failed`. Everything before goes
   * to `emit`. `begin` is asked at the last moment before the provider is; an
   * event it returns or resolves to is the end instead. `there` as in asking.mjs.
   * `noted` holds every step back until it resolves.
   */
  ask(text, emit, { hold, working, begin = () => null, there = () => true, hints, noted, waits, inspected, shows = false, tells = false, command = "" } = {}) {
    return new Promise((resolve) => {
      const finish = async (event) => {
        if (this.turn !== turn || turn.over) return;
        turn.over = true;
        const context = event.k === "done" && this.lasts && this.alive ? await this.context() : null;
        this.turn = null;
        resolve(context ? { ...event, context } : event);
      };
      const turn = new ClaudeTurn({ workspace: this.workspace, working, emit, finish, review: this.review, servers: this.servers, ask: (request) => this.asks(request, WITHDRAW_LIMIT), limit: this.commandLimit, tasks: this.tasks, unknown: this.unknown, patience: this.patience, giveUp: () => this.giveUp(turn) });
      Object.assign(turn, { hold, there, hints, noted, waits, inspected, shows, tells });
      this.turn = turn;
      emit({ k: "status", state: "starting" });
      this.checked.then(async () => {
        if (this.turn !== turn) return undefined;
        if (turn.stopping) return turn.fail("cancelled");
        // During begin the send is undecided. Do not promise that it is safe to retry.
        const record = this.record;
        this.record = "";
        const end = await begin();
        if (this.turn !== turn) return undefined;
        if (end) return finish(end);
        if (turn.stopping) return turn.fail("cancelled");
        this.record ||= record;
        return this.write(text, null, command) || turn.fail("provider_error");
      });
      if (this.refused) turn.fail("signed_out");
      else if (this.lost) turn.fail("session_lost");
      else if (!this.alive) turn.fail("provider_error");
    });
  }

  /** Has the chat summarized in Claude Code's record (`shorten` in the constructor). Resolves as `ask` does. */
  async shorten(emit, { begin } = {}) {
    let done = false;
    const end = await this.ask("", (event) => {
      if (event.k === "compact") done = event.state === "compacted";
      emit(event);
    }, { begin, command: "/compact" });
    return end.k === "done" && !done ? { k: "failed", code: "not_shortened", session: end.session } : end;
  }

  /** The service has not answered for so long that nobody can tell whether it will. */
  giveUp(turn) {
    if (this.turn !== turn) return;
    turn.error ||= "provider_busy";
    this.lines.kill();
  }

  /** Claude Code takes "/clear" and its like for itself, and the model never sees them. After a line break it does not. */
  write(text, note, command = "", images = []) {
    const uuid = randomUUID();
    this.turn?.expect(uuid, note);
    const words = command || (text.startsWith("/") ? `\n${text}` : text);
    const content = images.length ? [{ type: "text", text: words },
      ...images.map(({ mime, data }) => ({ type: "image", source: { type: "base64", media_type: mime, data } }))] : words;
    return this.lines.send({ type: "user", uuid, message: { role: "user", content }, parent_tool_use_id: null, session_id: "" });
  }

  async note(id, text, { personal = false, images } = {}) {
    await this.checked;
    if (!this.turn || this.turn.over || this.turn.stopping || !this.write(liveInput(text, personal, this.turn.shows, this.turn.tells), { id, text, personal, at: Date.now() }, "", images)) return false;
    this.turn.behind.look();
    return true;
  }

  /**
   * Breaks off the current step for a note that is still waiting. Returns whether
   * the note is read at once. The message is named, so that a request that comes
   * too late breaks off nothing. An older Claude Code would take it for a Stop.
   */
  hurry(id) {
    const { turn } = this;
    if (!turn || turn.stopping) return false;
    const [uuid, pending] = [...turn.waiting].find(([, note]) => note?.id === id) || [];
    if (!uuid) return true;
    if (!pending?.personal || !this.sendsNow) return false;
    turn.hurried = this.lines.send({ type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt", send_now: true, message_uuid: uuid } });
    return turn.hurried;
  }

  /**
   * Resolves to whether Claude Code gave a note back that it had not read yet.
   * An older one does not know the request, and then the note stays with it.
   */
  async withdraw(id) {
    const { turn } = this;
    const [uuid] = [...turn?.waiting || []].find(([, note]) => note?.id === id) || [];
    if (!uuid || turn.stopping || turn.hurried) return false;
    turn.withdrawing += 1;
    const answer = await this.asks({ subtype: "cancel_async_message", message_uuid: uuid }, WITHDRAW_LIMIT);
    const given = answer?.cancelled === true;
    turn.withdrawn(uuid, given);
    return given;
  }

  /** The plan's windows, also while an answer is running, or null when Claude Code does not say. */
  async usage(limit = USAGE_LIMIT, signal) {
    return windowsOf(await this.asks(GET_USAGE, limit, signal));
  }

  /** How full the chat is after its last answer, or null. */
  async context(limit = CONTEXT_LIMIT) {
    return contextOf(await this.asks({ subtype: "get_context_usage", detail: "summary" }, limit));
  }

  /** What Claude Code answers to a request of this program, or null. */
  asks(request, limit, signal) {
    if (signal?.aborted) return Promise.resolve(null);
    const id = randomUUID();
    return new Promise((resolve) => {
      const cancel = () => this.replies.get(id)?.(null);
      const timer = setTimeout(cancel, limit);
      this.replies.set(id, (answer) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.replies.delete(id);
        resolve(answer || null);
      });
      signal?.addEventListener("abort", cancel, { once: true });
      if (!this.lines.send({ type: "control_request", request_id: id, request })) cancel();
    });
  }

  /**
   * Has the person log in at one of their servers the way Claude Code does it:
   * it says which page, waits for the browser to come back from there and keeps
   * the key. Resolves to whether the server lets it in then. No model is asked.
   */
  async logIn(name, open) {
    await this.checked;
    const said = await this.asks({ subtype: "mcp_authenticate", serverName: name }, LOGIN_START);
    if (!said) return false;
    if (said.authUrl) await open(said.authUrl);
    while (this.alive) {
      const { mcpServers = [] } = await this.asks({ subtype: "mcp_status" }, LOGIN_START) || {};
      if (mcpServers.some((one) => one.name === name && one.status === "connected")) return true;
      await new Promise((resolve) => { setTimeout(resolve, LOGIN_LOOK); });
    }
    return false;
  }

  stop() {
    const { turn } = this;
    if (!turn || turn.stopping) return;
    turn.stopping = true;
    // The model has said its last word, and only a command still runs: there is nothing left to break off.
    if (turn.held && turn.behind.busy) {
      turn.fail("cancelled");
      return;
    }
    for (const call of turn.behind.moved) turn.behind.end(call);
    this.lines.send({ type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt" } });
    setTimeout(() => {
      if (this.turn === turn) this.lines.kill();
    }, INTERRUPT_GRACE).unref();
  }

  close() {
    this.lines.kill();
  }
}

/**
 * Puts questions to a Claude Code that answers about itself only: no model is
 * asked and nothing is paid. Resolves to the answers that came in time. The
 * first question is always `initialize`; where no plan would pay, it is the last.
 */
async function inquire({ command, env = childEnv(), cwd = os.tmpdir(), timeout, signal }, ...more) {
  if (signal?.aborted) return [];
  const requests = [{ subtype: "initialize" }, ...more];
  const answers = [];
  let timer;
  let lines;
  await new Promise((resolve) => {
    timer = setTimeout(resolve, timeout);
    signal?.addEventListener("abort", resolve, { once: true });
    const next = () => lines.send({ type: "control_request", request_id: String(answers.length), request: requests[answers.length] });
    lines = new JsonLines(...claudeLaunch(command, [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--restricted",
      "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--tools", "",
    ]), {
      env, cwd,
      onMessage: (event) => {
        if (event.type !== "control_response") return;
        answers.push(event.response?.response || {});
        if (answers.length === requests.length || !paidByPlan(answers[0].account)) resolve();
        else next();
      },
      onExit: resolve,
    });
    next();
  });
  clearTimeout(timer);
  lines.kill();
  return signal?.aborted ? [] : answers;
}

/** Which models the plan offers, or null when no plan would pay. */
export async function readClaudeModels({ timeout = 20_000, owner, plan, ...options }) {
  const [first] = await inquire({ ...options, timeout });
  const kind = value => String(value).trim().toLowerCase().replace(/^claude\s+/, "");
  const account = first?.account;
  if ((owner !== undefined && account?.email && accountKey(account.email) !== owner)
      || (plan && account?.subscriptionType && kind(plan) !== kind(account.subscriptionType))) {
    throw Object.assign(new Error("account"), { code: "account_changed" });
  }
  if (!first || (paidByPlan(first.account) && !Array.isArray(first.models))) throw Object.assign(new Error("models"), { code: "models_unavailable" });
  return paidByPlan(first.account) ? claudeModels(first.models) : null;
}

/** How much of the plan is used, or null when Claude Code does not say. */
export async function readClaudeUsage({ timeout = USAGE_LIMIT, ...options }) {
  const [, usage] = await inquire({ ...options, timeout }, GET_USAGE);
  return windowsOf(usage);
}
