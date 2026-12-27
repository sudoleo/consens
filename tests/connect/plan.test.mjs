/** The list Claude Code and Codex keep of a longer task looks on the page like the plan of consens' own agent. */
import assert from "node:assert/strict";
import test from "node:test";

import { Writer } from "../../connect/frames.mjs";
import { ClaudeTasks, TASK_TOOLS, codexPlan, planOf } from "../../connect/plan.mjs";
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
  const task = (name, input, result) => {
    call += 1;
    const id = `p${call}`;
    run.message({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id, name } } });
    run.message({ type: "assistant", message: { id: `m${call}`, content: [{ type: "tool_use", id, name, input }] } });
    run.message({ type: "user", tool_use_result: result, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Done." }] } });
  };
  let made = 0;
  return {
    run,
    says: (text) => {
      run.message({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } });
      run.message({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } });
    },
    adds: (subject) => { made += 1; task("TaskCreate", { subject }, { task: { id: String(made), subject } }); },
    marks: (taskId, status) => task("TaskUpdate", { taskId, status }, { success: true, taskId }),
  };
};

test("a list of Claude Code is an entry like consens' own, each change with the whole list", () => {
  const shown = page();
  const { adds, marks } = claude(shown);
  adds("Step 1");
  adds("Step 2");
  marks("1", "in_progress");
  marks("1", "in_progress");
  assert.deepEqual(shown.plans().map(({ kind, status, items }) => [kind, status, items.map((item) => item.status)]), [
    ["tool", "succeeded", ["pending"]], ["tool", "succeeded", ["pending", "pending"]], ["tool", "succeeded", ["in_progress", "pending"]],
  ]);
  assert.equal(new Set(shown.plans().map(({ id }) => id)).size, 3);
  assert.deepEqual(shown.turn.agent_activity.filter(({ name }) => name === "other"), [], "nothing beside it");
});

test("words beside a list are the answer once every step of it is done, a remark before that", () => {
  const shown = page();
  let end = null;
  const { run, says, adds, marks } = claude(shown, (event) => { end = event; });
  says("I begin with the first step.");
  adds("Step 1");
  says("Everything works.");
  assert.equal(shown.turn.agent_activity.find(({ id }) => id.endsWith("/note")).text, "I begin with the first step.");
  marks("1", "completed");
  says("Shall I go on?");
  run.message({ type: "result", subtype: "success", is_error: false, result: "", usage: {} });
  assert.equal(end.text, "Everything works.\n\nShall I go on?");
  assert.equal(shown.turn.assistant_response, end.text);
});

test("a plan of Codex looks the same", () => {
  const shown = page();
  const run = new ChatGPTTurn({ workspace: "/chat", emit: shown.emit, finish() {}, thread: "t", model: "m" });
  run.notification("turn/plan/updated", { threadId: "t", turnId: "1", explanation: null, plan: [{ step: "Read the code", status: "completed" }, { step: "Fix it", status: "inProgress" }, { step: "Test", status: "pending" }] });
  run.notification("turn/plan/updated", { threadId: "of a helper", plan: [{ step: "Other", status: "pending" }] });
  assert.deepEqual(shown.plans().map(({ items }) => items), [[
    { content: "Read the code", status: "completed" }, { content: "Fix it", status: "in_progress" }, { content: "Test", status: "pending" }]]);
});

test("a list with nothing left on it takes the one before away, and one that never was is no entry", () => {
  const shown = page();
  const { adds, marks } = claude(shown);
  adds("Step 1");
  marks("1", "deleted");
  assert.deepEqual(shown.plans().map(({ items }) => items.length), [1, 0]);
  const other = page();
  const run = new ChatGPTTurn({ workspace: "/chat", emit: other.emit, finish() {}, thread: "t", model: "m" });
  const says = (...steps) => run.notification("turn/plan/updated", { threadId: "t", turnId: "1", plan: steps.map((step) => ({ step, status: "pending" })) });
  says();
  assert.equal(other.plans().length, 0);
  says("Test");
  says();
  assert.deepEqual(other.plans().map(({ items }) => items.length), [1, 0]);
});

test("whatever stands in a plan, the page gets a short list of words", () => {
  for (const nothing of [undefined, null, "x", {}, [], [null, {}, { step: " " }]]) assert.deepEqual(codexPlan(nothing), []);
  const items = planOf(Array.from({ length: 20 }, (_, n) => ({ content: `${n}\n${"x".repeat(198 - String(n).length)}😀`, status: "odd" })));
  assert.ok(items.every(({ content, status }) => content.length <= 200 && !content.includes("\n") && content.isWellFormed() && status === "pending"));
});

test("the newest plan is kept in an answer of any length, and is no step of its own elsewhere", () => {
  const shown = page();
  for (let n = 0; n < 450; n += 1) shown.emit({ k: "tool", id: `c${n}`, name: "command", state: "succeeded", command: `run ${n}` });
  shown.emit({ k: "plan", items: [{ content: "A", status: "pending" }] });
  assert.equal(shown.plans().length, 1);
  assert.equal(stepOf(shown.plans()[0]), null);
  assert.ok(!stepsOf(shown.turn).includes("update_plan"));
});

test("a correction names the same tools as the answer, and none of them runs", () => {
  const options = { settingsFile: "s", model: "opus", commands: "contained", pages: true };
  const tools = (args) => args[args.indexOf("--tools") + 1];
  assert.ok(TASK_TOOLS.every((name) => tools(claudeArgs(options)).split(",").includes(name)));
  assert.equal(tools(claudeMendArgs(options)), tools(claudeArgs(options)));
  const { allow, ask } = claudeMendSettings({ workspace: "/w", tmp: "/t", home: "/u", commands: "contained" }).permissions;
  assert.deepEqual(allow, []);
  assert.ok(tools(claudeArgs(options)).split(",").filter((name) => name !== "AskUserQuestion").every((name) => ask.includes(name)));
});

test("a list that stays behind the work is named to the model, with what it still says", () => {
  const tasks = new ClaudeTasks([{ id: "1", content: "Tests", status: "completed" }, { id: "2", content: "Docs", status: "in_progress" }]);
  const steps = (count, tool = "Bash") => Array.from({ length: count }, () => tasks.behind(tool));
  assert.deepEqual(steps(5), Array(5).fill(null));
  assert.match(tasks.behind("Bash"), /has not changed for 6 steps and still says: #1 "Tests": completed; #2 "Docs": in_progress\./);
  assert.deepEqual(steps(5), Array(5).fill(null), "not again with the very next step");
  tasks.behind("TaskUpdate");
  assert.deepEqual(steps(5), Array(5).fill(null), "a change begins anew");
  assert.deepEqual(new ClaudeTasks().behind("Bash"), null);
  tasks.tasks.get("2").status = "completed";
  assert.deepEqual(steps(12), Array(12).fill(null), "a finished list is no reason");
});
