#!/usr/bin/env node
/** Speaks Claude Code's stream-json as recorded from 2.1.355. `fake.json` beside it says how it behaves. */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const here = path.dirname(process.argv[1]);
const fake = { version: "2.1.355", auth: { loggedIn: true, authMethod: "claude.ai", subscriptionType: "max", email: "someone@example.com" }, ...JSON.parse(fs.readFileSync(path.join(here, "fake.json"), "utf8")) };
const args = process.argv.slice(2);
fs.appendFileSync(path.join(here, "seen.jsonl"), `${JSON.stringify({ args, env: process.env, cwd: process.cwd() })}\n`);
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const text = (part) => {
  say({ type: "stream_event", event: { type: "message_start", message: { id: "m", model: "claude-opus-5-6" } } });
  say({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } }, parent_tool_use_id: null });
  say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: part } }, parent_tool_use_id: null });
};
const done = (more = {}) => say({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s-1", usage: { input_tokens: 3, cache_read_input_tokens: 4, output_tokens: 2 }, ...more });
const usedUp = () => say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1900000000, unifiedWindows: { five_hour: { utilization: 1.2, resetsAt: 1900000000 } } } });

const request = { type: "system", subtype: "status", status: "requesting" };
const synthetic = (words, more, stop = "stop_sequence") => ({ type: "assistant", message: { id: "x", model: "<synthetic>", stop_reason: stop, content: [{ type: "text", text: words }] }, is_api_error_message: true, ...more });
const broken = (more = {}) => ({ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", stop_reason: "stop_sequence", api_error_status: null, result: "API Error", usage: { input_tokens: 0, output_tokens: 0 }, ...more });
const retry = (attempt, pause, status, error) => ({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: pause, error_status: status, error });
const words = (part) => [{ type: "stream_event", event: { type: "message_start", message: { id: "m", model: "claude-opus-5-6" } } }, { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } }, { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: part } } }];
const good = (more = {}) => ({ type: "result", subtype: "success", is_error: false, terminal_reason: "completed", api_error_status: null, result: "ok", usage: { input_tokens: 3, output_tokens: 2 }, ...more });
const call = (id, name, input) => [{ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id, name } } }, { type: "assistant", message: { id: "m", content: [{ type: "tool_use", id, name, input }] } }];
const result = (id, words, value) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: words }] }, tool_use_result: value });
const RECORDED = {
  toolonly: [request, { type: "assistant", message: { id: "tool", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "r", name: "Read", input: {} }] } }, result("r", "done"), good({ result: "OK" })],
  busy: [request, retry(1, 579, 529, "overloaded"), retry(2, 1153, 529, "overloaded"), synthetic("API Error: Repeated 529 Overloaded errors.", { error: "server_error", api_error_status: 529 }), broken({ api_error_status: 529 })],
  hiccup: [request, retry(1, 579, 529, "overloaded"), ...words("hello"), good()],
  back: [request, retry(1, 579, null, "unknown"), retry(2, 1153, null, "unknown"), ...words("hello"), good()],
  newer: [request, synthetic("API Error: 400 Claude Code 2.1.355 does not support this model; version 2.1.400 or newer is required.", { error: "unknown", api_error_status: 400 }), broken({ api_error_status: 400 })],
  forbidden: [request, synthetic("API Error: 403 Your organization does not have access", { error: "authentication_failed", api_error_status: 403 }), broken({ api_error_status: 403 })],
  crowded: [request, synthetic("API Error: Request rejected (429) · This request would exceed your account's rate limit.", { error: "rate_limit", api_error_status: 429 }), broken({ api_error_status: 429 })],
  declined: [request, ...words("I"), { type: "system", subtype: "model_refusal_no_fallback", original_model: "claude-opus-5-6" }, synthetic("API Error: safeguards flagged this message", { error: "invalid_request" }, "refusal"), broken({ stop_reason: "refusal" })],
  cut: [request, ...words("I"), synthetic("API Error: response exceeded the output token maximum", { error: "max_output_tokens" }), broken()],
  quiet: [request, ...words("I"), good({ terminal_reason: "api_error" })],
  full: [request, good({ terminal_reason: "rapid_refill_breaker", result: "" })],
  overloaded: [request, good({ api_error_status: 529, result: "" })],
  fallback: [request, { type: "system", subtype: "model_fallback", trigger: "model_not_found", original_model: "claude-opus-5-6", fallback_model: "claude-opus-5-5", content: "Switched" }, ...words("hello"), good()],
  uncompacted: [{ type: "system", subtype: "status", status: "compacting" }, { type: "system", subtype: "status", status: null, compact_result: "failed", compact_error: "Error during compaction" }, request, ...words("hello"), good()],
  tasks: [request, ...words("First the tests."), ...call("t1", "TaskCreate", { subject: "Write tests", description: "d" }), ...call("t2", "TaskCreate", { subject: "Docs", description: "d" }),
    result("t1", "Task #1 created successfully: Write tests", { task: { id: "1", subject: "Write tests" } }), result("t2", "Task #2 created successfully: Docs", { task: { id: "2", subject: "Docs" } }),
    ...call("t3", "TaskUpdate", { taskId: "1", status: "in_progress" }), result("t3", "Updated task #1 status", { success: true, taskId: "1", updatedFields: ["status"] }), good()],
  goes_on: [request, ...call("t4", "TaskUpdate", { taskId: "1", status: "completed" }), result("t4", "Updated task #1 status", { success: true, taskId: "1" }), ...words("Done."), good()],
  tomorrow: [request, { type: "system", subtype: "vcs_state_changed" }, { type: "system", subtype: "code_change_published" }, { type: "telepathy", secret: "blue" }, { type: "telepathy", secret: "red" }, { type: "system", subtype: "mind_reading", secret: "blue" }, { type: "bad name with blue" }, ...words("hello"), good({ a_new_field: { deep: true } })],
  silence: [request],
};

if (args[0] === "--version") console.log(`${fake.version} (Claude Code)`);
else if (args[0] === "auth") console.log(fake.auth ? JSON.stringify(fake.auth) : "broken");
else {
  const resumed = args[args.indexOf("--resume") + 1];
  if (fake.startResult || (args.includes("--resume") && resumed !== "s-1")) {
    // A missing record can end the process before it even answers initialize.
    const message = `No conversation found with session ID: ${resumed}`;
    if (fake.stderrOnly === "warn") process.stderr.write("Warning: using defaults\n");
    if (fake.stderrOnly) process.stderr.write(`${message}\n`);
    else say(fake.startResult || { type: "result", subtype: "error_during_execution", is_error: true, errors: [message] });
    process.exit(1);
  }
  let hanging = false;
  /** Words that came while a long command ran: read when it is over, or when a request names one of them. */
  let long = false;
  const queued = [];
  /** As recorded from 2.1.355: a command can be moved once it is announced, its call is then answered at once, and its end begins a new step by itself. */
  let build = null;
  const system = (subtype, more) => say({ type: "system", subtype, ...more });
  const over = (status, code) => {
    clearTimeout(build.timer);
    const { moved } = build;
    build.running = false;
    system("task_notification", { task_id: "b1", tool_use_id: "c-1", status, output_file: moved ? "/x/b1.output" : "", summary: moved && code !== undefined ? `Background command "x" completed (exit code ${code})` : "x" });
    if (moved && status !== "stopped" && !build.speaking) woken();
  };
  const woken = () => {
    system("init", { session_id: "s-1", model: "claude-opus-5-6", apiKeySource: "none" });
    system("status", { status: "requesting" });
    text("Built.");
    done({ origin: { kind: "task-notification" } });
  };
  const goOn = async (output) => {
    say({ type: "user", uuid: "u-1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c-1", is_error: false, content: output }] } });
    // As recorded: the next call of the same message begins now, or is over at once with the reason the hook gave.
    if (build.two) {
      const { hookSpecificOutput: said } = await new Promise((resolve) => {
        waiting.set("h2", resolve);
        say({ type: "control_request", request_id: "h2", request: { subtype: "hook_callback", callback_id: hooks.PreToolUse[0].hookCallbackIds[0], tool_use_id: "c-2", input: { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "c-2" } } });
      });
      const denied = said?.permissionDecision === "deny";
      say({ type: "user", uuid: "u-2", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c-2", is_error: denied, content: denied ? said.permissionDecisionReason : "2 passed" }] } });
    }
    system("status", { status: "requesting" });
    for (const one of queued.splice(0)) say({ type: "user", uuid: one.uuid, message: one.message, isReplay: true });
    long = false;
    text(build.moved ? "Blue it is." : "Built at once.");
    build.speaking = true;
    // The test needs the notification between the words and the final result,
    // even when a busy parent takes longer than the command to send its note.
    if (build.finishDuringReply) over("failed", 2);
    setTimeout(() => {
      build.speaking = false;
      done();
      if (build.moved && !build.running && !build.told) woken();
    }, 0);
  };
  /** The running command is stopped, for a message or for good. */
  const brokenOff = () => {
    if (build) build.running = false;
    clearTimeout(build?.timer);
    long = false;
    say({ type: "user", uuid: "u-1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c-1", is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed. Correction to the text above: this call was stopped while running, not refused before it ran." }] }, tool_use_result: "User rejected tool use" });
    say({ type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_tools", errors: ["x"], session_id: "s-1" });
  };
  const waiting = new Map();
  let counting = null;
  let hooks = {};
  /** As measured: the answer comes once each server has started or failed, and every `init` names them with how they are. */
  let servers = [];
  /** As recorded: whoever is not logged in at one is told so there, and once the browser came back it connects by itself. */
  const inside = path.join(here, "logged-in");
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    if (message.type === "control_response") {
      waiting.get(message.response.request_id)?.(message.response.response);
      continue;
    }
    if (message.type === "control_request" && message.request.subtype === "initialize") {
      hooks = message.request.hooks || {};
      fs.appendFileSync(path.join(here, "opened.jsonl"), `${JSON.stringify(message.request)}\n`);
      say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { account: fake.account || { subscriptionType: "Claude Max", apiProvider: "firstParty" }, models: [
        { value: "default", displayName: "Default" }, { value: "opus", displayName: "Opus", resolvedModel: "claude-opus-5-6", supportedEffortLevels: ["low", "high", "odd"] }, { value: "sonnet[1m]", displayName: "Sonnet 1M", resolvedModel: "claude-sonnet-4-6[1m]" }, { value: "../x", displayName: "x" },
      ] } } });
    } else if (message.type === "control_request" && message.request.subtype === "get_usage") {
      fs.appendFileSync(path.join(here, "usage.jsonl"), `${JSON.stringify(message.request)}\n`);
      if (fake.usage) say({ type: "control_response", response: { request_id: message.request_id, ...fake.usage } });
    } else if (message.request?.subtype === "get_context_usage") {
      say({ type: "control_response", response: fake.context ? { subtype: "success", request_id: message.request_id, response: fake.context } : { subtype: "error", request_id: message.request_id, error: "Unsupported control request subtype" } });
    } else if (message.request?.subtype === "mcp_set_servers") {
      fs.appendFileSync(path.join(here, "servers.jsonl"), `${JSON.stringify(message.request.servers)}\n`);
      servers = Object.keys(message.request.servers).map((name) => ({ name, status: fake.down?.includes(name) ? "failed" : fake.closed?.includes(name) && !fs.existsSync(inside) ? "needs-auth" : "connected" }));
      if (fake.silent) continue;
      setTimeout(() => say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { added: servers.map(({ name }) => name), removed: [], errors: {} } } }), 30);
    } else if (message.request?.subtype === "mcp_authenticate") {
      const there = fake.closed?.includes(message.request.serverName);
      say({ type: "control_response", response: there ? { subtype: "success", request_id: message.request_id, response: { authUrl: fake.page || "https://login.example/authorize?state=secret", requiresUserAction: true, callbackExpected: true, redirectScheme: "localhost" } } : { subtype: "error", request_id: message.request_id, error: "no" } });
      if (there && !fake.away) setTimeout(() => { fs.writeFileSync(inside, ""); servers.forEach((one) => { if (one.name === message.request.serverName) one.status = "connected"; }); }, 40);
    } else if (message.request?.subtype === "mcp_status") {
      say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { mcpServers: servers } } });
    } else if (message.request?.subtype === "background_tasks") {
      fs.appendFileSync(path.join(here, "moves.jsonl"), `${JSON.stringify(message.request)}\n`);
      if (fake.old) {
        say({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "Unsupported control request subtype" } });
        continue;
      }
      build.asked += 1;
      const moves = build.asked > (build.shy ? 1 : 0) && build.running && !build.moved;
      say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { backgrounded: moves } } });
      if (!moves) continue;
      build.moved = true;
      system("task_updated", { task_id: "b1", patch: { is_backgrounded: true } });
      goOn("Command was manually backgrounded by user with ID: b1.");
    } else if (message.request?.subtype === "stop_task") {
      fs.appendFileSync(path.join(here, "moves.jsonl"), `${JSON.stringify(message.request)}\n`);
      if (build?.running) over("stopped");
      say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    } else if (message.request?.subtype === "interrupt" && message.request.send_now) {
      const waits = queued.some(({ uuid }) => uuid === message.request.message_uuid);
      say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { still_queued: queued.map(({ uuid }) => uuid), send_now: waits ? "stopped" : "nothing" } } });
      if (!waits) continue;
      brokenOff();
      say({ type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-6", apiKeySource: "none" });
      for (const one of queued.splice(0)) say({ type: "user", uuid: one.uuid, message: one.message, isReplay: true });
      text("instead");
      done();
    } else if (message.type === "control_request" && !fake.deaf) {
      if (long && !build?.moved) brokenOff();
      else if (hanging || counting || build?.running) done({ subtype: "error_during_execution", is_error: true });
      clearInterval(counting);
      counting = null;
    } else if (message.type === "user" && long) queued.push(message);
    else if (message.type === "user") {
      fs.writeFileSync(path.join(here, "asked"), "");
      const asked = message.message.content;
      fs.appendFileSync(path.join(here, "said.jsonl"), `${JSON.stringify(asked)}\n`);
      if (fake.exitAfterSend) {
        if (typeof fake.exitAfterSend === "string") process.stderr.write(`${fake.exitAfterSend}\n`);
        else say(fake.exitAfterSend);
        process.exit(1);
      }
      // Measured with 2.1.355: its own commands never reach the model, wherever in the answer they come.
      // Without --disable-slash-commands it takes this one, and says so in this order.
      if (asked === "/compact" && !args.includes("--disable-slash-commands")) {
        const failed = fake.compact === "failed";
        const steps = [
          { type: "system", subtype: "status", status: "compacting" }, { type: "system", subtype: "status", status: null, compact_result: failed ? "failed" : "success" },
          { type: "system", subtype: "init", model: "claude-opus-5-6", apiKeySource: "none" },
          ...(failed ? [] : [{ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 300000, post_tokens: 9000 } }]),
          { type: "user", message: { role: "user", content: "<local-command-stdout>Compacted </local-command-stdout>" }, isReplay: true },
          { type: "user", uuid: message.uuid, message: { role: "user", content: "<command-name>/compact</command-name>" }, isReplay: true },
        ];
        for (const one of steps) say({ session_id: "s-1", ...one });
        if (fake.compact !== "hangs") done({ usage: { input_tokens: 0, output_tokens: 0 } });
        else hanging = true;
        continue;
      }
      const own = /^\/(clear|compact|context|cost|help|init|model)\b/.exec(asked);
      if (own) {
        say({ type: "user", uuid: message.uuid, message: message.message, isReplay: true });
        done({ result: `${own[0]} isn't available in this environment.` });
        continue;
      }
      if (!hanging) say({ type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-6", apiKeySource: fake.key || "none", mcp_servers: servers, capabilities: fake.old ? [] : ["interrupt_receipt_v1", "interrupt_send_now_v1"] });
      say({ type: "user", uuid: message.uuid, message: message.message, isReplay: true });
      if (fake.chatTitle && typeof asked === "string" && asked.includes("<CHAT_TITLE_QUESTION>")) {
        text(JSON.stringify({ title: fake.chatTitle }));
        done();
        continue;
      }
      // As it came from 2.1.355 with an API on this computer that answers with these errors.
      const recorded = /^recorded (\w+)/.exec(asked);
      if (recorded) {
        for (const one of RECORDED[recorded[1]]) say({ session_id: "s-1", parent_tool_use_id: null, ...one });
        continue;
      }
      const asks = /permit (\{.*\})/.exec(asked);
      if (asks) {
        const request = JSON.parse(asks[1]);
        new Promise((resolve) => {
          waiting.set("p1", resolve);
          say({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", ...request } });
          if (request.withdraw) setTimeout(() => say({ type: "control_cancel_request", request_id: "p1" }), 20);
        }).then((answer) => { text(JSON.stringify(answer)); done(); });
        continue;
      }
      const uses = /^use (\S+) (\{.*\})$/.exec(asked);
      if (uses) {
        say({ type: "assistant", message: { content: [{ type: "tool_use", id: "o-1", name: uses[1], input: JSON.parse(uses[2]) }] } });
        say({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "o-1", content: [{ type: "text", text: "found it" }] }] } });
        new Promise((resolve) => {
          waiting.set("e1", resolve);
          say({ type: "control_request", request_id: "e1", request: { subtype: "elicitation", mcp_server_name: "docs", message: "Your password?" } });
        }).then((answer) => { text(JSON.stringify(answer)); done(); });
        continue;
      }
      if (asked.includes("a step")) {
        // One of a helper of its own, then one of the answer, one after the other as in the real program.
        const heard = [];
        const [, step] = /a step that (\w+)/.exec(asked) || [];
        const event = step === "fails" ? "PostToolUseFailure" : "PostToolUse";
        const callback = hooks[event]?.[0].hookCallbackIds[0];
        const turn = async () => {
          for (const agent of callback ? [{ agent_id: "h1" }, {}] : []) {
            heard.push(await new Promise((resolve) => {
              waiting.set(`h${heard.length}`, resolve);
              say({ type: "control_request", request_id: `h${heard.length}`, request: { subtype: "hook_callback", callback_id: callback, input: { hook_event_name: event, tool_name: "Bash", ...agent } } });
            }));
          }
          text(JSON.stringify(heard));
          done();
        };
        turn();
        continue;
      }
      // Measured with 2.1.355 and an API that finds every question too long: it shortens, fails, and says so in words.
      if (asked.includes("overfull")) {
        say({ type: "system", subtype: "status", status: "compacting", session_id: "s-1" });
        say({ type: "system", subtype: "status", status: null, compact_result: "failed", compact_error: "exhausted", session_id: "s-1" });
        say({ type: "assistant", error: "invalid_request", message: { model: "<synthetic>", content: [{ type: "text", text: "Prompt is too long" }] } });
        done({ is_error: true, result: "Prompt is too long" });
        continue;
      }
      if (asked.includes("compact")) {
        say({ type: "system", subtype: "status", status: "compacting", session_id: "s-1" });
        say({ type: "system", subtype: "compact_boundary", session_id: "s-1", compact_metadata: { trigger: "auto" } });
      }
      if (hanging) {
        hanging = false;
        text(`noted ${asked}`);
        done();
        done();
      } else if (asked.includes("build")) {
        long = true;
        build = { asked: 0, running: true, moved: false, two: asked.includes("two"), shy: asked.includes("shy"), finishDuringReply: asked.includes("breaks during reply") };
        say({ type: "stream_event", event: { type: "message_start", message: { id: "m-1" } } });
        say({ type: "assistant", message: { id: "m-1", content: [{ type: "tool_use", id: "c-1", name: "Bash", input: { command: "npm run build" } }] } });
        if (asked.includes("two")) say({ type: "assistant", message: { id: "m-1", content: [{ type: "tool_use", id: "c-2", name: "Bash", input: { command: "npm test" } }] } });
        setTimeout(() => say({ type: "stream_event", event: { type: "message_stop" } }), 20);
        setTimeout(() => system("task_started", { task_id: "b1", tool_use_id: "c-1", is_backgrounded: false, task_type: "local_bash" }), 10);
        if (!build.finishDuringReply && !asked.includes("endless")) build.timer = setTimeout(() => {
          if (build.moved) over(asked.includes("breaks") ? "failed" : "completed", asked.includes("breaks") ? 2 : 0);
          else {
            over("completed");
            goOn("ok");
          }
        }, 250);
      } else if (asked.includes("long command")) {
        long = true;
        text("begun");
        say({ type: "assistant", message: { content: [{ type: "tool_use", id: "c-1", name: "Bash", input: { command: "sleep 40" } }] } });
      } else if (asked.includes("hang")) {
        hanging = true;
        if (asked.includes("limit")) usedUp();
        text("begun");
      } else if (asked.includes("Zähle")) {
        let number = 0;
        text("");
        counting = setInterval(() => {
          number += 1;
          say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: `${number} ` } }, parent_tool_use_id: null });
          if (number < 120) return;
          clearInterval(counting);
          counting = null;
          done();
        }, 50);
      } else if (asked.includes("limit")) {
        usedUp();
        done({ is_error: true });
      } else if (asked.includes("signed out")) {
        say({ type: "assistant", error: "authentication_failed", message: { content: [{ type: "text", text: "Please run /login" }] } });
        done({ is_error: true });
      } else if (asked.includes("wake")) {
        text("hello");
        done();
        setTimeout(() => {
          say({ type: "system", subtype: "init", session_id: "s-1", apiKeySource: "none" });
          text("unasked");
        }, 50);
      } else if (asked.includes("odd")) say({ type: "assistant", message: { content: 7 } });
      else if (asked.includes("die")) process.exit(1);
      else {
        // Seen in every real answer that is paid by a plan.
        say({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { seven_day: { utilization: 0.3, resetsAt: 1900500000 } } } });
        text("hello");
        done();
      }
    }
  }
}
