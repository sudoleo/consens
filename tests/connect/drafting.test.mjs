/** A step the model is still writing: what of it reaches the page, and that nothing else does. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { codexPiece, Drafts } from "../../connect/drafting.mjs";
import { Writer } from "../../connect/frames.mjs";
import { JsonLines } from "../../connect/process.mjs";
import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";
import { shownPath } from "../../connect/text.mjs";

const pieces = (text, size = 7) => text.match(new RegExp(`[^]{1,${size}}`, "g"));

function drafted(kind, text, name = "", size = 7) {
  const said = [];
  let now = 0;
  const drafts = new Drafts({ emit: (event) => said.push(event), shown: (file) => shownPath("/chat", file), clock: () => { now += 1000; return now; } });
  drafts.begin("c", kind, name);
  for (const piece of pieces(text, size)) drafts.add("c", piece);
  return said;
}

const PATCH = "*** Begin Patch\n*** Add File: spiel.html\n+<p>\n+let a = \"x\\ny\";\n+</p>\n*** Update File: /chat/lib/b.js\n@@\n-old\n+new\n*** End Patch\n";

test("the file and its lines, however Codex writes the patch down", () => {
  for (const [kind, text, name] of [
    ["patch", PATCH, "edit"],
    ["code", `const p = ${JSON.stringify(PATCH)};\ntext(await tools.apply_patch(p));\n`],
    ["code", `text(await tools.apply_patch(\`${PATCH.replaceAll("\\", "\\\\")}\`));\n`],
  ]) {
    for (const size of [1, 7, 500]) {
      const said = drafted(kind, text, name, size);
      const last = said.at(-1);
      assert.deepEqual([last.name, last.path, last.lines], ["edit", "lib/b.js", 1], `${kind} ${size}`);
      if (size > 7) continue;
      const first = said.filter(({ path }) => path === "spiel.html").at(-1);
      assert.deepEqual([first.name, first.lines], ["write", 3], `${kind} ${size}`);
    }
  }
});

test("Claude's file: its name at once, its lines while they come, never its text", () => {
  const said = drafted("json", JSON.stringify({ file_path: "/chat/a \"b\".md", content: "secret one\ntwo\\nstill two\nthree" }), "write");
  assert.equal(said[0].path, undefined);
  assert.equal(said.at(-1).path, "a \"b\".md");
  assert.equal(said.at(-1).lines, 2);
  assert.ok(!JSON.stringify(said).includes("secret"));
  assert.equal(drafted("json", JSON.stringify({ file_path: "/home/me/private/x.md", content: "" }), "write").at(-1).path, "…/x.md");
  assert.equal(drafted("json", JSON.stringify({ file_path: "/chat/x", old_string: "a\nb", new_string: "c\nd" }), "edit").at(-1).lines, undefined);
});

test("a command is a command; a call nobody here knows says nothing", () => {
  assert.deepEqual(drafted("code", "const r = await tools.exec_command({cmd: 'cat /etc/passwd'});\ntext(r.output)"), [{ k: "drafting", id: 1, name: "command" }]);
  assert.deepEqual(drafted("code", "text(await tools.ask_user({question: 'x'}))"), []);
});

test("the same words come at most once in a while, a new file at once", () => {
  const said = [];
  let now = 0;
  const drafts = new Drafts({ emit: (event) => said.push(event), clock: () => now });
  drafts.begin("c", "patch", "edit");
  drafts.add("c", `*** Add File: a\n${"+x\n".repeat(50)}`);
  drafts.add("c", "+x\n".repeat(50));
  assert.deepEqual(said.map(({ path, lines }) => [path, lines]), [[undefined, undefined], ["a", 50]]);
  now += 900;
  drafts.add("c", "+x\n");
  assert.equal(said.at(-1).lines, 101);
  drafts.add("c", "*** Add File: b\n");
  assert.equal(said.at(-1).path, "b");
});

const line = (event) => `\u001b[2m2026-12-23T10:36:37.303942Z\u001b[0m \u001b[35mTRACE\u001b[0m \u001b[2mcodex_api::sse::responses\u001b[0m\u001b[2m:\u001b[0m SSE event: ${JSON.stringify(event)}`;

test("Codex' log is read for the pieces of a call and nothing else", () => {
  assert.deepEqual(codexPiece(line({ type: "response.output_item.added", item: { type: "custom_tool_call", id: "ct1", name: "exec", input: "" } })), { begin: "ct1", kind: "code", name: "" });
  assert.deepEqual(codexPiece(line({ type: "response.custom_tool_call_input.delta", item_id: "ct1", delta: "a\nb" })), { add: "ct1", piece: "a\nb" });
  assert.deepEqual(codexPiece(line({ type: "response.output_item.done", item: { type: "custom_tool_call", id: "ct1" } })), { end: "ct1" });
  for (const other of [line({ type: "response.output_text.delta", delta: "please log in" }), line({ type: "response.output_item.added", item: { type: "message", id: "m" } }), line({}).replace("{}", "{broken")]) assert.deepEqual(codexPiece(other), {});
  assert.equal(codexPiece("Error: not logged in"), null);
});

test("what the log says never counts as the program's last words", async () => {
  const heard = [];
  const ended = await new Promise((resolve) => {
    new JsonLines(process.execPath, ["-e", `process.stderr.write(${JSON.stringify(`${line({ type: "response.output_text.delta", delta: "log in" })}\nreal trouble\nhalf a li`)})`], {
      cwd: process.cwd(), env: process.env, onMessage: () => {}, onLog: (text) => { const said = codexPiece(text); if (said) heard.push(said); return Boolean(said); }, onExit: (_code, stderr) => resolve(stderr),
    });
  });
  assert.equal(ended, "real trouble\nhalf a li");
  assert.equal(heard.length, 1);
});

function page() {
  const frames = [];
  const turn = { id: "t", chat_id: "c", agent_activity: [], agent_settings: {}, assistant_response: "" };
  const writer = new Writer({ turn, record: (type, data) => frames.push({ type, ...data }) });
  return { frames, turn, writer };
}

test("words before a step leave the answer's place when they are said, not when the file is done", () => {
  const { frames, turn, writer } = page();
  let end;
  const run = new ChatGPTTurn({ workspace: "/chat", emit: (event) => writer.handle(event), finish: (event) => { end = event; }, thread: "", model: "m" });
  run.notification("item/started", { item: { type: "agentMessage", id: "m1", phase: "commentary" } });
  run.notification("item/agentMessage/delta", { itemId: "m1", delta: "I build it." });
  assert.equal(turn.assistant_response, "I build it.");
  run.notification("item/completed", { item: { type: "agentMessage", id: "m1", phase: "commentary", text: "I build it." } });
  assert.equal(turn.assistant_response, "");
  assert.equal(turn.agent_activity.at(-1).text, "I build it.");
  run.drafting({ begin: "ct1", kind: "code", name: "" });
  run.drafting({ add: "ct1", piece: "text(await tools.apply_patch(`*** Begin Patch\n*** Add File: spiel.html\n+a\n" });
  const { status, tool, path, clear_response: clears } = frames.at(-1);
  assert.deepEqual({ status, tool, path, clears }, { status: "working", tool: "vm_write_file", path: "spiel.html", clears: false });
  // The saved turn keeps the step that ran, not that it was being written.
  assert.ok(!turn.agent_activity.some((item) => item.path === "spiel.html"));
  run.notification("turn/completed", { turn: { status: "completed" } });
  // Nothing came after them: then they were the answer.
  assert.equal(end.text, "I build it.");
});

for (const count of [0, 400]) {
  test("a draft from the log cannot cut off the last words of a message at " + count + " activities", () => {
    const { frames, turn, writer } = page();
    turn.agent_activity = Array.from({ length: count }, (_, i) => ({ id: String(i), kind: "tool" }));
    let end;
    const run = new ChatGPTTurn({ workspace: "/chat", emit: (event) => writer.handle(event), finish: (event) => { end = event; }, thread: "", model: "m" });
    const item = { type: "agentMessage", id: "m1", phase: "commentary" };
    const before = "Das soll am Desktop ", last = "funktionieren.";
    run.notification("item/started", { item });
    run.notification("item/agentMessage/delta", { itemId: item.id, delta: before });
    run.drafting({ begin: "ct1", kind: "code", name: "" });
    run.drafting({ add: "ct1", piece: "await tools.exec_command(" });
    run.notification("item/agentMessage/delta", { itemId: item.id, delta: last });
    assert.equal(turn.assistant_response, before + last);
    run.notification("item/completed", { item: { ...item, text: before + last } });
    assert.equal(turn.assistant_response, "");
    assert.deepEqual(frames.filter(frame => frame.kind === "progress").map(frame => frame.text), [before + last]);
    assert.equal(frames.filter(frame => frame.clear_response).length, 1);
    assert.equal(frames.at(-1).tool, "vm_exec");
    run.notification("turn/completed", { turn: { status: "completed" } });
    assert.equal(end.text, before + last);
  });
}

test("two actual notes on a step keep their paragraph even beyond the saved activity limit", () => {
  const { frames, turn, writer } = page();
  turn.agent_activity = Array.from({ length: 400 }, (_, i) => ({ id: String(i), kind: "tool" }));
  writer.aside("First.");
  writer.aside("Next.");
  assert.equal(frames.at(-1).text, "First.\n\nNext.");
  assert.ok(!turn.agent_activity.some(event => event.kind === "progress"));
  writer.acted = true;
  writer.text("Another step.");
  writer.aside("Another step.");
  assert.equal(frames.at(-1).text, "Another step.");
});

test("Claude names the file while it writes it", () => {
  const { frames, writer } = page();
  const run = new ClaudeTurn({ workspace: "/chat", emit: (event) => writer.handle(event), finish: () => {} });
  const stream = (event) => run.message({ type: "stream_event", event });
  stream({ type: "content_block_start", index: 0, content_block: { type: "text" } });
  stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "I build it." } });
  stream({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu1", name: "Write", input: {} } });
  assert.equal(frames.at(-1).tool, "vm_write_file");
  stream({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"file_path\":\"/chat/spiel.html\",\"content\":\"a\\nb" } });
  assert.equal(frames.at(-1).path, "spiel.html");
  const seen = frames.length;
  stream({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tu2", name: "mcp__consens__delegate", input: {} } });
  assert.equal(frames.length, seen);
});
