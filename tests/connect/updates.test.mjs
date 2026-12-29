/** Claude's progress updates come as thinking blocks. They are said to the person and stay in the chat like text. */
import assert from "node:assert/strict";
import test from "node:test";

import { Writer } from "../../connect/frames.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";

function chat() {
  const turn = { id: "t", chat_id: "c", assistant_response: "", agent_settings: {}, agent_activity: [] };
  const events = [];
  const writer = new Writer({ turn, record() {} });
  const run = new ClaudeTurn({ workspace: "/chat", emit: (event) => { events.push(event); writer.handle(event); }, finish() {} });
  const stream = (event) => run.message({ type: "stream_event", event });
  let messages = 0;
  /** One message of the model, each block in pieces as they come in. */
  const message = (...blocks) => {
    messages += 1;
    const id = `m${messages}`;
    stream({ type: "message_start", message: { id } });
    blocks.forEach(([type, content], index) => {
      const call = `${id}-${index}`;
      stream({ type: "content_block_start", index, content_block: type === "tool" ? { type: "tool_use", id: call, name: content } : { type } });
      if (type === "tool") run.message({ type: "assistant", message: { id, content: [{ type: "tool_use", id: call, name: content, input: content === "Bash" ? { command: "ls" } : { taskId: "1", status: "completed" } }] } });
      else for (const piece of content.match(/.{1,7}/gsu) || []) stream({ type: "content_block_delta", index, delta: type === "text" ? { type: "text_delta", text: piece } : { type: "thinking_delta", thinking: piece } });
      stream({ type: "content_block_stop", index });
      if (type === "tool") run.message({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: "ok" }] } });
    });
    stream({ type: "message_stop" });
  };
  const all = (kind, key) => events.filter(({ k }) => k === kind).map((event) => event[key]);
  return { run, turn, message, said: () => all("aside", "text"), thought: () => all("reasoning", "text").join("") };
}

test("the second thinking block of a message is said to the person, the first is thought", () => {
  const { message, said, thought, run } = chat();
  message(["thinking", "I weigh the proxy."], ["thinking", "Der Push geht wieder.\n\n"], ["tool", "Bash"]);
  message(["thinking", "Now the tests."], ["thinking", "80 % sind erledigt."], ["tool", "Bash"]);
  assert.deepEqual(said(), ["Der Push geht wieder.", "80 % sind erledigt."]);
  assert.equal(thought(), "I weigh the proxy.Now the tests.");
  assert.equal(run.answer.text, "");
});

test("a lone thinking block stays a thought in every message", () => {
  const { message, said, thought } = chat();
  message(["thinking", "First."], ["tool", "Bash"]);
  message(["thinking", "Second."], ["tool", "Bash"]);
  assert.deepEqual(said(), []);
  assert.equal(thought(), "First.Second.");
});

test("an update is told apart behind a thought that was left empty", () => {
  const { message, said, thought } = chat();
  message(["thinking", ""], ["thinking", "I look at the orders."], ["tool", "Bash"]);
  assert.deepEqual(said(), ["I look at the orders."]);
  assert.equal(thought(), "");
});

test("an update before the task list is not the beginning of the answer", () => {
  const { message, said, run } = chat();
  message(["thinking", "Done."], ["thinking", "Everything is checked."], ["tool", "TaskUpdate"]);
  message(["text", "All green."]);
  assert.deepEqual(said(), ["Everything is checked."]);
  assert.equal(run.answer.text, "All green.");
});

test("an answer already written beside the list survives an update", () => {
  const { message, run } = chat();
  message(["text", "All green."]);
  message(["thinking", "Close the list."], ["thinking", "I close the list."], ["tool", "TaskUpdate"]);
  assert.match(run.answer.text, /^All green\./);
});

test("the update stands in the saved chat as text between the steps", () => {
  const { message, turn } = chat();
  message(["thinking", "Hm."], ["thinking", "Der Push geht wieder."], ["tool", "Bash"]);
  const entry = turn.agent_activity.find(({ text }) => text === "Der Push geht wieder.");
  assert.ok(entry, JSON.stringify(turn.agent_activity));
  const spoken = chat();
  spoken.message(["thinking", "Hm."], ["text", "Der Push geht wieder."], ["tool", "Bash"]);
  const plain = spoken.turn.agent_activity.find(({ text }) => text === "Der Push geht wieder.");
  assert.deepEqual([entry.kind, entry.summary_source], [plain.kind, plain.summary_source]);
});

test("a progress note keeps its first timestamp live and in history", () => {
  const turn = { agent_activity: [] }, updates = [];
  let now = Date.parse("2026-03-08T14:07:00Z");
  const writer = new Writer({ turn, clock: () => now, record(_type, event) {
    if (event.kind === "progress") updates.push(event.noted_at);
  } });
  writer.aside("One");
  now += 60_000;
  writer.aside("Two");
  const first = "2026-03-08T14:07:00.000Z";
  assert.deepEqual(updates, [first, first]);
  assert.equal(turn.agent_activity.find(item => item.kind === "progress").noted_at, first);
});

test("updates with only the task list between them all stay", () => {
  const { message, turn } = chat();
  message(["thinking", "A."], ["thinking", "Teil eins steht."], ["tool", "TaskUpdate"]);
  message(["thinking", "B."], ["thinking", "Jetzt Teil zwei."], ["tool", "Bash"]);
  assert.deepEqual(turn.agent_activity.filter(({ id }) => id.endsWith("/note")).map(({ text }) => text), ["Teil eins steht.\n\nJetzt Teil zwei."]);
});

test("a command brings what Claude says it is for", () => {
  const { run, turn } = chat();
  run.message({ type: "assistant", message: { id: "m", content: [{ type: "tool_use", id: "c", name: "Bash", input: { command: "git push", description: "Push  prüfen" } }] } });
  assert.equal(turn.agent_activity.find(({ command }) => command === "git push").purpose, "Push prüfen");
});
