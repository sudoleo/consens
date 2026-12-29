/**
 * The `agy` that is installed here against a model that is played: what it
 * really sends for each of its tools and for those of consens, and whether a
 * chat moves to Gemini and back. `agy` updates itself and changes how it tells
 * its steps, and what this program cannot read ends an answer. It costs
 * nothing: macOS lets `agy` reach nothing but this computer, neither the
 * keychain nor a file outside of a temporary folder. By hand, on a Mac.
 *
 *   node tests/connect/gemini_offline.mjs [--keep]
 *
 * `--keep` leaves the folder with every line that passed (lines.jsonl).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ME = fileURLToPath(import.meta.url);

/** Stands where `agy` does: signs in with a key that opens nothing and writes down what passes. */
function between([real, dir, port, ...args]) {
  const said = { login: "Signed in as person@example.org (Google OAuth).", usage: '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}' }[args[0]];
  if (said) return console.log(said);
  if (args[0] === "--version") return process.stdout.write(spawnSync(real, args).stdout);
  const agy = spawn("sandbox-exec", ["-f", path.join(dir, "walls.sb"), real, ...args], {
    env: { ...process.env, HOME: path.join(dir, "home"), TMPDIR: path.join(dir, "tmp"), GEMINI_API_KEY: "placeholder", GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${port}` }, stdio: ["pipe", "pipe", "ignore"],
  });
  const pass = (line) => { fs.appendFileSync(path.join(dir, "lines.jsonl"), `${line}\n`); return `${line}\n`; };
  let held = null;
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    if (!held && held !== false && /^session\/(?:new|resume)$/.test(JSON.parse(line).method)) {
      held = [];
      agy.stdin.write('{"jsonrpc":"2.0","id":"key","method":"authenticate","params":{"methodId":"gemini-api-key"}}\n');
    }
    if (held) held.push(line);
    else agy.stdin.write(pass(line));
  }).on("close", () => agy.stdin.end());
  readline.createInterface({ input: agy.stdout }).on("line", (line) => {
    if (JSON.parse(line).id !== "key") return process.stdout.write(pass(line));
    const waiting = held;
    held = false;
    return waiting.forEach((one) => agy.stdin.write(pass(one)));
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => agy.kill("SIGKILL"));
  return agy.on("close", (code) => process.exit(code ?? 1));
}

/** What the model asks for with `tool <name> <arguments>` in a question, then a word. */
function played(asked) {
  return http.createServer((request, response) => {
    let text = "";
    request.on("data", (part) => { text += part; });
    request.on("end", () => {
      const { tools = [], contents = [] } = JSON.parse(text || "{}");
      const names = tools.flatMap(({ functionDeclarations: all = [] }) => all.map(({ name }) => name));
      if (names.length) asked.names = names;
      if (names.length) asked.heard = JSON.stringify(contents);
      const wish = /tool (\w+) (\{.*\}) end/, wordsOf = ({ parts = [] }) => parts.map((part) => part.text || "").join("\n");
      const at = contents.findLastIndex((one) => wish.test(wordsOf(one)));
      const [, name, args] = at < 0 ? [] : wish.exec(wordsOf(contents[at]));
      const answered = contents.slice(at + 1).some(({ parts = [] }) => parts.some((part) => part.functionResponse));
      const called = names.length && name && !answered;
      if (called) asked.called = name;
      const part = called ? { functionCall: { name, args: JSON.parse(args) } } : { text: "fine" };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 1, totalTokenCount: 10 }, responseId: "r" })}\n\n`);
    });
  });
}

async function main() {
  const { locate } = await import("../../connect/paths.mjs");
  const { findGemini } = await import("../../connect/providers/gemini.mjs");
  const { RealGemini } = await import("../../connect/providers/index.mjs");
  const { FakeDriver } = await import("./fake_driver.mjs");
  const { ALL_CHECKS, FakeServer, granted, newChat, question, until } = await import("./helpers.mjs");
  const real = await findGemini();
  if (process.platform !== "darwin" || !real || real.outdated) throw new Error("this needs a Mac with a current agy");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gemini-offline-"))), ends = [], t = { after: (end) => ends.push(end) }, events = [], asked = {};
  for (const name of ["home", "tmp"]) fs.mkdirSync(path.join(dir, name));
  // Everything the tests put down lies behind the walls as well.
  process.env.TMPDIR = path.join(dir, "tmp");
  const model = played(asked);
  await new Promise((resolve) => { model.listen(0, "127.0.0.1", resolve); });
  const log = (event, data) => events.push({ event, ...data }), paths = locate({ CONSENS_HOME: path.join(dir, "consens") });
  const gemini = new RealGemini({ paths, log }), script = path.join(dir, "agy.sh");
  fs.writeFileSync(script, `#!/bin/sh\nexec "${process.execPath}" "${ME}" --between "${real.command}" "${dir}" ${model.address().port} "$@"\n`, { mode: 0o755 });
  Object.defineProperty(gemini, "program", { get: () => ({ command: script }), set: () => {} });
  const ids = ["claude", "chatgpt", "gemini"], server = await FakeServer.open(t, { providers: ids, checks: { ...ALL_CHECKS, gemini: ALL_CHECKS.claude } });
  const { app, browser, folder, project } = await granted(t, { server, drivers: { claude: new FakeDriver("claude"), chatgpt: new FakeDriver("chatgpt"), gemini }, log, naming: { room: async () => true } });
  fs.writeFileSync(path.join(dir, "walls.sb"), `(version 1)(allow default)(deny network*)(allow network* (local ip "localhost:*"))(allow network* (remote ip "localhost:*"))(allow network* (local unix-socket))
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.securityd"))
(deny file-write*)(allow file-write* (subpath "${dir}") (subpath "/dev"))`);
  await until(() => app.providers.states.gemini.state === "ready", 30_000);
  const offered = Object.fromEntries(ids.map((id) => [id, `plan:${id}:${app.providers.states[id].models[0].id}`]));
  const ask = async (chat, text, id = "gemini", more = {}) => {
    const body = question(chat, text, { project: { id: folder, access: "folder" }, model_id: offered[id], ...more }), held = [], since = events.length;
    let over = false;
    const sent = browser.send(server, "POST /agent", body).finally(() => { over = true; });
    sent.catch(() => {});
    await until(() => {
      const run = app.runs.running.get(chat), hold = run?.holds.hold;
      if (hold && !held.includes(hold.id)) {
        held.push(hold.id);
        app.runs.decide(chat, body.client_request_id, hold.id, hold.kind === "ask" ? { action: "choose", choice: 0, choices: [0] } : { action: "continue" });
      }
      return over && !run;
    }, 15_000);
    await sent;
    const turn = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.at(-1);
    return { turn, held: held.length, broken: events.slice(since).filter(({ event }) => event === "policy_broken") };
  };
  const failed = [], check = async (name, run) => {
    const wrong = await run().then(() => "", (error) => String(error.message).split("\n")[0]);
    if (wrong) failed.push(name);
    console.log(`${wrong ? "FAILED" : "OK    "} ${name}${wrong ? `: ${wrong}` : ""}`);
  };
  const well = ({ turn, broken }) => { assert.deepEqual(broken, []); assert.equal(turn.status, "completed", turn.error_code); return turn; };

  console.log(`agy ${spawnSync(real.command, ["--version"]).stdout.toString().trim()}\n`);
  const chat = await newChat(server);
  await check("a chat moves from Claude to Gemini, to ChatGPT and back", async () => {
    well(await ask(chat, "Fix the report", "claude"));
    well(await ask(chat, "is that a PR? tool mcp_consens_list_chats {\"toolSummary\":\"x\"} end"));
    assert.match(asked.heard, /Fix the report/, "it does not know what was said before");
    well(await ask(chat, "and now?", "chatgpt"));
    well(await ask(chat, "are you sure?"));
    assert.match(asked.heard, /and now\?/);
  });
  await check("it has the tools of consens at once", async () => {
    const own = app.runs.toolbox.tools({ chat, provider: "gemini", place: app.store.get(chat).project }).map(({ name }) => `mcp_consens_${name}`);
    assert.deepEqual(own.filter((name) => !asked.names.includes(name)), []);
  });
  const file = path.join(project, "a.txt");
  fs.writeFileSync(file, "hello\n");
  const steps = {
    mcp_consens_look_at_page: { toolSummary: "x" }, read_file: { Path: file }, edit_file: { Path: file, Target: "hello", Replacement: "bye" },
    write_file: { Path: path.join(project, "b.txt"), Content: "hi" }, run_command: { CommandLine: "ls", WaitMsBeforeAsync: 2000, toolSummary: "x" }, search_web: { query: "weather" }, list_resources: { ServerName: "consens" },
    update_steps: { steps: [{ title: "Look", status: "in_progress" }] }, ask_question: { questions: [{ question: "Which?", options: ["a", "b"] }] }, manage_task: { Action: "list" }, manage_subagents: { Action: "list" },
  };
  for (const [name, args] of Object.entries(steps)) {
    await check(name, async () => {
      const said = await ask(await newChat(server), `tool ${name} ${JSON.stringify(args)} end`), turn = well(said);
      assert.equal(asked.called, name, "it was never called");
      if (["run_command", "ask_question"].includes(name)) assert.equal(said.held, 1, "the person was not asked");
      if (name === "update_steps") assert.ok(turn.agent_activity.some(({ name: step }) => step === "update_plan"), "no plan");
      if (name.startsWith("mcp_consens_")) assert.ok(!turn.agent_activity.some(({ name: step }) => ["vm_exec", "other"].includes(step)), "shown as a step nobody knows");
    });
  }
  const left = asked.names.filter((name) => !name.startsWith("mcp_consens_") && !(name in steps));
  console.log(`\nNot tried: ${left.join(", ")}\n${failed.length ? `FAILED: ${failed.join(", ")}` : "All right."}`);
  if (process.argv.includes("--keep")) console.log(dir);
  for (const end of ends.reverse()) await Promise.race([Promise.resolve().then(end).catch(() => {}), new Promise((resolve) => { setTimeout(resolve, 2000); })]);
  // helpers.mjs still clears up its own as the program ends.
  process.on("exit", () => { if (!process.argv.includes("--keep")) fs.rmSync(dir, { recursive: true, force: true }); });
  process.exit(failed.length ? 1 : 0);
}

if (process.argv[2] === "--between") between(process.argv.slice(3));
else await main();
