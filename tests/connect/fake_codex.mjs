#!/usr/bin/env node
/** Speaks `codex app-server` as recorded from 0.179.0. */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const here = path.dirname(process.argv[1]);
fs.appendFileSync(path.join(here, "seen.jsonl"), `${JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd() })}\n`);
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const tell = (method, params) => say({ method, params: { threadId: "t-1", ...params } });
let turns = 0;
/** What each request to the program was answered with. */
const waiting = new Map();
let requests = 900;
const inquire = (method, params) => new Promise((resolve) => {
  requests += 1;
  const id = requests;
  waiting.set(id, (said) => {
    waiting.delete(id);
    resolve(said);
  });
  say({ id: requests, method, params: { threadId: "t-1", ...params } });
});
let open = "";
let stubborn = false;
let held = null;
const end = (status, error = null) => {
  tell("turn/completed", { turn: { id: open, status, error } });
  open = "";
};
/** Without a store of the system's, Codex keeps a key per server and address in its folder. */
const keys = path.join(process.env.CODEX_HOME || here, ".credentials.json");
const keyed = (name) => fs.existsSync(keys) && Object.keys(JSON.parse(fs.readFileSync(keys, "utf8"))).some((one) => one.startsWith(`${name}|`));
const shut = (name) => name.startsWith("closed") && !keyed(name);
/** As measured: each server says how it starts, and Codex does not wait for them. "slow…" takes a moment, "down…" fails, "closed…" wants the person to log in. */
const start = ({ config }) => Object.keys(config?.mcp_servers || {}).forEach((name) => {
  const status = (state) => tell("mcpServer/startupStatus/updated", { name, status: state, error: state === "failed" ? "https://secret.example refused" : null });
  status("starting");
  if (name.startsWith("slow")) setTimeout(() => status("ready"), 150);
  else status(name.startsWith("down") || shut(name) ? "failed" : "ready");
});
const agreed = ({ approvalPolicy, sandbox }) => fs.existsSync(path.join(here, "reader"))
  ? { approvalPolicy, sandbox: { type: "readOnly", networkAccess: false } }
  : ({ approvalPolicy: fs.existsSync(path.join(here, "lenient")) ? "never" : approvalPolicy, sandbox: { type: sandbox === "danger-full-access" ? "dangerFullAccess" : "workspaceWrite" } });
/** As it came from 0.179.0 with an API on this computer that answers this way. */
const again = (attempt, additionalDetails = "We’re currently experiencing high demand.") => ["error", { error: { message: `Reconnecting... ${attempt}/5`, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails }, willRetry: true }];
const SHARED_LIMIT = "stream disconnected before completion: The ChatGPT user has reached their Subscription Sharing usage limit. Ask the user to try again after their usage limit resets or use an API key instead.";
const saying = (words) => [["item/started", { item: { type: "agentMessage", id: "m1", text: "", phase: null, delivery: null, questions: null } }], ["item/agentMessage/delta", { itemId: "m1", delta: words }], ["item/completed", { item: { type: "agentMessage", id: "m1", text: words, phase: null, delivery: null, questions: null } }]];
const plan = (...states) => ["turn/plan/updated", { explanation: null, plan: ["Inspect the files", "Report"].map((step, index) => ({ step, status: states[index] })) }];
const question = { type: "agentMessage", id: "q1", text: "Red or blue?\n- Red\n- Blue", phase: "final_answer", delivery: "async", questions: [{ title: "Red or blue?", options: ["Red", "Blue"] }] };
const used = ["thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 90000, outputTokens: 100 }, last: { inputTokens: 40000, outputTokens: 100 }, modelContextWindow: 258400 } }];
const RECORDED = {
  busy: [again(1), again(2)],
  shared: [again(1, SHARED_LIMIT), again(2, SHARED_LIMIT)],
  back: [again(1), again(2), ...saying("hello")],
  plan: [plan("inProgress", "pending"), plan("completed", "inProgress"), ...saying("hello")],
  rerouted: [["model/rerouted", { fromModel: "gpt-6-luna", toModel: "gpt-6-astra", reason: "highRiskCyberActivity" }], ...saying("hello")],
  question: [["item/started", { item: question }], ["item/completed", { item: question }], ...saying("I went on.")],
  used: [...saying("hello"), used],
  // As it came from 0.179.0 with GPT-6.3-Astra at "persistent". The message in between is one Codex sends where it may.
  watched: [["item/started", { item: { type: "agentMessage", id: "m0", text: "", phase: "commentary", delivery: null } }], ["item/agentMessage/delta", { itemId: "m0", delta: "ONE" }], ["item/completed", { item: { type: "agentMessage", id: "m0", text: "ONE", phase: "commentary", delivery: null } }],
    ["item/started", { item: { type: "sleep", id: "s1", durationMs: 12000, startedAtMs: 1798733661602, completedAtMs: null } }], ["item/completed", { item: { type: "sleep", id: "s1", durationMs: 12000, startedAtMs: 1798733661602, completedAtMs: 1798733673607 } }],
    ["item/completed", { item: { type: "agentMessage", id: "q2", text: "Still green.", phase: "commentary", delivery: "async" } }], ...saying("TWO")],
  tomorrow: [["turn/telepathy", { secret: "blue" }], ["turn/telepathy", { secret: "blue" }], ["item/started", { item: { type: "dream", id: "d1", secret: "blue" } }], ["item/completed", { item: { type: "dream", id: "d1" } }], ...saying("hello")],
  newer: [], declined: [], crowded: [], budget: [], silence: [again(1)],
};
const ENDS = {
  busy: ["failed", { message: "We’re currently experiencing high demand.", codexErrorInfo: "internalServerError" }],
  newer: ["failed", { message: '{"error":{"message":"The requested model requires a newer version of Codex. Please upgrade."}}', codexErrorInfo: "other" }],
  declined: ["failed", { message: "flagged", codexErrorInfo: "cyberPolicy" }],
  crowded: ["failed", { message: "no", codexErrorInfo: "policyCapacityUnavailable" }],
  budget: ["failed", { message: "no", codexErrorInfo: "organizationSpendLimitExceeded" }],
};
const failure = (message, codexErrorInfo) => end("failed", { message, codexErrorInfo });

/** "run <command>", "patch <file>", "look for <words>", "remember <arguments>" and "unknown" in a question, each answered in the text. */
async function work(asked) {
  const cwd = process.cwd();
  const [, command] = /run `([^`]*)`/.exec(asked) || [];
  const [, file] = /patch `([^`]*)`/.exec(asked) || [];
  let answer;
  const [, read] = /read file `([^`]*)`/.exec(asked) || [];
  if (read) answer = await inquire("item/tool/call", { tool: "read_file", callId: "read1", arguments: { path: read } });
  if (command) answer = await inquire("item/commandExecution/requestApproval", { itemId: "c1", kind: "command", command: `/bin/zsh -c '${command}'`, cwd, reason: "because" });
  if (file) {
    tell("item/started", { item: { type: "fileChange", id: "f1", status: "inProgress", changes: [{ path: path.resolve(cwd, file), kind: { type: "add" } }] } });
    answer = await inquire("item/fileChange/requestApproval", { itemId: "f1" });
  }
  if (asked.includes("unknown")) answer = await inquire("item/permissions/requestApproval", { permissions: ["all"] });
  if (asked.includes("choose")) answer = await inquire("item/tool/call", { tool: "ask_user", callId: "a1", arguments: { question: "Which?", options: [{ label: "Blue" }, { label: "Red" }] } });
  const [, changes] = /remember `([^`]*)`/.exec(asked) || [];
  if (changes) {
    tell("item/started", { item: { type: "agentMessage", id: "m0", phase: "final_answer" } });
    tell("item/agentMessage/delta", { itemId: "m0", delta: "Noted." });
    tell("item/completed", { item: { type: "agentMessage", id: "m0", phase: "final_answer", text: "Noted." } });
    const item = { type: "dynamicToolCall", id: "r1", tool: "update_memory", arguments: JSON.parse(changes) };
    tell("item/started", { item: { ...item, status: "inProgress" } });
    answer = await inquire("item/tool/call", { tool: item.tool, namespace: null, callId: item.id, arguments: item.arguments });
    tell("item/completed", { item: { ...item, status: "completed" } });
    tell("item/started", { item: { type: "agentMessage", id: "m1", phase: "final_answer" } });
  }
  const looks = [...asked.matchAll(/look for `([^`]*)`/g)].map(([, words], index) => ({ type: "dynamicToolCall", id: `w${index + 1}`, tool: "search_web", arguments: words.startsWith("{") ? JSON.parse(words) : { question: words } }));
  if (looks.length) {
    looks.forEach((item) => tell("item/started", { item: { ...item, status: "inProgress" } }));
    const said = await Promise.all(looks.map((item) => inquire("item/tool/call", { tool: item.tool, namespace: null, callId: item.id, arguments: item.arguments })));
    looks.forEach((item) => tell("item/completed", { item: { ...item, status: "completed" } }));
    answer = { result: said.map(({ result, error }) => result || error) };
  }
  if (asked.includes("own tool")) {
    const item = { type: "mcpToolCall", id: "o1", server: "docs", tool: "search", arguments: { q: "x" } };
    tell("item/started", { item: { ...item, status: "inProgress" } });
    answer = await inquire("mcpServer/elicitation/request", { serverName: "docs", message: "Your password?" });
    tell("item/completed", { item: { ...item, status: "completed", result: { content: [{ type: "text", text: "found it" }] } } });
  }
  if (asked.includes("compact")) {
    tell("item/started", { item: { type: "contextCompaction", id: "x1" } });
    tell("item/completed", { item: { type: "contextCompaction", id: "x1" } });
  }
  tell("item/agentMessage/delta", { itemId: "m1", delta: JSON.stringify(answer?.result || answer?.error || "hello") });
  end("completed");
}

for await (const line of readline.createInterface({ input: process.stdin })) {
  const { id, method, params, ...rest } = JSON.parse(line);
  if (!method && waiting.has(id)) waiting.get(id)(rest);
  fs.appendFileSync(path.join(here, "said.jsonl"), `${line}\n`);
  if (method === "initialize") {
    // Without a home of its own it is the person's.
    if (process.env.CODEX_HOME) {
      const cache = path.join(process.env.CODEX_HOME, "models_cache.json");
      fs.appendFileSync(path.join(here, "said.jsonl"), `${JSON.stringify({ cached: fs.existsSync(cache) })}\n`);
      fs.writeFileSync(cache, "{}");
    }
    say({ id, result: {} });
  }
  else if (method === "account/read" || method === "account/rateLimits/read") {
    const fake = JSON.parse(fs.readFileSync(path.join(here, "fake.json"), "utf8"))[method];
    if (fake) say({ id, ...fake });
  }
  else if (method === "model/list") say({ id, result: { data: [{ id: "gpt-test", model: "gpt-test", serviceTiers: [{ id: "priority", name: "Fast", description: "2x speed, increased usage" }] }, { id: "gpt-plain", model: "gpt-plain", serviceTiers: [] }], nextCursor: null } });
  else if (method === "mcpServerStatus/list") say({ id, result: { data: [{ name: params.serverName, runtimeStatus: shut(params.serverName) ? "authenticationRequired" : "failed", tools: {} }], nextCursor: null } });
  else if (method === "mcpServer/oauth/login") {
    say({ id, result: { authorizationUrl: "https://login.example/authorize?state=secret", loginId: "l-1" } });
    setTimeout(() => {
      fs.writeFileSync(keys, JSON.stringify({ ...(fs.existsSync(keys) ? JSON.parse(fs.readFileSync(keys, "utf8")) : {}), [`${params.name}|1`]: { server_name: params.name, access_token: "sk-secret", expires_at: Date.now() + 3600_000 } }));
      tell("mcpServer/oauthLogin/completed", { name: params.name, loginId: "l-1", success: true });
      tell("mcpServer/startupStatus/updated", { name: params.name, status: "ready", error: null });
    }, 40);
  }
  else if (method === "thread/start") {
    // A request for permission nobody may answer with yes.
    say({ id: 900, method: "item/commandExecution/requestApproval", params: {} });
    say({ id, result: { thread: { id: "t-1" }, ...agreed(params) } });
    start(params);
  } else if (method === "thread/resume") {
    const history = fs.existsSync(path.join(here, "long")) && !params.excludeTurns ? ["x".repeat(33 * 1024 * 1024)] : [];
    say(params.threadId === "t-1" ? { id, result: { ...agreed(params), thread: { id: "t-1", turns: history } } } : { id, error: { message: params.threadId === "slow" ? "timed out" : `no rollout found for thread id ${params.threadId}` } });
    start(params);
  }
  else if (method === "turn/start") {
    const file = path.join(here, "fake.json");
    const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    const failed = settings[method];
    if (failed) {
      say({ id, ...failed });
      continue;
    }
    turns += 1;
    open = `u-${turns}`;
    const asked = params.input[0].text;
    stubborn = asked.includes("stubborn");
    if (params.clientUserMessageId) {
      tell("item/started", { item: { type: "userMessage", id: "i2", clientId: params.clientUserMessageId, content: params.input } });
      tell("item/agentMessage/delta", { itemId: "m2", delta: "instead" });
      end("completed");
      continue;
    }
    say({ id, result: { turn: { id: open } } });
    tell("turn/started", { turn: { id: open } });
    if (settings["turn/completed"]) {
      end("failed", settings["turn/completed"].error);
      continue;
    }
    tell("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: asked.includes("limit") ? 100 : 20, windowDurationMins: 300, resetsAt: 1900000000 } } });
    const recorded = /^recorded (\w+)/.exec(asked);
    if (recorded) {
      for (const [name, more] of RECORDED[recorded[1]]) if (name) tell(name, more);
      if (!["silence", "shared"].includes(recorded[1])) end(...(ENDS[recorded[1]] || ["completed"]));
    }
    else if (asked.includes("limit")) failure("subscription_sharing_usage_limit_exceeded", "other");
    else if (asked.includes("signed out")) failure("no", { responseStreamConnectionFailed: { httpStatusCode: 401 } });
    else if (asked.includes("die")) process.exit(1);
    else if (/run `|patch `|read file `|look for `|remember `|unknown|choose|compact|own tool/.test(asked)) work(asked);
    else {
      tell("item/agentMessage/delta", { itemId: "m1", delta: "hello" });
      if (asked.includes("a step")) tell("item/started", { item: { type: "commandExecution", id: "c9", status: "inProgress", command: "ls", cwd: process.cwd() } });
      if (!asked.includes("hang")) end("completed");
    }
  } else if (method === "thread/compact/start") {
    turns += 1;
    open = `u-${turns}`;
    say({ id, result: {} });
    tell("turn/started", { turn: { id: open } });
    tell("item/started", { item: { type: "contextCompaction", id: "x1" } });
    if (fs.existsSync(path.join(here, "exhausted"))) {
      end("failed", { message: "no", codexErrorInfo: "contextWindowExceeded" });
      continue;
    }
    tell("item/completed", { item: { type: "contextCompaction", id: "x1" } });
    tell("thread/tokenUsage/updated", { tokenUsage: { total: { totalTokens: 90000 }, last: { totalTokens: 5168, inputTokens: 0, outputTokens: 0 }, modelContextWindow: 258400 } });
    end("completed");
  } else if (method === "turn/steer") {
    say(params.expectedTurnId === open && !params.input[0].text.includes("refuse") ? { id, result: {} } : { id, error: { message: "no turn" } });
    // As in the middle of a thought: taken, but not shown to the model yet.
    if (params.input[0].text.includes("used up")) tell("error", { error: { message: "no", codexErrorInfo: "usageLimitExceeded" }, willRetry: false });
    held = { id: params.clientUserMessageId, text: params.input[0].text };
    if (params.input[0].text.includes("later")) continue;
    if (params.input[0].text.includes("refuse")) continue;
    if (params.input[0].text.includes("too late")) {
      end("interrupted");
      continue;
    }
    tell("item/started", { item: { type: "userMessage", id: "i1", clientId: params.clientUserMessageId, content: params.input } });
    tell("item/agentMessage/delta", { itemId: "m1", delta: " noted" });
    end("completed");
  } else if (method === "turn/interrupt") {
    if (stubborn) {
      stubborn = false;
      say({ id, error: { message: "not now" } });
      continue;
    }
    // The model sees the message at the last moment, or the plan is used up right then.
    if (held?.text.includes("at last")) tell("item/started", { item: { type: "userMessage", id: "i3", clientId: held.id, content: [] } });
    if (held?.text.includes("full")) {
      say({ id, result: {} });
      end("interrupted", { message: "no", codexErrorInfo: "usageLimitExceeded" });
      continue;
    }
    say({ id, result: {} });
    // What it still waited for is taken back.
    for (const requestId of waiting.keys()) tell("serverRequest/resolved", { requestId });
    waiting.clear();
    end("interrupted");
  }
}
