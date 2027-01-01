/** What Claude Code and Codex say beside the answer itself, in the shapes the real programs were seen to say it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { modelName, Writer } from "../../connect/frames.mjs";
import { ClaudeTasks, planOf } from "../../connect/plan.mjs";
import { claudeEnd, claudeFault } from "../../connect/providers/faults.mjs";
import { ChatGPTSession, ChatGPTTurn, chatgptFailure } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession, contextOf } from "../../connect/providers/claude.mjs";
import { tempDir } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

function open(t, name, behaviour = {}, more = {}) {
  const dir = tempDir(t);
  const script = path.join(dir, `${name}.mjs`);
  fs.copyFileSync(`tests/connect/fake_${name}.mjs`, script);
  const command = path.join(dir, name);
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "fake.json"), JSON.stringify(behaviour));
  const workspace = path.join(dir, "work");
  fs.mkdirSync(workspace);
  const logged = [];
  const options = { command, workspace, tmp: path.join(dir, "tmp"), model: "opus", effort: "low", commands: false, log: (event, data) => logged.push({ event, ...data }), ...more };
  const session = name === "claude" ? new ClaudeSession(options) : new ChatGPTSession({ ...options, codexHome: path.join(dir, "home"), tokenCommand: ["/node"] });
  t.after(() => session.close());
  const ask = async (question) => {
    const events = [];
    const end = await session.ask(question, (event) => events.push(event));
    return { end, events, of: (kind) => events.filter(({ k }) => k === kind) };
  };
  return { ask, session, logged };
}

const states = (events) => events.map(({ state }) => state);

test("a Claude rate limit alone does not say that the plan is used up", () => {
  assert.equal(claudeFault({ error: "unknown", api_error_status: 429 }), "provider_busy");
  assert.equal(claudeFault({ error: "rate_limit" }), "provider_busy");
  assert.equal(claudeFault({ error: "rate_limit", message: { content: [{ text: "You've hit your session limit" }] } }), "limit_reached");
});

test("why an answer ended is told for what it was, and none that broke off counts as finished", posix, async (t) => {
  const { ask } = open(t, "claude");
  const wanted = {
    busy: "provider_busy", newer: "program_outdated", forbidden: "not_eligible", crowded: "provider_busy", declined: "declined",
    cut: "cut_short", quiet: "provider_error", full: "too_large", overloaded: "provider_busy",
  };
  for (const [name, code] of Object.entries(wanted)) {
    const { end } = await ask(`recorded ${name}`);
    assert.deepEqual([name, end.k, end.code], [name, "failed", code]);
  }
  assert.equal((await ask("recorded hiccup")).end.k, "done");
  const codex = open(t, "codex");
  for (const [name, code] of Object.entries({ busy: "provider_busy", newer: "update_required", declined: "declined", crowded: "provider_busy", budget: "limit_reached" })) {
    assert.deepEqual([name, (await codex.ask(`recorded ${name}`)).end.code], [name, code]);
  }
  assert.equal(chatgptFailure({ message: "x", codexErrorInfo: { aNewKind: {} } }), "provider_busy");
  assert.equal(chatgptFailure({ message: "x", codexErrorInfo: "aNewKind" }), "provider_error");
  assert.equal(claudeEnd({ subtype: "success", is_error: false, terminal_reason: "a_new_reason" }), "", "a reason nobody knows yet does not undo an answer that is there");
});

test("the person hears that the provider does not answer, but not of a hiccup", posix, async (t) => {
  const claude = open(t, "claude");
  assert.deepEqual(states((await claude.ask("recorded hiccup")).of("retry")), []);
  const back = await claude.ask("recorded back");
  assert.deepEqual(states(back.of("retry")), ["waiting", "over"]);
  assert.equal(back.end.k, "done");
  assert.ok(back.events.findIndex(({ k, state }) => k === "retry" && state === "over") < back.events.findIndex(({ k }) => k === "text"));
  assert.deepEqual(states((await claude.ask("recorded busy")).of("retry")), ["waiting", "over"]);
  assert.deepEqual(states((await open(t, "codex").ask("recorded back")).of("retry")), ["waiting", "over"]);
});

test("a used-up limit for other apps is said at once, not asked again and not taken for a failure", posix, async (t) => {
  const { end, of } = await open(t, "codex").ask("recorded shared");
  assert.deepEqual([end.code, end.resets_at, of("retry").length, of("spent").length], ["limit_reached", undefined, 0, 1]);
});

test("a provider that says nothing is told of, and given up after a while where the answer can go on later", posix, async (t) => {
  for (const name of ["claude", "codex"]) {
    const { ask, session } = open(t, name, {}, { patience: { shownAfter: 30, givenUpAfter: 150 } });
    const { end, of } = await ask("recorded silence");
    assert.deepEqual([end.k, end.code, states(of("retry"))[0]], ["failed", "provider_busy", "waiting"], name);
    assert.equal(session.alive, false);
  }
});

test("an answer goes on while the provider only takes its time within a step", posix, async (t) => {
  const { ask, session } = open(t, "claude", {}, { commands: true, patience: { shownAfter: 30, givenUpAfter: 60 } });
  const answer = ask("build quick");
  const { end } = await answer;
  assert.equal(end.k, "done");
  assert.ok(session.alive);
});

test("Codex can take longer than the retry deadline on a command after reconnecting", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [];
  const turn = new ChatGPTTurn({ workspace: "/work", emit: event => events.push(event), finish: event => events.push(event),
    giveUp: () => assert.fail("the command is running") });
  turn.notification("error", { willRetry: true, error: { codexErrorInfo: "serverOverloaded" } });
  const item = { id: "c", type: "commandExecution", command: "npm test", cwd: "/work" };
  turn.notification("item/started", { item: { ...item, status: "inProgress" } });
  t.mock.timers.tick(11 * 60_000);
  turn.notification("item/completed", { item: { ...item, status: "completed", exitCode: 0 } });
  turn.notification("turn/completed", { turn: { status: "completed" } });
  assert.deepEqual(states(events.filter(event => event.k === "retry")), ["waiting", "over"]);
  assert.equal(events.at(-1).k, "done");
});

test("another model than the chosen one never answers unsaid", posix, async (t) => {
  const claude = await open(t, "claude").ask("recorded fallback");
  assert.deepEqual(claude.of("rerouted"), [{ k: "rerouted", from: "claude-opus-5-6", to: "claude-opus-5-5", why: "unavailable" }]);
  // The destination is announced before the first text identifies the actual response.
  assert.deepEqual(claude.of("model"), [{ k: "model", model: "claude-opus-5-6" }]);
  assert.equal(claude.end.model, "claude-opus-5-6");
  const codex = await open(t, "codex").ask("recorded rerouted");
  assert.deepEqual(codex.of("rerouted").map(({ from, to }) => [from, to]), [["gpt-6-luna", "gpt-6-astra"]]);
  assert.equal(codex.end.model, "gpt-6-astra");
  assert.deepEqual(["claude-opus-5-5", "claude-haiku-5-5-20260101", "gpt-6-astra", "gpt-5.5", "opus[1m]", ""].map(modelName), ["Claude Opus 5.5", "Claude Haiku 5.5", "GPT-6 Astra", "GPT-5.5", "Opus", ""]);
});

test("a chat that could not be shortened does not look as if it still was", posix, async (t) => {
  assert.deepEqual(states((await open(t, "claude").ask("recorded uncompacted")).of("compact")), ["compacting", "working"]);
});

test("the list of tasks reaches the page whole, and what was said beside it stays the answer", posix, async (t) => {
  const { ask } = open(t, "claude");
  const { end, of } = await ask("recorded tasks");
  assert.deepEqual(of("plan").at(-1).items, [{ id: "1", content: "Write tests", status: "in_progress" }, { id: "2", content: "Docs", status: "pending" }]);
  assert.equal(of("tool").length, 0, "a list is no step of its own");
  assert.equal(end.text, "First the tests.");
  assert.deepEqual((await ask("recorded goes_on")).of("plan").at(-1).items.map(({ status }) => status), ["completed", "pending"]);
  const codex = await open(t, "codex").ask("recorded plan");
  assert.deepEqual(codex.of("plan").map(({ items }) => items.map(({ status }) => status)), [["in_progress", "pending"], ["completed", "in_progress"]]);
});

test("a program that takes a chat up again knows the list the last one left", posix, async (t) => {
  const { ask } = open(t, "claude", {}, { plan: [{ id: "1", content: "Write tests", status: "in_progress" }, { id: "2", content: "Docs", status: "pending" }] });
  assert.deepEqual((await ask("recorded goes_on")).of("plan")[0].items, [{ id: "1", content: "Write tests", status: "completed" }, { id: "2", content: "Docs", status: "pending" }]);
});

test("a list that is done does not come back with the next question, and a long one keeps what is left", () => {
  const tasks = new ClaudeTasks([{ id: "1", content: "Old", status: "completed" }]);
  tasks.called("a", "TaskCreate", { subject: "New" });
  assert.deepEqual(tasks.returned("a", { task: { id: "2", subject: "New" } }), [{ id: "2", content: "New", status: "pending" }]);
  tasks.called("b", "TaskUpdate", { taskId: "9", status: "completed" });
  assert.equal(tasks.returned("b", { success: true }), null, "one nobody knows changes nothing");
  tasks.called("c", "TaskUpdate", { taskId: "2", status: "deleted" });
  assert.deepEqual(tasks.returned("c", { success: true }), []);
  const long = planOf(Array.from({ length: 25 }, (_, index) => ({ content: `Step ${index}`, status: index < 4 ? "completed" : "pending" })));
  assert.deepEqual([long.length, long[0].content, long.at(-1).content], [20, "Step 4", "Step 23"]);
  assert.deepEqual(planOf([{ content: `a\n b ${"x".repeat(300)}`, status: "odd" }, { content: " " }]), [{ content: `a b ${"x".repeat(196)}`, status: "pending" }]);
});

test("what Codex asks without waiting for an answer is not lost", posix, async (t) => {
  const { end } = await open(t, "codex").ask("recorded question");
  assert.equal(end.text, "I went on.\n\nRed or blue?\n- Red\n- Blue");
});

test("an answer says how full its chat is, where the program knows it", posix, async (t) => {
  const context = { totalTokens: 90_000, maxTokens: 400_000, autoCompactThreshold: 367_000, isAutoCompactEnabled: true };
  assert.deepEqual((await open(t, "claude", { context }).ask("hi")).end.context, { used: 90_000, window: 367_000 });
  assert.equal("context" in (await open(t, "claude").ask("hi")).end, false, "an older one does not know the request");
  assert.deepEqual((await open(t, "codex").ask("recorded used")).end.context, { used: 40_100, window: 258_400 });
  for (const odd of [null, {}, { totalTokens: "x", maxTokens: 1 }, { totalTokens: 5, maxTokens: 0 }]) assert.equal(contextOf(odd), null);
});

test("what a newer program says that nobody here knows goes by, and only its name is noted, once", posix, async (t) => {
  for (const [name, names] of [["claude", ["telepathy", "mind_reading", ""]], ["codex", ["turn/telepathy", "dream"]]]) {
    const { ask, logged } = open(t, name);
    const { end } = await ask("recorded tomorrow");
    assert.equal(end.text, "hello");
    await ask("recorded tomorrow");
    assert.deepEqual(logged.filter(({ event }) => event === "unknown_event").map(({ name: said }) => said), names);
    assert.doesNotMatch(JSON.stringify(logged), /blue|red/);
  }
});

test("the page gets a list, a change of model and a wait in the shapes it knows", () => {
  const frames = [];
  const turn = { id: "t", chat_id: "c", assistant_response: "", agent_activity: [], agent_settings: { label: "Claude Opus" } };
  const writer = new Writer({ turn, record: (_name, data) => frames.push(data), clock: () => 0 });
  const items = [{ content: "One", status: "pending" }];
  writer.handle({ k: "plan", items });
  writer.handle({ k: "plan", items });
  writer.handle({ k: "plan", items: [{ content: "One", status: "completed" }] });
  const lists = turn.agent_activity.filter(({ name }) => name === "update_plan");
  assert.deepEqual(lists.map(({ status, items: [{ status: state }] }) => [status, state]), [["succeeded", "pending"], ["succeeded", "completed"]]);
  assert.notEqual(lists[0].id, lists[1].id);
  writer.handle({ k: "retry", state: "waiting" });
  assert.equal(frames.at(-1).status, "retrying");
  writer.handle({ k: "retry", state: "over" });
  assert.equal(frames.at(-1).status, "working");
  writer.handle({ k: "rerouted", from: "claude-opus-5-6", to: "claude-opus-5-5", why: "unavailable" });
  writer.handle({ k: "rerouted", from: "claude-opus-5-5", to: "claude-opus-5", why: "unavailable" });
  assert.deepEqual(turn.agent_settings.rerouted, { from: "Claude Opus 5.6", to: "Claude Opus 5", why: "unavailable" });
});
