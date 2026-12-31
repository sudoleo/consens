/** The program answers in the shapes the server's own agent has (tests/test_connect_shapes.py writes the fixture). */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { Writer, bookmarkMeta, chatMeta, errorFrame, finalFrame, publicTurn, reasoningLine, reasoningSections, turnId } from "../../connect/frames.mjs";
import { LiveRun, LiveRuns } from "../../connect/live.mjs";

const real = JSON.parse(fs.readFileSync(new URL("../fixtures/connect_shapes.json", import.meta.url)));
const kind = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

/** Same names and types; `optional` are names the server leaves out in some turns too. */
function sameShape(mine, theirs, { optional = [] } = {}) {
  for (const name of Object.keys(mine)) assert.ok(name in theirs, `the server has no ${name}`);
  for (const name of Object.keys(theirs)) {
    if (!(name in mine) && optional.includes(name)) continue;
    assert.ok(name in mine, `${name} is missing`);
    if (theirs[name] !== null && mine[name] !== null) assert.equal(kind(mine[name]), kind(theirs[name]), name);
  }
}

const chat = { id: real.chat_id, title: "Hello", query: "Hello?", created_at: "2026-12-22T10:00:00.000Z", updated_at: "2026-12-22T10:00:00.000Z", turn_count: 1, answered: true, sessions: {}, folder: "/secret" };
const newTurn = (more = {}) => ({
  schema_version: 1, id: real.turn_id, chat_id: real.chat_id, provider: "claude", position: 1, status: "completed", question: "Hello?", mode: "Agent",
  execution_mode: "agent", deep_search: false, selected_models: ["m"], consensus_model: "m", created_at: chat.created_at, updated_at: chat.updated_at,
  completed_at: chat.updated_at, client_request_id: "req-1", assistant_response: "", agent_settings: real.turn.agent_settings, agent_activity: [],
  agent_reasoning_truncated: false, agent_usage: { input_tokens: 1, output_tokens: 1 }, agent_finish_reason: "stop",
  attachments: [{ name: "a.txt", mime: "text/plain", size: 3, id: "cd".repeat(16), placed: "a-cdcdcd.txt" }], ...more,
});

test("a question gets the turn id the server would give it", () => assert.equal(turnId(real.chat_id, real.request_id), real.turn_id));

test("a saved turn, a chat and its list entry", () => {
  sameShape(publicTurn(newTurn()), real.turn, { optional: ["agent_failure"] });
  assert.deepEqual(publicTurn(newTurn()).attachments, real.turn.attachments);
  sameShape(chatMeta({ ...chat, query: "" }), { ...real.chat, project: {} });
  sameShape(bookmarkMeta(chat), { ...real.bookmark, provider: "", gist: "", began: "", project: {} });
  assert.ok(!JSON.stringify([publicTurn(newTurn()), chatMeta(chat), bookmarkMeta(chat)]).includes("/secret"));
});

test("frames of one answer, and the turn that keeps them", () => {
  const frames = [];
  let now = 1000;
  const turn = newTurn({ agent_activity: [] });
  const writer = new Writer({ turn, record: (type, data) => frames.push([type, data]), clock: () => now });
  writer.accepted();
  writer.started();
  writer.handle({ k: "reasoning", id: "a", text: "**Checking the sum**\n\nThe numbers are small enough. " });
  writer.handle({ k: "aside", text: "Let me count." });
  writer.handle({ k: "tool", id: "t", name: "command", state: "running", command: "wc -l" });
  now = 3500;
  writer.handle({ k: "tool", id: "t", name: "command", state: "succeeded", command: "wc -l", output: "3", exit_code: 1 });
  writer.handle({ k: "tool", id: "s", name: "search", state: "succeeded", query: "x", sources: [{ url: "https://a.example/", title: "A" }] });
  writer.handle({ k: "text", text: "Three." });
  writer.handle({ k: "note", id: "abcdefabcdef", text: "and four?" });
  writer.handle({ k: "text", text: " Four." });
  writer.handle({ k: "usage", input_tokens: 2, output_tokens: 3 });
  writer.end();

  assert.deepEqual(Object.keys(frames[0][1]).sort(), ["chat_id", "turn_id"]);
  assert.deepEqual(frames[1], ["started", { type: "started", chat_id: real.chat_id, turn_id: real.turn_id }]);
  sameShape(frames[2][1], real.activity[0]);
  sameShape(frames.find(([, data]) => data.status === "responding")[1], real.activity[1]);
  assert.deepEqual(frames.find(([type]) => type === "delta")[1], { type: "delta", text: "Three." });
  const activity = Object.fromEntries(turn.agent_activity.map((item) => [item.id, item]));
  const command = activity["completion:0:t/tool"];
  assert.deepEqual([command.name, command.status, command.output, command.exit_code, command.duration_ms], ["vm_exec", "succeeded", "3", 1, 2500]);
  assert.deepEqual(activity["completion:0:s/tool"].queries, ["x"]);
  assert.equal(activity["completion:0/note"].text, "Let me count.");
  assert.equal(activity["completion:0/thinking"].text, "The numbers are small enough.");
  assert.equal(activity["completion:0/thinking"].sections[0].title, "Checking the sum");
  assert.ok(Object.values(activity).some((item) => /\/note-abcdefabcdef$/.test(item.id) && item.from_user));
  assert.ok(turn.agent_activity.every((item) => item.version === 1 && !("type" in item)));
  // Every "clear_response" empties what the page has, so what is left there is what is saved.
  let shown = "";
  for (const [type, data] of frames) {
    if (type === "delta") shown += data.text;
    if (type === "activity" && data.clear_response) shown = "";
  }
  assert.equal(shown, "Three. Four.");
  assert.equal(turn.assistant_response, shown);
});

test("the end of an answer, good or bad", () => {
  const done = finalFrame(chat, newTurn({ assistant_response: "Hi" }));
  assert.deepEqual(Object.keys(done).sort(), ["bookmark_meta", "chat_id", "execution_mode", "google_consent", "google_data", "response", "temporary", "turn", "turn_id"]);
  assert.equal(finalFrame({ ...chat, temporary: true }, newTurn()).bookmark_meta, null);
  const failed = errorFrame(chat, newTurn({ status: "failed", agent_failure: { code: "limit_reached", error: "x", resets_at: "2030-01-01T00:00:00.000Z" } }));
  assert.equal(failed.recovery_state, "saved");
  assert.equal(failed.resets_at, "2030-01-01T00:00:00.000Z");
  assert.deepEqual(Object.keys(failed.saved_answer).sort(), ["bookmark_meta", "chat_id", "response", "temporary", "turn", "turn_id"]);
  const long = finalFrame(chat, newTurn({ assistant_response: "ü".repeat(200_000) }));
  assert.ok(Buffer.byteLength(JSON.stringify(long)) < 1024 * 1024, "a very long answer still fits through the line");
  assert.equal(long.turn.consensus.length, 200_000);
});

test("the live buffer answers like the server's", () => {
  const run = new LiveRun({ maxEvents: 2 });
  run.record("accepted", { chat_id: real.chat_id, turn_id: real.turn_id });
  for (const text of ["a", "b", "c"]) run.record("delta", { type: "delta", text });
  assert.deepEqual(run.read(0), real.live.behind);
  assert.deepEqual(run.read(3), real.live.level);
  assert.deepEqual(new LiveRuns().read(real.chat_id, "other", 7), real.live.unknown);
});

test("a poll stays small and says when there is more", () => {
  const run = new LiveRun();
  for (let i = 0; i < 40; i += 1) run.record("delta", { type: "delta", text: "x".repeat(30_000) });
  let after = 0;
  let text = "";
  for (let polls = 0; ; polls += 1) {
    const part = run.read(after);
    assert.ok(JSON.stringify(part).length < 1024 * 1024 && polls < 10);
    text += part.events.map((event) => event.data.text).join("");
    after = part.last_seq;
    if (!part.more) break;
  }
  assert.equal(text.length, 1_200_000);
  assert.equal(run.read(after).done, false);
  run.finish();
  assert.equal(run.read(after).done, true);
});

test("a thought shows its first sentence while it grows, live only", () => {
  const frames = [];
  let now = 1000;
  const turn = newTurn({ agent_activity: [] });
  const writer = new Writer({ turn, record: (_type, data) => frames.push(data), clock: () => now });
  for (const text of ["The per", "son wants the hea", "der to be warmer", ", so", " I look at it. Then more"]) {
    writer.handle({ k: "reasoning", id: "r1", text });
    now += 250;
  }
  assert.deepEqual(frames.map(({ text, growing }) => growing ?? text), ["The person wants the", "The person wants the header to be", "The person wants the header to be warmer,",
    "The person wants the header to be warmer, so I look at it."]);
  assert.deepEqual([...new Set(frames.map(({ id }) => id))], ["completion:0/thinking"]);
  assert.deepEqual(turn.agent_activity.map(({ text, growing }) => [text, growing]), [["The person wants the header to be warmer, so I look at it.", undefined]]);
  // One without an end stays in one line's length.
  frames.length = 0;
  writer.handle({ k: "text", text: "Done." });
  writer.handle({ k: "tool", id: "t", name: "command", state: "succeeded", command: "ls" });
  writer.handle({ k: "reasoning", id: "r2", text: `${"long ".repeat(80)}` });
  const { growing } = frames.findLast((frame) => frame.growing);
  assert.ok(growing.length <= 221 && growing.endsWith("long…"));
});

test("thoughts are quoted whole or not at all", () => {
  assert.equal(reasoningLine("First thought here. Version 2.5 is out and it is fine. And then an open"), "Version 2.5 is out and it is fine.");
  assert.equal(reasoningLine(`${"long ".repeat(60)}. `), "");
  for (const [text, line] of [
    ["Is this right?! Yes, it is all there... and so on", "Yes, it is all there..."], ["...what comes after the dots counts.", "what comes after the dots counts."],
    ["See foo.bar.baz() in a.b.c", ""], ["It is a.b.c, says the file.", "It is a.b.c, says the file."], ["Whole sentence number one. !?. Short.", "Whole sentence number one."], ["", ""], ["?!", ""],
  ]) assert.equal(reasoningLine(text), line, text);
  const since = performance.now();
  for (let i = 0; i < 5; i += 1) assert.equal(reasoningLine("foo.bar.baz qux ".repeat(1000)), "");
  // It is looked for again and again while the model thinks, and all chats stand still meanwhile.
  assert.ok(performance.now() - since < 500);
  assert.deepEqual(reasoningSections("**One**\n\nText a.\n\nText b.\n\n**Two**\n\nText c."), [{ title: "One", text: "Text a.\n\nText b." }, { title: "Two", text: "Text c." }]);
});
