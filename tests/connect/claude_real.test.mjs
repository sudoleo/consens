/**
 * What the settings of a session really do in Claude Code: the program that is
 * installed here, with a model that is played on this computer. No account and
 * no plan is used. Settings that look right can still cancel each other out.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { claudePermission } from "../../connect/asking.mjs";
import { claudeArgs, claudeSettings } from "../../connect/policy.mjs";
import { Awaited } from "../../connect/awaited.mjs";
import { ClaudeSession, findClaude } from "../../connect/providers/claude.mjs";

const found = process.platform === "darwin" && !process.env.CI ? await findClaude() : null;
const skip = !found || found.outdated ? "needs Claude Code on a Mac" : false;

/** A model that makes these calls one after the other, and what it hears of each. */
async function played(t, calls) {
  const heard = [];
  let next = 0;
  const server = http.createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    if (!request.url.startsWith("/v1/messages") || request.url.includes("count_tokens")) {
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end('{"input_tokens":1}');
    }
    const { messages, tools = [], model } = JSON.parse(text), last = messages.at(-1).content;
    // Claude Code also asks for small things of its own, without the tools.
    const call = tools.some(({ name }) => name === "Bash") ? calls[next++] : null;
    if (Array.isArray(last)) for (const part of last) if (part.type === "tool_result") heard.push(JSON.stringify(part.content));
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const say = (type, more = {}) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    say("message_start", { message: { id: `m${next}`, type: "message", role: "assistant", model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    say("content_block_start", { index: 0, content_block: call ? { type: "tool_use", id: `toolu_${next}`, name: call[0], input: {} } : { type: "text", text: "" } });
    say("content_block_delta", { index: 0, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(call[1]) } : { type: "text_delta", text: "Done." } });
    say("content_block_stop", { index: 0 });
    say("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } });
    say("message_stop");
    response.end();
  });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { heard, url: `http://127.0.0.1:${server.address().port}` };
}

for (const access of ["own", "folder"]) {
  test(`a command saves a picture in the folder for pictures, and nothing else gets out (${access})`, { skip, timeout: 60_000 }, async (t) => {
    const base = fs.realpathSync(fs.mkdtempSync("/private/tmp/consens-real-"));
    t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
    const [workspace, tmp, pictures, config, outside] = ["work", "t", "tp", "config", "outside"].map((name) => {
      fs.mkdirSync(path.join(base, name), { mode: 0o700 });
      return path.join(base, name);
    });
    const written = (name, text) => {
      fs.writeFileSync(path.join(base, name), text);
      return path.join(base, name);
    };
    const { heard, url } = await played(t, [
      ["Bash", { command: `echo drawn > ${pictures}/a.svg; ln -s ${outside}/linked ${pictures}/link; echo no > ${outside}/direct`, description: "Draw" }],
      ["Read", { file_path: `${pictures}/a.svg` }],
      ["Write", { file_path: `${pictures}/b.svg`, content: "no" }],
      ["Write", { file_path: `${pictures}/link`, content: "no" }],
    ]);
    const args = claudeArgs({
      settingsFile: written("settings.json", JSON.stringify(claudeSettings({ workspace, tmp, pictures, access, commands: "contained" }))),
      promptFile: written("prompt.txt", "Draw."), toolsFile: written("tools.json", '{"mcpServers":{}}'),
      model: "opus", commands: "contained", access, pictures,
    });
    const child = spawn(found.command, args, { cwd: workspace, stdio: ["pipe", "pipe", "ignore"], env: {
      PATH: process.env.PATH, HOME: os.homedir(), CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_TMPDIR: tmp, ANTHROPIC_API_KEY: "played", ANTHROPIC_BASE_URL: url,
      DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    } });
    const gone = new Promise((resolve) => { child.once("close", resolve); });
    t.after(() => child.kill("SIGKILL"));
    const send = (line) => child.stdin.write(`${JSON.stringify(line)}\n`);
    send({ type: "user", message: { role: "user", content: "Draw." }, parent_tool_use_id: null, session_id: "" });
    let rest = "";
    for await (const part of child.stdout) {
      const lines = (rest + part).split("\n");
      rest = lines.pop();
      const events = lines.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
      for (const { type, request, request_id } of events) {
        if (type === "control_request" && request.subtype === "can_use_tool") {
          const said = await claudePermission(request, { access, commands: "contained", folder: workspace, reads: [pictures], there: () => true, hold: () => assert.fail("nobody is asked") });
          send({ type: "control_response", response: { subtype: "success", request_id, response: said } });
        }
      }
      if (events.some(({ type }) => type === "result")) break;
    }
    child.kill();
    await gone;
    assert.equal(heard.length, 4, heard.join("\n"));
    assert.match(heard[1], /drawn/, heard[0]);
    assert.deepEqual(fs.readdirSync(pictures).sort(), ["a.svg", "link"], "its file tools write nothing there");
    assert.deepEqual(fs.readdirSync(outside), []);
  });
}

test("a command gives up while its address waits for the person, and the model hears why with that step, then how it ended", { skip, timeout: 60_000 }, async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync("/private/tmp/consens-real-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
  const [workspace, tmp, config] = ["work", "t", "config"].map((name) => {
    fs.mkdirSync(path.join(base, name), { mode: 0o700 });
    return path.join(base, name);
  });
  const written = (name, text) => {
    fs.writeFileSync(path.join(base, name), text);
    return path.join(base, name);
  };
  // No such host: only the question is needed, not the internet.
  const ask = ["Bash", { command: "curl -sS -m 2 https://consens.invalid", description: "Fetch" }];
  const { url } = await played(t, [ask, ["Bash", { command: "echo between", description: "Between" }], ask]);
  const args = claudeArgs({
    settingsFile: written("settings.json", JSON.stringify(claudeSettings({ workspace, tmp, access: "folder", commands: "contained" }))),
    promptFile: written("prompt.txt", "Fetch."), toolsFile: written("tools.json", '{"mcpServers":{}}'), model: "opus", commands: "contained", access: "folder",
  });
  const child = spawn(found.command, args, { cwd: workspace, stdio: ["pipe", "pipe", "ignore"], env: {
    PATH: process.env.PATH, HOME: os.homedir(), CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_TMPDIR: tmp, ANTHROPIC_API_KEY: "played", ANTHROPIC_BASE_URL: url,
    DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  } });
  const gone = new Promise((resolve) => { child.once("close", resolve); });
  t.after(() => child.kill("SIGKILL"));
  const told = [], hosts = [];
  const send = (line) => {
    const words = line.response?.response?.hookSpecificOutput?.additionalContext;
    if (line.type === "control_response" && line.response.request_id !== undefined && words !== undefined) told.push(words);
    // The person says yes once the first command has given up and the model knows of it.
    if (words !== undefined && told.length === 1) yes({ action: "continue" });
    return child.stdin.write(`${JSON.stringify(line)}\n`);
  };
  let yes;
  const answered = new Promise((resolve) => { yes = resolve; });
  const session = Object.assign(Object.create(ClaudeSession.prototype), { access: "folder", commands: "contained", workspace, asked: new Map(), lines: { send } });
  session.turn = { awaited: new Awaited(), tasks: { behind: () => "" }, there: () => true, hold: ({ host }) => { hosts.push(host); return answered; } };
  const hook = (event) => [{ matcher: null, hookCallbackIds: [event] }];
  send({ type: "control_request", request_id: "init", request: { subtype: "initialize", hooks: { PostToolUse: hook("PostToolUse"), PostToolUseFailure: hook("PostToolUseFailure") } } });
  send({ type: "user", message: { role: "user", content: "Fetch." }, parent_tool_use_id: null, session_id: "" });
  let rest = "";
  for await (const part of child.stdout) {
    const lines = (rest + part).split("\n");
    rest = lines.pop();
    const events = lines.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
    for (const event of events) if (event.type === "control_request") session.permit(event);
    if (events.some(({ type }) => type === "result")) break;
  }
  child.kill();
  await gone;
  assert.deepEqual(hosts, ["consens.invalid"], "allowed once, it is not asked about again");
  assert.equal(told.length, 2, told.join("\n"));
  assert.match(told[0], /`consens\.invalid` waited \d+ seconds .*They have not answered yet/);
  assert.match(told[1], /They have allowed it since/);
});
