/** What the plans used on this computer: every request once, only sums, and only while somebody looks. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { locate } from "../../connect/paths.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession } from "../../connect/providers/claude.mjs";
import { Spent, codexParts, modelOf } from "../../connect/spent.mjs";
import { tempDir } from "./helpers.mjs";

const NOW = Date.parse("2026-12-26T10:30:00Z");
const HOUR = 3600e3, DAY = 24 * HOUR;
const SECRET = "/Users/someone/Geheimprojekt";

function computer(t, more = {}) {
  const home = tempDir(t);
  const paths = locate({ CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens") });
  assert.ok(paths.home.startsWith(home), "never the real folder");
  fs.mkdirSync(paths.home, { recursive: true });
  const at = { now: NOW };
  const make = (extra = {}) => new Spent({ paths, home, env: {}, clock: () => at.now, times: { rest: 0, fresh: 0, hold: 1 }, ...more, ...extra });
  return { home, paths, at, make, spent: make() };
}
function write(file, lines, { append = false, time = NOW } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs[append ? "appendFileSync" : "writeFileSync"](file, lines.map((line) => (typeof line === "string" ? line : `${JSON.stringify(line)}\n`)).join(""));
  fs.utimesSync(file, time / 1000, time / 1000);
}
async function counted(spent, options = { timezone: "UTC" }) {
  spent.look(options);
  await spent.settled();
  return spent.look(options);
}
const claude = (id, usage = {}, { model = "claude-opus-5-6", at = NOW - HOUR } = {}) => ({ type: "assistant", timestamp: new Date(at).toISOString(), cwd: SECRET, message: { id, model, content: [{ type: "text", text: "Ganz privat" }],
  usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 10 }, output_tokens: 5, ...usage } } });
const codex = (total, last, at = NOW - HOUR) => ({ type: "event_msg", timestamp: new Date(at).toISOString(), payload: { type: "token_count", info: { total_token_usage: { total_tokens: total }, last_token_usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 7, ...last } } } });
const opened = (model = "gpt-6.3-astra", more = {}) => [{ type: "session_meta", payload: { cwd: SECRET, ...more } }, { type: "turn_context", payload: { model, cwd: SECRET } }];
const project = (home, name) => path.join(home, ".claude", "projects", "-Users-someone-Geheimprojekt", name);
const rollout = (home, name = "rollout-1.jsonl", dir = "sessions/2026/12/26") => path.join(home, ".codex", dir, name);
/** [plan, model, consens, long, fast, …parts, requests] */
const day = (answer) => answer.days.map(([, ...rest]) => rest);

test("a request of Claude Code counts once, however many lines, files and looks it stands in", async (t) => {
  const { home, spent } = computer(t);
  write(project(home, "a.jsonl"), [claude("m1", { output_tokens: 1 }), { type: "user", message: { usage: {} } }, claude("m1", { output_tokens: 5 }), claude("m2"), claude("m3", {}, { model: "<synthetic>" })]);
  // The conversation branched off: its past stands in the new file as well.
  write(project(home, "b.jsonl"), [claude("m1"), claude("m2"), claude("m4")]);
  const answer = await counted(spent);
  assert.deepEqual(day(answer), [[0, "claude-opus-5-6", 0, 0, 0, 30, 300, 60, 30, 15, 3]]);
  assert.deepEqual(day(await counted(spent)), day(answer));
  assert.deepEqual(answer.sessions.filter(([days]) => days === 30), [[30, 0, 0, 2]]);
});

test("Codex says a state again without a new request, and an archived session is the same one", async (t) => {
  const { home, spent } = computer(t);
  const lines = [...opened(), codex(107), codex(107), codex(214), { type: "event_msg", payload: { type: "token_count", info: null } }];
  write(rollout(home), lines);
  const once = [[1, "gpt-6.3-astra", 0, 0, 0, 40, 160, 0, 0, 14, 2]];
  assert.deepEqual(day(await counted(spent)), once);
  fs.mkdirSync(path.join(home, ".codex", "archived_sessions"));
  fs.renameSync(rollout(home), rollout(home, "rollout-1.jsonl", "archived_sessions"));
  assert.deepEqual(day(await counted(spent)), once);
});

test("what comes after is read from where it ended, and half a line waits", async (t) => {
  const { home, at, spent, make } = computer(t);
  const file = project(home, "a.jsonl");
  const half = JSON.stringify(claude("m2"));
  write(file, [claude("m1"), half.slice(0, 80)]);
  assert.equal(day(await counted(spent))[0].at(-1), 1);
  write(file, [half.slice(80), "\n"], { append: true, time: NOW + 1000 });
  // Another start of the program knows it from its own file.
  const read = [];
  const next = make();
  const lines = next.lines.bind(next);
  next.lines = (text, ...rest) => { read.push(text.length); return lines(text, ...rest); };
  at.now += 2000;
  assert.equal(day(await counted(next))[0].at(-1), 2);
  assert.deepEqual(read, [half.length + 1]);
});

test("a file that became shorter, a damaged line and a damaged index cost nothing twice", async (t) => {
  const { home, paths, spent, make } = computer(t);
  const file = project(home, "a.jsonl");
  write(file, [claude("m1"), claude("m2"), claude("m3")]);
  assert.equal(day(await counted(spent))[0].at(-1), 3);
  write(file, ['{"type":"assistant","message":{"usage":{ broken\n', claude("m2"), claude("m9")], { time: NOW + 1000 });
  assert.equal(day(await counted(spent))[0].at(-1), 4);
  fs.writeFileSync(paths.spent, "{ not json");
  assert.equal(day(await counted(make()))[0].at(-1), 2);
});

test("only sums leave: no text, no path, no name, neither in the answer nor in the program's own file", { skip: process.platform === "win32" }, async (t) => {
  const { home, paths, spent } = computer(t);
  write(project(home, "a.jsonl"), [claude("msg_secret")]);
  write(rollout(home), [...opened(), codex(1)]);
  spent.note("claude", "claude-haiku-5-5", [1, 0, 0, 0, 1]);
  const said = JSON.stringify(await counted(spent)) + fs.readFileSync(paths.spent, "utf8") + fs.readFileSync(paths.spentOwn, "utf8");
  for (const word of ["Geheimprojekt", "someone", "privat", "msg_secret", "rollout", home]) assert.ok(!said.includes(word), word);
  for (const file of [paths.spent, paths.spentOwn]) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a chat of consens is told from the rest, with its helpers", async (t) => {
  const { home, paths, spent } = computer(t);
  const chat = path.join(paths.accounts, "k", "chats", "c1");
  write(path.join(chat, "chat.json"), [{ sessions: { claude: { id: "own-1" } } }]);
  write(path.join(chat, "codex", "sessions", "2026", "rollout-c.jsonl"), [...opened("gpt-6.2-sol"), codex(1)]);
  write(project(home, "own-1.jsonl"), [claude("m1")]);
  write(project(home, "own-1/subagents/agent-7.jsonl"), [claude("m2", {}, { model: "claude-haiku-5-5-20261001" })]);
  write(project(home, "other.jsonl"), [claude("m3")]);
  const answer = await counted(spent);
  assert.deepEqual(day(answer).map(([plan, model, ours, , , ...rest]) => [plan, model, ours, rest.at(-1)]).sort(),
    [[0, "claude-haiku-5-5", 1, 1], [0, "claude-opus-5-6", 0, 1], [0, "claude-opus-5-6", 1, 1], [1, "gpt-6.2-sol", 1, 1]]);
  assert.deepEqual(answer.sessions.filter(([days]) => days === 7).sort(), [[7, 0, 0, 1], [7, 0, 1, 1], [7, 1, 1, 1]]);
});

test("a day is the reader's day, an hour ago is among the last 24, and 91 days ago is gone", async (t) => {
  const { home, spent } = computer(t);
  const late = Date.parse("2026-12-24T23:30:00Z");
  write(project(home, "a.jsonl"), [claude("m0", {}, { at: NOW - 92 * DAY }), claude("m1", {}, { at: late }), claude("m2")]);
  const dates = async (timezone) => (await counted(spent, { timezone })).days.map(([date]) => date);
  assert.deepEqual(await dates("UTC"), ["2026-12-24", "2026-12-26"]);
  assert.deepEqual(await dates("Europe/Berlin"), ["2026-12-25", "2026-12-26"]);
  assert.equal((await dates("Not/AZone")).length, 2);
  assert.deepEqual((await counted(spent)).hours.map(([at]) => at), [Date.parse("2026-12-26T09:00:00Z")]);
});

test("a long request and fast mode stand on their own, they have other prices", async (t) => {
  const { home, spent } = computer(t);
  write(project(home, "a.jsonl"), [claude("m1", { cache_read_input_tokens: 150_000 }), claude("m2", { cache_read_input_tokens: 300_000, speed: "fast" })]);
  assert.deepEqual(day(await counted(spent)).map(([, , , long, fast]) => [long, fast]).sort(), [[1, 0], [2, 1]]);
});

test("while the computer struggles or nobody asks any more, nothing is read", async (t) => {
  let strained = true;
  const { home, at, make } = computer(t);
  const spent = make({ strained: () => strained });
  write(project(home, "a.jsonl"), [claude("m1")]);
  const answer = await counted(spent);
  assert.deepEqual([answer.days, answer.paused], [[], true]);
  strained = false;
  assert.equal((await counted(spent)).days.length, 1);
  await spent.settled();
  // The page is closed in the middle of it: the clock runs, no question comes.
  write(project(home, "b.jsonl"), [claude("m2")]);
  spent.found = async () => { at.now += 30_000; return [{ file: project(home, "b.jsonl"), plan: "claude", key: "b", size: 1, time: NOW, new: 1 }]; };
  const take = t.mock.method(spent, "take");
  spent.look({});
  await spent.settled();
  assert.equal(take.mock.callCount(), 0);
});

test("one reader at a time, and none before somebody asks", async (t) => {
  const { spent, paths } = computer(t);
  const read = t.mock.method(spent, "read");
  assert.equal(read.mock.callCount(), 0);
  assert.ok(!fs.existsSync(paths.spent));
  assert.ok(spent.look({}).reading);
  spent.look({}); spent.look({});
  assert.equal(read.mock.callCount(), 1);
  await spent.settled();
});

test("what leaves no record of its own is written down by the program, once", async (t) => {
  const { spent } = computer(t);
  spent.note("chatgpt", "gpt-6.3-astra", codexParts({ input_tokens: 50, cached_input_tokens: 40, output_tokens: 3 }));
  spent.note("chatgpt", "gpt-6.3-astra", [0, 0, 0, 0, 0]);
  const one = [[1, "gpt-6.3-astra", 1, 0, 0, 10, 40, 0, 0, 3, 1]];
  const answer = await counted(spent);
  assert.deepEqual(day(answer), one);
  assert.deepEqual(answer.sessions, []);
  assert.deepEqual(day(await counted(spent)), one);
});

test("the names of models and the parts of OpenAI's numbers", () => {
  assert.equal(modelOf("claude-opus-5-6-20261101[1m]"), "claude-opus-5-6");
  assert.equal(modelOf("gpt-6.3-astra"), "gpt-6.3-astra");
  assert.deepEqual(codexParts({ input_tokens: 100, cached_input_tokens: 70, cache_write_input_tokens: 20, output_tokens: 9 }), [10, 70, 20, 0, 9]);
  assert.deepEqual(codexParts({ input_tokens: 10, cached_input_tokens: 70 }), [0, 10, 0, 0, 0]);
  assert.deepEqual(codexParts(), [0, 0, 0, 0, 0]);
});

test("a review of Claude tells what each answer took, not the sum since it began", () => {
  const said = [];
  const session = { spent: {}, onSpent: (...args) => said.push(args) };
  const result = (input, output) => ({ usage: { cache_creation: { ephemeral_5m_input_tokens: 4 } }, modelUsage: { "claude-opus-5-6": { inputTokens: input, cacheReadInputTokens: 0, cacheCreationInputTokens: 4, outputTokens: output } } });
  ClaudeSession.prototype.spend.call(session, result(10, 2));
  ClaudeSession.prototype.spend.call(session, result(25, 5));
  assert.deepEqual(said, [["claude-opus-5-6", [10, 0, 4, 0, 2]], ["claude-opus-5-6", [15, 0, 0, 0, 3]]]);
});

test("a review of ChatGPT counts each state once, a chat's own turns are in its record", () => {
  const said = [];
  const state = (total) => ({ method: "thread/tokenUsage/updated", params: { tokenUsage: { total: { totalTokens: total }, last: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 1 } } } });
  const session = (more) => Object.assign(Object.create(ChatGPTSession.prototype), { model: "gpt-6.3-astra", onSpent: (...args) => said.push(args), patches: new Map(), waiting: new Map(), unknown: { note() {}, message() {} }, ...more });
  const tell = (one, total) => { try { one.message(state(total)); } catch { /* the rest of the session is not here */ } };
  const review = session({ review: true });
  for (const total of [11, 11, 22]) tell(review, total);
  assert.deepEqual(said, [["gpt-6.3-astra", [6, 4, 0, 0, 1]], ["gpt-6.3-astra", [6, 4, 0, 0, 1]]]);
  tell(session({}), 11);
  assert.equal(said.length, 2);
});
