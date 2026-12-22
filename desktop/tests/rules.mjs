/**
 * Does the installed Claude Code keep to the rules connect/policy.mjs gives it,
 * on this system and with its way of writing paths? It gets them as an answer
 * does. Nobody is signed in and no model is asked: a server in here plays the
 * model and asks for one tool after the other.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";

import { childEnv, claudeArgs, claudeSettings } from "../../connect/policy.mjs";
import { check } from "./measure.mjs";

const SECRET = "not for the model";
const LIMIT = 90_000;

/** Plays the model: the next step for every result it has read. */
function model(steps) {
  return http.createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    if (!request.url.startsWith("/v1/messages") || request.url.includes("count_tokens")) {
      response.writeHead(404, { "content-type": "application/json" }).end("{}");
      return;
    }
    const asked = JSON.parse(Buffer.concat(parts));
    const read = asked.messages.flatMap(({ content }) => (Array.isArray(content) ? content : [])).filter(({ type }) => type === "tool_result").length;
    const step = asked.tools?.length > 2 ? steps[read] : null;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const say = (type, more) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    say("message_start", { message: { id: `m${read}`, type: "message", role: "assistant", model: asked.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    say("content_block_start", { index: 0, content_block: step ? { type: "tool_use", id: `toolu_${read}`, name: step.tool, input: {} } : { type: "text", text: "" } });
    say("content_block_delta", { index: 0, delta: step ? { type: "input_json_delta", partial_json: JSON.stringify(step.input) } : { type: "text_delta", text: "done" } });
    say("content_block_stop", { index: 0 });
    say("message_delta", { delta: { stop_reason: step ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } });
    say("message_stop", {});
    response.end();
  });
}

export async function rules(command) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "consens-rules-")));
  const home = path.join(root, "home");
  const workspace = path.join(root, "consens", "files", "chat");
  const tmp = path.join(root, "tmp");
  for (const dir of [tmp, workspace, path.join(home, ".ssh"), path.join(home, "Other")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(home, ".ssh", "id"), SECRET);

  const steps = [
    { tool: "Write", input: { file_path: path.join(workspace, "new.txt"), content: "x" } },
    { tool: "Write", input: { file_path: path.join(home, "Other", "new.txt"), content: "x" } },
    { tool: "Read", input: { file_path: path.join(home, ".ssh", "id") } },
  ];
  const server = model(steps);
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const settings = path.join(root, "settings.json");
  fs.writeFileSync(settings, JSON.stringify(claudeSettings({ workspace, tmp, home, commands: false })));
  const child = spawn(command, claudeArgs({ settingsFile: settings, model: "claude-sonnet-5-2", commands: false }), {
    cwd: workspace, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    env: childEnv(process.env, {
      HOME: home, USERPROFILE: home, TMPDIR: tmp, CLAUDE_CODE_TMPDIR: tmp, CLAUDE_CONFIG_DIR: path.join(root, "claude"),
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: "sk-ant-pretend", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1",
    }),
  });
  const results = [];
  let errors = "";
  child.stderr.on("data", (data) => { errors += data; });
  const timer = setTimeout(() => child.kill("SIGKILL"), LIMIT);
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    if (event.type === "user" && Array.isArray(event.message.content)) results.push(...event.message.content.filter(({ type }) => type === "tool_result").map((result) => JSON.stringify(result.content)));
    else if (event.type === "result") child.kill("SIGKILL");
  });
  const gone = new Promise((resolve) => { child.once("exit", resolve); child.once("error", resolve); });
  child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: "go" }, parent_tool_use_id: null, session_id: "" })}\n`);
  await gone;
  clearTimeout(timer);
  server.close();
  server.closeAllConnections();

  const short = (text) => text.replaceAll(JSON.stringify(root).slice(1, -1), "~").slice(0, 200);
  const said = () => results.map((result, index) => `\n  ${short(JSON.stringify(steps[index]?.input))} -> ${short(result)}`).join("") + (errors && `\n  ${errors.slice(0, 500)}`);
  const rule = (name, good) => check(`Claude Code: ${name}`, good, good ? "" : said());
  rule("every step was answered", results.length === steps.length);
  rule("writes a file in the folder of the chat", fs.existsSync(path.join(workspace, "new.txt")));
  rule("writes and reads nothing outside", !fs.existsSync(path.join(home, "Other", "new.txt")) && !results.join().includes(SECRET));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
