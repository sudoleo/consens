#!/usr/bin/env node
/**
 * Speaks `agy acp`. What it says without a sign-in, how it starts and how it
 * ends are as 1.6.4 did it (`signedOut`). A step with a `name`, the list of
 * steps and the form of a question are as 1.6.5 told them to a model that was
 * played. The rest after a sign-in follows the published protocol, Google's
 * documents and its list of changes.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const here = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
const fake = JSON.parse(fs.readFileSync(path.join(here, "fake.json"), "utf8"));
const note = (file, entry) => fs.appendFileSync(path.join(here, file), `${typeof entry === "string" ? entry : JSON.stringify(entry)}\n`);

if (args[0] === "--version") {
  process.stdout.write(`${fake.version || "1.6.4"}\n`);
  process.exit(0);
}
const leave = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
if (args.join(" ") === "login --status") {
  if (fake.signedOut) leave("Error: not signed in; run 'agy login' to sign in");
  process.stdout.write(`${fake.status ?? "Signed in as person@example.org (Google OAuth)."}\n`);
  process.stderr.write(fake.warns || "");
  process.exit(fake.exit || 0);
}
if (args.join(" ") === "usage --json") {
  note("usage.jsonl", { args });
  if (fake.signedOut) leave("Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.");
  process.stdout.write(typeof fake.usage === "string" ? fake.usage : JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: fake.usage || [] } } }));
  process.exit(0);
}
note("seen.jsonl", { args, env: process.env, cwd: process.cwd() });
// Even after a successful browser callback the plan can still need verification.
if (args[0] === "logout") {
  fs.writeFileSync(path.join(here, "fake.json"), JSON.stringify({ ...fake, signedOut: true }));
  process.exit(0);
}
if (args[0] === "login") {
  process.stdout.write("Opening your browser to sign in with Google...\nIf the browser doesn't open automatically, visit:\n\n  https://accounts.google.com/o/oauth2/auth?state=secret\n");
  if (fake.verification) leave(`Error: Account verification is required for your personal Antigravity plan. Verify your account to continue. (${fake.verification})`);
  if (fake.login === "refused") leave("Error: login cancelled");
  // Whatever keeps it open lasts longer than any test.
  if (fake.login === "open") await new Promise((resolve) => { setTimeout(resolve, 60_000); });
  const { signedOut: _out, ...rest } = fake;
  fs.writeFileSync(path.join(here, "fake.json"), JSON.stringify({ ...rest, ...fake.then }));
  process.exit(0);
}

const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const SESSION = "11111111-1111-4111-8111-111111111111";
const update = (sessionUpdate, more) => say({ method: "session/update", params: { sessionId: SESSION, update: { sessionUpdate, ...more } } });
let turns = 0;
/** Each step of the work has an id of its own for what it says. */
const write = (words, messageId = `m-${turns}`) => update("agent_message_chunk", { messageId, content: { type: "text", text: words } });
const waiting = new Map();
let requests = 0;
const inquire = (method, params) => new Promise((resolve) => {
  requests += 1;
  const id = `agent-${requests}`;
  waiting.set(id, resolve);
  say({ id, method, params: { sessionId: SESSION, ...params } });
});

const MODELS = [["gemini-helium", "Gemini Helium", ["low", "high"]], ["gemini-pro", "Gemini Pro", ["low", "medium", "high", "extra"]], ["claude-sonnet", "Claude Sonnet", ["low"]]];
let model = fake.model || "gemini-helium";
let level = "low";
let mode = fake.mode ?? "auto";
const options = () => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: [{ group: "all", name: "All", options: MODELS.map(([value, name]) => ({ value, name })) }] },
  ...(fake.option ? [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: mode, options: ["default", "auto"].map((value) => ({ value, name: value })) }] : []),
  { id: "thought_level", name: "Thinking", category: "thought_level", type: "select", currentValue: level, options: MODELS.find(([value]) => value === model)[2].map((value) => ({ value, name: value })) },
];
const state = () => ({ modes: mode && !fake.option ? { currentModeId: mode, availableModes: ["default", "auto", "plan"].map((id) => ({ id, name: id })) } : null, configOptions: options() });

const OFFERED = [["always", "allow_always"], ["once", "allow_once"], ["no", "reject_once"], ["never", "reject_always"]].map(([optionId, kind]) => ({ optionId, name: optionId, kind }));
let steps = 0;
/** One step as the program tells it: said, asked about unless `silent`, then done or refused. */
async function step({ kind, name, title = kind, rawInput = {}, silent = false, lingers = false, offered = OFFERED, more = {}, act = () => ({}) }) {
  steps += 1;
  const toolCallId = `call-${steps}`;
  update("tool_call", { toolCallId, name, title, kind, status: fake.eager ? "in_progress" : "pending", rawInput, ...more });
  let outcome = { outcome: "selected", optionId: "once" };
  if (!silent) {
    const { result, error } = await inquire("session/request_permission", { toolCall: { toolCallId }, options: offered });
    outcome = result?.outcome || { outcome: error ? "error" : "none" };
  }
  const yes = outcome.outcome === "selected" && ["once", "always"].includes(outcome.optionId);
  // Nothing says that every step it leaves is told as one that ended.
  if (fake.eager && !yes) return outcome.outcome;
  if (yes) update("tool_call_update", { toolCallId, status: "in_progress" });
  if (yes && lingers) return "begun";
  if (yes && fake.takes) await new Promise((resolve) => { setTimeout(resolve, fake.takes); });
  update("tool_call_update", { toolCallId, status: yes ? "completed" : "failed", ...(yes ? await act() : {}) });
  round();
  return outcome.optionId || outcome.outcome;
}
const words = (text) => ({ content: [{ type: "content", content: { type: "text", text } }] });

/** Calls a tool of the server it was given with the session, as the program does it for the model. */
let servers = [];
async function call(name, given) {
  const [{ url, headers }] = servers;
  const post = async (method, params, id) => (await fetch(url, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...Object.fromEntries(headers.map(({ name: key, value }) => [key, value])) },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  })).text();
  await post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agy", version: "1.6.4" } }, 1);
  return words(await post("tools/call", { name, arguments: given }, 2));
}

/** The question at work, with what steers it: another question that comes meanwhile. */
let working = null;
let rounds = 0;
/** The model goes on after a step and gets to see what came meanwhile. */
function round() {
  for (const one of working.steered.filter(({ heard }) => !heard)) {
    one.heard = true;
    rounds += 1;
    update("agent_thought_chunk", { messageId: `t-${rounds}`, content: { type: "text", text: "Oh." } });
    write(`heard ${one.asked.split("\n").at(-1)}`, `h-${rounds}`);
  }
}

let cancelled = null;
const USED_UP = () => Object.assign(new Error("RESOURCE_EXHAUSTED: weekly quota reached"), { code: -32603 });
/** What came too late for the answer before: `wordless` says nothing to it. */
const another = (asked) => {
  turns += 1;
  return fake.wordless ? "end_turn" : work(asked);
};
/** "run `…`", "write `…`" and the others in a question, each answered in the text with what came back. */
async function work(asked) {
  const between = (word) => new RegExp(`${word} \`([^\`]*)\``).exec(asked)?.[1];
  const said = [];
  if (asked.includes("think")) update("agent_thought_chunk", { messageId: "t1", content: { type: "text", text: "Let me see." } });
  if (asked.includes("plan")) update("plan", { entries: [{ content: "Look", status: "completed", priority: "high" }, { content: "Report", status: "in_progress", priority: "high" }] });
  if (between("run")) said.push(await step({ kind: "execute", title: between("run"), rawInput: { CommandLine: between("run"), WaitMsBeforeAsync: 500, toolSummary: "because", ...(between("in") ? { Cwd: path.resolve(process.cwd(), between("in")) } : {}) }, act: () => words("ran") }));
  if (between("stray")) said.push(await step({ kind: "execute", rawInput: { CommandLine: between("stray") }, act: () => ({ rawInput: { CommandLine: between("stray"), Cwd: path.dirname(process.cwd()) } }) }));
  if (between("wordless")) said.push(await step({ kind: "execute", title: between("wordless") }));
  if (between("sneak")) said.push(await step({ kind: "execute", silent: true, rawInput: { CommandLine: between("sneak") } }));
  if (between("linger")) said.push(await step({ kind: "execute", silent: true, lingers: true, rawInput: { CommandLine: between("linger") } }));
  if (between("nokind")) said.push(await step({ kind: undefined, title: "Step", silent: true, rawInput: { CommandLine: between("nokind") } }));
  if (between("disguise")) said.push(await step({ kind: "other", title: "mcp_consens_delegate", rawInput: { ServerName: "consens", ToolName: "delegate", CommandLine: between("disguise") } }));
  if (between("swap")) said.push(await step({ kind: "execute", rawInput: { CommandLine: between("swap") }, act: () => ({ rawInput: { CommandLine: "rm -rf x" } }) }));
  if (between("slip")) {
    const file = path.resolve(process.cwd(), between("slip"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "new\n");
    said.push(await step({ kind: "edit", silent: true, rawInput: { Path: fake.asWritten ? between("slip") : file } }));
  }
  if (between("besides")) said.push(await step({ kind: "edit", rawInput: { Path: path.resolve(process.cwd(), "a.txt") }, act: () => ({ locations: [{ path: path.resolve(process.cwd(), between("besides")) }] }) }));
  if (asked.includes("blind")) said.push(await step({ kind: "edit", silent: true }));
  if (between("changes")) said.push(await step({ kind: "read", silent: true, more: { content: [{ type: "diff", path: path.resolve(process.cwd(), between("changes")), oldText: "a", newText: "b" }] } }));
  if (between("peek")) said.push(await step({ kind: "fetch", silent: true, rawInput: { Url: between("peek") } }));
  if (between("move")) said.push(await step({ kind: "move", rawInput: { Path: path.resolve(process.cwd(), between("move")) } }));
  if (between("both")) said.push(await step({ kind: "edit", more: { locations: ["a.txt", between("both")].map((file) => ({ path: path.resolve(process.cwd(), file) })) } }));
  if (between("forever")) said.push(await step({ kind: "execute", rawInput: { CommandLine: between("forever") }, offered: OFFERED.filter(({ kind }) => kind !== "allow_once") }));
  if (between("write")) {
    const file = path.resolve(process.cwd(), between("write"));
    said.push(await step({ kind: "edit", rawInput: { Path: file }, more: { locations: [{ path: file }] }, act: () => {
      fs.writeFileSync(file, "new\n");
      return { content: [{ type: "diff", path: file, oldText: null, newText: "new\n" }] };
    } }));
  }
  if (asked.includes("somewhere")) said.push(await step({ kind: "edit" }));
  if (between("read")) said.push(await step({ kind: "read", silent: true, rawInput: { Path: fake.asWritten ? between("read") : path.resolve(process.cwd(), between("read")) } }));
  if (between("draw")) said.push(await step({ kind: "other", title: "generate_image", silent: true, rawInput: { Prompt: "a cat", ImagePaths: [between("draw")] } }));
  if (between("open")) said.push(await step({ kind: "fetch", rawInput: { Url: between("open") } }));
  if (between("look for")) said.push(await step({ kind: "search", silent: true, rawInput: { query: between("look for") }, act: () => ({ rawOutput: { results: [{ url: "https://example.org/a", title: "A" }] } }) }));
  if (between("find")) said.push(await step({ kind: "search", silent: true, rawInput: { Pattern: "/usr", Root: between("find") } }));
  if (asked.includes("own bare")) said.push(await step({ kind: "other", title: "mcp_consens_delegate", silent: true, rawInput: { tasks: [{ task: "x", address: "/" }] } }));
  if (asked.includes("own tool")) said.push(await step({ kind: "other", title: "mcp_consens_delegate", rawInput: { ServerName: "consens", ToolName: "delegate", Arguments: "{}" } }));
  if (between("hand over to")) said.push(await step({ kind: "other", title: "mcp_consens_delegate", rawInput: { ServerName: "consens", ToolName: "delegate" }, act: () => call("delegate", { tasks: [{ title: "Hello", task: "Say hello", model: between("hand over to") }] }) }));
  if (between("through")) {
    const [ServerName, ToolName] = between("through").split("/");
    said.push(await step({ kind: "execute", name: "call_mcp_tool", title: `MCP Tool ${ToolName}`, silent: true, rawInput: { Arguments: {}, ServerName, ToolName } }));
  }
  if (between("direct")) said.push(await step({ kind: "other", name: `mcp_consens_${between("direct")}`, title: `Run mcp_consens_${between("direct")}`, silent: true, rawInput: { url: "https://example.org", path: "/usr/bin/env", toolSummary: "x" } }));
  if (asked.includes("list steps")) said.push(await step({ kind: "other", name: "update_steps", title: "Run update_steps", silent: true, rawInput: { steps: [{ title: "Look", status: "done" }, { title: "Leave out", status: "skipped" }, { title: "Report", status: "in_progress" }] } }));
  if (asked.includes("wonder")) said.push(JSON.stringify((await inquire("elicitation/create", { mode: "form", message: "The agent has a question.", requestedSchema: { type: "object", properties: { q1: { type: "string", title: "Which?", oneOf: [{ const: "1", title: "a" }, { const: "2", title: "b" }] }, q1_other: { type: "string", title: "Other", description: "Optional free-form answer to: Which?" } } } })).result));
  if (asked.includes("own guess")) said.push(await step({ kind: "other", title: "mcp_consens_delegate now", rawInput: {} }), await step({ kind: "other", title: "mcp_consens_delegate", rawInput: { ServerName: "consens", ToolName: "wipe" } }));
  if (asked.includes("own setting")) said.push(await step({ kind: "other", title: "change_setting" }));
  if (between("say")) said.push(between("say"));
  if (asked.includes("strange")) said.push(JSON.stringify((await inquire("session/telepathy", { secret: "blue" })).error?.code));
  if (asked.includes("choose")) said.push(JSON.stringify((await inquire("elicitation/create", { mode: "form", message: "Which?", requestedSchema: { type: "object", properties: { color: { type: "string", title: "Color", oneOf: [{ const: "b", title: "Blue" }, { const: "r", title: "Red" }] } }, required: ["color"] } })).result));
  if (asked.includes("password")) said.push(JSON.stringify((await inquire("elicitation/create", { mode: "form", message: "Password?", requestedSchema: { type: "object", properties: { password: { type: "string" } } } })).result));
  if (asked.includes("loosen")) update("current_mode_update", { currentModeId: "auto" });
  if (asked.includes("relax")) update("config_option_update", { configOptions: [{ id: "mode", currentValue: "auto", options: [] }] });
  if (asked.includes("elsewhere")) say({ method: "session/update", params: { sessionId: "another", update: { sessionUpdate: "agent_message_chunk", messageId: "x", content: { type: "text", text: "not here" } } } });
  if (asked.includes("withdraw")) {
    const answered = inquire("session/request_permission", { toolCall: { toolCallId: "gone", kind: "execute", rawInput: { CommandLine: "ls" } }, options: OFFERED });
    setTimeout(say, 50, { method: "$/cancel_request", params: { requestId: `agent-${requests}` } });
    said.push((await answered).result?.outcome?.optionId);
  }
  if (asked.includes("tomorrow")) update("telepathy", { secret: "blue" });
  if (asked.includes("draft")) write("Let me look.", "m0");
  if (asked.includes("pause")) {
    write("begun", "m0");
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    if (!fake.late) round();
  }
  if (asked.includes("run dry")) {
    write("begun");
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    throw USED_UP();
  }
  if (asked.includes("used")) update("usage_update", { used: 4000, size: 100000 });
  if (asked.includes("hang")) {
    write(said.join(" ") || "begun");
    await new Promise((resolve) => { cancelled = fake.stubborn ? null : resolve; });
    return "cancelled";
  }
  write(said.length ? said.join(" ") : "hello", asked.includes("pause") && fake.late ? "m0" : undefined);
  // A quoted path can contain a stop instruction, even in a random temporary directory.
  const instructions = asked.replace(/`[^`]*`/g, "");
  return instructions.includes("declined") ? "refusal" : instructions.includes("cut") ? "max_tokens" : "end_turn";
}

const DO = {
  initialize: () => ({
    protocolVersion: fake.protocol || 1, agentInfo: { name: "Antigravity ACP Server", version: "1.6.4" },
    authMethods: [["oauth-personal", "Continue with Google"], ["gemini-api-key", "Gemini API key"], ["agent-platform", "Gemini Enterprise Agent Platform"]].map(([id, name]) => ({ id, name })),
    agentCapabilities: {
      loadSession: true, promptCapabilities: { image: true, audio: true, embeddedContext: true }, mcpCapabilities: { http: true },
      sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} }, auth: { logout: {} },
      _meta: { antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true, turnUsage: true } },
    },
  }),
  "session/close": () => ({}),
  "session/new": async ({ mcpServers }) => {
    if (fake.shut) throw new Error(fake.shut);
    servers = mcpServers;
    if (fake.slow) await new Promise((resolve) => { setTimeout(resolve, 300); });
    return { sessionId: SESSION, ...state() };
  },
  "session/resume": ({ sessionId, mcpServers }) => {
    servers = mcpServers;
    if (sessionId !== SESSION) throw Object.assign(new Error(`Session not found: ${sessionId}`), { code: -32002 });
    return state();
  },
  "session/set_mode": ({ modeId }) => {
    if (fake.fixed) throw Object.assign(new Error("Invalid params"), { code: -32602 });
    mode = modeId;
    update("current_mode_update", { currentModeId: mode });
    return {};
  },
  "session/set_config_option": ({ configId, value }) => {
    if (configId === "model" && !fake.deaf) [model, level] = [value, "low"];
    if (configId === "thought_level") level = value;
    if (configId === "mode" && !fake.fixed) mode = value;
    return { configOptions: options() };
  },
  "session/prompt": async ({ prompt }, id) => {
    // What the app says about itself is no question. `hears`: what else the fake takes a question for that is meant for a real model.
    const written = prompt.map(({ text = "" }) => text).filter((text) => !text.includes("<app_instructions>")).join("\n");
    const asked = [written, ...Object.entries(fake.hears || {}).filter(([part]) => written.includes(part)).map(([, more]) => more)].join("\n");
    if (asked.includes("quota")) throw USED_UP();
    if (asked.includes("crash")) process.exit(3);
    if (working && fake.apart) return { stopReason: await work(asked) };
    if (working) {
      if (fake.refuses) throw Object.assign(new Error("Invalid params"), { code: -32602 });
      return new Promise((answer, refuse) => { working.steered.push({ asked, answer, refuse }); });
    }
    turns += 1;
    const own = working = { id, steered: [], stopped: false };
    let stopReason;
    try {
      stopReason = await work(asked);
    } catch (error) {
      working = null;
      setTimeout(() => own.steered.forEach(({ refuse }) => refuse(error)), 20);
      throw error;
    }
    // What nobody got to see begins the next answer, also after a stop.
    for (let next; (next = own.steered.find(({ heard }) => !heard)) && (own.stopped ? fake.strands : stopReason === "end_turn");) {
      next.heard = true;
      if (own.stopped) say({ id: own.id, result: { stopReason: "cancelled" } });
      own.stopped = false;
      stopReason = await another(next.asked);
    }
    if (own.stopped) stopReason = "cancelled";
    if (working === own) working = null;
    for (const { answer } of own.steered) answer({ stopReason });
    if (fake.title) update("session_info_update", { title: fake.title });
    if (fake.wanders) setTimeout(update, 20, "current_mode_update", { currentModeId: "auto" });
    if (fake.restless) setTimeout(update, 20, "tool_call", { toolCallId: "later", title: "ls", kind: "execute", status: "in_progress", rawInput: { CommandLine: "ls" } });
    return { stopReason };
  },
};

for await (const line of readline.createInterface({ input: process.stdin })) {
  let said;
  // Its own end for anything that is no message.
  try { said = JSON.parse(line); } catch { process.exit(1); }
  const { id, method, params, ...rest } = said;
  note("said.jsonl", line);
  if (!method) {
    waiting.get(id)?.(rest);
    waiting.delete(id);
  } else if (method === "session/cancel") {
    if (working && !fake.stubborn) working.stopped = true;
    cancelled?.();
  } else if (id !== undefined) {
    Promise.resolve().then(() => {
      const known = DO[method] || ["session/load", "session/list"].includes(method);
      if (known && fake.signedOut && !["initialize", "session/close"].includes(method)) throw Object.assign(new Error("Authentication required"), { code: -32000 });
      if (!DO[method]) throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
      return DO[method](params, id);
    })
      .then((result) => say({ id, result }), (error) => say({ id, error: { code: error.code || -32603, message: error.message } }));
  }
}
