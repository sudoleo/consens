/** ChatGPT through OpenAI's own `codex app-server`, paid by the plan the user granted in the browser. */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ASK_USER, READ_FILE, codexRequest } from "../asking.mjs";
import { Answer, clip, liveInput, webSources } from "../answer.mjs";
import { FINDINGS_OPEN } from "../corrections.mjs";
import { CODEX_LOG, codexPiece, Drafts } from "../drafting.mjs";
import { writeGitLogin } from "../gitlogin.mjs";
import { privateDir, writePrivate } from "../paths.mjs";
import { codexPlan } from "../plan.mjs";
import { Printing } from "../printed.mjs";
import { besideProxy, childEnv, codexAgreed, codexConfig, codexThread, LASTING, loginEnv, LONGEST_COMMAND, validEffort, validModel, writeGit } from "../policy.mjs";
import { JsonLines, run } from "../process.mjs";
import { CODEX } from "../programs.mjs";
import { OwnServers } from "../servers.mjs";
import { codexParts } from "../spent.mjs";
import { shownPath } from "../text.mjs";
import { behindLinks, toolchains } from "../toolchains.mjs";
import { Unknown } from "../unknown.mjs";
import { VERSION } from "../version.mjs";
import { reportOf, RESPONSES, SEARCH_WEB, SearchError, searchFor, searchWeb } from "../websearch.mjs";
import { typeOf } from "../workspace.mjs";
import { codexWrote } from "../wrote.mjs";
import { Retries } from "./retries.mjs";
import { AGENT_NAME } from "./siwc.mjs";

const REQUEST_TIMEOUT = 30_000;
const INTERRUPT_GRACE = 5000;
const USAGE_LIMIT = 10_000;
const GO_ON = "The last step was broken off so that my message above is read at once. Go on with it in mind.";
const IMAGES = /\.(png|jpe?g|webp|gif)$/i;
const noteInput = (text, images = []) => [{ type: "text", text }, ...images.map(({ mime, data }) => ({ type: "image", url: `data:${mime};base64,${data}` }))];

/** The account's own list, in the order OpenAI wants it shown. */
export async function readChatGPTModels(token, { request = globalThis.fetch, url = "https://api.openai.com/v1/models" } = {}) {
  const response = await request(url, {
    headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const body = response.status === 403 ? await response.json().catch(() => null) : null;
    const code = body?.error?.code === "chatpass_v2_scope_not_authorized" ? "plan_permission" : undefined;
    throw Object.assign(new Error("models"), { status: response.status, code });
  }
  const { models } = await response.json();
  if (!Array.isArray(models)) throw new Error("models");
  return models
    .filter((model) => model?.visibility === "list" && validModel(model.slug))
    .slice(0, 30)
    .map((model, index) => {
      const efforts = (model.supported_reasoning_levels || []).map((level) => level?.effort ?? level).filter(validEffort);
      return {
        id: model.slug, label: clip(model.display_name || model.slug, 60),
        efforts: efforts.length ? efforts : ["low", "medium", "high"], default: index === 0,
      };
    });
}

const CODES = [
  // In a stream that had begun Codex passes on OpenAI's sentence without the code.
  [/subscription_sharing_usage_limit_exceeded|subscription sharing usage limit/i, "limit_reached"],
  [/subscription_sharing_(usage|user)_unavailable/, "provider_busy"],
  [/subscription_sharing_user_not_eligible|chatpass_v2_\w+/, "not_eligible"],
  [/subscription_sharing_invalid_user/, "signed_out"],
];
const KINDS = {
  usageLimitExceeded: "limit_reached", rateLimitExceeded: "provider_busy", serverOverloaded: "provider_busy",
  internalServerError: "provider_busy", modelNotFound: "model_unavailable", unauthorized: "signed_out",
  contextWindowExceeded: "too_large", sandboxError: "sandbox_unavailable",
  apiKeySpendLimitExceeded: "limit_reached", projectSpendLimitExceeded: "limit_reached", organizationSpendLimitExceeded: "limit_reached", gatewaySpendLimitExceeded: "limit_reached",
  flexUnavailable: "provider_busy", policyCapacityUnavailable: "provider_busy",
  inferenceHookDenied: "not_eligible", cyberPolicy: "declined", bioPolicy: "declined", misalignmentPolicyViolation: "declined",
};
/** Codex has no word of its own for it: the model wants a newer Codex, which comes with this program. */
const NEWER = /requires a newer version of Codex/i;

// A tool or another thread may mention a missing record in its own error.
function missingThread(error, thread) {
  const message = typeof error?.message === "string" && error.message.trim();
  return thread && (message === `no rollout found for thread id ${thread}` || message === `thread not found: ${thread}`);
}

export function chatgptFailure(error) {
  const text = `${error?.message || ""} ${error?.additionalDetails || ""}`;
  for (const [pattern, code] of CODES) if (pattern.test(text)) return code;
  const info = error?.codexErrorInfo;
  if (NEWER.test(text)) return "update_required";
  if (typeof info === "string") return KINDS[info] || "provider_error";
  const status = Object.values(info || {})[0]?.httpStatusCode;
  if (status === 401) return "signed_out";
  if (status === 403) return "not_eligible";
  return status === 429 || status >= 500 || info ? "provider_busy" : "provider_error";
}

const OWN_CODES = ["unreachable", "too_slow", "broken_off", "not_searched"];

/** Why a search brought nothing, for the log and the model. The first two are OpenAI's no to this kind of request, which the next one would get as well. */
export function searchFailure(error) {
  const code = String(error?.code || "");
  if (!(error instanceof SearchError)) return code || "provider_error";
  if (/route_not_supported|hardened_oauth/.test(code)) return "route_not_supported";
  if (/unsupported_capability/.test(code)) return "unsupported_capability";
  if (OWN_CODES.includes(code)) return code;
  const known = chatgptFailure({ message: code, codexErrorInfo: { response: { httpStatusCode: error.status } } });
  return known === "provider_busy" && error.status >= 400 && error.status < 500 && error.status !== 429 && !/unavailable/.test(code) ? "refused" : known;
}

/** OpenAI said no, instead of something going wrong on the way. */
const REFUSED = ["route_not_supported", "unsupported_capability", "not_eligible", "refused"];

/** Names of OpenAI's go into the log only in the shape of one: there is never content in it. */
const nameOnly = (value) => (/^[\w.[\]-]{1,80}$/.test(value || "") ? value : "");

function describe(item, workspace, servers, working) {
  const state = { inProgress: "running", completed: "succeeded", failed: "failed", declined: "failed" }[item.status] || "running";
  if (item.type === "commandExecution") {
    // A command that ran and failed is a finished step with an exit code, not a broken tool.
    const ran = Number.isInteger(item.exitCode);
    return {
      name: "command", state: ran ? "succeeded" : state, command: item.command || "", cwd: typeof item.cwd === "string" ? item.cwd : null,
      ...(item.aggregatedOutput ? { output: item.aggregatedOutput } : {}), ...(ran ? { exit_code: item.exitCode } : {}),
    };
  }
  if (item.type === "dynamicToolCall" && item.tool === READ_FILE.name) return { name: "read", state, path: String(item.arguments?.path || "") };
  if (item.type === "fileChange") {
    const paths = (item.changes || []).map((change) => shownPath(workspace, change.path, undefined, working));
    return { name: "edit", state, paths, path: paths.join(", ") };
  }
  if (item.type === "webSearch") {
    const page = item.action?.type === "openPage" || item.action?.type === "findInPage" ? item.action.url : "";
    const results = Array.isArray(item.results) ? item.results : [];
    if (page) return { name: "fetch", url: page };
    // Several at once come as a list, and Codex' own `query` is cut to "the first ...". All are empty until the search is over.
    const queries = (item.action?.queries || []).filter((query) => typeof query === "string" && query);
    const query = queries[0] || item.action?.query || item.query || "";
    return { name: "search", query, ...(queries.length > 1 ? { queries } : {}), sources: webSources(results) };
  }
  if (item.type === "mcpToolCall" && servers.titles.has(item.server)) {
    const output = item.error?.message ?? (item.result?.content || []).map((part) => part?.text || "").join("\n");
    return { name: "own", state, server: servers.titles.get(item.server), tool: String(item.tool || ""), input: JSON.stringify(item.arguments ?? {}), ...(state === "running" ? {} : { output }) };
  }
  if (item.type === "sleep") return { name: "wait", ends_at: new Date((item.startedAtMs || Date.now()) + (item.durationMs || 0)).toISOString() };
  if (item.type === "imageView") return { name: "view", state: "succeeded", path: shownPath(workspace, item.path, undefined, working) };
  return null;
}

/** Steps of this computer. While one runs, the model reads nothing. */
const STEPS = ["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "sleep"];
/** So much later than it said a wait may end before it counts as one that hangs. */
const OVERSLEPT = 5 * 60_000;

/** What it says of itself and nobody here has to know. Whatever is neither here nor handled goes into the log by name. */
const QUIET = new Set([
  "account/updated", "configWarning", "deprecationNotice", "fs/changed", "hook/completed", "hook/started", "item/reasoning/summaryPartAdded", "item/reasoning/textDelta",
  "item/commandExecution/terminalInteraction", "item/fileChange/outputDelta", "item/fileChange/patchUpdated", "item/mcpToolCall/progress", "item/plan/delta", "mcpServer/startupStatus/updated",
  "model/safetyBuffering/updated", "model/verification", "modelProvider/authRecoveryCompleted", "modelProvider/authRecoveryStarted", "rawResponseItem/completed", "remoteControl/status/changed", "serverRequest/resolved",
  "skills/changed", "thread/compacted", "thread/name/updated", "thread/readState/changed", "thread/settings/updated", "thread/started", "thread/status/changed", "turn/diff/updated", "turn/moderationMetadata", "warning",
]);
/** Steps that are seen by another way, or are none of the person's. */
const QUIET_ITEMS = ["userMessage", "agentMessage", "reasoning", "contextCompaction", "dynamicToolCall", "functionCallOutput", "hookPrompt", "mcpToolCall", "plan"];

/** One question answered by Codex. Fed with its notifications, it emits ours. */
export class ChatGPTTurn {
  /** `goOn` begins again with the notes nobody has read, after the current step was broken off for one. */
  constructor({ workspace, working, emit, finish, goOn = () => {}, breakOff = () => {}, thread, model, limits = {}, servers = new OwnServers(), unknown = new Unknown("chatgpt"), giveUp, patience }) {
    Object.assign(this, { workspace, working, emit, goOn, breakOff, thread, model, limits, servers, unknown });
    this.retries = new Retries({ emit, giveUp, ...patience });
    this.finish = (event) => {
      this.retries.over();
      this.printing.close();
      finish(event);
    };
    this.answer = new Answer(emit);
    // The log and the message stream arrive independently. A step can
    // be named before the last words that introduce it. Only the newest
    // status belongs under those words once the message is complete.
    this.drafts = new Drafts({ shown: (file) => shownPath(workspace, file, undefined, working), emit: (draft) => {
      if (this.writing) this.pendingDraft = draft;
      else emit(draft);
    } });
    this.printing = new Printing({
      emit,
      // Of a command nobody was told about, or one that is over, the page has no step to write into.
      runs: (id) => { const { name, state } = this.answer.tools.get(id) || {}; return name === "command" && state === "running"; },
    });
    this.id = "";
    this.usage = null;
    this.open = "";
    this.error = null;
    /** What the person wrote meanwhile, until the model has read it. */
    this.notes = new Map();
    /** The steps that run, and until when each may be quiet. */
    this.steps = new Map();
    /** Words that come beside the answer and are no part of the message being written, like a question it does not wait with. They close it, or they would get lost. */
    this.asides = [];
    /** The note the current step is being broken off for. */
    this.hurried = null;
    /** What each search that still runs is broken off with, and what they used. */
    this.searches = new Set();
    this.searched = { input_tokens: 0, output_tokens: 0 };
  }

  notification(method, params) {
    if (params.threadId && this.thread && params.threadId !== this.thread) return;
    this.follow(method, params);
    if (/^(item|turn)\//.test(method)) this.retries.over();
    if (method === "turn/started") this.id = params.turn?.id || this.id;
    else if (method === "item/started" || method === "item/completed") this.item(params.item || {}, method === "item/completed");
    else if (method === "item/agentMessage/delta") {
      this.open = params.itemId;
      this.writing = true;
      this.answer.add(params.delta);
    } else if (method === "item/reasoning/summaryTextDelta") {
      this.emit({ k: "reasoning", id: `${params.itemId}-${params.summaryIndex || 0}`.slice(-100), text: String(params.delta || "") });
    } else if (method === "item/commandExecution/outputDelta") this.printing.add(params.itemId, params.delta);
    else if (method === "thread/tokenUsage/updated") {
      this.usage = params.tokenUsage?.last || this.usage;
      this.window = params.tokenUsage?.modelContextWindow || this.window;
    } else if (method === "turn/plan/updated") {
      this.emit({ k: "plan", items: codexPlan(params.plan) });
    } else if (method === "model/rerouted") {
      this.model = params.toModel || this.model;
      this.emit({ k: "rerouted", from: String(params.fromModel || ""), to: String(params.toModel || ""), why: "declined" });
    }
    else if (method === "account/rateLimits/updated") {
      if (mergeLimits(this.limits, params.rateLimits)) this.emit({ k: "limits", windows: planWindows(this.limits) });
    }
    else if (method === "error") this.failing(params);
    else if (method === "turn/completed") this.completed(params.turn || {});
    else if (!QUIET.has(method)) this.unknown.heard("event", method);
  }

  failing({ error, willRetry }) {
    const used = chatgptFailure(error) === "limit_reached";
    // Codex has tried a few times without a word before it says so.
    if (willRetry && !used) {
      if (!this.stopping) this.retries.again({ attempt: 2 });
      return;
    }
    const known = chatgptFailure(this.error) === "limit_reached";
    this.error = error;
    if (!used || known) return;
    this.emit({ k: "spent", ...this.free() });
    // Codex asks a used-up plan again as well, which would only be more waiting.
    if (willRetry) this.breakOff();
  }

  /** What still runs. A command can go on in the background: with the model's next sign of work nobody waits for it any more. */
  follow(method, { item = {} }) {
    if (method === "item/started" && STEPS.includes(item.type)) {
      this.steps.set(item.id, Date.now() + (item.type === "sleep" ? (item.durationMs || 0) + OVERSLEPT : LONGEST_COMMAND));
      return;
    }
    if (method === "item/completed" && STEPS.includes(item.type)) {
      this.steps.delete(item.id);
      this.printing.end(item.id);
    }
    else if (/^item\/(?:started$|agentMessage|reasoning)/.test(method) && item.type !== "userMessage") this.steps.clear();
  }

  /** Whether a step runs that may still be quiet. Codex tells no limit of it, so one that hangs gets the longest a command may have. */
  get atWork() {
    return [...this.steps.values()].some((until) => Date.now() < until);
  }

  item(item, completed) {
    // Codex repeats a message once the model gets to see it.
    if (item.type === "userMessage" && item.clientId) {
      for (const [id, { text, as }] of this.notes) {
        if (id !== item.clientId && as !== item.clientId) continue;
        this.notes.delete(id);
        // Said before the model saw the message, so it stands before it. In one piece with what follows it would move under the reader's eyes.
        if (this.answer.text.trim()) {
          this.spoken = this.answer.text;
          this.answer.setAside();
        }
        this.emit({ k: "note", id, text });
      }
    }
    if (item.type === "agentMessage" && item.delivery === "async") {
      if (!completed || !item.text) return;
      if (!this.lasting) this.asides.push(item.text);
      else {
        // The end can be days away, and this is said to the person now.
        this.another();
        this.answer.add(item.text);
        this.answer.setAside();
      }
      return;
    }
    if (item.type === "agentMessage") {
      if (!completed && this.open && this.open !== item.id) this.another();
      if (completed && item.text && this.open !== item.id) {
        this.another();
        this.answer.add(item.text);
      }
      this.open = item.id;
      this.writing = !completed;
      // Codex says of a message whether it is the answer or comes before a step. A file it writes next takes a minute, and until then the words would stand there as the answer.
      if (completed && item.phase === "commentary") {
        this.spoken = this.answer.text;
        this.answer.setAside();
      }
      if (completed && this.pendingDraft) {
        this.emit(this.pendingDraft);
        this.pendingDraft = null;
      }
      return;
    }
    if (item.type === "reasoning" && !completed) this.emit({ k: "thinking" });
    if (item.type === "contextCompaction") this.emit({ k: "compact", state: completed ? "compacted" : "compacting" });
    if (item.type === "fileChange" && completed) this.emit({ k: "wrote", steps: codexWrote(item) });
    const tool = describe(item, this.workspace, this.servers, this.working);
    if (!tool) {
      if (!QUIET_ITEMS.includes(item.type)) this.unknown.heard("item", item.type);
      return;
    }
    this.answer.tool(item.id, ["webSearch", "sleep"].includes(item.type) ? { ...tool, state: completed ? "succeeded" : "running" } : tool);
    if (completed && item.type === "imageView" && !item.error) this.inspected?.(item.path);
  }

  /** One more message of the model. What stood before a call that only saves a memory is the answer already, so the next one goes on with it. */
  another() {
    if (this.beside) this.answer.paragraph();
    else this.answer.setAside();
    this.beside = false;
  }

  /** A piece of a call the model is still writing (drafting.mjs). */
  drafting({ begin, kind, name, add, piece, end }) {
    if (begin) this.drafts.begin(begin, kind, name);
    else if (add) this.drafts.add(add, piece);
    else if (end) this.drafts.end(end);
  }

  /** A search of the model's. It shows like one of the provider's own: what was searched for, each page that was opened, and the sources. Resolves to what the model reads, or null once nobody waits for it. */
  async search(id, given, withdrawn, look) {
    const asked = searchFor(given);
    if (!asked.question) return { text: "Say in `question` what to find out.", success: false };
    const stop = new AbortController();
    this.searches.add(stop);
    withdrawn.then(() => stop.abort());
    const words = ({ queries = [] }) => ({ query: queries[0] || asked.question, ...(queries.length > 1 ? { queries } : {}) });
    const pages = new Set();
    const shown = (found) => found.pages.forEach(({ url, state }, index) => {
      if (pages.has(url)) return;
      pages.add(url);
      this.answer.tool(`${id}-page-${index}`, { name: "fetch", url, state });
    });
    this.answer.tool(id, { name: "search", ...words(asked), state: "running" });
    try {
      const found = await look(asked, { signal: stop.signal, seen: (sofar) => {
        if (stop.signal.aborted) return;
        if (sofar.queries.length) this.answer.tool(id, { ...words(sofar), state: "running" });
        shown(sofar);
      } });
      if (stop.signal.aborted) return null;
      this.spend(found.usage);
      this.answer.tool(id, { ...words(found.queries.length ? found : asked), sources: found.sources, state: "succeeded" });
      return { text: reportOf(found), success: true };
    } catch (error) {
      if (stop.signal.aborted) return null;
      this.spend(error.usage);
      const code = searchFailure(error);
      const refused = REFUSED.includes(code);
      this.answer.tool(id, { state: "failed", ...(refused ? { reason: "refused" } : {}) });
      return { code, error, text: refused ? "The provider refused this search, and would refuse the next one too. Nothing was searched." : `The search failed (${code}). Nothing was found out.`, success: false };
    } finally {
      this.searches.delete(stop);
    }
  }

  spend({ input_tokens = 0, output_tokens = 0 } = {}) {
    this.searched.input_tokens += input_tokens;
    this.searched.output_tokens += output_tokens;
  }

  endSearches() {
    for (const stop of this.searches) stop.abort();
  }

  completed(turn) {
    this.printing.close();
    this.endSearches();
    // An error that ended the step is the end: a used-up plan would only be asked again.
    const error = turn.error || this.error;
    if (turn.status === "interrupted" && this.hurried && !this.stopping && !error) {
      this.answer.settle("cancelled");
      this.answer.setAside();
      this.goOn();
      return;
    }
    if (turn.status !== "completed") {
      const code = missingThread(error, this.thread) ? "session_lost" : chatgptFailure(error);
      // A used-up plan is one for every other chat as well, whoever pressed Stop here.
      this.fail(turn.status === "interrupted" && code !== "limit_reached" && (this.stopping || !error) ? "cancelled" : code);
      return;
    }
    // After a summary Codex estimates the sum and leaves its parts at 0.
    const { inputTokens = 0, outputTokens = 0, totalTokens = 0 } = this.usage || {};
    this.emit({
      k: "usage", input_tokens: inputTokens + this.searched.input_tokens, output_tokens: outputTokens + this.searched.output_tokens,
      ...(this.searched.input_tokens ? { context_tokens: inputTokens } : {}),
    });
    this.answer.settle("succeeded");
    // Nothing came after it, so it was the answer.
    if (!this.answer.text && this.spoken) this.answer.add(this.spoken);
    for (const words of this.asides) {
      this.answer.paragraph();
      this.answer.add(words);
    }
    const used = inputTokens ? inputTokens + outputTokens : totalTokens;
    const context = this.window && used ? { used, window: this.window } : null;
    this.finish({ k: "done", text: this.answer.text, model: this.model, session: this.thread, ...(context ? { context } : {}) });
  }

  /** When a used-up plan is free again, as far as Codex said. */
  free() {
    const full = planWindows(this.limits).filter((entry) => entry.used >= 1 && entry.resets_at);
    return full.length ? { resets_at: Math.max(...full.map((entry) => entry.resets_at)) } : {};
  }

  fail(code) {
    this.endSearches();
    this.answer.settle(code === "cancelled" ? "cancelled" : "failed");
    this.finish({ k: "failed", code, session: this.thread, ...(code === "limit_reached" ? this.free() : {}) });
  }
}

/**
 * Codex reports changes only: what is null in them is unchanged, not empty.
 * Another bucket than `codex` counts one model or one app and says nothing
 * about the plan.
 */
export function mergeLimits(known, update) {
  if (update?.limitId && update.limitId !== "codex") return false;
  let measured = false;
  for (const slot of ["primary", "secondary"]) {
    const change = Object.entries(update?.[slot] || {}).filter(([, value]) => value !== null);
    if (change.length) known[slot] = { ...known[slot], ...Object.fromEntries(change) };
    // Empty snapshots must not give an old percentage a fresh timestamp.
    if (change.length && Number.isFinite(known[slot].usedPercent) && [300, 10080].includes(known[slot].windowDurationMins)) measured = true;
  }
  return measured;
}

export function planWindows(limits) {
  const windows = [];
  for (const entry of [limits?.primary, limits?.secondary]) {
    const window = { 300: "five_hour", 10080: "seven_day" }[entry?.windowDurationMins];
    if (window && Number.isFinite(entry.usedPercent)) {
      windows.push({ window, used: Math.min(1, Math.max(0, entry.usedPercent / 100)), resets_at: Number(entry.resetsAt) || null });
    }
  }
  return windows;
}

/** One running app-server for one chat. */
export class ChatGPTSession {
  /** `token` resolves to the key of the sign-in, for the searches this program makes. Without it there are none. */
  constructor({ command, codexHome, workspace, reads = [], project = "", tmp, model, effort, instructions, session, commands, access = "own", tools = null, servers = [], memory = null, review = false, mend = false, fast = () => false, tokenCommand, token = null, baseUrl = RESPONSES, log = () => {}, env = process.env, onExit = () => {}, onIdleLimits = () => {}, overrides = {}, patience, search = true, onSpent = null }) {
    Object.assign(this, { workspace, reads, project, model, effort, instructions, commands, access, review, mend, log, onIdleLimits, onSpent, patience, fast, thread: session || "" });
    this.unknown = new Unknown("chatgpt", log);
    // In a folder of the person's and in a review an address could carry away what was read, so nothing but OpenAI's copy of the web is looked at there.
    this.look = token && !mend && search ? (asked, more) => searchWeb(asked, { ...more, model, cached: review || access === "folder" || access === "read", token, base: baseUrl })
      .then((found) => { this.spend(found.usage); return found; }, (error) => { this.spend(error.usage); throw error; }) : null;
    /** `{ tool, call }` of memory.mjs, for a chat that may change the person's memory. */
    this.memory = review || mend || access === "read" ? null : memory;
    this.resuming = Boolean(session);
    this.servers = new OwnServers(review || mend ? [] : servers, access);
    this.turn = null;
    this.calls = new Map();
    /** Its questions that are still open, with what takes each one back, and the files of the changes it announced. */
    this.asked = new Map();
    this.patches = new Map();
    this.limits = {};
    this.next = 0;
    privateDir(tmp);
    privateDir(codexHome);
    const gitFile = writeGit({ access, tmp });
    // On this level every command of Codex' runs outside a sandbox, after a yes.
    const login = access === "folder" && commands && !review && !mend ? writeGitLogin({ base: gitFile, dir: path.join(codexHome, "git"), folder: workspace, env }) : "";
    writePrivate(path.join(codexHome, "config.toml"), codexConfig({
      workspace, tmp, tokenCommand, commands, access, reads, programs: commands && access !== "all" ? toolchains({ search: env.PATH }) : [], tools, review, mend, lasting: effort === LASTING, baseUrl, gitConfig: login || gitFile, sshAgent: env.SSH_AUTH_SOCK, logins: loginEnv(env),
    }));
    this.lines = new JsonLines(command, ["app-server", "--listen", "stdio://", "--strict-config"], {
      cwd: workspace,
      // Nothing Codex reads: it is how the next start of this program knows it after a crash (process.mjs, strays).
      env: childEnv(env, { ...(env.PATH ? { PATH: behindLinks(env.PATH) } : {}), CODEX_HOME: codexHome, CONSENS_SESSION: tmp, ...(review || mend ? {} : { RUST_LOG: CODEX_LOG }), ...(tools ? besideProxy(env) : {}), ...overrides }),
      tmp: commands || this.servers.any ? tmp : "", orphans: access === "own",
      onMessage: (message) => this.message(message),
      onLog: review || mend ? null : (line) => {
        const said = codexPiece(line);
        if (said) this.turn?.drafting(said);
        return Boolean(said);
      },
      onExit: () => {
        for (const { reject } of this.calls.values()) reject(new Error("exit"));
        this.calls.clear();
        this.turn?.fail(this.turn.stopping ? "cancelled" : this.turn.unanswered ? "provider_busy" : "provider_error");
        onExit();
      },
    });
    this.ready = this.open();
    this.ready.catch(() => {});
  }

  /** What Codex calls its record of this chat. */
  get id() {
    return this.thread;
  }

  get pid() { return this.lines.child.pid || 0; }

  get alive() {
    return this.lines.alive;
  }

  get gone() {
    return this.lines.gone;
  }

  /** As in ClaudeSession. */
  get atWork() { return Boolean(this.turn?.atWork); }

  /** What Codex writes nothing down about, for the page Usage (spent.mjs): a review, a revision on a copy, and the searches beside every answer. */
  spend(usage) {
    if (usage) this.onSpent?.(this.model, codexParts(usage));
  }

  message(message) {
    this.heard = Date.now();
    if (message.method === "thread/tokenUsage/updated" && (this.review || this.mend) && message.params?.tokenUsage?.last) {
      const { total = {}, last } = message.params.tokenUsage;
      // Codex says a state again without a new request.
      if (total.totalTokens === undefined || total.totalTokens !== this.reached) this.spend({ input_tokens: last.inputTokens, cached_input_tokens: last.cachedInputTokens, cache_write_input_tokens: last.cacheWriteInputTokens, output_tokens: last.outputTokens });
      this.reached = total.totalTokens;
    }
    if (message.method === "item/started" && message.params?.item?.type === "fileChange") this.patches.set(message.params.item.id, message.params.item.changes || []);
    if (message.method === "mcpServer/startupStatus/updated") this.server(message.params || {});
    if (message.method === "mcpServer/oauthLogin/completed") this.loggedIn?.(message.params?.success === true);
    if (message.id !== undefined && message.method) this.serve(message);
    else if (message.method === "serverRequest/resolved") this.asked.get(message.params?.requestId)?.();
    else if (message.id !== undefined) {
      const call = this.calls.get(message.id);
      this.calls.delete(message.id);
      if (message.error) call?.reject(Object.assign(new Error("rpc"), { detail: message.error }));
      else call?.resolve(message.result || {});
    } else if (message.method && this.turn) {
      this.turn.notification(message.method, message.params || {});
      if (this.turn && message.method === "item/started" && ["commandExecution", "fileChange"].includes(message.params?.item?.type)) this.hint(this.turn);
    }
    else if (message.method === "account/rateLimits/updated" && mergeLimits(this.limits, message.params?.rateLimits)) {
      this.onIdleLimits(planWindows(this.limits));
    }
    // Work nobody asked for would use up the plan unseen.
    else if (message.method === "turn/started" || message.method === "item/started") this.lines.kill("SIGKILL");
  }

  /** One that is slow may be known to have failed only while the answer is written. */
  async server({ name, status, threadId }) {
    if (!["ready", "failed", "cancelled"].includes(status) || !this.servers.titles.has(name)) return;
    // Why it failed is a sentence for people. Codex says it as a word when asked.
    const state = status === "ready" ? "up" : status === "failed" && await this.closed(name, threadId) ? "login" : "down";
    this.servers.became(name, state);
    this.servers.heard(name);
    if (state !== "up" && this.turn) this.servers.tell(this.turn.emit);
  }

  async closed(name, threadId = this.thread) {
    const { data } = await this.request("mcpServerStatus/list", { serverName: name, threadId, detail: "toolsAndAuthOnly" }).catch(() => ({}));
    return Array.isArray(data) && data.some((one) => one?.name === name && one.runtimeStatus === "authenticationRequired");
  }

  /** As ClaudeSession.logIn: Codex says which page, waits for the browser and keeps the key. */
  async logIn(name, open) {
    await this.ready;
    const done = new Promise((resolve) => { this.loggedIn = resolve; });
    const { authorizationUrl } = await this.request("mcpServer/oauth/login", { name, threadId: this.thread });
    await open(authorizationUrl);
    return done;
  }

  /** Codex asks and waits, without a limit of its own. */
  async serve({ id, method, params }) {
    const { turn } = this;
    if (method === "item/tool/call" && params?.tool === SEARCH_WEB.name) {
      await this.search(turn, id, params);
      return;
    }
    if (method === "item/tool/call" && this.memory && params?.tool === this.memory.tool.name) {
      await this.remember(turn, id, params);
      return;
    }
    // A server of the person's wants something typed in. There is no form for that here.
    if (method === "mcpServer/elicitation/request") {
      this.lines.send({ id, result: { action: "decline", content: null } });
      return;
    }
    const withdrawn = new Promise((resolve) => { this.asked.set(id, resolve); });
    const result = turn?.hold ? await codexRequest(method, params || {}, {
      folder: this.workspace, reads: this.reads, project: this.project, access: this.access, commands: this.commands, patches: this.patches, emit: turn.emit, there: turn.there, hold: turn.hold, withdrawn, tell: (text) => this.steer(turn, text).catch(() => {}),
    }).catch(() => null) : null;
    this.asked.delete(id);
    this.lines.send(result ? { id, result } : { id, error: { code: -32601, message: "not available" } });
  }

  async search(turn, id, { callId, arguments: given }) {
    const withdrawn = new Promise((resolve) => { this.asked.set(id, resolve); });
    const said = turn && !turn.stopping && this.look ? await turn.search(String(callId || id), given || {}, withdrawn, this.look) : null;
    this.asked.delete(id);
    if (said?.code) this.log("search_failed", { provider: "chatgpt", code: said.code, status: said.error.status || 0, said: nameOnly(said.error.code), param: nameOnly(said.error.param) });
    this.lines.send(said ? { id, result: { contentItems: [{ type: "inputText", text: said.text }], success: said.success } } : { id, error: { code: -32601, message: "not available" } });
  }

  async remember(turn, id, { arguments: given }) {
    const leaving = new AbortController();
    this.asked.set(id, () => leaving.abort());
    if (turn) turn.beside = Boolean(turn.answer.text);
    const said = turn && !turn.stopping ? await this.memory.call(given || {}, leaving.signal).catch(() => null) : null;
    this.asked.delete(id);
    this.lines.send(said ? { id, result: { contentItems: said.parts.map((text) => ({ type: "inputText", text })), success: !said.failed } } : { id, error: { code: -32601, message: "not available" } });
  }

  /**
   * Only while a step runs: Codex then reads it with the result. Between steps
   * it would break off what the model is just saying and ask it once more.
   * As untrusted context it reaches the model like the result of a tool.
   */
  offerHints() {
    if (this.turn?.atWork) this.hint(this.turn);
  }

  hint(turn) {
    let confirm;
    const hint = !turn.stopping && turn.id && turn.hints?.((done) => { confirm = done; });
    if (!hint) return;
    this.request("turn/steer", {
      threadId: this.thread, expectedTurnId: turn.id, input: [{ type: "text", text: FINDINGS_OPEN }], additionalContext: { consens_reviewers: { kind: "untrusted", name: "consens_reviewers", value: hint } },
    }).then(() => confirm?.(this.turn === turn && !turn.stopping), () => confirm?.(false));
  }

  steer(turn, text, id, images) {
    return this.request("turn/steer", { threadId: this.thread, expectedTurnId: turn.id, ...(id ? { clientUserMessageId: id } : {}), input: noteInput(text, images) });
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      this.next += 1;
      const id = this.next;
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(new Error("timeout"));
      }, REQUEST_TIMEOUT);
      const settle = (done) => (value) => {
        clearTimeout(timer);
        done(value);
      };
      this.calls.set(id, { resolve: settle(resolve), reject: settle(reject) });
      if (!this.lines.send({ id, method, params })) this.calls.get(id).reject(new Error("exit"));
    });
  }

  async open() {
    await this.request("initialize", { clientInfo: { name: AGENT_NAME, title: "consens", version: VERSION }, capabilities: { experimentalApi: true } });
    this.lines.send({ method: "initialized" });
    const shared = {
      cwd: this.workspace, model: this.model, ...codexThread(this.commands), developerInstructions: this.instructions || null,
      // With the request and not in config.toml: what they need of keys stands in no file (extras.mjs).
      ...(this.servers.any ? { config: { mcp_servers: this.servers.configs } } : {}),
    };
    if (this.resuming) {
      try {
        // Otherwise Codex sends the whole history back in one line, which grows with the chat until no line may be that long.
        this.agreed(await this.request("thread/resume", { threadId: this.thread, excludeTurns: true, ...shared }));
      } catch (error) {
        if (error.code) throw error;
        // Only when Codex says so: after a timeout the record is still there, and a new session would forget it.
        const lost = /no rollout found|thread not found/i.test(error.detail?.message || "");
        throw Object.assign(new Error("session"), { code: lost ? "session_lost" : error.detail ? chatgptFailure(error.detail) : "provider_busy" });
      }
      await this.servers.started();
      return;
    }
    const search = this.look ? [SEARCH_WEB] : [];
    // A review replaces what makes Codex a coding agent, and leaves no record.
    const started = await this.request("thread/start", this.review ? { ...shared, developerInstructions: null, baseInstructions: this.instructions, ephemeral: true, dynamicTools: search } : this.mend ? { ...shared, ephemeral: true } : { ...shared, dynamicTools: [ASK_USER, ...(this.access === "read" ? [READ_FILE] : this.project ? [{ ...READ_FILE, description: "Read a UTF-8 file by path relative to the project folder. Use the returned offset for longer files." }] : []), ...(this.memory ? [this.memory.tool] : []), ...search] });
    this.agreed(started);
    this.thread = started.thread.id;
    await this.servers.started();
  }

  /** Codex says which rules it goes by. If they are not the ones it was given, nothing is asked at all. */
  agreed(said) {
    if (codexAgreed(this.commands, said, this.access)) return;
    this.lines.kill("SIGKILL");
    throw Object.assign(new Error("policy"), { code: "sandbox_unavailable" });
  }

  /** `begin` and `there` as in ClaudeSession.ask. */
  ask(question, emit, { attachments = [], hold, working, begin = () => null, there = () => true, hints, inspected, shows = false, start = (turn, what) => this.start(turn, what) } = {}) {
    const { images, text: inlined } = attachmentsFor(attachments, { commands: this.commands && this.commands !== "asks" });
    const text = question + inlined;
    return new Promise((resolve) => {
      const finish = (event) => {
        if (this.turn !== turn) return;
        this.turn = null;
        resolve(event);
      };
      const turn = new ChatGPTTurn({ workspace: this.workspace, working, emit, finish, goOn: () => { this.goOn(turn, begin).catch((error) => turn.fail(error.code || chatgptFailure(error.detail))); }, breakOff: () => { this.interrupt(turn); }, thread: this.thread, model: this.model, limits: this.limits, servers: this.servers, unknown: this.unknown, patience: this.patience, giveUp: () => {
        if (this.turn !== turn) return;
        turn.unanswered = true;
        this.lines.kill();
      } });
      Object.assign(turn, { hold, there, hints, inspected, shows, lasting: this.effort === LASTING });
      this.turn = turn;
      emit({ k: "status", state: "starting" });
      this.ready.then(async () => {
        if (turn.stopping) return turn.fail("cancelled");
        turn.thread = this.thread;
        const end = this.turn === turn && await begin();
        if (this.turn !== turn) return undefined;
        if (end) return finish(end);
        if (turn.stopping) return turn.fail("cancelled");
        this.servers.tell(emit);
        return start(turn, { input: [{ type: "text", text }, ...images.map((url) => ({ type: "image", url }))] });
      }).catch((error) => turn.fail(error.code || chatgptFailure(error.detail)));
    });
  }

  /** Has the thread summarized. Codex does it as a turn of its own. Resolves as `ask` does. */
  async shorten(emit, { begin } = {}) {
    let done = false;
    const end = await this.ask("", (event) => {
      if (event.k === "compact") done = event.state === "compacted";
      emit(event);
    }, { begin, start: () => this.request("thread/compact/start", { threadId: this.thread }) });
    return end.k === "done" && !done ? { k: "failed", code: "not_shortened", session: end.session } : end;
  }

  /** What Codex calls the fast way of this model, null where it has none or the person does not want it. */
  async tier() {
    if (!this.fast()) return null;
    this.tiers ||= this.request("model/list", { includeHidden: true }).then(({ data }) => {
      const { serviceTiers = [] } = (Array.isArray(data) ? data : []).find((one) => one?.model === this.model || one?.id === this.model) || {};
      return serviceTiers.find((one) => /^fast$/i.test(one?.name))?.id || null;
    }, () => null);
    return this.tiers;
  }

  async start(turn, what) {
    const tier = await this.tier();
    // Codex keeps it for the turns after this one, so what was fast has to be told that it no longer is.
    const pace = tier || this.paced ? { serviceTier: tier } : {};
    this.paced = tier;
    const { turn: started } = await this.request("turn/start", {
      threadId: this.thread, model: this.model, ...(this.effort ? { effort: this.effort } : {}), ...pace, ...what,
    }).catch(error => {
      if (missingThread(error.detail, this.thread)) error.code = "session_lost";
      throw error;
    });
    turn.id ||= started?.id || "";
    if (turn.stopping) this.interrupt(turn);
  }

  async goOn(turn, begin) {
    // The step is over, so nothing can be added to it.
    turn.id = "";
    const end = await begin();
    if (this.turn !== turn) return;
    if (end) {
      turn.finish(end);
      return;
    }
    if (turn.stopping) {
      turn.fail("cancelled");
      return;
    }
    // The model may have got to see it a moment before the step was broken off. It must not hear it twice then, and Codex begins only with words.
    const notes = turn.notes.size ? [...turn.notes.values()] : [{ id: randomUUID(), text: GO_ON }];
    for (const note of notes) note.as = notes[0].id;
    Object.assign(turn, { hurried: null, breaking: null, id: "", open: "" });
    await this.start(turn, { clientUserMessageId: notes[0].id, input: notes.flatMap(({ text, personal, images }) => noteInput(liveInput(text, personal, turn.shows), images)) });
  }

  /**
   * Goes to Codex at once, also while a step runs: what the model waits for then
   * answers early and goes on by itself, and the model reads the note. Codex
   * gives none back, so from here on it cannot be taken back.
   */
  async note(id, text, { personal = false, images } = {}) {
    const { turn } = this;
    if (!turn?.id || turn.stopping) return false;
    const note = { id, text, personal, ...(images ? { images } : {}) };
    turn.notes.set(id, note);
    try {
      await this.steer(turn, liveInput(text, personal, turn.shows), id, images);
      return true;
    } catch {
      // Read already, or on its way with the words the answer went on with.
      if (note.as || turn.notes.get(id) !== note) return true;
      // The page keeps it and sends it later: it must not go out from here as well.
      turn.notes.delete(id);
      return false;
    }
  }

  /** As in ClaudeSession. Codex mostly reads a note at once anyway, but not in the middle of a thought. */
  async hurry(id) {
    const { turn } = this;
    if (!turn || turn.stopping) return false;
    if (!turn.notes.has(id)) return true;
    if (!turn.id) return false;
    if (!turn.hurried) {
      turn.hurried = turn.notes.get(id);
      turn.breaking = this.interrupt(turn);
    }
    const { breaking } = turn;
    const broken = await breaking;
    // A Stop by the person later on must not look like this one. By now another step may be breaking off, for another message.
    if (!broken && turn.breaking === breaking) turn.hurried = null;
    return broken || !turn.notes.has(id);
  }

  stop() {
    const { turn } = this;
    if (!turn || turn.stopping) return;
    turn.stopping = true;
    turn.endSearches();
    if (turn.id) this.interrupt(turn);
    setTimeout(() => {
      if (this.turn === turn) this.lines.kill();
    }, INTERRUPT_GRACE).unref();
  }

  /** Resolves to whether Codex broke the step off. */
  interrupt(turn) {
    return this.request("turn/interrupt", { threadId: this.thread, turnId: turn.id }).then(() => true, () => false);
  }

  close() {
    this.lines.kill();
  }
}

/**
 * Pictures travel as input. Without commands Codex has no other way to open a
 * text file either, and where each one asks it would cost the person a yes.
 * Read from this program's own copy: in the chat's folder a command may have
 * put something else under the name.
 */
export function attachmentsFor(files, { commands, limit = 100_000 } = {}) {
  const images = [];
  let text = "";
  for (const { name, source } of files) {
    if (IMAGES.test(name)) images.push(`data:${typeOf(name)};base64,${fs.readFileSync(source, "base64")}`);
    else if (!commands) {
      const content = fs.readFileSync(source);
      if (content.length + text.length <= limit && !content.includes(0)) text += `\n\n<file name=${JSON.stringify(name)}>\n${content}\n</file>`;
    }
  }
  return { images, text };
}

/** The Codex the person installed for themselves, or null. The one this program brings along is signed in to nothing. */
export async function findCodex({ env = process.env, home = os.homedir() } = {}) {
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  const folders = [path.join(home, ".local", "bin"), ...(env.PATH || "").split(path.delimiter).filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin"];
  const files = folders.map((folder) => path.join(folder, name));
  // npm puts a script beside its packages there, which only a shell can start; the program itself lies in the package for this processor.
  if (process.platform === "win32") {
    const [triple] = CODEX.packages[`win32-${process.arch}`] || [];
    if (triple) files.push(...folders.map((folder) => path.join(folder, "node_modules", "@openai", "codex", "node_modules", "@openai", `codex-win32-${process.arch}`, "vendor", triple, "bin", name)));
  }
  for (const file of new Set(files)) {
    if (!path.isAbsolute(file) || !fs.existsSync(file)) continue;
    const { code } = await run(file, ["--version"], { env: childEnv(env) });
    if (code === 0) return file;
  }
  return null;
}

/**
 * How much of the plan is used, or null. The sign-in for other apps gives no
 * access to that, but the person's own Codex says it to every program that
 * asks it (`codex app-server`): it stays signed in as it is, no model is asked
 * and nothing is paid. Only an answer for the same user and workspace counts.
 */
export async function readCodexUsage({ command, user, workspace, env = childEnv(), cwd = os.tmpdir(), timeout = USAGE_LIMIT, signal }) {
  if (signal?.aborted) return null;
  const requests = [
    ["initialize", { clientInfo: { name: AGENT_NAME, title: "consens", version: VERSION } }],
    ["account/read", {}],
    ["account/rateLimits/read", { excludeResetCreditDetails: true }],
  ];
  let step = 0;
  let timer;
  let lines;
  const limits = await new Promise((resolve) => {
    timer = setTimeout(resolve, timeout, null);
    signal?.addEventListener("abort", () => resolve(null), { once: true });
    const next = () => lines.send({ id: step, method: requests[step][0], params: requests[step][1] });
    lines = new JsonLines(command, ["app-server", "--listen", "stdio://"], {
      env, cwd,
      onMessage: ({ id, method, result }) => {
        if (method || id !== step) return;
        const { type, chatgptUserId, chatgptAccountId } = result?.account || {};
        if (!result || (step === 1 && (type !== "chatgpt" || !user || !workspace || (result.userId ?? chatgptUserId) !== user || chatgptAccountId !== workspace))) resolve(null);
        else if (step === 2) resolve(result.rateLimitsByLimitId?.codex || result.rateLimits);
        else {
          if (step === 0) lines.send({ method: "initialized" });
          step += 1;
          next();
        }
      },
      onExit: () => resolve(null),
    });
    next();
  });
  clearTimeout(timer);
  lines.kill();
  const known = {};
  return limits && mergeLimits(known, limits) ? planWindows(known) : null;
}
