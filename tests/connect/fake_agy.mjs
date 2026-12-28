#!/usr/bin/env node
/**
 * Speaks `agy acp`. How it starts, what it can do and its error numbers are as
 * 1.6.4 gave them without a sign-in. Everything after a sign-in follows the
 * published protocol and Google's documents: no recording of it exists.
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
if (args.join(" ") === "login --status") {
  process.stdout.write(`${fake.status ?? "Signed in as person@example.org"}\n`);
  process.exit(fake.exit || 0);
}
note("seen.jsonl", { args, env: process.env, cwd: process.cwd() });

const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const SESSION = "11111111-1111-4111-8111-111111111111";
const update = (sessionUpdate, more) => say({ method: "session/update", params: { sessionId: SESSION, update: { sessionUpdate, ...more } } });
const write = (words, messageId = "m1") => update("agent_message_chunk", { messageId, content: { type: "text", text: words } });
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
async function step({ kind, title = kind, rawInput = {}, silent = false, lingers = false, offered = OFFERED, more = {}, act = () => ({}) }) {
  steps += 1;
  const toolCallId = `call-${steps}`;
  update("tool_call", { toolCallId, title, kind, status: "pending", rawInput, ...more });
  let outcome = { outcome: "selected", optionId: "once" };
  if (!silent) {
    const { result, error } = await inquire("session/request_permission", { toolCall: { toolCallId }, options: offered });
    outcome = result?.outcome || { outcome: error ? "error" : "none" };
  }
  const yes = outcome.outcome === "selected" && ["once", "always"].includes(outcome.optionId);
  if (yes) update("tool_call_update", { toolCallId, status: "in_progress" });
  if (yes && lingers) return "begun";
  update("tool_call_update", { toolCallId, status: yes ? "completed" : "failed", ...(yes ? act() : {}) });
  return outcome.optionId || outcome.outcome;
}
const words = (text) => ({ content: [{ type: "content", content: { type: "text", text } }] });

let cancelled = null;
/** "run `…`", "write `…`" and the others in a question, each answered in the text with what came back. */
async function work(asked) {
  const between = (word) => new RegExp(`${word} \`([^\`]*)\``).exec(asked)?.[1];
  const said = [];
  if (asked.includes("think")) update("agent_thought_chunk", { messageId: "t1", content: { type: "text", text: "Let me see." } });
  if (asked.includes("plan")) update("plan", { entries: [{ content: "Look", status: "completed", priority: "high" }, { content: "Report", status: "in_progress", priority: "high" }] });
  if (between("run")) said.push(await step({ kind: "execute", title: between("run"), rawInput: { CommandLine: between("run"), WaitMsBeforeAsync: 500, toolSummary: "because" }, act: () => words("ran") }));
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
    said.push(await step({ kind: "edit", silent: true, rawInput: { Path: file } }));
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
  if (between("read")) said.push(await step({ kind: "read", silent: true, rawInput: { Path: path.resolve(process.cwd(), between("read")) } }));
  if (between("open")) said.push(await step({ kind: "fetch", rawInput: { Url: between("open") } }));
  if (between("look for")) said.push(await step({ kind: "search", silent: true, rawInput: { query: between("look for") }, act: () => ({ rawOutput: { results: [{ url: "https://example.org/a", title: "A" }] } }) }));
  if (asked.includes("own tool")) said.push(await step({ kind: "other", title: "mcp_consens_delegate", rawInput: { ServerName: "consens", ToolName: "delegate", Arguments: "{}" } }));
  if (asked.includes("own guess")) said.push(await step({ kind: "other", title: "mcp_consens_delegate now", rawInput: {} }), await step({ kind: "other", title: "mcp_consens_delegate", rawInput: { ServerName: "consens", ToolName: "wipe" } }));
  if (asked.includes("own setting")) said.push(await step({ kind: "other", title: "change_setting" }));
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
  if (asked.includes("used")) update("usage_update", { used: 4000, size: 100000 });
  if (asked.includes("hang")) {
    write("begun");
    await new Promise((resolve) => { cancelled = fake.stubborn ? null : resolve; });
    return "cancelled";
  }
  write(said.length ? said.join(" ") : "hello");
  return asked.includes("declined") ? "refusal" : asked.includes("cut") ? "max_tokens" : "end_turn";
}

const DO = {
  initialize: () => ({
    protocolVersion: fake.protocol || 1, agentInfo: { name: "antigravity", version: "1.6.4" }, authMethods: [],
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: true, embeddedContext: true }, mcpCapabilities: { http: true, sse: false }, sessionCapabilities: { resume: {}, close: {}, list: {} } },
  }),
  "session/new": async () => {
    if (fake.slow) await new Promise((resolve) => { setTimeout(resolve, 300); });
    if (fake.signedOut) throw Object.assign(new Error("Authentication required"), { code: -32000 });
    return { sessionId: SESSION, ...state() };
  },
  "session/resume": ({ sessionId }) => {
    if (sessionId !== SESSION) throw Object.assign(new Error("Resource not found"), { code: -32002 });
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
  "session/prompt": async ({ prompt }) => {
    const asked = prompt.map(({ text = "" }) => text).join("\n");
    if (asked.includes("quota")) throw Object.assign(new Error("RESOURCE_EXHAUSTED: weekly quota reached"), { code: -32603 });
    if (asked.includes("crash")) process.exit(3);
    const stopReason = await work(asked);
    if (fake.wanders) setTimeout(update, 20, "current_mode_update", { currentModeId: "auto" });
    if (fake.restless) setTimeout(update, 20, "tool_call", { toolCallId: "later", title: "ls", kind: "execute", status: "in_progress", rawInput: { CommandLine: "ls" } });
    return { stopReason };
  },
};

for await (const line of readline.createInterface({ input: process.stdin })) {
  const { id, method, params, ...rest } = JSON.parse(line);
  note("said.jsonl", line);
  if (!method) {
    waiting.get(id)?.(rest);
    waiting.delete(id);
  } else if (method === "session/cancel") cancelled?.();
  else if (id !== undefined) {
    Promise.resolve().then(() => (DO[method] || (() => { throw Object.assign(new Error("Method not found"), { code: -32601 }); }))(params))
      .then((result) => say({ id, result }), (error) => say({ id, error: { code: error.code || -32603, message: error.message } }));
  }
}
