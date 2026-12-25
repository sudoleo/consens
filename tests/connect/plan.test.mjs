/** The list Claude Code and Codex keep of a longer task looks on the page like the plan of consens' own agent. */
import assert from "node:assert/strict";
import test from "node:test";

import { Writer } from "../../connect/frames.mjs";
import { planOf } from "../../connect/plan.mjs";
import { claudeArgs, claudeMendArgs, claudeMendSettings } from "../../connect/policy.mjs";
import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";
import { stepsOf } from "../../connect/resume.mjs";
import { stepOf } from "../../connect/tasks.mjs";

function page() {
  const turn = { id: "t", chat_id: "c", assistant_response: "", agent_settings: {}, agent_activity: [] };
  const writer = new Writer({ turn, record() {} });
  return { turn, emit: (event) => writer.handle(event), plans: () => turn.agent_activity.filter(({ name }) => name === "update_plan") };
}

const claude = (shown, finish = () => {}) => {
  const run = new ClaudeTurn({ workspace: "/chat", emit: shown.emit, finish });
  let call = 0;
  return {
    run,
    says: (text) => {
      run.message({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } });
      run.message({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } });
    },
    plans: (...states) => {
      call += 1;
      const id = `p${call}`;
      run.message({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id, name: "TodoWrite" } } });
      run.message({ type: "assistant", message: { id: `m${call}`, content: [{ type: "tool_use", id, name: "TodoWrite", input: { todos: states.map((status, n) => ({ content: `Step ${n + 1}`, status, activeForm: `Doing ${n + 1}` })) } }] } });
      run.message({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Todos have been modified successfully." }] } });
    },
  };
};

test("a plan of Claude Code is an entry like consens' own, each change with the whole list", () => {
  const shown = page();
  const { plans } = claude(shown);
  plans("in_progress", "pending");
  plans("in_progress", "pending");
  plans("completed", "in_progress");
  assert.deepEqual(shown.plans().map(({ kind, status, items }) => [kind, status, items]), [
    ["tool", "succeeded", [{ content: "Step 1", status: "in_progress" }, { content: "Step 2", status: "pending" }]],
    ["tool", "succeeded", [{ content: "Step 1", status: "completed" }, { content: "Step 2", status: "in_progress" }]],
  ]);
  assert.equal(new Set(shown.plans().map(({ id }) => id)).size, 2);
  assert.deepEqual(shown.turn.agent_activity.filter(({ name }) => name === "other"), [], "nothing beside it");
});

test("words beside a plan are the answer once every step of it is done, a remark before that", () => {
  const shown = page();
  let end = null;
  const { run, says, plans } = claude(shown, (event) => { end = event; });
  says("I begin with the first step.");
  plans("in_progress", "pending");
  assert.equal(shown.turn.assistant_response, "");
  assert.equal(shown.turn.agent_activity.find(({ id }) => id.endsWith("/note")).text, "I begin with the first step.");
  says("Everything works.");
  plans("completed", "completed");
  run.message({ type: "result", subtype: "success", is_error: false, result: "", usage: {} });
  assert.equal(end.text, "Everything works.");
  assert.equal(shown.turn.assistant_response, "Everything works.");
});

test("a plan of Codex looks the same", () => {
  const shown = page();
  const run = new ChatGPTTurn({ workspace: "/chat", emit: shown.emit, finish() {}, thread: "t", model: "m" });
  run.notification("turn/plan/updated", { threadId: "t", turnId: "1", explanation: null, plan: [{ step: "Read the code", status: "completed" }, { step: "Fix it", status: "inProgress" }, { step: "Test", status: "pending" }] });
  run.notification("turn/plan/updated", { threadId: "of a helper", plan: [{ step: "Other", status: "pending" }] });
  assert.deepEqual(shown.plans().map(({ items }) => items), [[
    { content: "Read the code", status: "completed" }, { content: "Fix it", status: "in_progress" }, { content: "Test", status: "pending" }]]);
});

test("whatever stands in a plan, the page gets a short list of words", () => {
  for (const nothing of [undefined, null, "x", {}, [], [null, {}, { content: " " }]]) assert.deepEqual(planOf(nothing), []);
  const items = planOf(Array.from({ length: 50 }, (_, n) => ({ content: `${n}\n${"x".repeat(500)}`, status: n ? "odd" : "completed" })));
  assert.equal(items.length, 20);
  assert.ok(items.every(({ content }) => content.length <= 200 && !content.includes("\n")));
  assert.deepEqual(items.slice(0, 2).map(({ status }) => status), ["completed", "pending"]);
});

test("the newest plan is kept in an answer of any length, and is no step of its own elsewhere", () => {
  const shown = page();
  for (let n = 0; n < 450; n += 1) shown.emit({ k: "tool", id: `c${n}`, name: "command", state: "succeeded", command: `run ${n}` });
  shown.emit({ k: "plan", id: "plan-1", items: [{ content: "A", status: "pending" }] });
  assert.equal(shown.plans().length, 1);
  assert.equal(stepOf(shown.plans()[0]), null);
  assert.ok(!stepsOf(shown.turn).includes("update_plan"));
});

test("a correction names the same tools as the answer, and none of them runs", () => {
  const options = { settingsFile: "s", model: "opus", commands: "contained", pages: true };
  const tools = (args) => args[args.indexOf("--tools") + 1];
  assert.ok(tools(claudeArgs(options)).split(",").includes("TodoWrite"));
  assert.equal(tools(claudeMendArgs(options)), tools(claudeArgs(options)));
  const { allow, ask } = claudeMendSettings({ workspace: "/w", tmp: "/t", home: "/u", commands: "contained" }).permissions;
  assert.deepEqual(allow, []);
  assert.ok(tools(claudeArgs(options)).split(",").filter((name) => name !== "AskUserQuestion").every((name) => ask.includes(name)));
});
