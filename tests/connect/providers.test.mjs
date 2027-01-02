/** Both providers' adapters against programs that speak their protocols, and everything around starting them. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

import { Answer, liveInput } from "../../connect/answer.mjs";
import { Writer, answerLabel } from "../../connect/frames.mjs";
import { Awake } from "../../connect/awake.mjs";
import { FINDINGS_OPEN } from "../../connect/corrections.mjs";
import { childEnv, claudeSettings, codexConfig, containedByDefault, rulePath } from "../../connect/policy.mjs";
import { PLAN_SCOPE } from "../../connect/providers/siwc.mjs";
import { CodexProgram } from "../../connect/programs.mjs";
import { ChatGPTSession, ChatGPTTurn, attachmentsFor, planWindows, readChatGPTModels } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession, ClaudeTurn, claudeModels, claudeStatus, findClaude, newEnough, readClaudeModels } from "../../connect/providers/claude.mjs";
import { Providers, RealChatGPT, RealClaude } from "../../connect/providers/index.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { accountKey, maskAccount } from "../../connect/text.mjs";
import { collect, computer, newChat, program, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const SECRETS = {
  ANTHROPIC_API_KEY: "sk-ant-x", ANTHROPIC_BASE_URL: "https://evil.example", CLAUDE_CODE_OAUTH_TOKEN: "x", CLAUDE_CONFIG_DIR: "/x",
  CLAUDE_CODE_USE_BEDROCK: "1", OPENAI_API_KEY: "x", CODEX_HOME: "/x", GITHUB_TOKEN: "x", AWS_SECRET_ACCESS_KEY: "x", NODE_OPTIONS: "--require /x", SSH_AUTH_SOCK: "/x",
};

function claude(t, fake, more = {}) {
  // Process cleanup identifies a session by its private temporary directory, even in a shared workspace.
  const tmp = fs.mkdtempSync(path.join(fake.dir, "session-"));
  const session = new ClaudeSession({ ...fake, tmp, model: "opus", effort: "low", commands: true, instructions: "be brief", env: { ...process.env, ...SECRETS }, ...more });
  t.after(() => session.close());
  return session;
}

function chatgpt(t, fake, more = {}) {
  const session = new ChatGPTSession({ ...fake, codexHome: path.join(fake.dir, "codex"), model: "gpt-test", effort: "low", commands: false, tokenCommand: ["/node", "/x.mjs", "token"], env: { ...process.env, ...SECRETS }, ...more });
  t.after(() => session.close());
  return session;
}

test("no key, token or setting of the user's shell reaches a provider program", posix, async (t) => {
  const env = childEnv({ ...SECRETS, PATH: "/bin", HOME: "/h", LC_CTYPE: "x" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", LC_CTYPE: "x" });
  const one = program(t, "claude");
  await claude(t, one).ask("hi", collect());
  const two = program(t, "codex");
  await chatgpt(t, two).ask("hi", collect());
  for (const [fake, own] of [[one, ["CLAUDE_CODE_TMPDIR"]], [two, ["CODEX_HOME"]]]) {
    const { env: got, cwd } = fake.seen()[0];
    assert.equal(cwd, fake.workspace);
    for (const name of Object.keys(SECRETS)) if (!own.includes(name)) assert.ok(!(name in got), name);
  }
  assert.equal(two.seen()[0].env.CODEX_HOME, path.join(two.dir, "codex"));
});

test("Claude is started locked in, and nothing asks it to skip its own checks", posix, async (t) => {
  const fake = program(t, "claude");
  await claude(t, fake).ask("hi", collect());
  const { args, env } = fake.seen()[0];
  for (const flag of ["--restricted", "--strict-mcp-config", "--disable-slash-commands"]) assert.ok(args.includes(flag));
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  assert.ok(!args.some((arg) => /dangerously|bypass|skip-permissions/i.test(arg)));
  const settings = JSON.parse(fs.readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
  assert.deepEqual(settings, JSON.parse(JSON.stringify(claudeSettings({ ...fake, tmp: env.CLAUDE_CODE_TMPDIR, commands: true }))));
  assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
  assert.equal(settings.sandbox.failIfUnavailable, true);
  assert.deepEqual(settings.sandbox.excludedCommands, []);
  const without = claudeSettings({ ...fake, commands: false });
  assert.ok(!without.permissions.allow.includes("Bash"));
  // Also what keeps "@file" in a question inside the chat's folder.
  assert.equal(without.permissions.blockReadsOutsideWorkingDirectories, true);
  assert.deepEqual(without.permissions.allow.filter((rule) => /^(Read|Edit)/.test(rule)).map((rule) => rule.includes(fake.workspace)), [true, true]);
});

test("Claude answers twice in one program, takes a note and stops when asked", posix, async (t) => {
  const fake = program(t, "claude");
  const session = claude(t, fake);
  const first = collect();
  assert.deepEqual(await session.ask("hi", first), { k: "done", text: "hello", model: "claude-opus-5-6", session: "s-1" });
  assert.equal(first.text(), "hello");
  const second = collect();
  const answer = session.ask("hang", second);
  await until(() => second.text() === "begun");
  assert.equal(await session.note("n1", "also this"), true);
  const result = await answer;
  assert.match(result.text, /noted also this/);
  assert.ok(second.events.some((event) => event.k === "note" && event.id === "n1"));
  const third = collect();
  const stopped = session.ask("hang", third);
  await until(() => third.text());
  session.stop();
  assert.equal((await stopped).code, "cancelled");
  assert.equal(await session.note("n2", "late"), false);
  assert.ok(session.alive);
  assert.equal(fake.seen().length, 1);
});

test("Claude breaks off a long command for a note, and the same answer goes on with it", posix, async (t) => {
  const fake = program(t, "claude");
  const session = claude(t, fake);
  const emit = collect();
  const answer = session.ask("long command", emit);
  await until(() => emit.events.some((event) => event.k === "tool"));
  await session.note("n1", "one");
  assert.equal(session.hurry("n1"), false, "an automatic note cannot interrupt a command");
  await session.note("n2", "two", { personal: true });
  assert.equal(session.hurry("n2"), true);
  assert.deepEqual(await answer, { k: "done", text: "instead", model: "claude-opus-5-6", session: "s-1" });
  const [, over] = emit.events.filter((event) => event.k === "tool");
  assert.deepEqual([over.state, over.output], ["cancelled", undefined], "what Claude Code says about it is not for the person");
  assert.deepEqual(emit.events.filter((event) => event.k === "note").map((event) => event.text), ["one", "two"]);
  assert.equal(session.hurry("n2"), false, "nothing runs any more");

  // One that does not know the request would take it for a Stop.
  fake.set({ old: true });
  const old = claude(t, fake);
  const other = collect();
  const waiting = old.ask("long command", other);
  await until(() => other.events.some((event) => event.k === "tool"));
  await old.note("n1", "one", { personal: true });
  assert.equal(old.hurry("n1"), false);
  old.stop();
  old.close();
  assert.equal((await waiting).k, "failed");
});

test("a command that is stopped is stopped, and says nothing that Claude Code tells the model of it", posix, async (t) => {
  const session = claude(t, program(t, "claude"));
  const emit = collect();
  const answer = session.ask("long command", emit);
  await until(() => emit.events.some((event) => event.k === "tool"));
  session.stop();
  assert.equal((await answer).code, "cancelled");
  const last = emit.events.filter((event) => event.k === "tool").at(-1);
  assert.deepEqual([last.state, last.output, last.exit_code], ["cancelled", undefined, undefined]);
});

/** The step a command becomes, from its result as Claude Code 2.1.355 sends it. */
function ran(content, value, error = false) {
  const events = [];
  const turn = new ClaudeTurn({ workspace: "/u/shop", emit: (event) => events.push(event), finish: () => {} });
  turn.message({ type: "assistant", message: { id: "m", content: [{ type: "tool_use", id: "c", name: "Bash", input: { command: "x" } }] } });
  turn.message({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c", is_error: error, content }] }, tool_use_result: value });
  const { state, exit_code: code, output } = events.at(-1);
  return [state, code, output];
}

test("a command's output is what it printed, not what Claude Code tells the model of it", (t) => {
  const printed = (stdout, more = {}) => ({ stdout, stderr: "", interrupted: false, isImage: false, noOutputExpected: false, ...more });
  assert.deepEqual(ran("(Bash completed with no output)", printed("")), ["succeeded", 0, ""]);
  assert.deepEqual(ran("here\nShell cwd was reset to /u/shop", printed("here", { stderr: "\nShell cwd was reset to /u/shop" })), ["succeeded", 0, "here"]);
  assert.deepEqual(ran("Exit code 1\n\nShell cwd was reset to /u/shop", "Error: Exit code 1", true), ["succeeded", 1, ""]);
  assert.deepEqual(ran("Exit code 3\nno such file", "Error: Exit code 3\nno such file", true), ["succeeded", 3, "no such file"]);
  assert.deepEqual(ran("as an older one says it", undefined), ["succeeded", 0, "as an older one says it"]);

  // Beyond 30,000 characters the model gets the beginning, and the whole lies in a file.
  const home = tempDir(t);
  const folder = path.join(home, "s-1", "tool-results");
  fs.mkdirSync(folder, { recursive: true });
  const whole = Array.from({ length: 40_000 }, (_, i) => i + 1).join("\n");
  const file = path.join(folder, "b1.txt");
  fs.writeFileSync(file, whole);
  const long = (at) => ran(`<persisted-output>\nOutput too large (223.3KB). Full output saved to: ${at}\n\nPreview (first 2KB):\n1\n2\n...\n</persisted-output>`, printed(whole.slice(0, 30_000), { persistedOutputPath: at, persistedOutputSize: whole.length }));
  assert.deepEqual(long(file), ["succeeded", 0, `…${whole.slice(-4000)}`]);

  // Nothing but that file is read, and without it there is still what came along.
  const other = path.join(home, "other.txt");
  fs.writeFileSync(other, "private");
  const link = path.join(folder, "b2.txt");
  if (process.platform !== "win32") fs.symlinkSync(other, link);
  for (const at of [other, link, path.join(folder, "gone.txt")]) assert.deepEqual(long(at), ["succeeded", 0, `…${whole.slice(26_000, 30_000)}`]);
});

test("both providers hear a live question as urgent, but its receipt stays the person's own words", posix, async (t) => {
  for (const [name, open] of [["claude", claude], ["codex", chatgpt]]) {
    const fake = program(t, name), session = open(t, fake), emit = collect();
    const answer = session.ask("hang", emit);
    await until(() => emit.text());
    const text = "Welche Häuser prüfst du?";
    assert.equal(await session.note("n1", text, { personal: true }), true);
    assert.equal((await answer).k, "done");
    const messages = fake.said();
    const sent = name === "claude" ? messages.at(-1) : messages.find(item => item.method === "turn/steer").params.input[0].text;
    assert.match(sent, /Answer any question now/);
    assert.ok(sent.includes("![description](path)") && sent.includes("BEFORE the read"));
    assert.ok(sent.endsWith("\n" + text));
    assert.deepEqual(emit.events.filter(event => event.k === "note"), [{ k: "note", id: "n1", text }]);
    assert.ok(!messages.some(item => item.method === "turn/interrupt"));
  }
});

test("what ChatGPT said before it read a live message stands before that message", posix, async (t) => {
  const session = chatgpt(t, program(t, "codex")), emit = collect();
  const answer = session.ask("hang", emit);
  await until(() => emit.text());
  const said = emit.text();
  assert.equal(await session.note("n1", "Rather Porto"), true);
  assert.equal((await answer).text.trim(), "noted");
  const order = emit.events.filter(({ k }) => ["text", "aside", "note"].includes(k)).map(({ k, text }) => [k, text]);
  assert.deepEqual(order.slice(-3), [["aside", said.trim()], ["note", "Rather Porto"], ["text", " noted"]]);
});

test("what ChatGPT said before a live message is the answer where nothing follows it", () => {
  const turn = Object.create(ChatGPTTurn.prototype), events = [];
  const emit = (event) => events.push(event);
  Object.assign(turn, { emit, answer: new Answer(emit), notes: new Map([["n1", { text: "Thanks" }]]) });
  turn.answer.add("All of it is done.");
  turn.item({ type: "userMessage", clientId: "n1" }, false);
  assert.deepEqual(events.map(({ k }) => k), ["text", "aside", "note"]);
  assert.equal(turn.spoken, "All of it is done.");
});

test("where the model has the tool for it, a live message names that instead of the Markdown", () => {
  assert.match(liveInput("zeig mal", true, true), /call `show_pictures`(?![^]*!\[description\])/);
  assert.equal(liveInput("zeig mal", false, true), "zeig mal");
  assert.match(liveInput("warum?", true, true, true), /`tell_person`/);
  assert.doesNotMatch(liveInput("warum?", true, true), /tell_person/);
});

test("ChatGPT breaks off a step for the notes it has not read, and the same answer goes on", posix, async (t) => {
  const fake = program(t, "codex");
  const session = chatgpt(t, fake);
  const emit = collect();
  const answer = session.ask("hang", emit);
  await until(() => emit.text());
  for (const id of ["n1", "n2"]) assert.equal(await session.note(id, `later ${id}`), true);
  assert.deepEqual(await Promise.all([session.hurry("n1"), session.hurry("n2")]), [true, true]);
  assert.deepEqual(await answer, { k: "done", text: "instead", model: "gpt-test", session: "t-1" });
  assert.deepEqual(emit.events.filter((event) => event.k === "note").map(({ id, text }) => [id, text]), [["n1", "later n1"], ["n2", "later n2"]]);
  const [, again] = fake.said().filter((message) => message.method === "turn/start");
  assert.deepEqual(again.params.input.map(({ text }) => text), ["later n1", "later n2"]);
  assert.equal(fake.said().filter((message) => message.method === "turn/interrupt").length, 1);
});

test("what ChatGPT did not take is not sent by itself, and a step it did not break off goes on", posix, async (t) => {
  const fake = program(t, "codex");
  const session = chatgpt(t, fake);
  const emit = collect();
  const answer = session.ask("hang stubborn", emit);
  await until(() => emit.text());
  assert.equal(await session.note("n1", "refuse this"), false);
  assert.equal(await session.note("n2", "later n2"), true);
  assert.equal(await session.hurry("n2"), false, "Codex said no");
  assert.equal(await session.hurry("n2"), true);
  assert.equal((await answer).text, "instead");
  assert.deepEqual(fake.said().filter((message) => message.method === "turn/start").at(-1).params.input.map(({ text }) => text), ["later n2"]);
});

test("what ChatGPT read at the last moment is not said to it twice", posix, async (t) => {
  const fake = program(t, "codex");
  const session = chatgpt(t, fake);
  const emit = collect();
  const answer = session.ask("hang", emit);
  await until(() => emit.text());
  await session.note("n1", "later, at last");
  assert.equal(await session.hurry("n1"), true);
  assert.equal((await answer).k, "done");
  const [, again] = fake.said().filter((message) => message.method === "turn/start");
  assert.match(again.params.input[0].text, /^The last step was broken off/);
  assert.equal(emit.events.filter((event) => event.k === "note").length, 1);
});

test("an interrupt that is answered late does not undo the one for the next message", async () => {
  const session = Object.create(ChatGPTSession.prototype);
  const replies = [];
  const turn = { id: "u-1", notes: new Map([["n1", { id: "n1" }], ["n2", { id: "n2" }]]), hurried: null };
  Object.assign(session, { turn, interrupt: () => new Promise((resolve) => replies.push(resolve)) });
  const first = session.hurry("n1");
  // The step ended and the answer went on (goOn), before the reply was there.
  Object.assign(turn, { hurried: null, breaking: null, id: "u-2" });
  const second = session.hurry("n2");
  replies[0](false);
  await first;
  assert.equal(turn.hurried?.id, "n2");
  replies[1](true);
  assert.equal(await second, true);
});

test("a plan that is used up while somebody looks stays used up", async (t) => {
  let go;
  let state = "ready";
  const driver = { marks: () => "x", look: () => new Promise((resolve) => { go = () => resolve({ state, detail: "", account: "", plan: "plus", usage: [], models: [] }); }) };
  const providers = new Providers({ drivers: { claude: driver, chatgpt: driver }, paths: { usage: path.join(tempDir(t), "usage.json") } });
  providers.allowed = ["claude", "chatgpt"];
  providers.states.chatgpt.state = "ready";
  const looking = providers.refresh("chatgpt");
  await until(() => go);
  providers.outcome("chatgpt", { k: "failed", code: "limit_reached" });
  go();
  await looking;
  assert.equal(providers.states.chatgpt.state, "limited");
  // A look that failed knows nothing of the limit, and the next one does not lift it.
  for (state of ["error", "ready"]) {
    go = null;
    const again = providers.refresh("chatgpt");
    await until(() => go);
    go();
    await again;
  }
  assert.equal(providers.states.chatgpt.state, "limited");
  providers.stop();
});

test("a limit is the account's: another one starts free, and an answer begun before says nothing about it", async (t) => {
  let now = { state: "ready", account: "a@example.com" };
  const driver = { marks: () => "x", look: async () => ({ detail: "", plan: "plus", usage: [], models: [], account: "", ...now }) };
  const providers = new Providers({ drivers: { claude: driver, chatgpt: driver }, paths: { usage: path.join(tempDir(t), "usage.json") } });
  t.after(() => providers.stop());
  providers.allowed = ["claude", "chatgpt"];
  const look = async (found) => {
    now = found;
    await providers.refresh("chatgpt");
    return providers.states.chatgpt.state;
  };
  await look({ state: "ready", account: "a@example.com" });
  const begun = Date.now() - 1000;
  providers.outcome("chatgpt", { k: "failed", code: "limit_reached" });
  assert.equal(await look({ state: "error" }), "error");
  providers.outcome("chatgpt", { k: "done" }, begun);
  assert.equal(await look({ state: "ready", account: "a@example.com" }), "limited");
  assert.equal(await look({ state: "ready", account: "b@example.com" }), "ready");
  const refusedAt = Date.now() - 1000;
  providers.outcome("chatgpt", { k: "done" }, refusedAt - 1);
  assert.ok(providers.helperLimited("chatgpt", refusedAt));
  providers.outcome("chatgpt", { k: "done" }, refusedAt + 1);
  assert.equal(providers.helperLimited("chatgpt", refusedAt), false);
  // Masked, two addresses can look the same.
  const same = maskAccount("alice@example.com");
  assert.equal(same, maskAccount("anne@example.com"));
  await look({ state: "ready", account: same, owner: accountKey("alice@example.com") });
  assert.ok(providers.helperLimited("chatgpt", refusedAt), "another account cannot inherit the confirmation");
  providers.report("chatgpt", [{ window: "five_hour", used: 100, resets_at: null }]);
  providers.outcome("chatgpt", { k: "failed", code: "limit_reached" });
  assert.equal(await look({ state: "ready", account: same, owner: accountKey("Alice@example.com") }), "limited");
  assert.equal(await look({ state: "ready", account: same, owner: accountKey("anne@example.com") }), "ready");
  assert.deepEqual(providers.states.chatgpt.usage, []);
  assert.equal("owner" in providers.states.chatgpt, false, "nobody outside this computer hears it");
});

test("a used-up plan is not asked once more for a note", posix, async (t) => {
  const fake = program(t, "codex");
  const starts = () => fake.said().filter((message) => message.method === "turn/start").length;
  for (const [index, words] of ["later, used up", "later", "later, full"].entries()) {
    const session = chatgpt(t, fake);
    const emit = collect();
    // Another answer of the same plan heard it, or this one did.
    let spent = null;
    const answer = session.ask("hang", emit, { begin: async () => { await sleep(1); return spent; } });
    await until(() => emit.text());
    await session.note("n1", words);
    if (index === 1) spent = { k: "failed", code: "limit_reached" };
    await session.hurry("n1");
    assert.equal((await answer).code, "limit_reached");
    assert.equal(starts(), index + 1);
  }
});

test("a question or note that looks like a command of Claude Code reaches the model whole", posix, async (t) => {
  const fake = program(t, "claude");
  const session = claude(t, fake);
  for (const text of ["/clear", "/cost was bedeutet das", "/etc/hosts erklären", "@../x !ls"]) {
    assert.equal((await session.ask(text, collect())).text, "hello", text);
    assert.equal(fake.said().at(-1).trim(), text);
  }
  const emit = collect();
  const answer = session.ask("hang", emit);
  await until(() => emit.text());
  assert.equal(await session.note("n1", "/compact"), true);
  assert.match((await answer).text, /noted\s+\/compact/);
});

test("closing one Claude session leaves another in the same workspace usable", posix, async t => {
  const fake = program(t, "claude");
  const first = claude(t, fake);
  const second = claude(t, fake);
  assert.equal((await first.ask("first", collect())).k, "done");
  assert.equal((await second.ask("second", collect())).k, "done");
  first.close();
  await first.gone;
  assert.equal((await second.ask("still here", collect())).k, "done");
});

test("Claude's failures arrive as our own words", posix, async (t) => {
  const fake = program(t, "claude");
  const session = claude(t, fake);
  assert.deepEqual(await session.ask("limit", collect()), { k: "failed", code: "limit_reached", session: "s-1", resets_at: 1900000000 });
  assert.equal((await session.ask("signed out", collect())).code, "signed_out");
  assert.equal((await session.ask("die", collect())).code, "provider_error");
  assert.equal(session.alive, false);
  let dispatched = false;
  const refused = await claude(t, fake, { session: "gone" }).ask("hi", collect(), { begin: () => { dispatched = true; } });
  assert.deepEqual([refused.code, dispatched], ["session_lost", false]);
  assert.equal((await claude(t, fake).ask("overfull", collect())).code, "too_large");
  assert.equal((await claude(t, fake, { session: "s-1" }).ask("hi", collect())).k, "done");
  // Whatever the reason: an answer billed to a key is not the plan the user chose.
  fake.set({ key: "ANTHROPIC_API_KEY" });
  assert.equal((await claude(t, fake).ask("hi", collect())).code, "signed_out");
});

test("Claude's missing record is rebuilt once, with history, before sending the new question", posix, async t => {
  const { app, server, drivers } = await computer(t);
  const chat = await newChat(server);
  const ask = text => server.ask("POST", "/agent", question(chat, text));
  await ask("first question");
  app.runs.closeWarm();
  const missing = app.store.get(chat).sessions.claude.id;
  const fake = program(t, "claude");
  drivers.claude.open = async options => new ClaudeSession({ ...options, command: fake.command });
  await ask("second question");
  assert.equal(app.store.turn(chat, 2).status, "completed");
  assert.equal(app.store.get(chat).sessions.claude.id, "s-1");
  app.runs.closeWarm();
  await ask("third question");
  assert.deepEqual(fake.seen().map(({ args }) => args.includes("--resume") ? args[args.indexOf("--resume") + 1] : ""), [missing, "", "s-1"]);
  const messages = fake.said();
  assert.equal(messages.length, 2);
  assert.match(messages[0], /Person: first question[^]*second question$/);
  assert.equal(messages[1], "third question");
});

test("only the requested Claude record can be missing before begin, including an early exit", posix, async t => {
  const fake = program(t, "claude");
  const missing = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: gone"] };
  let begins = 0;
  for (const [id, startResult, expected] of [
    ["gone", missing, "session_lost"],
    ["", missing, "provider_error"],
    ["other", missing, "provider_error"],
    ["gone", { ...missing, subtype: "success" }, "provider_error"],
    ["gone", { ...missing, is_error: false }, "provider_error"],
    ["gone", { ...missing, errors: ["The session file could not be read"] }, "provider_error"],
    ["gone", { ...missing, errors: [`Tool reported: ${missing.errors[0]}`] }, "provider_error"],
    ["gone", { ...missing, errors: [...missing.errors, "another error"] }, "provider_error"],
  ]) {
    fake.set({ startResult });
    const session = claude(t, fake, { session: id });
    const result = await session.ask("hi", collect(), { begin: () => { begins += 1; } });
    assert.equal(result.code, expected, JSON.stringify([id, startResult]));
  }
  for (const stderrOnly of [false, true, "warn"]) {
    fake.set({ stderrOnly });
    const session = claude(t, fake, { session: "gone" });
    await session.gone;
    assert.equal((await session.ask("hi", collect(), { begin: () => { begins += 1; } })).code, "session_lost");
  }
  assert.equal(begins, 0);
  assert.equal(fs.existsSync(path.join(fake.bin, "asked")), false);
});

test("a missing-session message during begin or after sending never retries Claude", posix, async t => {
  const fake = program(t, "claude");
  const message = "No conversation found with session ID: s-1";
  const missing = { type: "result", subtype: "error_during_execution", is_error: true, errors: [message] };
  const session = claude(t, fake, { session: "s-1" });
  const result = await session.ask("hi", collect(), { begin: () => {
    session.receive(missing);
  } });
  assert.equal(result.code, "provider_error");
  for (const [channel, exitAfterSend] of [["result", missing], ["stderr", message]]) {
    fake.set({ exitAfterSend });
    const sent = claude(t, fake, { session: "s-1" });
    assert.equal((await sent.ask(channel, collect())).code, "session_lost");
  }
  assert.deepEqual(fake.said(), ["result", "stderr"]);
});

for (const [provider, model_id, id] of [["claude", "plan:claude:opus", "s-1"], ["chatgpt", "plan:chatgpt:gpt-test", "t-1"]]) {
  test(`${provider}: the provider program loses the record after receiving the question`, posix, async t => {
    const { app, server, drivers } = await computer(t);
    const chat = await newChat(server);
    const ask = text => server.ask("POST", "/agent", question(chat, text, { model_id }));
    const fake = program(t, provider === "claude" ? "claude" : "codex");
    drivers[provider].open = async options => provider === "claude" ? claude(t, fake, options) : chatgpt(t, fake, options);
    await ask("first");
    app.runs.closeWarm(chat);
    assert.equal(app.store.get(chat).sessions[provider].id, id);
    fake.set(provider === "claude" ? { exitAfterSend: `No conversation found with session ID: ${id}` }
      : { "turn/start": { error: { message: `no rollout found for thread id ${id}` } } });
    const { frames } = await ask("write once");
    const { data } = frames.at(-1);
    assert.equal(data.code, "session_uncertain");
    assert.equal(data.saved_answer.turn.agent_failure.resumable, true);
    assert.ok(!app.store.get(chat).sessions[provider]);
    const sent = provider === "claude" ? fake.said() : fake.said().filter(m => m.method === "turn/start").map(m => m.params.input[0].text);
    assert.deepEqual(sent, ["first", "write once"]);
  });
}

test("a missing record in another thread or in a tool message is not a lost session", posix, async t => {
  const fake = program(t, "codex");
  fake.set({ "turn/completed": { error: { message: "thread not found: t-1" } } });
  assert.equal((await chatgpt(t, fake, { session: "t-1" }).ask("hi", collect())).code, "session_lost");
  for (const message of ["no rollout found for thread id other", "tool: thread not found: t-1"]) {
    fake.set({ "turn/start": { error: { message } } });
    assert.equal((await chatgpt(t, fake, { session: "t-1" }).ask("hi", collect())).code, "provider_error");
  }
});

test("Claude's short picker names resolve on the first look, without changing the saved choices", t => {
  const models = claudeModels([
    { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)" },
    { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus", description: "Opus 5.6 · For complex work" },
    { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Claude Fable 5.2" },
    { value: "sonnet[1m]", resolvedModel: "claude-sonnet-5-6[1m]", displayName: "Sonnet 1M" },
    { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet" },
    { value: "haiku", resolvedModel: "claude-haiku-5-5-20261101", displayName: "Haiku" },
  ]);
  assert.deepEqual(models.map(m => [m.id, m.label]), [
    ["opus", "Claude Opus 5.6"], ["fable", "Claude Fable 5.2"], ["sonnet[1m]", "Claude Sonnet 5.6 1M"],
    ["sonnet", "Claude Sonnet 5.6"], ["haiku", "Claude Haiku 5.5"],
  ]);
  const providers = new Providers({ drivers: { claude: {} }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  providers.states.claude.models = models;
  const entry = name => providers.entry("claude", name);
  assert.deepEqual(["opus", "claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6", "claude-sonnet-5-6[1m]"].map(entry),
    ["opus", "opus", "", "sonnet", "sonnet[1m]"]);
  providers.states.claude.models = claudeModels([{ value: "opus", resolvedModel: "claude-opus-7-1", displayName: "Opus 5.6" }]);
  assert.deepEqual([entry("claude-opus-5-6"), entry("claude-opus-7-1")], ["", "opus"]);
});

test("Claude without resolvedModel uses only its own version, never a price, date or another family", () => {
  const label = (entry, lang = "de") => claudeModels([{ value: "opus", displayName: "Opus", ...entry }], lang)[0].label;
  assert.equal(label({ value: "claude-opus-4-1-20250805" }), "Claude Opus 4.1");
  assert.equal(label({ value: "sonnet", displayName: "Sonnet", resolvedModel: "claude-3-5-sonnet-20241022" }), "Claude Sonnet 3.5");
  assert.equal(label({ displayName: "Claude Opus 6.1" }), "Claude Opus 6.1");
  assert.equal(label({ description: "Opus 6.2 · $4/$20 per Mtok" }), "Claude Opus 6.2");
  assert.equal(label({ value: "sonnet[1m]", displayName: "Sonnet", resolvedModel: "claude-sonnet-4-6" }), "Claude Sonnet 4.6 1M");
  assert.equal(label({ displayName: "Opus 5.6", description: "Opus 6.2 · ..." }), "Claude Opus 5.6");
  for (const description of ["Sonnet 5.6", "Opus 20261101", "Opus $4.20", "Better than Opus 5.5", "Opus 1M", "Opus 5.6.1"]) {
    assert.equal(label({ description, resolvedModel: "invalid" }), "Claude Opus (Version unbekannt)");
  }
  assert.equal(label({}, "en"), "Claude Opus (version unknown)");
});

test("a missing Claude version gets one early look and reaches the page without a new choice", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const changes = [];
  let looks = 0, resolvedModel;
  const driver = { marks: () => "", look: async () => {
    looks++;
    return { state: "ready", owner: "one", models: claudeModels([{ value: "opus", displayName: "Opus", resolvedModel }], "en") };
  } };
  const providers = new Providers({ drivers: { claude: driver }, paths: locate({ CONSENS_HOME: tempDir(t) }),
    onChange: () => changes.push(providers.shown().claude.models[0].label) });
  providers.restrict(["claude"]);
  await providers.refresh();
  resolvedModel = "claude-opus-6-2";
  t.mock.timers.tick(10000);
  await providers.looking.claude;
  assert.deepEqual(changes, ["Claude Opus (version unknown)", "Claude Opus 6.2"]);
  resolvedModel = undefined;
  await providers.refresh();
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(10000);
    await providers.looking.claude;
  }
  assert.equal(looks, 4, "no recurring poll when the program cannot give a version");
  providers.stop();
});

test("Claude's actual response identifies only this turn, keeping the choice and a reported fallback", () => {
  const frames = [];
  const settings = { model: "opus", model_id: "plan:claude:opus", label: "Claude Opus" };
  const writer = new Writer({ turn: { id: "t", agent_settings: settings, agent_activity: [] }, record: (_, data) => frames.push(data) });
  const turn = new ClaudeTurn({ emit: event => writer.handle(event), finish() {} });
  turn.message({ type: "assistant", parent_tool_use_id: "tool", message: { model: "claude-haiku-5-5" } });
  turn.message({ type: "assistant", message: { model: "<synthetic>" } });
  assert.equal(settings.label, "Claude Opus");
  turn.message({ type: "stream_event", event: { type: "message_start", message: { model: "claude-opus-6-2" } } });
  assert.equal(frames.length, 0);
  turn.stream({ type: "content_block_delta", delta: { type: "text_delta", text: "A" } });
  assert.equal(frames.find(frame => frame.settings)?.settings.label, "Claude Opus 6.2");
  turn.message({ type: "assistant", message: { model: "claude-opus-6-2" } });
  assert.equal(frames.filter(frame => frame.settings).length, 1);
  turn.answer.setAside();
  turn.message({ type: "system", subtype: "model_fallback", original_model: "claude-opus-6-2", fallback_model: "claude-opus-6-1" });
  turn.stream({ type: "message_start", message: { model: "claude-opus-6-1" } });
  turn.stream({ type: "content_block_delta", delta: { type: "text_delta", text: "B" } });
  assert.deepEqual([settings.model_id, settings.label, settings.rerouted.to], ["plan:claude:opus", "Claude Opus 6.1", "Claude Opus 6.1"]);
});

test("the model that answered stays on the chat, its helper and its review, never on a later choice", async t => {
  const { app, server, drivers } = await computer(t);
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async options => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = async (text, emit, more) => {
      const model = options.review ? "claude-opus-6-3" : "claude-opus-6-2";
      emit({ k: "model", model });
      return { ...await ask(text, emit, more), model };
    };
    return session;
  };
  const chat = await newChat(server);
  const { turn } = (await server.ask("POST", "/agent", question(chat, 'delegate [{"title":"Read","task":"hello"}]'))).frames.at(-1).data;
  const helper = turn.agent_activity.find(step => step.name === "delegate").helpers[0];
  const next = (await server.ask("POST", "/agent", question(chat, "hi", { model_id: "plan:chatgpt:gpt-test" }))).frames.at(-1).data.turn;
  const { review } = (await server.ask("POST", `/agent/chats/${chat}/turns/${next.id}/review`,
    { model_id: "plan:claude:opus", client_request_id: "review" })).frames.at(-1).data;
  assert.deepEqual([turn.agent_settings.label, helper.label, app.store.get(helper.id).model_label, review.audit.reviewers[0].model.label],
    ["Claude Opus 6.2", "Claude Opus 6.2", "Claude Opus 6.2", "Claude Opus 6.3"]);
  assert.equal(app.providers.label("claude", "opus"), "Claude Opus");
  assert.equal(app.store.get(chat).model_label, "GPT Test");
});

test("only a paid Claude plan counts as signed in", posix, async (t) => {
  const fake = program(t, "claude");
  assert.deepEqual(await claudeStatus(fake.command), { state: "ready", detail: "", account: "s…e@e…e.com", owner: accountKey("someone@example.com"), plan: "max" });
  for (const auth of [{ loggedIn: false }, { loggedIn: true, authMethod: "console" }, { loggedIn: true, authMethod: "claude.ai", subscriptionType: "free" }, { loggedIn: true, authMethod: "api_key", subscriptionType: "max" }]) {
    fake.set({ auth });
    assert.equal((await claudeStatus(fake.command)).state, "signed_out");
  }
  fake.set({ auth: null });
  assert.equal((await claudeStatus(fake.command)).state, "error");
  assert.deepEqual(await readClaudeModels({ command: fake.command }), [
    { id: "opus", label: "Claude Opus 5.6", efforts: ["low", "high"], default: true }, { id: "sonnet[1m]", label: "Claude Sonnet 4.6 1M", efforts: [], default: false },
  ]);
});

test("who is signed in is told without the rest of a look, and a look that began before says nothing against it", posix, async (t) => {
  const fake = program(t, "claude");
  const claudeCode = new RealClaude({ paths: locate({ CONSENS_HOME: tempDir(t) }) });
  claudeCode.accounts.seal = async () => "";
  claudeCode.program = { command: fake.command };
  assert.equal((await claudeCode.whose()).owner, accountKey("someone@example.com"));
  let mark = 1;
  let owner = "a";
  let finish;
  const driver = { marks: () => mark, whose: async () => ({ state: "ready", owner }), look: () => new Promise((resolve) => { const seen = owner; finish = () => resolve({ state: "ready", detail: "", models: [], owner: seen }); }) };
  const providers = new Providers({ drivers: { claude: driver, chatgpt: driver }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  const first = providers.refresh("claude");
  finish();
  await first;
  assert.equal(providers.account("claude"), "a");
  const slow = providers.refresh("claude");
  const early = finish;
  // The same person, and nothing waits for the look that is still under way.
  mark = 2;
  await providers.fresh("claude");
  owner = "b";
  mark = 3;
  const fresh = providers.fresh("claude");
  early();
  await until(() => finish !== early);
  finish();
  // The slow one is made anew, and so is the one for the other person.
  const again = setInterval(() => finish(), 1);
  await Promise.all([slow, fresh]);
  clearInterval(again);
  assert.equal(providers.account("claude"), "b");
});

test("a look that is overtaken again and again is made three times at most, and then says nothing against the later ones", async (t) => {
  let mark = 0;
  let looks = 0;
  let providers;
  const owned = (owner) => ({ state: "ready", detail: "", models: [], owner });
  const driver = {
    marks: () => mark, whose: async () => owned("a"),
    async look() {
      looks += 1;
      if (looks === 1) return owned("a");
      // Somebody asks meanwhile, every time.
      mark += 1;
      await providers.fresh("claude");
      return owned(driver.late);
    },
  };
  providers = new Providers({ drivers: { claude: driver, chatgpt: driver }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  await providers.refresh("claude");
  for (const late of ["a", "b"]) {
    driver.late = late;
    looks = 1;
    await providers.refresh("claude");
    assert.deepEqual([looks, providers.account("claude"), providers.states.claude.state], [4, "a", "ready"]);
  }
});

test("Claude Code is found where people have it, and an old one is named as old", posix, async (t) => {
  assert.ok(newEnough("2.1.345") && newEnough("2.2.0") && newEnough("3.0.0") && !newEnough("2.1.99") && !newEnough("x"));
  const old = program(t, "claude", { version: "2.0.1" });
  const fresh = program(t, "claude");
  const home = path.join(old.dir, "home");
  fs.mkdirSync(home);
  // Real programs in the usual places of this computer would answer as well.
  const find = async (PATH, hint) => { const found = await findClaude({ env: { PATH }, home, hint }); return found && [found.command, Boolean(found.outdated)]; };
  assert.deepEqual(await find(`${old.bin}:${fresh.bin}`), [fresh.command, false]);
  assert.deepEqual(await find("", fresh.command), [fresh.command, false]);
});

test("a step of Codex that says nothing is work until it ends, and not for ever", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const turn = new ChatGPTTurn({ workspace: "/chat", emit() {}, finish() {}, thread: "t", model: "m" });
  const says = (method, type, id) => turn.notification(method, { threadId: "t", item: { type, id, command: "make" } });
  assert.equal(turn.atWork, false);
  for (const type of ["commandExecution", "mcpToolCall"]) {
    says("item/started", type, type);
    t.mock.timers.tick(40 * 60_000);
    assert.equal(turn.atWork, true);
    says("item/completed", type, type);
    assert.equal(turn.atWork, false);
  }
  says("item/started", "commandExecution", "hangs");
  t.mock.timers.tick(2 * 3600_000);
  assert.equal(turn.atWork, false);
});

test("ChatGPT answers, takes a note, stops, resumes and refuses every request for permission", posix, async (t) => {
  const fake = program(t, "codex");
  const idle = [];
  const session = chatgpt(t, fake, { onIdleLimits: windows => idle.push(windows) });
  assert.deepEqual(await session.ask("hi", collect()), { k: "done", text: "hello", model: "gpt-test", session: "t-1" });
  session.message({ method: "account/rateLimits/updated", params: { rateLimits: { primary: { usedPercent: 35 } } } });
  assert.deepEqual(idle, [[{ window: "five_hour", used: 0.35, resets_at: 1900000000 }]]);
  const second = collect();
  const answer = session.ask("hang", second);
  await until(() => second.text());
  assert.equal(await session.note("n1", "more"), true);
  assert.match((await answer).text, /noted/);
  const third = collect();
  const stopped = session.ask("hang", third);
  await until(() => third.text());
  session.stop();
  assert.equal((await stopped).code, "cancelled");
  assert.ok(fake.said().some((message) => message.id === 900 && message.error && !message.result));
  assert.equal((await chatgpt(t, fake, { session: "t-1" }).ask("hi", collect())).k, "done");
  let dispatched = false;
  const refused = await chatgpt(t, fake, { session: "gone" }).ask("hi", collect(), { begin: () => { dispatched = true; } });
  assert.deepEqual([refused.code, dispatched], ["session_lost", false]);
  const limit = await session.ask("limit", collect());
  assert.deepEqual([limit.code, limit.resets_at], ["limit_reached", 1900000000]);
  assert.equal((await session.ask("signed out", collect())).code, "signed_out");
  assert.equal((await session.ask("die", collect())).code, "provider_error");
});

test("a very long ChatGPT chat goes on: its history is not sent back in one line", posix, async (t) => {
  const fake = program(t, "codex");
  fs.writeFileSync(path.join(fake.bin, "long"), "");
  assert.equal((await chatgpt(t, fake, { session: "t-1" }).ask("hi", collect())).k, "done");
});

test("what a reviewer found reaches the AI with a step, never as the person's words", posix, async (t) => {
  const once = (words) => () => words.shift() || null;
  const fake = program(t, "claude");
  const session = claude(t, fake, { hears: true });
  for (const [step, event] of [["works", "PostToolUse"], ["fails", "PostToolUseFailure"]]) {
    const { text } = await session.ask(`a step that ${step}`, collect(), { hints: once(["[one]"]) });
    // Its helper hears nothing, and the note waits for the answer's own step.
    assert.deepEqual(JSON.parse(text), [{}, { hookSpecificOutput: { hookEventName: event, additionalContext: `${FINDINGS_OPEN}\n[one]` } }]);
  }
  assert.deepEqual(JSON.parse((await session.ask("a step that works", collect(), { hints: () => null })).text), [{}, {}]);
  assert.deepEqual(JSON.parse((await session.ask("a step that works", collect())).text), [{}, {}]);
  assert.equal((await claude(t, fake, { commands: false }).ask("a step that works", collect(), { hints: once(["[one]"]) })).text, "[]", "a program that hears nothing registers nothing");

  // Its own list that stayed behind goes the same way, on its own or under a note.
  const kept = claude(t, fake, { plan: [{ id: "1", content: "Docs", status: "in_progress" }] });
  const said = [];
  for (let step = 0; step < 7; step += 1) said.push(JSON.parse((await kept.ask("a step that works", collect(), { hints: once(step === 5 ? ["[one]"] : []) })).text)[1].hookSpecificOutput?.additionalContext || "");
  assert.deepEqual(said.map((words) => Boolean(words)), [false, false, false, false, false, true, false]);
  assert.ok(said[5].startsWith(`${FINDINGS_OPEN}\n[one]\n\nThe person follows the task list`) && said[5].includes('#1 "Docs": in_progress'), said[5]);

  const other = program(t, "codex");
  const second = chatgpt(t, other);
  assert.match((await second.ask("a step, then hang", collect(), { hints: once(["[two]"]) })).text, /noted/);
  const steers = () => other.said().filter((message) => message.method === "turn/steer");
  assert.deepEqual(steers().map(({ params }) => [params.expectedTurnId, params.input, params.additionalContext]), [
    ["u-1", [{ type: "text", text: FINDINGS_OPEN }], { consens_reviewers: { kind: "untrusted", name: "consens_reviewers", value: "[two]" } }],
  ]);
  assert.equal((await second.ask("a step", collect(), { hints: () => null })).k, "done");
  assert.equal(steers().length, 1);
});

test("the ChatGPT configuration keeps the token out and the computer closed", (t) => {
  const text = codexConfig({ workspace: "/w \"x\"", tmp: "/t", tokenCommand: ["/node", "/x.mjs", "token"], commands: false });
  assert.match(text, /":root" = "deny"/);
  assert.match(text, /shell_tool = false/);
  // The search is a tool of this program (websearch.test.mjs), and there are never two.
  assert.match(text, /^web_search = "disabled"$/m);
  assert.ok(!text.includes("standalone_web_search"));
  assert.match(text, /approval_policy = "never"/);
  assert.match(text, /\[projects\."\/w \\"x\\""\]/);
  assert.ok(!/env_key|danger/.test(text));
  assert.equal(containedByDefault("chatgpt", "darwin"), false);
  assert.equal(containedByDefault("claude", "darwin"), true);
  assert.equal(containedByDefault("claude", "win32"), false);
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "words");
  fs.writeFileSync(path.join(dir, "b.bin"), Buffer.from([0, 1]));
  fs.writeFileSync(path.join(dir, "c.png"), "x");
  const files = ["a.txt", "b.bin", "c.png"].map((name) => ({ name, source: path.join(dir, name) }));
  const { images, text: inlined } = attachmentsFor(files, { commands: false });
  assert.deepEqual(images, [`data:image/png;base64,${Buffer.from("x").toString("base64")}`]);
  assert.equal(inlined, "\n\n<file name=\"a.txt\">\nwords\n</file>");
  assert.equal(attachmentsFor(files, { commands: true }).text, "");
});

test("every folder in Codex' rules is a whole path on the system it is meant for", () => {
  // Codex ends before its first word when one is not, and "/var/tmp" is none on Windows.
  const rules = (options) => codexConfig({ tokenCommand: ["x"], commands: false, ...options }).split("[permissions.consens.filesystem]\n")[1].split("\n\n")[0]
    .split("\n").map((line) => JSON.parse(line.split(" = ")[0])).filter((name) => !name.startsWith(":"));
  assert.deepEqual(rules({ platform: "win32", workspace: "C:\\w", tmp: "C:\\t" }), ["C:\\t"]);
  for (const platform of ["darwin", "linux"]) assert.deepEqual(rules({ platform, workspace: "/w", tmp: "/t" }), ["/var/tmp", "/t"]);
});

test("ChatGPT's models and windows are cut to what the page can show", async () => {
  const models = [{ slug: "gpt-a", display_name: "A", visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "ultra" }] }, { slug: "gpt-b", visibility: "hide" }, { slug: "../c", visibility: "list" }];
  const request = async (_url, { headers }) => (headers.authorization === "Bearer t" ? Response.json({ models }) : new Response("", { status: 401 }));
  assert.deepEqual(await readChatGPTModels("t", { request }), [{ id: "gpt-a", label: "A", efforts: ["low"], default: true }]);
  await assert.rejects(readChatGPTModels("x", { request }), { status: 401 });
  assert.deepEqual(planWindows({ primary: { usedPercent: 250, windowDurationMins: 10080 }, secondary: { usedPercent: 5, windowDurationMins: 60 } }), [{ window: "seven_day", used: 1, resets_at: null }]);
});

test("OpenAI's program is only ever the pinned one", posix, async (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, "package", "vendor", "triple", "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package", "vendor", "triple", "bin", "codex"), "#!/bin/sh\necho codex\n", { mode: 0o755 });
  spawnSync("tar", ["-czf", path.join(dir, "codex.tgz"), "-C", dir, "package"]);
  const archive = fs.readFileSync(path.join(dir, "codex.tgz"));
  const good = createHash("sha512").update(archive).digest("base64");
  const make = (checksum, answer, folder = "programs") => {
    const asked = [];
    const own = new CodexProgram(path.join(dir, folder), {
      platform: "test", pins: { version: "1.2.3", packages: { test: ["triple", checksum] } }, pauses: [0, 1],
      fetch: async (url) => { asked.push(url); return answer(asked.length); },
    });
    return { own, asked };
  };
  fs.mkdirSync(path.join(dir, "programs", "codex-1.0.0"), { recursive: true });
  const first = make(good, (attempt) => (attempt === 1 ? new Response("", { status: 503 }) : new Response(archive)));
  const [a, b] = await Promise.all([first.own.ensure(), first.own.ensure()]);
  assert.equal(a, b);
  assert.equal(first.asked.length, 2);
  assert.equal(first.asked[0], "https://registry.npmjs.org/@openai/codex/-/codex-1.2.3-test.tgz");
  assert.equal(spawnSync(a, { encoding: "utf8" }).stdout, "codex\n");
  assert.deepEqual(fs.readdirSync(path.join(dir, "programs")), ["codex-1.2.3"]);
  const wrong = make("AAAA", () => new Response(archive), "other");
  await assert.rejects(wrong.own.ensure(), { code: "provider_error" });
  assert.deepEqual(fs.readdirSync(path.join(dir, "other")), []);
  await assert.rejects(make(good, () => { throw new Error("offline"); }, "third").own.ensure(), { code: "provider_busy" });
  const interrupted = make(good, attempt => attempt > 2 ? new Response(archive) : new Response(new ReadableStream({
    start(controller) { controller.enqueue(archive.subarray(0, 40)); },
    pull(controller) { controller.error(Object.assign(new Error(), { code: "ENETUNREACH" })); },
  })), "retry").own;
  const driver = new RealChatGPT({ paths: locate({ CONSENS_HOME: tempDir(t) }), program: interrupted });
  driver.account.signIn = t.mock.fn();
  const plans = new Providers({ paths: driver.paths, drivers: { chatgpt: driver } });
  plans.allowed = ["chatgpt"];
  await plans.login();
  assert.equal(driver.account.signIn.mock.callCount(), 0);
  assert.deepEqual(fs.readdirSync(interrupted.dir), []);
  assert.equal(plans.states.chatgpt.detail, "network_unreachable");
  await plans.login();
  assert.equal(driver.account.signIn.mock.callCount(), 1);
  assert.deepEqual(fs.readdirSync(interrupted.dir), ["codex-1.2.3"]);
});

test("the computer stays awake once for all answers and only while there is one", () => {
  const started = [];
  const start = (program, args) => {
    const child = Object.assign(new EventEmitter(), { program, args, killed: false, kill() { this.killed = true; }, stdin: Object.assign(new EventEmitter(), { end() {} }) });
    started.push(child);
    return child;
  };
  for (const platform of ["darwin", "linux", "win32"]) {
    started.length = 0;
    const awake = new Awake({ platform, start, later: 0 });
    const [one, two] = [awake.hold(), awake.hold()];
    one();
    one();
    assert.deepEqual([started.length, started[0].killed], [1, false]);
    two();
    assert.equal(started[0].killed, true);
    awake.hold();
    assert.equal(started.length, 2);
  }
});

test("a look finds a sign-in made in the terminal, asks nothing in vain, and a used-up plan frees itself", async (t) => {
  let mark = "1";
  let found = { state: "signed_out", detail: "signed_out", account: "", plan: "", models: [], usage: [] };
  let looks = 0;
  const driver = { look: async () => { looks += 1; return found; }, marks: () => mark };
  const states = [];
  const providers = new Providers({ drivers: { claude: driver, chatgpt: { look: async () => ({ ...found, state: "absent" }), marks: () => "" } }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  providers.onChange = () => states.push(providers.states.claude.state);
  providers.allowed = ["claude"];
  await providers.refresh();
  const before = looks;
  await providers.seen();
  assert.equal(looks, before);
  mark = "2";
  found = { ...found, state: "ready", detail: "", models: [{ id: "opus", label: "Opus" }] };
  providers.looked.claude -= 11_000;
  await providers.seen("claude");
  assert.equal(providers.states.claude.state, "ready");
  providers.looked.claude -= 60_000;
  await providers.seen("claude");
  assert.equal(looks, before + 1);
  assert.equal(providers.refusal("claude", "opus"), null);
  assert.equal(providers.refusal("claude", "other"), "model_unavailable");
  assert.equal(providers.refusal("chatgpt", "x"), "not_eligible");
  providers.outcome("claude", { k: "failed", code: "limit_reached", resets_at: Date.now() / 1000 + 0.05 });
  assert.equal(providers.states.claude.state, "limited");
  await until(() => providers.states.claude.state === "ready");
  assert.equal(looks, before + 1);
});

test("an answer that began before the plan was used up does not say it is free again", async (t) => {
  const { app, server } = await computer(t, { pace: 20 });
  const state = () => app.providers.states.claude.state;
  const slow = server.request("POST", "/agent", question(await newChat(server), "slow"));
  await until(() => slow.text().includes("Hello"));
  await server.ask("POST", "/agent", question(await newChat(server), "limit"));
  assert.equal(state(), "limited");
  assert.equal((await slow.finish()).frames.at(-1).type, "final");
  assert.equal(state(), "limited");
  await app.providers.refresh();
  assert.equal(state(), "limited");
  await server.ask("POST", "/agent", question(await newChat(server), "hi"));
  assert.equal(state(), "ready");
});

test("a plan that is used up while the person presses Stop is asked nothing more, not even by one that was just opening", async (t) => {
  const { app, server, drivers } = await computer(t);
  const [stopped, second] = [await newChat(server), await newChat(server)];
  const open = drivers.claude.open.bind(drivers.claude);
  let ready;
  drivers.claude.open = async (options) => {
    if (options.chat === second) await new Promise((resolve) => { ready = resolve; });
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = async (...args) => ({ ...await ask(...args), code: "limit_reached", resets_at: 1_900_000_000 });
    return session;
  };
  const asked = question(stopped, "hush");
  const first = server.request("POST", "/agent", asked);
  await until(() => first.text().includes("Hello"));
  const opening = server.request("POST", "/agent", question(second, "hi"));
  await until(() => ready);
  await server.ask("POST", `/agent/chats/${stopped}/requests/${asked.client_request_id}/stop`, {});
  assert.equal((await first.finish()).frames.at(-1).data.code, "cancelled");
  assert.equal(app.providers.states.claude.state, "limited");
  ready();
  const { data } = (await opening.finish()).frames.at(-1);
  assert.deepEqual([data.code, data.resets_at], ["limit_reached", "2030-03-17T17:46:40.000Z"]);
  assert.ok(!opening.text().includes("event: started"));
  assert.equal(drivers.claude.log.length, 1);
});

test("Claude Code says that the plan is used up, and a Stop does not hide it", posix, async (t) => {
  for (const deaf of [false, true]) {
    const session = claude(t, program(t, "claude", { deaf }));
    const emit = collect();
    const answer = session.ask("hang limit", emit);
    await until(() => emit.text());
    session.stop();
    // One that does not listen is ended.
    if (deaf) session.close();
    assert.deepEqual(await answer, { k: "failed", code: "limit_reached", session: "s-1", resets_at: 1900000000 });
    assert.deepEqual(emit.events.filter(({ k }) => k === "spent"), [{ k: "spent", resets_at: 1900000000 }], "at once");
  }
});

test("Codex says that the plan is used up, and a Stop does not hide it", () => {
  const said = [];
  for (const codexErrorInfo of ["usageLimitExceeded", "serverOverloaded"]) {
    const turn = new ChatGPTTurn({ workspace: "", emit: ({ k }) => said.push(k), finish: ({ code }) => said.push(code), thread: "t", model: "gpt-test" });
    turn.stopping = true;
    for (const willRetry of [true, false]) turn.notification("error", { threadId: "t", willRetry, error: { codexErrorInfo } });
    turn.notification("turn/completed", { threadId: "t", turn: { status: "interrupted" } });
  }
  assert.deepEqual(said, ["spent", "limit_reached", "cancelled"]);
});

test("with a chat go only the sessions of it that were written down, also in its own folder", (t) => {
  const home = tempDir(t);
  const records = path.join(home, ".claude", "projects");
  const [ours, theirs, codex] = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-${"1".repeat(12)}`);
  const make = (name, ...ids) => { const dir = path.join(records, name); fs.mkdirSync(dir, { recursive: true }); for (const id of ids) fs.writeFileSync(path.join(dir, `${id}.jsonl`), "{}"); };
  make("-u-consens-Chat-0a1b2c3d", ours, theirs, codex);
  make("-u-consens-Plan-0a1b2c3d", ours);
  make("-u-project");
  // Its helpers wrote something, and its own record is gone.
  fs.rmSync(path.join(records, "-u-consens-Plan-0a1b2c3d", `${ours}.jsonl`));
  for (const id of [ours, theirs]) fs.mkdirSync(path.join(records, id === ours ? "-u-consens-Plan-0a1b2c3d" : "-u-consens-Chat-0a1b2c3d", id, "subagents"), { recursive: true });
  const driver = new RealClaude({ paths: {} });
  const sessions = (origin) => [{ provider: "claude", id: ours, origin }, { provider: "chatgpt", id: codex, origin }];
  for (const name of ["Chat", "Plan"]) driver.forget(`/u/consens/${name}-0a1b2c3d`, sessions(`/u/consens/${name}-0a1b2c3d`), home);
  for (const folder of ["/u/project", "/u/../../x", ""]) driver.forget(folder, [], home);
  assert.deepEqual(fs.readdirSync(records).sort(), ["-u-consens-Chat-0a1b2c3d", "-u-project"], "an empty one of ours goes");
  assert.deepEqual(fs.readdirSync(path.join(records, "-u-consens-Chat-0a1b2c3d")).sort(), [theirs, `${theirs}.jsonl`, `${codex}.jsonl`]);
});

test("a new ChatGPT chat inherits the model list, and a lost sign-in stops it before it starts", posix, async (t) => {
  const fake = program(t, "codex");
  const paths = locate({ CONSENS_HOME: path.join(fake.dir, "home") });
  const driver = new RealChatGPT({ paths, program: { ensure: async () => fake.command }, tokenCommand: ["/node"], openPage: async () => {} });
  const open = (chat) => driver.open({ ...fake, model: "gpt-test", effort: "low", commands: false, instructions: "", home: path.join(fake.dir, chat) });
  await assert.rejects(open("a"), { code: "signed_out" });
  writeJson(path.join(paths.chatgpt, "active.json"), { account: "0".repeat(16) });
  writeJson(path.join(paths.chatgpt, `${"0".repeat(16)}.json`), { client_id: "c", access_token: "x", refresh_token: "r", expires_at: Date.now() / 1000 + 9000, scopes: [PLAN_SCOPE] });
  for (const chat of ["a", "b", "c"]) {
    if (chat === "c") driver.account.save({ client_id: "another", access_token: "y", refresh_token: "s", expires_at: Date.now() / 1000 + 9000, scopes: [PLAN_SCOPE] });
    const session = await open(chat);
    assert.equal((await session.ask("hi", collect())).k, "done");
    session.close();
  }
  assert.deepEqual(fake.said().filter((line) => "cached" in line).map((line) => line.cached), [false, true, false]);
});

test("Claude Code's session is known before its answer ends", () => {
  const seen = [];
  const turn = new ClaudeTurn({ workspace: "/u/shop", emit: (event) => seen.push(event), finish: () => {} });
  turn.message({ type: "system", subtype: "init", session_id: "s-1", model: "m" });
  assert.deepEqual(seen, [{ k: "session", id: "s-1" }]);
});

test("the rules name a place as Claude Code does on each system", () => {
  assert.equal(rulePath("/Users/x/a b", "darwin"), "//Users/x/a b");
  assert.equal(rulePath("C:\\Users\\x\\shop", "win32"), "//c/Users/x/shop");
  assert.equal(rulePath("\\Users\\x", "win32"), "//Users/x");
});

test("a search of ChatGPT is seen as soon as it begins, and at its end with every query", () => {
  const seen = [];
  const turn = new ChatGPTTurn({ workspace: "/w", emit: (event) => seen.push(event), finish() {} });
  const say = (method, item) => turn.notification(method, { item: { type: "webSearch", id: "s1", ...item } });
  say("item/started", { query: "", action: { type: "other" } });
  say("item/completed", { query: "cards ...", action: { type: "search", query: null, queries: ["cards", "envelopes"] }, results: [{ type: "text_result", url: "https://example.org/a", title: "A" }] });
  assert.deepEqual(seen.map(({ name, state, query, queries, sources }) => [name, state, query, queries, sources.length]),
    [["search", "running", "", undefined, 0], ["search", "succeeded", "cards", ["cards", "envelopes"], 1]]);
  say("item/completed", { id: "s2", query: "x", action: { type: "openPage", url: "https://example.org/b" } });
  assert.deepEqual([seen.at(-1).name, seen.at(-1).url], ["fetch", "https://example.org/b"]);
});

test("another account: asked for while the last one is still signed out, the page opens after that", async (t) => {
  const steps = [];
  let left;
  const driver = {
    marks: () => "x",
    look: async () => ({ state: "ready", detail: "", plan: "", usage: [], models: [], account: "b@example.com" }),
    login: async (tell) => { steps.push("page"); tell("signing_in"); },
    logout: () => new Promise((resolve) => { left = () => { steps.push("left"); resolve(true); }; }),
  };
  const providers = new Providers({ drivers: { claude: driver, chatgpt: driver }, paths: { usage: path.join(tempDir(t), "usage.json") } });
  t.after(() => providers.stop());
  providers.allowed = ["chatgpt"];
  providers.states.chatgpt.state = "ready";
  const out = providers.logout();
  const next = providers.login();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(steps, []);
  left();
  await Promise.all([out, next]);
  assert.deepEqual(steps, ["left", "page"]);
  assert.equal(providers.states.chatgpt.state, "ready");
  assert.equal(providers.states.chatgpt.account, "b@example.com");
});

test("a late status cannot replace the saved models or count as a switch after logout and return", async (t) => {
  const slow = Promise.withResolvers();
  const ready = (owner, model) => ({ state: "ready", owner, models: [{ id: model }] });
  const driver = { marks: () => "same", look: async () => ready("a", "first"), logout: async () => true };
  const providers = new Providers({ drivers: { claude: driver, chatgpt: driver }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  await providers.look("chatgpt");
  const before = providers.now();
  driver.look = () => slow.promise;
  const old = providers.refresh("chatgpt");
  await providers.logout();
  driver.look = async () => ready("a", "current");
  await providers.look("chatgpt");
  const after = providers.now();
  driver.look = async () => ready("b", "wrong");
  slow.resolve(ready("a", "old"));
  await old;
  assert.equal(providers.same("chatgpt", before), "?");
  assert.equal(providers.same("chatgpt", after), "a");
  assert.deepEqual(providers.now(), after);
  assert.deepEqual(providers.states.chatgpt.models, [{ id: "current" }]);
});

test("a late login progress callback or failure cannot replace the next sign-in", async (t) => {
  const pending = Promise.withResolvers();
  let progress;
  const driver = {
    marks: () => "same", logout: async () => true,
    login: async (tell) => { progress = tell; tell("installing"); await pending.promise; },
    look: async () => ({ state: "ready", owner: "b", models: [] }),
  };
  const providers = new Providers({ drivers: { chatgpt: driver }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  providers.allowed = ["chatgpt"];
  const old = providers.login();
  await until(() => progress);
  await providers.logout();
  driver.login = async (tell) => { tell("signing_in"); };
  await providers.login();
  progress("signing_in");
  assert.equal(providers.states.chatgpt.state, "ready");
  pending.reject(new Error("late"));
  await old;
  assert.equal(providers.states.chatgpt.state, "ready");
  assert.equal(providers.account("chatgpt"), "b");
});

test("a new sign-in can refresh while a stale look is still pending, and only the latest models appear", async (t) => {
  let mark = 0;
  const replies = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
  const driver = { marks: () => mark, look: () => replies[mark].promise };
  const providers = new Providers({ drivers: { claude: driver }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  const first = providers.refresh("claude");
  mark += 1;
  const second = providers.refresh("claude");
  mark += 1;
  const third = providers.refresh("claude");
  replies[1].resolve({ state: "ready", owner: "b", models: [{ id: "middle" }] });
  await second;
  assert.equal(providers.states.claude.state, "absent");
  replies[2].resolve({ state: "ready", owner: "a", models: [{ id: "current" }] });
  await third;
  replies[0].resolve({ state: "ready", owner: "a", models: [{ id: "old" }] });
  await first;
  assert.deepEqual(providers.states.claude.models, [{ id: "current" }]);
});

test("a suspended provider cancels only the pending sign-in and checks the account again on return", async t => {
  const pending = Promise.withResolvers();
  let progress;
  const driver = {
    marks: () => "same", cancelLogin: t.mock.fn(),
    login: async tell => { progress = tell; tell("signing_in"); await pending.promise; },
    look: async () => ({ state: "ready", owner: "current", models: [] }),
  };
  const providers = new Providers({ drivers: { chatgpt: driver }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  providers.restrict(["chatgpt"]);
  const old = providers.login();
  await until(() => progress);
  providers.restrict([]);
  assert.equal(driver.cancelLogin.mock.callCount(), 1);
  providers.restrict(["chatgpt"]);
  await providers.looking.chatgpt;
  assert.equal(progress("signing_in"), false);
  pending.reject(new Error("cancelled"));
  await old;
  assert.equal(providers.shown().chatgpt.state, "ready");
  assert.equal(providers.account("chatgpt"), "current");
});

test("cancelling a quota request on a shared Claude session leaves that session intact", posix, async t => {
  const fake = program(t, "claude");
  const session = claude(t, fake);
  await session.checked;
  const controller = new AbortController();
  const driver = new RealClaude({ paths: locate({ CONSENS_HOME: tempDir(t) }) });
  const pending = driver.usage(session, "owner", controller.signal);
  await until(() => fs.existsSync(path.join(fake.bin, "usage.jsonl")));
  controller.abort();
  assert.equal(session.replies.size, 0);
  assert.equal(await pending, null);
  assert.equal(session.alive, true);
  assert.equal((await session.ask("hi", collect())).k, "done");
});

test("a live finding can reach a running Codex command without waiting for another one", async () => {
  const session = Object.create(ChatGPTSession.prototype);
  const receipts = [], requests = [];
  session.thread = "thread";
  const turn = { id: "answer", atWork: false, hints(handoff) { handoff(ok => receipts.push(ok)); return "[note]"; } };
  session.turn = turn;
  session.request = async (method, body) => {
    requests.push([method, body]);
    if (requests.length === 1) throw new Error("refused");
  };
  session.offerHints();
  assert.deepEqual(requests, [], "between commands the answer is left alone");
  turn.atWork = true;
  session.offerHints();
  await Promise.resolve();
  assert.deepEqual(receipts, [false]);
  session.offerHints();
  await Promise.resolve();
  assert.deepEqual(receipts, [false, true]);
  assert.equal(requests[1][0], "turn/steer");
  assert.equal(requests[1][1].expectedTurnId, turn.id);
  assert.equal(requests[1][1].additionalContext.consens_reviewers.value, "[note]");
  session.offerHints();
  session.turn = null;
  await Promise.resolve();
  assert.deepEqual(receipts, [false, true, false], "a late reply cannot confirm live delivery");
});

test("Claude confirms a finding only when its tool response went out", async () => {
  const session = Object.create(ClaudeSession.prototype), receipts = [];
  const input = { tool_name: "Bash" };
  session.turn = { tasks: { behind() {} }, hints(register) { register(ok => receipts.push(ok)); return "[note]"; } };
  for (const sent of [false, true]) {
    session.lines = { send: () => sent };
    await session.permit({ request_id: "r", request: { subtype: "hook_callback", callback_id: "PostToolUse", input } });
  }
  assert.deepEqual(receipts, [false, true]);
});

test("Claude stops a read-only helper if its actual tools or permission mode allow more", () => {
  const init = { type: "system", subtype: "init", permissionMode: "default", tools: ["Read", "WebSearch", "AskUserQuestion"], mcp_servers: [] };
  for (const change of [{ tools: ["Read", "Bash"] }, { permissionMode: "bypassPermissions" }, { mcp_servers: [{ name: "extra" }] }, {}]) {
    const seen = [];
    const session = {
      access: "read", lines: { kill: signal => seen.push(signal) },
      turn: { fail: code => seen.push(code), message: event => seen.push(event.subtype) },
    };
    ClaudeSession.prototype.receive.call(session, { ...init, ...change });
    assert.deepEqual(seen, Object.keys(change).length ? ["SIGKILL", "sandbox_unavailable"] : ["init"]);
  }
});

test("version evidence: a redirect is provisional and never changes the original choice", () => {
  const settings = { model: "opus", model_id: "plan:claude:opus", label: "Claude Opus 5.6", selection: { model_id: "plan:claude:opus" } };
  const writer = new Writer({ turn: { id: "t", agent_settings: settings, agent_activity: [] }, record() {} });
  const turn = new ClaudeTurn({ emit: event => writer.handle(event), finish() {} });
  const reply = model => {
    turn.stream({ type: "message_start", message: { model } });
    turn.stream({ type: "content_block_delta", delta: { type: "text_delta", text: "OK" } });
  };
  const redirect = () => turn.message({ type: "system", subtype: "model_fallback", original_model: "claude-opus-5-6", fallback_model: "claude-opus-5-4" });
  reply("claude-opus-5-5");
  turn.answer.setAside();
  redirect();
  reply("claude-opus-5-7");
  assert.equal(settings.rerouted.to, "Claude Opus 5.7");
  assert.equal(settings.selection.label, "Claude Opus 5.6");
  assert.equal(settings.label, "Claude Opus 5.7");
  assert.equal(settings.answered_model, "claude-opus-5-7");
  redirect();
  reply("claude-opus-5-7");
  assert.equal(settings.rerouted.to, "Claude Opus 5.7");
});

test("version evidence: the context belongs to the selected model only", () => {
  const settings = { model: "sonnet[1m]", label: "Claude Sonnet 5.6 1M" };
  const writer = new Writer({ turn: { id: "t", agent_settings: settings, agent_activity: [] }, record() {} });
  writer.handle({ k: "model", model: "claude-haiku-5-5" });
  assert.equal(settings.label, "Claude Haiku 5.5");
  settings.selection = { label: "Claude Sonnet 5.6 1M" };
  writer.handle({ k: "model", model: "claude-sonnet-5-7" });
  assert.equal(settings.label, "Claude Sonnet 5.7");
});

for (const [value, displayName, expected] of [
  ["opus", "Opus 5.6 (recommended)", "Claude Opus 5.6"],
  ["sonnet", "Claude 3.5 Sonnet", "Claude Sonnet 3.5"],
  ["opus", "Opus 5.6 (1M context)", "Claude Opus 5.6 1M"],
  ["claude-opus-5-6", "Opus 5.6 (1M context)", "Claude Opus 5.6 1M"],
]) test("version evidence: " + value + " " + displayName, () => {
  assert.equal(claudeModels([{ value, displayName }])[0].label, expected);
});

test("version evidence: another sign-in cannot lend Claude its models", posix, async t => {
  const fake = program(t, "claude");
  const driver = new RealClaude({ paths: locate({ CONSENS_HOME: tempDir(t) }), find: async () => ({ command: fake.command }) });
  driver.accounts.seal = async () => "one";
  fake.set({ account: { subscriptionType: "Claude Max", email: "someone-else@example.com" } });
  const mixed = await driver.look();
  assert.equal(mixed.models.length, 0);
  assert.notEqual(mixed.state, "ready");
});

test("version evidence: a sign-in changing during a nameless initialization invalidates the list", posix, async t => {
  const fake = program(t, "claude");
  const driver = new RealClaude({ paths: locate({ CONSENS_HOME: tempDir(t) }), find: async () => ({ command: fake.command }) });
  let seals = 0;
  driver.accounts.seal = async () => ++seals <= 2 ? "one" : "two";
  assert.equal((await driver.look()).models.length, 0);
});

test("version evidence: a stale list cannot match an imported release", t => {
  const providers = new Providers({ drivers: { claude: {} }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  Object.assign(providers.states.claude, { models_stale: true, models: claudeModels([{ value: "opus", resolvedModel: "claude-opus-5-6" }]) });
  assert.equal(providers.entry("claude", "claude-opus-5-6"), "");
});

test("version evidence: without a local seal, verify the unmasked account again", posix, async t => {
  const fake = program(t, "claude");
  const driver = new RealClaude({ paths: locate({ CONSENS_HOME: tempDir(t) }), find: async () => ({ command: fake.command }) });
  driver.accounts.seal = async () => "";
  const owners = ["one", "one", "one", "two"];
  driver.accounts.ask = async () => ({ state: "ready", plan: "max", owner: owners.shift(), account: "a…a@example.com" });
  assert.ok((await driver.look()).models.length);
  assert.equal((await driver.look()).models.length, 0);
});

test("answer evidence: another message cannot borrow a tool's model, or init's", () => {
  const settings = { model: "opus", label: "Claude Opus 5.6", selection: {} };
  const writer = new Writer({ turn: { id: "t", agent_settings: settings, agent_activity: [] }, record() {} });
  let done;
  const turn = new ClaudeTurn({ emit: event => writer.handle(event), finish: result => { done = result; } });
  turn.message({ type: "system", subtype: "init", model: "claude-opus-5-6" });
  turn.stream({ type: "message_start", message: { id: "tool", model: "claude-opus-5-7" } });
  turn.message({ type: "assistant", message: { id: "tool", content: [] } });
  assert.ok(!settings.answered_model);
  turn.message({ type: "assistant", message: { id: "last", content: [{ type: "text", text: "OK" }] } });
  turn.message({ type: "result", subtype: "success", result: "OK" });
  assert.equal(done.k, "done");
  assert.ok(!done.model);
  assert.ok(!settings.answered_model);
  assert.equal(settings.label, "Claude Opus");
  assert.equal(settings.selection.label, "Claude Opus 5.6");
});

test("answer evidence: same email, Max and Pro cannot share a model list", posix, async t => {
  const fake = program(t, "claude");
  const driver = new RealClaude({ paths: locate({ CONSENS_HOME: tempDir(t) }), find: async () => ({ command: fake.command }) });
  driver.accounts.seal = async () => "one";
  const set = subscriptionType => fake.set({ account: { subscriptionType, email: "someone@example.com" } });
  set("Claude Max");
  assert.ok((await driver.look()).models.length);
  set("Claude Pro");
  const mixed = await driver.look();
  assert.equal(mixed.models.length, 0);
  assert.notEqual(mixed.state, "ready");
});

test("answer evidence: no cached Max release after a move to Pro", async t => {
  let found = { state: "ready", plan: "max", owner: "one", account: "same", models: [{ id: "opus", label: "Claude Opus 5.6" }] };
  const driver = { look: async () => found, marks: () => "" };
  const providers = new Providers({ drivers: { claude: driver }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  providers.allowed = ["claude"];
  await providers.refresh("claude");
  assert.ok(providers.states.claude.models.length);
  found = { ...found, plan: "pro", models: [], detail: "models_unavailable" };
  await providers.refresh("claude");
  assert.equal(providers.states.claude.models.length, 0);
});

test("answer evidence: init alone is not proof even if no message was streamed", () => {
  let done;
  const turn = new ClaudeTurn({ emit() {}, finish: result => { done = result; } });
  turn.message({ type: "system", subtype: "init", model: "claude-opus-5-6" });
  turn.message({ type: "result", subtype: "success", result: "OK" });
  assert.equal(done.model, "");
});

test("a bare final result never credits a tool", posix, async t => {
  const events = collect();
  const result = await claude(t, program(t, "claude")).ask("recorded toolonly", events);
  assert.deepEqual([result.k, result.text, result.model], ["done", "OK", ""]);
});

test("a redirect without an answer remains unconfirmed", () => {
  const settings = { model: "opus", model_id: "plan:claude:opus", label: "Claude Opus 5.6", selection: {} };
  const writer = new Writer({ turn: { id: "t", agent_settings: settings, agent_activity: [] }, record() {} });
  writer.handle({ k: "rerouted", from: "claude-opus-5-6", to: "claude-opus-5-4", why: "unavailable" });
  assert.deepEqual([settings.label, settings.rerouted?.to], ["Claude Opus", undefined]);
});

test("a missing account on initialize alone does not mean signed out", posix, async t => {
  const fake = program(t, "claude", { account: {} });
  const driver = new RealClaude({ paths: locate({ CONSENS_HOME: tempDir(t) }), find: async () => ({ command: fake.command }) });
  driver.accounts.seal = async () => "one";
  const found = await driver.look();
  assert.notEqual(found.state, "signed_out");
  assert.deepEqual(found.models, []);
});

test("a confirmed reply with the same name as the choice still reaches the page", () => {
  const settings = { model: "opus", model_id: "plan:claude:opus", label: "Claude Opus 5.6", selection: {} };
  const frames = [];
  const writer = new Writer({ turn: { id: "t", agent_settings: settings, agent_activity: [] }, record: (_, frame) => frames.push(frame) });
  writer.handle({ k: "model", model: "claude-opus-5-6" });
  assert.equal(frames[0].settings.answered_model, "claude-opus-5-6");
});

for (const [first, second, label, modelChoice = "opus"] of [
  ["claude-opus-5-6", "claude-opus-5-7", "Claude Opus"],
  ["claude-opus-5-6", "claude-haiku-5-5", "Claude"],
  ["claude-haiku-5-5", "claude-haiku-5-6", "Claude Haiku", "opus[1m]"],
  ["", "claude-opus-5-7", "Claude Opus"],
  ["claude-opus-5-6", "claude-opus-5-6", "Claude Opus 5.6"],
]) test("joined live text from " + first + " and " + second, () => {
  const settings = { model_id: "plan:claude:" + modelChoice, model: modelChoice, label: "Claude Opus 5.6", selection: {} };
  const writer = new Writer({ turn: { id: "t", agent_settings: settings, agent_activity: [], assistant_response: "" }, record() {} });
  let result;
  const turn = new ClaudeTurn({ emit: event => writer.handle(event), finish: end => { result = end; } });
  for (const [id, model] of [["one", first], ["two", second]]) {
    turn.stream({ type: "message_start", message: { id, model } });
    turn.stream({ type: "content_block_delta", delta: { type: "text_delta", text: id } });
    turn.message({ type: "assistant", message: { id, model, content: [{ type: "text", text: id }] } });
  }
  turn.message({ type: "result", subtype: "success", result: "two" });
  assert.equal(result.text, "onetwo");
  assert.deepEqual([settings.label, answerLabel(settings), settings.answered_model || "", result.model], [label, label, first === second ? first : "", first === second ? first : ""]);
});

test("joined live text ignores an entirely clipped message, even if its words match the end", () => {
  let result;
  const turn = new ClaudeTurn({ emit() {}, finish: end => { result = end; } });
  for (const [model, text] of [["claude-opus-5-6", "x".repeat(200000)], ["claude-opus-5-7", "x"]]) {
    turn.stream({ type: "message_start", message: { id: model, model } });
    turn.stream({ type: "content_block_delta", delta: { type: "text_delta", text } });
    turn.message({ type: "assistant", message: { id: model, model, content: [{ type: "text", text }] } });
  }
  turn.message({ type: "result", subtype: "success", result: "x" });
  assert.equal(result.text.length, 200000);
  assert.equal(result.model, "claude-opus-5-6");
});

test("joined live text cannot inherit a version across a redirect", () => {
  let result;
  const turn = new ClaudeTurn({ emit() {}, finish: end => { result = end; } });
  for (const model of ["claude-opus-5-6", "claude-opus-5-7"]) {
    if (model.endsWith("7")) turn.message({ type: "system", subtype: "model_fallback", original_model: "claude-opus-5-6", fallback_model: model });
    turn.stream({ type: "message_start", message: { model } });
    turn.stream({ type: "content_block_delta", delta: { type: "text_delta", text: "OK" } });
  }
  turn.message({ type: "result", subtype: "success", result: "OK" });
  assert.deepEqual([result.text, result.model], ["OKOK", ""]);
});

test("joined review text needs evidence for the entire verdict", () => {
  let result;
  const turn = new ClaudeTurn({ review: true, emit() {}, finish: end => { result = end; } });
  for (const [model, text] of [["claude-opus-5-6", "Check. "], ["claude-opus-5-7", "OK"]]) {
    turn.message({ type: "assistant", message: { id: "verdict", model, content: [{ type: "text", text }] } });
  }
  turn.message({ type: "result", subtype: "success", result: "OK" });
  assert.deepEqual([result.text, result.model], ["Check. OK", ""]);
});
