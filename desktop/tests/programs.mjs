/**
 * The providers' real programs on this system: are they found, do they start,
 * do they speak as connect/ expects, and what do they take while answering?
 * Nobody is signed in and no model is asked: Codex talks to a server in here.
 *
 *   node desktop/tests/programs.mjs [--claude]     with --claude an installed Claude Code must be found as well
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { childEnv } from "../../connect/policy.mjs";
import { CODEX, CodexProgram } from "../../connect/programs.mjs";
import { run } from "../../connect/process.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { claudeStatus, findClaude } from "../../connect/providers/claude.mjs";
import { levels } from "./levels.mjs";
import { check, family, finish, sleep, total } from "./measure.mjs";
import { pictures } from "./pictures.mjs";
import { rules } from "./rules.mjs";

const WORDS = 60;
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "consens-")));

/** Answers like OpenAI's Responses interface, word by word over six seconds. */
const openai = http.createServer(async (request, response) => {
  for await (const _ of request);
  if (!request.url.includes("/responses")) {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ models: [], data: [] }));
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  const say = (type, more) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
  const item = (text) => ({ type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text }] });
  say("response.created", { response: { id: "r1" } });
  say("response.output_item.added", { output_index: 0, item: { ...item(""), content: [] } });
  let text = "";
  for (let i = 0; i < WORDS; i += 1) {
    text += "word ";
    say("response.output_text.delta", { item_id: "m1", output_index: 0, content_index: 0, delta: "word " });
    await sleep(100);
  }
  say("response.output_item.done", { output_index: 0, item: item(text) });
  say("response.completed", { response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
  response.end();
});

async function codex() {
  const command = await new CodexProgram(path.join(home, "programs")).ensure();
  const { stdout } = await run(command, ["--version"], { env: childEnv(process.env) });
  check("Codex is downloaded, checked and starts", stdout.includes(CODEX.version), stdout.trim());
  await new Promise((resolve) => { openai.listen(0, "127.0.0.1", resolve); });
  const token = path.join(home, "token.mjs");
  fs.writeFileSync(token, "console.log('not-a-token');\n");
  const workspace = path.join(home, "work");
  fs.mkdirSync(workspace);
  const asked = performance.now();
  let first = 0;
  const session = new ChatGPTSession({
    command, workspace, codexHome: path.join(home, "codex"), tmp: path.join(home, "tmp"), model: "gpt-test", commands: false,
    tokenCommand: [process.execPath, token], baseUrl: `http://127.0.0.1:${openai.address().port}/v1`,
  });
  const answer = session.ask("hi", (event) => { if (event.k === "text") first ||= performance.now() - asked; });
  let most = 0;
  let over = false;
  answer.finally(() => { over = true; });
  while (!over) {
    await sleep(700);
    if (first && !over) most = Math.max(most, total(family(session.lines.child.pid)).memory);
  }
  const end = await answer;
  check("Codex answers", end.k === "done", end.k === "done" ? `first word after ${(first / 1000).toFixed(2)} s, at most ${most.toFixed(0)} MB` : JSON.stringify(end));
  // No account and no question of a person is in here, so what Codex says about itself may be shown.
  if (end.k !== "done") console.log(session.lines.stderr);
  session.close();
  await session.gone;
  await levels({ codex: command });
  await pictures({ codex: command });
}

async function claude() {
  const found = await findClaude();
  check("Claude Code is found", Boolean(found) && !found.outdated, found ? `${found.version} ${found.command}` : "");
  if (!found) return;
  const env = { ...childEnv(process.env), CLAUDE_CONFIG_DIR: path.join(home, "claude") };
  const { state } = await claudeStatus(found.command, env);
  check("Claude Code says that nobody is signed in", state === "signed_out", state);
  await rules(found.command);
  await levels({ claude: found.command });
  await pictures({ claude: found.command });
}

await codex();
if (process.argv.includes("--claude")) await claude();
openai.closeAllConnections();
fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
finish();
