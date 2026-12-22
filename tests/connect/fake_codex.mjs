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
let open = "";
const end = (status, error = null) => {
  tell("turn/completed", { turn: { id: open, status, error } });
  open = "";
};
const failure = (message, codexErrorInfo) => end("failed", { message, codexErrorInfo });

for await (const line of readline.createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  fs.appendFileSync(path.join(here, "said.jsonl"), `${line}\n`);
  if (method === "initialize") {
    const cache = path.join(process.env.CODEX_HOME, "models_cache.json");
    fs.appendFileSync(path.join(here, "said.jsonl"), `${JSON.stringify({ cached: fs.existsSync(cache) })}\n`);
    fs.writeFileSync(cache, "{}");
    say({ id, result: {} });
  }
  else if (method === "thread/start") {
    // A request for permission nobody may answer with yes.
    say({ id: 900, method: "item/commandExecution/requestApproval", params: {} });
    say({ id, result: { thread: { id: "t-1" } } });
  } else if (method === "thread/resume") say(params.threadId === "t-1" ? { id, result: {} } : { id, error: { message: params.threadId === "slow" ? "timed out" : `no rollout found for thread id ${params.threadId}` } });
  else if (method === "turn/start") {
    turns += 1;
    open = `u-${turns}`;
    const asked = params.input[0].text;
    say({ id, result: { turn: { id: open } } });
    tell("turn/started", { turn: { id: open } });
    tell("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: asked.includes("limit") ? 100 : 20, windowDurationMins: 300, resetsAt: 1900000000 } } });
    if (asked.includes("limit")) failure("subscription_sharing_usage_limit_exceeded", "other");
    else if (asked.includes("signed out")) failure("no", { responseStreamConnectionFailed: { httpStatusCode: 401 } });
    else if (asked.includes("die")) process.exit(1);
    else {
      tell("item/agentMessage/delta", { itemId: "m1", delta: "hello" });
      if (!asked.includes("hang")) end("completed");
    }
  } else if (method === "turn/steer") {
    say(params.expectedTurnId === open ? { id, result: {} } : { id, error: { message: "no turn" } });
    if (params.input[0].text.includes("too late")) {
      end("interrupted");
      continue;
    }
    tell("item/started", { item: { type: "userMessage", id: "i1", clientId: params.clientUserMessageId, content: params.input } });
    tell("item/agentMessage/delta", { itemId: "m1", delta: " noted" });
    end("completed");
  } else if (method === "turn/interrupt") {
    say({ id, result: {} });
    end("interrupted");
  }
}
