/** A message while a command runs: the command goes on behind the answer, and nothing of it is lost or left over. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Behind, inFront } from "../../connect/behind.mjs";
import { LONGEST_COMMAND } from "../../connect/policy.mjs";
import { ClaudeSession, ClaudeTurn } from "../../connect/providers/claude.mjs";
import { tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

function claude(t, behaviour = {}, more = {}) {
  const dir = tempDir(t);
  fs.copyFileSync("tests/connect/fake_claude.mjs", path.join(dir, "claude.mjs"));
  fs.writeFileSync(path.join(dir, "fake.json"), JSON.stringify(behaviour));
  const command = path.join(dir, "claude");
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, "claude.mjs")}" "$@"\n`, { mode: 0o755 });
  const workspace = path.join(dir, "work");
  fs.mkdirSync(workspace);
  const session = new ClaudeSession({ command, workspace, tmp: path.join(dir, "tmp"), model: "opus", commands: "contained", ...more });
  t.after(() => session.close());
  const events = [];
  const lines = (name) => { try { return fs.readFileSync(path.join(dir, name), "utf8").trim().split("\n").map((line) => JSON.parse(line)); } catch { return []; } };
  return { session, events, emit: (event) => events.push({ ...event, at: Date.now() }), moves: () => lines("moves.jsonl").map(({ subtype }) => subtype), seen: () => lines("seen.jsonl")[0],
    steps: () => events.filter((event) => event.k === "tool" && event.id === "c-1").map(({ state, behind, exit_code: code }) => [state, behind, code]) };
}

const begun = (events) => until(() => events.some((event) => event.k === "tool"));

test("a message is read while the command runs on, and the answer ends with what became of it", posix, async (t) => {
  const { session, events, emit, moves, steps } = claude(t);
  const answer = session.ask("build", emit);
  await begun(events);
  assert.equal(await session.note("n1", "make it blue", { personal: true }), true);
  assert.deepEqual(await answer, { k: "done", text: "Blue it is.\n\nBuilt.", model: "claude-opus-5-6", session: "s-1" });
  assert.deepEqual(moves(), ["background_tasks"]);
  assert.deepEqual(steps(), [["running", undefined, undefined], ["running", true, undefined], ["succeeded", false, 0]]);
  const order = events.filter(({ k }) => ["note", "text", "aside"].includes(k)).map(({ k, text }) => [k, text]);
  assert.deepEqual(order, [["note", "make it blue"], ["text", "Blue it is."], ["text", "\n\n"], ["text", "Built."]]);
  assert.ok(session.alive, "what goes on by itself belongs to this answer");
  assert.equal((await session.ask("hi", emit)).text, "hello");
});

test("Claude reads a worker report without moving a command or cancelling the following call", posix, async (t) => {
  const { session, emit, events, moves } = claude(t);
  const answer = session.ask("two build", emit);
  await begun(events);
  assert.equal(await session.note("report", "The tests passed. Anything else?"), true);
  assert.equal((await answer).text, "Built at once.");
  assert.deepEqual(moves(), []);
  assert.equal(events.filter(({ k, id }) => k === "tool" && id === "c-2").at(-1).state, "succeeded");
  assert.deepEqual(events.filter(({ k }) => k === "note").map(({ id }) => id), ["report"]);
});

test("only the person's own waiting time counts towards Claude's three seconds", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const turn = new ClaudeTurn({ workspace: "/chat", emit() {}, finish() {} });
  t.after(() => turn.behind.close());
  const tool = "mcp__consens__list_chats";
  for (const id of ["first", "report", "fresh", "due", "read"]) turn.behind.called(id, tool, {}, "batch");
  turn.expect("initial");
  turn.expect("worker", { id: "n1", text: "Done?", personal: false, at: Date.now() });
  t.mock.timers.tick(3000);
  assert.equal(await turn.behind.refused("report", tool), "");
  turn.expect("person", { id: "n2", text: "Wait.", personal: true, at: Date.now() });
  t.mock.timers.tick(2999);
  assert.equal(await turn.behind.refused("fresh", tool), "");
  t.mock.timers.tick(1);
  assert.match(await turn.behind.refused("due", tool), /the person wrote to you/);
  turn.user({ uuid: "person" });
  assert.equal(await turn.behind.refused("read", tool), "");
});

test("a question Claude has read can still get a reply before its next long command finishes", async (t) => {
  for (const kind of ["question", "answered", "helper", "direction", "thought", "withdrawn"]) {
    const moves = [], events = [];
    const turn = new ClaudeTurn({ workspace: tempDir(t), emit: event => events.push(event), finish() {},
      ask: async request => { moves.push(request); return { backgrounded: true }; } });
    t.after(() => turn.behind.close());
    const text = kind === "direction" ? "Use the blue one." : "Welche Häuser prüfst du?";
    turn.expect("one", { id: "n1", text, personal: kind !== "helper" });
    if (kind === "withdrawn") {
      turn.withdrawing++;
      turn.withdrawn("one", true);
    } else {
      turn.user({ uuid: "one" });
      assert.deepEqual(events[0], { k: "note", id: "n1", text });
    }
    const waiting = kind === "question" || kind === "thought";
    if (kind === "answered") turn.stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Haus A." } });
    if (kind === "thought") turn.stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Still looking" } });
    for (const id of ["cmd1", "cmd2"]) {
      turn.assistant({ message: { id, content: [{ type: "tool_use", id, name: "Bash", input: { command: "sleep 30" } }] } });
      turn.system({ subtype: "task_started", task_id: id, tool_use_id: id });
      if (waiting && id === "cmd1") {
        assert.deepEqual(moves, [{ subtype: "background_tasks", tool_use_id: id }], kind);
        turn.system({ subtype: "task_updated", task_id: id, patch: { is_backgrounded: true } });
      }
    }
    assert.equal(moves.length, waiting ? 1 : 0, kind);
  }
});

test("an answer the model had ended with is never lost to what comes after it", (t) => {
  const begin = () => {
    const events = [], turn = new ClaudeTurn({ workspace: tempDir(t), emit: (event) => events.push(event), finish: (event) => events.push(event) });
    t.after(() => turn.behind.close());
    const write = (text) => { turn.message({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } });
      turn.message({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } }); };
    return { events, turn, write, asides: () => events.filter(({ k }) => k === "aside") };
  };
  // A command behind it ends, and the model has one more sentence.
  const first = begin();
  first.write("Three errors are left.");
  first.turn.behind.unread = true;
  first.turn.message({ type: "result", subtype: "success" });
  first.write("The last command is over.");
  first.turn.behind.unread = false;
  first.turn.message({ type: "result", subtype: "success" });
  assert.equal(first.events.at(-1).text, "Three errors are left.\n\nThe last command is over.");
  assert.deepEqual(first.asides(), []);
  // It works on instead: the answer steps back, marked as one.
  const second = begin();
  second.write("Looking.");
  second.turn.answer.tool("c0", { name: "command" });
  second.write("Three errors are left.");
  second.turn.behind.unread = true;
  second.turn.message({ type: "result", subtype: "success" });
  second.turn.answer.tool("c1", { name: "command" });
  assert.deepEqual(second.asides(), [{ k: "aside", text: "Looking." }, { k: "aside", text: "Three errors are left.", ended: true }]);
  // A message came just as it ended.
  const third = begin();
  third.write("Three errors are left.");
  third.turn.expect("u1", { id: "n1", text: "And the tests?" });
  third.turn.message({ type: "result", subtype: "success" });
  assert.deepEqual(third.asides(), [{ k: "aside", text: "Three errors are left.", ended: true }]);
});

test("without a message a command stays where it is", posix, async (t) => {
  const { session, emit, moves, steps } = claude(t);
  assert.equal((await session.ask("build", emit)).text, "Built at once.");
  assert.deepEqual([moves(), steps().at(-1)], [[], ["succeeded", undefined, 0]]);
});

test("a command is at work until its time is over, and may ask for hours", () => {
  const behind = new Behind({ control() {}, emit() {} });
  assert.equal(behind.atWork, false);
  behind.called("c-1", "Bash", { command: "unity -batchmode", timeout: 9 * 3600_000 }, "m");
  const call = behind.calls.get("c-1");
  assert.equal(call.limit, LONGEST_COMMAND);
  assert.equal(behind.atWork, false, "nothing runs yet");
  Object.assign(call, { task: "t-1", since: Date.now() });
  assert.equal(behind.atWork, true);
  call.since -= LONGEST_COMMAND;
  assert.equal(behind.atWork, false);
});

test("Claude Code can show a command before it is able to move it", posix, async (t) => {
  const { session, events, emit, moves } = claude(t);
  const answer = session.ask("shy endless build", emit);
  await begun(events);
  await session.note("n1", "make it blue", { personal: true });
  await until(() => events.some(({ text }) => text === "Blue it is."), 3000);
  assert.deepEqual(moves(), ["background_tasks", "background_tasks"]);
  session.stop();
  assert.equal((await answer).code, "cancelled");
});

test("what ends while the model still speaks reaches it all the same", { ...posix, timeout: 10000 }, async (t) => {
  const { session, events, emit, steps } = claude(t);
  const answer = session.ask("build breaks during reply", emit);
  await begun(events);
  await session.note("n1", "make it blue", { personal: true });
  assert.equal((await answer).text, "Blue it is.\n\nBuilt.");
  assert.deepEqual(steps().at(-1), ["succeeded", false, 2], "a command that ran and failed is a finished step");
});

test("a command gets no more time than it had, and then the answer ends with what was said", posix, async (t) => {
  const { session, events, emit, moves, steps } = claude(t, {}, { commandLimit: 200 });
  const answer = session.ask("endless build", emit);
  await begun(events);
  await session.note("n1", "make it blue", { personal: true });
  assert.equal((await answer).text, "Blue it is.");
  assert.deepEqual([moves(), steps().at(-1)[0]], [["background_tasks", "stop_task"], "failed"]);
});

test("a Stop takes the command along", posix, async (t) => {
  const { session, events, emit, moves } = claude(t);
  const answer = session.ask("endless build", emit);
  await begun(events);
  await session.note("n1", "make it blue", { personal: true });
  await until(() => events.some(({ text }) => text === "Blue it is."));
  session.stop();
  assert.equal((await answer).code, "cancelled");
  await until(() => moves().includes("stop_task"));
  assert.ok(moves().indexOf("stop_task") > 0);
});

test("a command makes way also where the model asked for more in the same message, and what came after it does not begin", posix, async (t) => {
  const { session, events, emit, moves, steps } = claude(t);
  const answer = session.ask("two build", emit);
  await begun(events);
  await session.note("n1", "make it blue", { personal: true });
  assert.equal((await answer).text, "Blue it is.\n\nBuilt.");
  assert.deepEqual(moves(), ["background_tasks"]);
  assert.deepEqual(steps().at(-1), ["succeeded", false, 0]);
  assert.deepEqual(events.filter(({ k, id }) => k === "tool" && id === "c-2").map(({ state }) => state), ["running", "cancelled"]);
});

test("without a message every call of the step begins", posix, async (t) => {
  const { session, events, emit, moves } = claude(t);
  assert.equal((await session.ask("two build", emit)).text, "Built at once.");
  assert.deepEqual(moves(), []);
  assert.equal(events.filter(({ k, id }) => k === "tool" && id === "c-2").at(-1).state, "succeeded");
});

test("which calls are given back while a message waits", async (t) => {
  const open = (more) => {
    const behind = new Behind({ ask: async () => ({ backgrounded: true }), wanted: () => true, changed() {}, free() {}, ...more });
    t.after(() => behind.close());
    const call = (id, name, message = "m1") => behind.called(id, name, {}, message);
    const begins = (id) => behind.system({ subtype: "task_started", task_id: `t-${id}`, tool_use_id: id });
    return { behind, call, begins };
  };
  // A moved command: everything after it, also what is quick, for it may need the result. The model's next message is free again.
  const one = open();
  one.call("a", "Bash"); one.call("b", "Read"); one.call("c", "Bash");
  one.begins("a");
  assert.match(await one.behind.refused("b", "Read"), /command before this one/, "Claude Code asks before its word about the first one is here");
  one.behind.returned("a");
  assert.match(await one.behind.refused("c", "Bash"), /command before this one/, "also once that one is over");
  assert.deepEqual([one.behind.gaveBack("b"), one.behind.gaveBack("b"), one.behind.gaveBack("a")], [true, false, false]);
  one.call("d", "Bash", "m2"); one.call("e", "Bash", "m2");
  assert.deepEqual([await one.behind.refused("d", "Bash"), await one.behind.refused("e", "Bash")], ["", ""]);
  // A row of steps that cannot be moved: the next one is given back once the message has waited a while.
  let late = false;
  const row = open({ overdue: () => late });
  for (const id of ["p", "q", "r"]) row.call(id, "mcp__consens__act_on_page");
  row.call("w", "Write");
  assert.equal(await row.behind.refused("q", "mcp__consens__act_on_page"), "");
  late = true;
  assert.equal(await row.behind.refused("p", "mcp__consens__act_on_page"), "", "the first one of a message always begins");
  assert.match(await row.behind.refused("r", "mcp__consens__act_on_page"), /Read their message first/);
  assert.equal(await row.behind.refused("w", "Write"), "", "a written file is not worth writing twice");
  assert.equal(await row.behind.refused("unknown", "Bash"), "", "a call of a helper of its own");
  // Its time was up, and nobody wrote anything.
  const slow = open({ wanted: () => false });
  slow.call("a", "Bash"); slow.call("b", "Bash");
  slow.behind.system({ subtype: "task_started", task_id: "t-a", tool_use_id: "a", is_backgrounded: true });
  assert.equal(await slow.behind.refused("b", "Bash"), "");
});

test("one that does not know the request leaves everything as it was", posix, async (t) => {
  const { session, events, emit, moves } = claude(t, { old: true });
  const answer = session.ask("build", emit);
  await begun(events);
  await session.note("n1", "make it blue", { personal: true });
  assert.equal((await answer).text, "Built at once.");
  assert.deepEqual(moves(), ["background_tasks"]);
});

test("the model itself puts nothing into the background, and taking the wish away allows nothing", posix, async (t) => {
  assert.deepEqual(inFront({ command: "npm start", run_in_background: true }), { command: "npm start" });
  assert.equal(inFront({ command: "npm start" }), null);
  const { session, emit } = claude(t);
  await session.ask("hi", emit);
  const said = [];
  session.lines.send = (message) => said.push(message);
  const ask = (input) => session.permit({ request_id: "x", request: { subtype: "hook_callback", callback_id: "PreToolUse", input: { tool_name: "Bash", tool_input: input } } });
  await ask({ command: "npm start", run_in_background: true });
  await ask({ command: "ls" });
  assert.deepEqual(said.map(({ response }) => response.response), [{ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { command: "npm start" } } }, {}]);
});

test("before a command begins the program can hold it for a moment, and Claude Code hears nothing until then", posix, async (t) => {
  const { session, emit } = claude(t);
  const said = [];
  let go;
  await session.ask("hi", emit);
  session.turn = { waits: () => new Promise((resolve) => { go = resolve; }) };
  session.lines.send = (message) => said.push(message);
  const asked = session.permit({ request_id: "x", request: { subtype: "hook_callback", callback_id: "PreToolUse", input: { tool_name: "Bash", tool_input: { command: "npm test" } } } });
  await new Promise(setImmediate);
  assert.deepEqual(said, []);
  go();
  await asked;
  session.turn = null;
  assert.equal(said.length, 1);
});

test("no step of any kind begins before it is known what was in the folder", posix, async (t) => {
  const { session, emit } = claude(t);
  assert.equal(session.asksBeforeSteps, true);
  await session.ask("hi", emit);
  for (const [name, input] of [["Bash", { command: "npm test" }], ["Write", { file_path: "a.txt", content: "a" }], ["mcp__own__save", {}]]) {
    const said = [], noted = Promise.withResolvers();
    session.turn = { noted: () => noted.promise };
    session.lines.send = (message) => said.push(message);
    const asked = session.permit({ request_id: "x", request: { subtype: "hook_callback", callback_id: "PreToolUse", input: { tool_name: name, tool_input: input } } });
    await new Promise(setImmediate);
    assert.deepEqual(said, [], name);
    noted.resolve();
    await asked;
    assert.equal(said.length, 1);
  }
  session.turn = null;
});

test("a program that asks nobody before its steps says so", posix, async (t) => {
  for (const more of [{ review: true }, { mend: true }, { commands: "" }]) assert.equal(claude(t, {}, more).session.asksBeforeSteps, false);
});

test("only a chat that runs commands has them at all", posix, async (t) => {
  for (const [more, off] of [[{}, undefined], [{ commands: "" }, "1"], [{ review: true }, "1"]]) {
    const { session, emit, seen } = claude(t, {}, more);
    await session.ask("hi", emit);
    assert.equal(seen().env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, off);
  }
});

test("Claude gets a private reminder about requested previews at each image read, without sharing the file", posix, async t => {
  const { session, emit } = claude(t);
  await session.ask("hi", emit);
  const responses = [];
  session.lines.send = message => responses.push(message.response.response.hookSpecificOutput?.additionalContext);
  session.turn = { inspected() {}, tasks: { behind() {} }, hints: () => "Check the label" };
  const read = async (file, more = {}, event = "PostToolUse") => {
    await session.permit({ request_id: "r", request: { subtype: "hook_callback", callback_id: event,
      input: { tool_name: "Read", tool_input: { file_path: file }, ...more } } });
    return responses.at(-1);
  };
  for (const file of ["a.png", "private/another house.JPEG"]) {
    const hint = await read(file);
    assert.match(hint, /Check the label/);
    assert.match(hint, /!\[.*\]\(path\)/);
    assert.ok(!hint.includes(file));
  }
  assert.equal(await read("a.png", { agent_id: "helper" }), undefined);
  for (const hint of [await read("a.png", {}, "PostToolUseFailure"), await read("a.csv"), await read("a.png", {tool_name: "Write"})]) {
    assert.doesNotMatch(hint, /!\[/);
  }
  session.turn.inspected = null;
  assert.doesNotMatch(await read("a.png"), /!\[/);
  session.turn = null;
});
