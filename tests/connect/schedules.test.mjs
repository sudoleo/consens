/** What Claude and ChatGPT do on a schedule, read from what their programs keep. */
process.env.TZ = "Europe/Berlin";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { claudeModels } from "../../connect/providers/claude.mjs";
import { Schedules } from "../../connect/schedules.mjs";
import { TASK_CHARS } from "../../connect/planned.mjs";
import { granted, tempDir } from "./helpers.mjs";

const NOW = Date.parse("2026-12-24T12:00:00+01:00");
const HOUR = 3_600_000;

function write(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  }
}
const APP = { darwin: "Library/Application Support/Claude", win32: "AppData/Roaming/Claude" }[process.platform] || ".config/Claude";
const reader = (home, more = {}) => new Schedules({ home, env: {}, clock: () => NOW, ...more });
const state = (found, id) => found.sources.find((source) => source.id === id).state;
const session = (task, began, more = {}) => ({ sessionId: "x", scheduledTaskId: task, createdAt: began, lastActivityAt: began + 60_000, completedTurns: 1, ...more });

test("the tasks of Claude's app come with their words, their runs and when they are due", async () => {
  const home = tempDir();
  const own = `${APP}/claude-code-sessions/account/org`;
  const skill = path.join(home, ".claude/scheduled-tasks/morning-post/SKILL.md");
  const ran = NOW - 90 * 60_000;
  write(home, {
    [skill.slice(home.length + 1)]: "---\nname: morning-post\ndescription: \"Reads the post.\"\n---\n\nRead the post.\r\nThen tell me.\n",
    [`${own}/scheduled-tasks.json`]: { scheduledTasks: [
      { id: "morning-post", cronExpression: "15 7 * * *", enabled: true, filePath: skill, model: "claude-opus-5-6", cwd: "/Users/x/shop", lastRunAt: new Date(ran).toISOString(), lastScheduledFor: "2026-12-24T06:15:00.000Z" },
      { id: "paused", cronExpression: "0 9 * * 1", enabled: false, filePath: "/nowhere" },
      { id: "party", fireAt: "2026-12-31T20:00:00.000Z", enabled: true },
      { id: "long-ago", fireAt: NOW - 30 * 24 * HOUR, enabled: false, lastRunAt: new Date(NOW - 30 * 24 * HOUR).toISOString() },
      { id: "away", cronExpression: "0 9 * * *", enabled: true, place: { kind: "ssh" } }, "nonsense", { cronExpression: "* * * * *" },
    ] },
    [`${own}/local_1.json`]: session("morning-post", ran, { postTurnSummary: { status_category: "completed", status_detail: "3 letters" }, turnWrapUp: { description: "Three letters came." } }),
    [`${own}/local_2.json`]: session("morning-post", ran - 24 * HOUR, { postTurnSummary: { status_category: "blocked", status_detail: "a bill", needs_action: "pay the bill" } }),
    [`${own}/local_3.json`]: session("morning-post", ran - 48 * HOUR, { postTurnSummary: { status_category: "blocked", needs_action: "old" }, isArchived: true }),
    [`${own}/local_4.json`]: session("morning-post", ran - 72 * HOUR, { completedTurns: 0 }),
    [`${own}/local_5.json`]: { sessionId: "y", createdAt: NOW }, [`${own}/local_6.json`]: '{"scheduledTaskId": half',
    // The account used before: nobody writes this file any more.
    [`${APP}/claude-code-sessions/other/org/scheduled-tasks.json`]: { scheduledTasks: [{ id: "of-another-account", cronExpression: "0 1 * * *", enabled: true }] },
  });
  fs.utimesSync(path.join(home, `${APP}/claude-code-sessions/other/org/scheduled-tasks.json`), 1, 1);
  const found = await reader(home).read();
  assert.deepEqual(found.sources, [{ id: "claude_app", state: "ready" }, { id: "claude_cowork", state: "absent" }, { id: "claude_cloud", state: "absent" }, { id: "chatgpt_app", state: "absent" }]);
  assert.deepEqual(found.tasks.map(({ name, enabled, next, where, rhythm }) => [name, enabled, next, where, rhythm.every]), [
    ["Morning post", true, "2026-12-25T06:15:00.000Z", "computer", "day"], ["paused", false, null, "computer", "week"],
    ["party", true, "2026-12-31T20:00:00.000Z", "computer", "once"], ["away", true, "2026-12-25T08:00:00.000Z", "elsewhere", "day"],
  ]);
  const [post] = found.tasks;
  assert.match(post.id, /^[0-9a-f]{16}$/);
  assert.deepEqual([post.about, post.prompt, post.folder, post.model, post.source], ["Reads the post.", "Read the post.\nThen tell me.", "shop", "claude-opus-5-6", "claude_app"]);
  assert.deepEqual(post.runs.map(({ state: how, text, needs, due }) => [how, text, needs, due]), [
    ["done", "Three letters came.", "", "2026-12-24T06:15:00.000Z"], ["needs", "a bill", "pay the bill", null], ["done", "", "", null], ["stopped", "", "", null],
  ]);
  assert.ok(!JSON.stringify(found).includes("/Users/x"), "a folder is called by its name, never by its path");
});

test("a run nobody finds a session of is still one, and a file that cannot be read is said to be so", async () => {
  const home = tempDir();
  const file = `${APP}/local-agent-mode-sessions/account/org/scheduled-tasks.json`;
  write(home, { [file]: { scheduledTasks: [{ id: "a", cronExpression: "0 9 * * *", enabled: true, lastRunAt: "2026-12-24T08:00:10.000Z", lastScheduledFor: "2026-12-24T08:00:00.000Z" }] } });
  const schedules = reader(home);
  const [task] = (await schedules.read()).tasks;
  assert.deepEqual(task.runs, [{ at: "2026-12-24T08:00:10.000Z", due: null, state: "", text: "", needs: "", url: "" }]);
  write(home, { [file]: "{half" });
  const found = await schedules.read();
  assert.deepEqual([state(found, "claude_cowork"), found.tasks], ["failed", []]);
});

test("ChatGPT's tasks come from their files, and what came of them from its records", async (t) => {
  const home = tempDir();
  write(home, {
    ".codex/automations/news/automation.toml": 'version = 1\nid = "news"\nkind = "cron"\nname = "Morning news"\nprompt = """Read the news.\nBe short."""\nstatus = "ACTIVE"\nrrule = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0"\nmodel = "gpt-6.3"\ncwds = ["/Users/x/paper"]\n',
    ".codex/automations/off/automation.toml": 'id = "off"\nname = "Off"\nstatus = "PAUSED"\nrrule = "FREQ=DAILY;BYHOUR=8"\n',
    ".codex/automations/half/automation.toml": 'id = "half',
  });
  const before = await reader(home).read();
  assert.deepEqual(before.tasks.map(({ name, enabled, next, folder }) => [name, enabled, next, folder]), [["Morning news", true, "2026-12-25T08:00:00.000Z", "paper"], ["Off", false, null, ""]]);
  assert.equal(before.tasks[0].prompt, "Read the news.\nBe short.");
  const sqlite = await import("node:sqlite").catch(() => null);
  if (!sqlite) { t.skip("this Node has no SQLite"); return; }
  fs.mkdirSync(path.join(home, ".codex/sqlite"));
  const db = new sqlite.DatabaseSync(path.join(home, ".codex/sqlite/codex.db"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE automations(id TEXT, next_run_at INTEGER, last_run_at INTEGER); CREATE TABLE automation_runs(automation_id TEXT, status TEXT, inbox_title TEXT, inbox_summary TEXT, created_at INTEGER)");
  db.prepare("INSERT INTO automations VALUES (?,?,?)").run("news", NOW + 2 * HOUR, NOW - HOUR);
  for (const row of [["news", "PENDING_REVIEW", "News", "Nothing new.", NOW - HOUR], ["news", "IN_PROGRESS", "", "", NOW]]) db.prepare("INSERT INTO automation_runs VALUES (?,?,?,?,?)").run(...row);
  const expect = async (how) => {
    const [news] = (await reader(home).read()).tasks;
    assert.deepEqual([news.next, news.runs.map(({ state: one, text }) => [one, text])], ["2026-12-24T13:00:00.000Z", [["running", ""], ["done", "Nothing new."]]], how);
  };
  await expect("while the app has it open");
  db.close();
  await expect("while the app is closed");
});

/** Speaks MCP as `claude mcp serve` does. `cloud.json` beside it holds the answers. */
const CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const cloud = JSON.parse(fs.readFileSync(path.join(__dirname, "cloud.json"), "utf8"));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  fs.appendFileSync(path.join(__dirname, "seen.jsonl"), JSON.stringify([process.argv.slice(2).join(" "), method, params?.arguments]) + "\\n");
  if (id === undefined) return;
  const said = method === "initialize" ? {} : cloud.refused ? { isError: true, content: [{ type: "text", text: "no such tool" }] }
    : { content: [{ type: "text", text: JSON.stringify({ status: 200, json: JSON.stringify(cloud[params.arguments.trigger_id || params.arguments.action]) }) }] };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result: said }));
});
`;

test("tasks in Claude's cloud are asked for with two calls that only read", { skip: process.platform === "win32" }, async () => {
  const home = tempDir();
  write(home, { "bin/claude": CLAUDE, "bin/cloud.json": {
    list: { data: [
      { id: "trig_1", name: "Weekly report", cron_expression: "0 7 * * 1", enabled: true, next_run_at: "2026-12-28T07:03:00Z", session_request: { events: [{ payload: { message: { role: "user", content: "Write the report." } } }], config: { model: "claude-sonnet-5-6" } } },
      { id: "trig_2", name: "Once", run_once_at: "2026-12-23T09:00:00Z", enabled: false }, { id: "trig_3", name: "On a push", enabled: true }, { name: "without an id" },
    ] },
    trig_1: { data: [{ id: "session_01", title: "Report of week 51", status: "completed", created_at: "2026-12-21T07:03:00Z" }, { id: "session_00", status: "failed", created_at: "2026-12-14T07:03:00Z", url: "https://evil.example.com" }] },
    trig_2: { data: [] }, trig_3: "nonsense",
  } });
  const command = path.join(home, "bin/claude");
  fs.chmodSync(command, 0o755);
  let now = NOW;
  const schedules = reader(home, { claude: () => command, clock: () => now });
  const found = await schedules.read();
  assert.equal(state(found, "claude_cloud"), "ready");
  assert.deepEqual(found.tasks.map(({ name, rhythm, next, over, url }) => [name, rhythm.every, rhythm.times[0], next, over, url]), [
    ["Weekly report", "week", "08:00", "2026-12-28T07:03:00.000Z", false, "https://claude.ai/code/routines/trig_1"],
    ["Once", "once", "2026-12-23T09:00:00.000Z", null, true, "https://claude.ai/code/routines/trig_2"],
    ["On a push", "event", undefined, null, false, "https://claude.ai/code/routines/trig_3"],
  ]);
  assert.deepEqual([found.tasks[0].prompt, found.tasks[0].model], ["Write the report.", "claude-sonnet-5-6"]);
  assert.deepEqual(found.tasks[0].runs.map(({ state: how, text, url }) => [how, text, url]), [["done", "Report of week 51", "https://claude.ai/code/session_01"], ["failed", "", "https://claude.ai/code/session_00"]]);
  const seen = () => fs.readFileSync(path.join(home, "bin/seen.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(seen().every(([args]) => args === "mcp serve"));
  assert.deepEqual([...new Set(seen().filter(([, method]) => method === "tools/call").map(([, , { action }]) => action))], ["list", "list_runs"]);
  const asked = seen().length;
  now += 30_000;
  await schedules.read();
  assert.equal(seen().length, asked, "not again within a minute");
  now += 60_000;
  write(home, { "bin/cloud.json": { refused: true } });
  assert.equal(state(await schedules.read(), "claude_cloud"), "failed");
});

test("only a browser approved at the computer reads them", async (t) => {
  const { server, browser, user } = await granted(t);
  write(user, { [`${APP}/claude-code-sessions/a/o/scheduled-tasks.json`]: { scheduledTasks: [{ id: "secret-plan", cronExpression: "0 9 * * *", enabled: true }] } });
  const refused = await server.ask("POST", "/schedules", {});
  assert.deepEqual([refused.status, refused.json.code], [403, "proof_required"]);
  assert.ok(!refused.text.includes("ecret"));
  const read = await server.ask("POST", "/schedules", await browser.sign("POST /schedules", {}));
  assert.deepEqual([read.status, read.json.tasks.map(({ name }) => name)], [200, ["Secret plan"]]);
});

test("a task says what it is made of in consens: its times, its model and its folder, or that one of them is missing", async (t) => {
  const { app, server, browser, user, folder } = await granted(t);
  app.providers.states.claude.models = claudeModels([{ value: "opus", displayName: "Opus", resolvedModel: "claude-opus-5-6" }]);
  const [{ path: place }] = app.access.places;
  write(user, {
    [`${APP}/claude-code-sessions/a/o/scheduled-tasks.json`]: { scheduledTasks: [
      { id: "all", cronExpression: "0 9 */3 * *", enabled: true, model: "claude-opus-5-6", cwd: `${place}${path.sep}` },
      { id: "none", cronExpression: "*/20 9-17 * * *", enabled: true, model: "claude-opus-4-1", cwd: path.dirname(place) },
      { id: "bare", fireAt: Date.now() + HOUR, enabled: true, cwd: 7 },
    ] },
    ".codex/automations/news/automation.toml": 'id = "news"\nname = "News"\nprompt = "Read."\nstatus = "ACTIVE"\nrrule = "FREQ=WEEKLY;BYDAY=FR;BYHOUR=7;BYMINUTE=0"\n',
  });
  const read = await server.ask("POST", "/schedules", await browser.sign("POST /schedules", {}));
  const [all, none, bare, news] = read.json.tasks;
  assert.deepEqual([all.when, all.model_id, all.folder_id], [{ every: "days", n: 3, time: "09:00" }, "plan:claude:opus", folder]);
  assert.deepEqual([none.when, none.model_id, none.folder_id], [null, "", ""]);
  assert.deepEqual([bare.when.every, bare.model_id, bare.folder_id, bare.folder], ["once", "", "", ""]);
  assert.deepEqual(news.when, { every: "weekly", time: "07:00", day: 5 });
  assert.ok(read.json.tasks.every((task) => !("cwd" in task)) && !read.text.includes(place));
  // An older page only knows the schedule id and the matching list entry.
  const body = { id: "b".repeat(32), taken: all.id, text: "Read.", when: all.when, project: { id: "", access: "own" }, model_id: all.model_id };
  const { json: { task } } = await browser.send(server, "POST /planned", body);
  assert.equal(task.taken_model, "claude-opus-5-6");
  assert.equal(task.model_id, "plan:claude:claude-opus-5-6");
});

test("a prompt that does not fit says that it was cut, and the answer stays within the line", async () => {
  const home = tempDir();
  const told = (id, words) => {
    const file = path.join(home, `.claude/scheduled-tasks/${id}/SKILL.md`);
    write(home, { [file.slice(home.length + 1)]: `---\nname: ${id}\n---\n${words}` });
    return { id, cronExpression: "0 9 * * *", enabled: true, filePath: file };
  };
  const list = (tasks) => write(home, { [`${APP}/claude-code-sessions/a/o/scheduled-tasks.json`]: { scheduledTasks: tasks } });
  list([told("fits", "x".repeat(TASK_CHARS)), told("longer", "x".repeat(TASK_CHARS + 1))]);
  assert.deepEqual((await reader(home).read()).tasks.map(({ prompt, cut }) => [prompt.length, cut]), [[TASK_CHARS, undefined], [TASK_CHARS, true]]);
  list(Array.from({ length: 60 }, (_, i) => told(`t${i}`, "ü".repeat(TASK_CHARS))));
  const found = await reader(home).read();
  assert.ok(Buffer.byteLength(JSON.stringify(found)) < 1024 * 1024);
  assert.equal(found.tasks[0].cut, undefined);
  assert.equal(found.tasks.at(-1).cut, true);
});

test("an older tab must reopen an import after the original is lost", async t => {
  const { app, server, browser, user } = await granted(t);
  app.providers.states.claude.models = claudeModels([{ value: "opus", displayName: "Opus", resolvedModel: "claude-opus-5-6" }]);
  const source = APP + "/claude-code-sessions/a/o/scheduled-tasks.json";
  write(user, { [source]: { scheduledTasks: [{ id: "fixed", cronExpression: "0 9 * * *", enabled: true, model: "claude-opus-5-6" }] } });
  const read = () => browser.send(server, "POST /schedules", {});
  const [first] = (await read()).json.tasks;
  assert.equal(first.model_id, "plan:claude:opus");
  for (const scheduledTasks of [[], [{ id: "fixed", cronExpression: "0 9 * * *", enabled: true }]]) {
    write(user, { [source]: { scheduledTasks } });
    await read();
    const reply = await browser.send(server, "POST /planned", { id: "c".repeat(32), taken: first.id, text: "Read.", when: first.when, project: { id: "", access: "own" }, model_id: first.model_id });
    assert.deepEqual([reply.status, reply.json.code, app.planned.tasks.size], [409, "task_changed", 0]);
  }
});

for (const change of ["refreshed menu", "source", "cached menu", "other plan", "stale menu"]) test("a pinned import from an old tab cannot drift with the " + change, async t => {
  const { app, server, browser, user } = await granted(t);
  const menu = version => { app.providers.states.claude.models = claudeModels([{ value: "opus", displayName: "Opus", resolvedModel: version }]); };
  const read = async model => {
    write(user, { [APP + "/claude-code-sessions/a/o/scheduled-tasks.json"]: { scheduledTasks: [{ id: "pinned", cronExpression: "0 9 * * *", enabled: true, model }] } });
    return (await browser.send(server, "POST /schedules", {})).json.tasks[0];
  };
  const fixed = "claude-opus-5-6";
  menu(fixed);
  const first = await read(fixed);
  const body = { id: "c".repeat(32), taken: first.id, text: "Read.", when: first.when, project: { id: "", access: "own" }, model_id: first.model_id };
  assert.equal(first.model_id, "plan:claude:opus");
  if (change === "other plan") body.model_id = "plan:chatgpt:gpt-test";
  else if (change === "stale menu") app.providers.states.claude.models_stale = true;
  else menu("claude-opus-5-7");
  if (change !== "cached menu") await read(change === "source" ? "opus" : fixed);
  const response = await browser.send(server, "POST /planned", body);
  assert.deepEqual([response.status, response.json.code, app.planned.tasks.size], [409, "task_changed", 0]);
  const explicit = { ...body, taken_model: fixed, model_id: "plan:claude:" + fixed };
  for (let i = 0; i < 2; i++) assert.equal((await browser.send(server, "POST /planned", explicit)).json.task.model_id, explicit.model_id);
  assert.equal(app.planned.tasks.size, 1);
});
