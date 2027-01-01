/** A run of a task of Claude's app opens here as a chat: its steps, its words, and on from there. */
process.env.TZ = "Europe/Berlin";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { claudeModels } from "../../connect/providers/claude.mjs";
import { promptOf, readRun } from "../../connect/opened.mjs";
import { granted, question } from "./helpers.mjs";

const MINUTE = 60_000;
const BEGAN = Date.now() - 5 * 60 * MINUTE;
const APP = { darwin: "Library/Application Support/Claude", win32: "AppData/Roaming/Claude" }[process.platform] || ".config/Claude";
const SESSION = "11111111-2222-3333-4444-555555555555";
const INTRO = "This is an automated run of a scheduled task. The user is not present.\nGo on by yourself.";

/** The lines of a record as Claude Code writes them, one block in each, a minute apart. */
function record(...entries) {
  let at = BEGAN;
  return entries.map((entry) => JSON.stringify({ isSidechain: false, timestamp: new Date(at += MINUTE).toISOString(), ...entry }));
}
const trigger = (prompt) => ({ type: "user", origin: { kind: "task-notification", subkind: "scheduled-trigger" }, message: { role: "user", content: `<scheduled-task name="shop" file="/Users/x/SKILL.md">\n${INTRO}\n\n${prompt}\n</scheduled-task>` } });
const human = (content) => ({ type: "user", origin: { kind: "human" }, message: { role: "user", content } });
const news = { type: "user", origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification>\nthe build is over\n</task-notification>" } };
const says = (block, stop = "tool_use", more = {}) => ({ type: "assistant", message: { id: "m", role: "assistant", model: "claude-opus-5-6", stop_reason: stop, content: [block] }, ...more });
const text = (words, stop = "end_turn") => says({ type: "text", text: words }, stop);
const call = (id, name, input) => says({ type: "tool_use", id, name, input });
const result = (id, content, more = {}) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, ...more });
const limit = says({ type: "text", text: "You've hit your limit" }, "stop_sequence", { error: "rate_limit", isApiErrorMessage: true, apiErrorStatus: 429, message: { model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "You've hit your limit" }] } });

const RUN = { session: SESSION, task: "a".repeat(16), at: BEGAN, cwd: "/Users/x/shop", model: "claude-opus-5-6", effort: "xhigh" };
const read = (lines, more = {}, options = {}) => readRun(lines, { ...RUN, ...more }, options);
const steps = (turn) => turn.agent_activity.filter(({ kind }) => kind !== "status").map((item) => [item.kind, item.name || "", item.command || item.path || item.tool || item.text || "", item.status || ""]);

test("the prompt comes without what the app writes around it", () => {
  const wrapped = (inside) => `<scheduled-task name="a" file="/b">\n${inside}\n</scheduled-task>`;
  assert.equal(promptOf(wrapped(`${INTRO}\n\nLook at the shop.\n\nThen tell me.`)), "Look at the shop.\n\nThen tell me.");
  assert.equal(promptOf(wrapped("Look at the shop.\n\nThen tell me.")), "Look at the shop.\n\nThen tell me.", "another version of the app may write nothing there");
  assert.equal(promptOf(" Just words "), "Just words");
});

test("steps, thoughts and words become what an answer here is made of", async () => {
  const [turn, ...others] = await read(record(
    trigger("Look at the shop."), says({ type: "thinking", thinking: "I look at the orders first." }), says({ type: "thinking", thinking: "Two orders are new." }), text("I look.", "tool_use"),
    call("t1", "Bash", { command: "ls" }), result("t1", "a.txt", { toolUseResult: { stdout: "a.txt", stderr: "" } }),
    call("t2", "Read", { file_path: "/Users/x/shop/a.txt" }), result("t2", "one"), { ...call("t9", "Bash", { command: "of a helper" }), isSidechain: true },
    call("t3", "mcp__ccd_turn__wrap_up", { description: "internal" }), result("t3", "ok"),
    call("t4", "mcp__claude_ai_Google_Drive__search_files", {}), result("t4", "none"),
    { type: "user", isMeta: true, message: { content: [{ type: "text", text: "a picture was made smaller" }] } }, { type: "queue-operation" }, text("Two orders came."),
  ));
  assert.equal(others.length, 0);
  assert.deepEqual([turn.question, turn.status, turn.assistant_response, turn.brings], ["Look at the shop.", "completed", "Two orders came.", true]);
  assert.deepEqual(steps(turn), [
    ["progress", "", "I look at the orders first.", ""], ["progress", "", "Two orders are new.\n\nI look.", ""], ["tool", "vm_exec", "ls", "succeeded"], ["tool", "vm_read_file", "a.txt", "succeeded"], ["tool", "own_tool", "search_files", "succeeded"],
  ]);
  assert.deepEqual(turn.agent_activity.find(({ name }) => name === "own_tool").server, "Google Drive");
  assert.equal(turn.agent_activity.find(({ command }) => command === "ls").output, "a.txt");
  assert.equal(turn.agent_activity.find(({ command }) => command === "ls").duration_ms, MINUTE);
  assert.deepEqual([turn.created_at, turn.agent_settings.planned], [new Date(BEGAN + MINUTE).toISOString(), { task: RUN.task, due: new Date(BEGAN).toISOString() }]);
  assert.ok(!JSON.stringify(turn).includes("/Users/x"), "no path leaves the computer");
  assert.ok(!JSON.stringify(turn).includes("internal"));
});

test("only what the person wrote is a question of its own, and news after the end changes nothing of the report", async () => {
  const lines = record(
    trigger("Look."), text("The report."), news, call("t1", "Bash", { command: "check" }), result("t1", "green"), text("The build is green."),
    human([{ type: "text", text: "And the bills?" }, { type: "image", source: {} }]),
    { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt: "only this year", origin: { kind: "human" } } }, text("None are open."),
    { type: "user", isCompactSummary: true, message: { content: "This session is continued" } },
  );
  const [first, second, ...others] = await read(lines);
  assert.equal(others.length, 0);
  assert.deepEqual([first.assistant_response, second.question, second.assistant_response], ["The report.\n\nThe build is green.", "And the bills?", "None are open."]);
  assert.equal(second.agent_settings.planned, undefined, "somebody wrote that one");
  assert.ok(second.agent_activity.some(({ from_user: mine, text: words }) => mine && words === "only this year"));
  assert.deepEqual((await read(lines)).map(({ id }) => id), [first.id, second.id], "read again it is the same");
});

test("a run that broke off says why, and one the app is still at is not told", async () => {
  const code = async (...entries) => (await read(record(...entries))).map(({ status, error_code: why = "" }) => [status, why]);
  assert.deepEqual(await code(trigger("a"), limit), [["failed", "limit_reached"]]);
  assert.deepEqual(await code(trigger("a"), limit, human("go on"), text("Done.")), [["failed", "limit_reached"], ["completed", ""]]);
  assert.deepEqual(await code(trigger("a"), limit, text("Done after all.")), [["completed", ""]]);
  assert.deepEqual(await code(trigger("a"), call("t1", "Bash", { command: "ls" })), [["failed", "interrupted"]]);
  assert.deepEqual(await code(trigger("a"), { type: "user", message: { content: [{ type: "text", text: "[Request interrupted by user]" }] } }), [["failed", "cancelled"]]);
  const lines = record(trigger("a"), text("Done."), human("more"), text("I look.", "tool_use"));
  assert.deepEqual((await read(lines, {}, { now: BEGAN + 5 * MINUTE })).map(({ question: asked }) => asked), ["a"]);
  assert.deepEqual(await read(["{half", "", JSON.stringify({ type: "user" })]), []);
});

test("a very long run stays small enough for the page, and keeps how it ended", async () => {
  const many = Array.from({ length: 300 }, (_, index) => [call(`t${index}`, "Bash", { command: `step ${index}` }), result(`t${index}`, "x".repeat(4000))]).flat();
  const [turn] = await read(record(trigger("a"), ...many, text("Done.")));
  assert.ok(Buffer.byteLength(JSON.stringify(turn)) < 550_000);
  const shell = turn.agent_activity.filter(({ name }) => name === "vm_exec");
  assert.deepEqual([shell.length, shell[0].output, shell.at(-1).output.length, turn.assistant_response], [300, undefined, 4000, "Done."]);
});

/** What the app and Claude Code keep of one task with one run, in the folder the person allowed. */
function keep(user, cwd, lines, session = {}) {
  const own = path.join(user, APP, "claude-code-sessions/account/org");
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, "scheduled-tasks.json"), JSON.stringify({ scheduledTasks: [{ id: "shop-check", cronExpression: "15 7 * * *", enabled: true, cwd }] }));
  fs.writeFileSync(path.join(own, "local_1.json"), JSON.stringify({ scheduledTaskId: "shop-check", createdAt: BEGAN, lastActivityAt: BEGAN + MINUTE, completedTurns: 1, cliSessionId: SESSION, cwd, model: "claude-opus-5-6", ...session }));
  const records = path.join(user, ".claude/projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(records, { recursive: true });
  fs.writeFileSync(path.join(records, `${SESSION}.jsonl`), `${lines.join("\n")}\n`);
}

test("opened by an approved browser it is a chat of its own that goes on here", async (t) => {
  const { server, app, browser, user, project, folder, drivers } = await granted(t);
  const lines = record(trigger("Look at the shop."), text("Two orders came."));
  keep(user, project, lines);
  app.providers.states.claude.models = claudeModels([{ value: "opus", displayName: "Opus", resolvedModel: "claude-opus-5-6" }]);
  const before = JSON.stringify(everything(user));
  const send = (way, body) => browser.send(server, way, body);
  const [task] = (await send("POST /schedules", {})).json.tasks;
  assert.deepEqual([task.runs.length, task.runs[0].opens, /^[0-9a-f]{16}$/.test(task.runs[0].id)], [1, true, true]);
  const body = { task: task.id, run: task.runs[0].id, title: "Shop check · 25 Dec" };
  assert.equal((await server.ask("POST", "/schedules/open", body)).json.code, "proof_required");
  assert.equal(app.store.chats.size, 0);

  const { status, json } = await send("POST /schedules/open", body);
  assert.deepEqual([status, json.bookmark_meta.title, json.bookmark_meta.project.id, json.bookmark_meta.provider], [201, "Shop check · 25 Dec", folder, "claude"]);
  const chat = json.chat_id;
  assert.equal(json.bookmark_meta.timestamp, new Date(BEGAN + 2 * MINUTE).toISOString(), "it stands where the run was, not where the click is");
  assert.equal((await send("POST /schedules/open", body)).json.chat_id, chat);
  const [turn] = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
  assert.deepEqual([turn.question, turn.consensus, turn.agent_settings.model_id, turn.agent_settings.label], ["Look at the shop.", "Two orders came.", "plan:claude:opus", "Claude Opus 5.6"]);

  const reviewed = await send(`POST /agent/chats/${chat}/turns/${turn.id}/review`, { client_request_id: "check-1", model_id: "plan:chatgpt:gpt-test" });
  assert.equal(reviewed.status, 200, "the other plan can check it like any answer of this one");

  assert.equal((await server.ask("POST", "/agent", question(chat, "And now?", { project: { id: folder, access: "own" } }))).json.code, "proof_required", "what Claude read there may be the person's");
  const went = await send("POST /agent", question(chat, "And now?", { project: { id: folder, access: "folder" } }));
  assert.equal(went.frames.at(-1).type, "final");
  const { text: told, session } = drivers.claude.log.at(-1);
  assert.equal(session, "", "never the session of the app");
  assert.match(told, /Look at the shop\.[^]*Two orders came\.[^]*And now\?$/);
  assert.equal(JSON.stringify(everything(user)), before, "nothing of the app is ever written");
  assert.equal((await send("POST /schedules/open", body)).json.chat_id, chat, "also once it went on here");

  assert.equal((await send("POST /schedules/open", { ...body, run: "f".repeat(16) })).json.code, "run_unknown");
  assert.equal((await send("POST /schedules/open", { ...body, run: "../../etc" })).status, 422);
});

test("a run that is not over, or of which no record is left, does not open", async (t) => {
  const { server, browser, user } = await granted(t);
  const runs = async () => (await browser.send(server, "POST /schedules", {})).json.tasks[0].runs;
  keep(user, "/elsewhere", record(trigger("a"), text("b")), { completedTurns: 0, lastActivityAt: Date.now() });
  assert.deepEqual((await runs()).map(({ state, opens }) => [state, opens]), [["running", undefined]]);
  keep(user, "/elsewhere", ["nonsense"], { completedTurns: 2 });
  const [run] = await runs(), task = (await browser.send(server, "POST /schedules", {})).json.tasks[0].id;
  assert.equal((await browser.send(server, "POST /schedules/open", { task, run: run.id })).json.code, "run_unreadable");
  fs.rmSync(path.join(user, ".claude"), { recursive: true });
  assert.equal((await runs())[0].opens, undefined);
  assert.equal((await browser.send(server, "POST /schedules/open", { task, run: run.id })).json.code, "run_unknown");
  keep(user, "/elsewhere", record(trigger("a"), text("b")), { cliSessionId: "../../secrets" });
  assert.equal((await runs())[0].opens, undefined);
});

const everything = (home) => [APP, ".claude"].flatMap((dir) => fs.readdirSync(path.join(home, dir), { recursive: true }).sort().map((name) => {
  const file = path.join(home, dir, name), { mtimeMs } = fs.statSync(file);
  return [name, mtimeMs];
}));

test("version evidence: an imported second answer without a model cannot inherit a version", async () => {
  const missing = text("No model.");
  delete missing.message.model;
  const [first, second] = await read(record(trigger("One"), text("From Opus"), human("Two"), missing));
  assert.equal(first.agent_settings.label, "Claude Opus 5.6");
  assert.doesNotMatch(JSON.stringify(second.agent_settings), /5[.-]6/);
  assert.match(second.agent_settings.label, /unknown|unbekannt/i);
  const [unidentified] = await read(record(trigger("One"), missing));
  assert.match(unidentified.agent_settings.label, /unknown|unbekannt/i);
});

test("answer evidence: a tool and an unlabelled final message within the same imported question", async () => {
  const last = text("Done.");
  delete last.message.model;
  const lines = () => read(record(trigger("One"), call("t", "Read", { file_path: "/a" }), result("t", "x"), last));
  assert.ok(!(await lines())[0].agent_settings.answered_model);
  last.message.id = "another";
  const [turn] = await lines();
  assert.match(turn.agent_settings.label, /unknown|unbekannt/i);
  assert.ok(!turn.agent_settings.answered_model);
});

for (const [first, second, size, label, actual] of [
  ["claude-opus-5-6", "claude-opus-5-7", 9, "Claude Opus"],
  ["", "claude-opus-5-7", 9, "Claude Opus"],
  ["claude-haiku-5-5", "claude-opus-5-7", 9, "Claude"],
  ["claude-opus-5-6", "claude-opus-5-6", 9, "Claude Opus 5.6", "claude-opus-5-6"],
  ["claude-opus-5-6", "claude-opus-5-7", 200000, "Claude Opus 5.6", "claude-opus-5-6"],
  ["claude-opus-5-6", "claude-opus-5-7", 199997, "Claude Opus"],
]) test("joined imported text from " + first + " and " + second + " after " + size + " characters", async () => {
  const one = text("x".repeat(size)), two = text("Done.");
  Object.assign(one.message, { id: "one", model: first });
  Object.assign(two.message, { id: "two", model: second });
  const [turn] = await read(record(trigger("Test"), one, news, two));
  assert.equal(turn.assistant_response, ("x".repeat(size) + "\n\nDone.").slice(0, 200000));
  assert.deepEqual([turn.agent_settings.label, turn.agent_settings.answered_model], [label, actual]);
});
