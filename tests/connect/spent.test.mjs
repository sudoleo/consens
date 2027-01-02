/** What the plans used on this computer: every request once, only sums, and only while somebody looks. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { locate } from "../../connect/paths.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession } from "../../connect/providers/claude.mjs";
import { Spent, codexParts, forgetHistory, modelOf } from "../../connect/spent.mjs";
import { granted, tempDir, until } from "./helpers.mjs";

const NOW = Date.parse("2026-12-26T10:30:00Z");
const HOUR = 3600e3, DAY = 24 * HOUR;
const SECRET = "/Users/someone/Geheimprojekt";

function computer(t, plans = ["claude", "chatgpt"]) {
  const home = tempDir(t);
  const paths = locate({ CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens") });
  assert.ok(paths.home.startsWith(home), "never the real folder");
  fs.mkdirSync(paths.home, { recursive: true });
  const at = { now: NOW };
  const device = { id: "mac", dir: path.join(paths.accounts, "k") };
  const make = (extra = {}) => new Spent({ paths, device, home, env: {}, clock: () => at.now, times: { rest: 0, fresh: 0, hold: 1 }, ...extra });
  const spent = make();
  for (const plan of plans) spent.choose(plan, true, spent.revision);
  return { home, paths, at, make, spent };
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
/** [plan, model, consens, long, fast, …parts, requests, 1M?] */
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

test("usage keeps explicitly reported 1M requests separate at the same model price, even for a review", async t => {
  const { home, spent } = computer(t, ["claude"]);
  const model = "claude-sonnet-5-6";
  write(project(home, "a.jsonl"), [claude("m1", {}, { model }), claude("m2", {}, { model: model + "-20261101[1m]" })]);
  spent.note("claude", model + "[1m]", [2, 0, 0, 0, 0]);
  const answer = await counted(spent);
  assert.deepEqual(day(answer).sort((a, b) => a[2] - b[2] || a.length - b.length), [
    [0, model, 0, 0, 0, 10, 100, 20, 10, 5, 1], [0, model, 0, 0, 0, 10, 100, 20, 10, 5, 1, 1],
    [0, model, 1, 0, 0, 2, 0, 0, 0, 0, 1, 1],
  ]);
  assert.deepEqual(answer.hours.map(row => [row[2], row[11], row[12]]), [[model, 1, undefined], [model, 1, 1], [model, 1, 1]]);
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
  const reader = next.readers.get("claude");
  const lines = reader.lines.bind(reader);
  reader.lines = (text, ...rest) => { read.push(text.length); return lines(text, ...rest); };
  at.now += 2000;
  assert.equal(day(await counted(next))[0].at(-1), 2);
  assert.deepEqual(read, [half.length + 1]);
});

for (const change of ["append", "replace", "rewrite", "same size", "during open"]) {
  test(`Claude request A survives ${change} and request B counts once after restart`, async t => {
    const { home, make, spent } = computer(t, ["claude"]);
    const file = project(home, "a.jsonl");
    const a = claude("m1"), b = claude("m2");
    write(file, [a]);
    assert.equal(day(await counted(spent))[0].at(-1), 1);
    await spent.settled();
    spent.stop();
    const replace = () => {
      write(file + ".tmp", change === "same size" ? [b] : [b, a]);
      fs.renameSync(file + ".tmp", file);
    };
    if (change === "during open") {
      write(file, [" "], { append: true });
      const open = fs.promises.open;
      let first = true;
      t.mock.method(fs.promises, "open", (name, ...args) => {
        if (first && name === file) { first = false; replace(); }
        return open(name, ...args);
      });
    } else if (change === "append") write(file, [b], { append: true });
    else if (change === "rewrite") write(file, [b, a]);
    else replace();
    const next = make();
    const read = t.mock.method(next.readers.get("claude"), "lines");
    assert.deepEqual(day(await counted(next)), [[0, "claude-opus-5-6", 0, 0, 0, 20, 200, 40, 20, 10, 2]]);
    assert.equal(read.mock.calls[0].arguments[0].length, Buffer.byteLength(JSON.stringify(b)) + 1 +
      (["append", "same size"].includes(change) ? 0 : Buffer.byteLength(JSON.stringify(a)) + 1));
    await next.settled();
    next.stop();
    assert.equal(day(await counted(make()))[0].at(-1), 2);
  });
}

for (const change of ["a timestamp change", "a replacement", "a replacement with the final usage"]) {
  test(`Claude's last request keeps its token increments after ${change}`, async t => {
    const { home, spent, make } = computer(t, ["claude"]);
    const file = project(home, "a.jsonl");
    const first = claude("m1", { output_tokens: 1 }), final = claude("m1", { output_tokens: 5 });
    write(file, [first]);
    assert.deepEqual(day(await counted(spent))[0].slice(-2), [1, 1]);
    await spent.settled();
    const complete = change === "a replacement with the final usage";
    if (change === "a timestamp change") fs.utimesSync(file, NOW / 1000, NOW / 1000 + 1);
    else {
      write(file + ".tmp", [complete ? final : first]);
      fs.renameSync(file + ".tmp", file);
    }
    spent.look();
    await spent.settled();
    spent.stop();
    if (!complete) write(file, [final], { append: true, time: NOW + 2000 });
    const next = make();
    const expected = [[0, "claude-opus-5-6", 0, 0, 0, 10, 100, 20, 10, 5, 1]];
    assert.deepEqual(day(await counted(next)), expected);
    await next.settled();
    fs.utimesSync(file, NOW / 1000, NOW / 1000 + 3);
    assert.deepEqual(day(await counted(next)), expected);
    await next.settled();
    next.stop();
  });
}

for (const prefix of ["new", "known"]) {
  test(`Claude's last request grows after a replacement with a ${prefix} earlier request`, async t => {
    const { home, spent, make } = computer(t, ["claude"]);
    const file = project(home, "a.jsonl");
    const earlier = claude("m0", { output_tokens: 7 });
    const first = claude("m1", { output_tokens: 1 }), final = claude("m1", { output_tokens: 5 });
    write(file, prefix === "new" ? [first] : [earlier, first]);
    spent.look();
    await spent.settled();
    write(file + ".tmp", prefix === "new" ? [earlier, final] : [earlier, first, final]);
    fs.renameSync(file + ".tmp", file);
    const expected = [[0, "claude-opus-5-6", 0, 0, 0, 20, 200, 40, 20, 12, 2]];
    assert.deepEqual(day(await counted(spent)), expected);
    await spent.settled();
    spent.stop();
    write(file + ".tmp", [earlier, first, final, final]);
    fs.renameSync(file + ".tmp", file);
    const next = make();
    assert.deepEqual(day(await counted(next)), expected);
    await next.settled();
    next.stop();
  });
}

test("replayed partial counts around an inserted request never lower the amounts already counted", async t => {
  const { home, spent } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  write(file, [claude("m1", { output_tokens: 1 })]);
  spent.look();
  await spent.settled();
  const partial = claude("m1", { input_tokens: 2, output_tokens: 3 });
  write(file + ".tmp", [partial, claude("m0", { output_tokens: 7 }), partial, claude("m1")]);
  fs.renameSync(file + ".tmp", file);
  assert.deepEqual(day(await counted(spent)), [[0, "claude-opus-5-6", 0, 0, 0, 20, 200, 40, 20, 12, 2]]);
  await spent.settled();
  spent.stop();
});

test("the last Claude request survives a restart in the middle of a rescan with new earlier requests", async t => {
  const { home, spent, make } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  const first = claude("m1", { output_tokens: 1 });
  write(file, [first]);
  spent.look();
  await spent.settled();
  spent.stop();
  const earlier = Array.from({ length: 100 }, (_, i) => claude("prefix-" + i, { output_tokens: 2 }));
  write(file + ".tmp", [...earlier, { text: "p".repeat(512 * 1024) }, first]);
  fs.renameSync(file + ".tmp", file);
  const partial = make({ times: { bytes: 1 } });
  partial.look();
  await partial.settled();
  partial.stop();
  const index = JSON.parse(fs.readFileSync(partial.files("claude").spent));
  const [cursor] = Object.values(index.files);
  assert.ok(cursor.at > 0 && cursor.at < fs.statSync(file).size);
  assert.ok(JSON.stringify(cursor).length < 1024, "no token list per request");
  const resumed = make();
  resumed.look();
  await resumed.settled();
  resumed.stop();
  const complete = JSON.parse(fs.readFileSync(resumed.files("claude").spent));
  assert.equal(Object.values(complete.files)[0].previous, undefined);
  write(file, [claude("m1", { output_tokens: 5 })], { append: true });
  const next = make();
  assert.deepEqual(day(await counted(next))[0].slice(-2), [205, 101]);
  await next.settled();
  next.stop();
});

test("a second replacement during a paused Claude request counts the remaining output once", async t => {
  const { home, spent, make } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  write(file, [claude("m1")]);
  spent.look();
  await spent.settled();
  spent.stop();
  write(file + ".tmp", [claude("m1"), claude("m2", { output_tokens: 1 }), { text: "p".repeat(512 * 1024) }, claude("m2")]);
  fs.renameSync(file + ".tmp", file);
  const paused = make({ times: { bytes: 1 } });
  paused.look();
  await paused.settled();
  paused.stop();
  const saved = JSON.parse(fs.readFileSync(paused.files("claude").spent));
  assert.deepEqual(Object.values(saved.rows)[0].slice(-2), [6, 2]);
  write(file + ".tmp", [claude("m1"), claude("m2"), { text: "q" }]);
  fs.renameSync(file + ".tmp", file);
  const next = make();
  assert.deepEqual(day(await counted(next))[0].slice(-2), [10, 2]);
  await next.settled();
  next.stop();
});

test("repeated interrupted replacements keep each pending Claude request once, including an unseen suffix", async t => {
  const { home, spent, make } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  const usage = (id, output_tokens) => claude("m" + id, { output_tokens });
  const padding = { text: "p".repeat(512 * 1024) };
  const cursor = () => Object.values(JSON.parse(fs.readFileSync(spent.files("claude").spent)).files)[0];
  write(file, [usage(0, 1)]);
  spent.look();
  await spent.settled();
  spent.stop();
  for (let step = 0; step < 24; step++) {
    const id = 1 + step % 4;
    write(file + ".tmp", [usage(id, 1 + step % 3), padding, usage(id, 5), usage(0, 5)]);
    fs.renameSync(file + ".tmp", file);
    const paused = make({ times: { bytes: 1 } });
    paused.look();
    await paused.settled();
    paused.stop();
    const saved = cursor();
    assert.equal(Object.keys(saved.previous).length, Math.min(step + 1, 5));
    assert.ok(JSON.stringify(saved).length < 1024, "repeated replacements must not accumulate copies");
  }
  const lines = [1, 2, 3, 4, 0].flatMap(id => [usage(id, 1), usage(id, 5), usage(id, 5)]);
  write(file + ".tmp", lines);
  fs.renameSync(file + ".tmp", file);
  const next = make();
  assert.deepEqual(day(await counted(next)), [[0, "claude-opus-5-6", 0, 0, 0, 50, 500, 100, 50, 25, 5]]);
  await next.settled();
  next.stop();
  assert.equal(cursor().previous, undefined);
  write(file, [usage(0, 7)], { append: true });
  const appended = make();
  assert.deepEqual(day(await counted(appended))[0].slice(-2), [27, 5]);
  await appended.settled();
  appended.stop();
});

test("a paused index with a single previous request keeps both counts after another replacement", async t => {
  const { home, spent, make } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  const index = spent.files("claude").spent;
  write(file, [claude("m1", { output_tokens: 1 })]);
  spent.look();
  await spent.settled();
  const [first] = Object.values(JSON.parse(fs.readFileSync(index)).files);
  write(file, [claude("m2", { output_tokens: 2 })], { append: true });
  spent.look();
  await spent.settled();
  spent.stop();
  const saved = JSON.parse(fs.readFileSync(index));
  const [entry] = Object.values(saved.files);
  entry.previous = { name: first.name, parts: first.parts };
  delete entry.hour;
  fs.writeFileSync(index, JSON.stringify(saved));
  write(file + ".tmp", [claude("m2"), claude("m1")]);
  fs.renameSync(file + ".tmp", file);
  const next = make();
  assert.deepEqual(day(await counted(next))[0].slice(-2), [10, 2]);
  await next.settled();
  next.stop();
});

test("a never completed replacement releases interrupted counts at the retention limit", async t => {
  const { home, spent, at } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  const cursor = () => Object.values(JSON.parse(fs.readFileSync(spent.files("claude").spent)).files)[0];
  write(file, [claude("m1")]);
  spent.look();
  await spent.settled();
  write(file + ".tmp", [claude("m2"), '{"unfinished":']);
  fs.renameSync(file + ".tmp", file);
  spent.look();
  await spent.settled();
  assert.equal(Object.keys(cursor().previous).length, 1);
  at.now += 92 * DAY;
  write(project(home, "b.jsonl"), [claude("m3", {}, { at: at.now })], { time: at.now });
  spent.look();
  await spent.settled();
  assert.equal(cursor().previous, undefined);
  assert.equal(cursor().parts, undefined);
  spent.stop();
});

test("archiving moves the Codex cursor, including its context, unfinished record and skipped count", async t => {
  const { home, spent, make } = computer(t, ["chatgpt"]);
  const half = JSON.stringify(codex(214));
  const broken = JSON.stringify(codex(108)).slice(0, -2) + "\n";
  write(rollout(home), [...opened(), codex(107), broken, half.slice(0, -3)]);
  const skipped = [[NOW - 1.5 * HOUR, 1, 1]];
  assert.deepEqual((await counted(spent)).skipped, skipped);
  await spent.settled();
  spent.stop();
  const archive = rollout(home, "rollout-1.jsonl", "archived_sessions");
  fs.mkdirSync(path.dirname(archive));
  fs.renameSync(rollout(home), archive);
  const next = make();
  const moved = await counted(next);
  assert.deepEqual(moved.skipped, skipped);
  assert.deepEqual(moved.sessions.filter(([range]) => range === 1), [[1, 1, 0, 1]]);
  await next.settled();
  const entries = Object.values(JSON.parse(fs.readFileSync(next.files("chatgpt").spent)).files);
  assert.deepEqual(entries.map(entry => entry.archived), [true]);
  write(archive, [half.slice(-3), "\n"], { append: true });
  const result = await counted(next);
  assert.deepEqual(result.skipped, skipped);
  assert.equal(day(result)[0].at(-1), 2);
});

test("only complete, recognisable usage errors count, by hour or separately without a date", async t => {
  const { home, spent, make } = computer(t, ["claude"]);
  const file = project(home, "hidden-session.jsonl");
  const broken = at => JSON.stringify(claude("private", {}, { at })).slice(0, -3) + "\n";
  const half = JSON.stringify(claude("b"));
  write(file, [claude("a"), broken(NOW - HOUR), broken(NOW - 12 * DAY), broken(NOW - 92 * DAY),
    { ...claude("x"), timestamp: "unknown" }, claude("y", { output_tokens: "wrong" }),
    'not json\n', '{"type":"user","message":{"usage":{ broken\n', claude("z", {}, { model: "<synthetic>" }), half.slice(0, -2)]);
  const skipped = [[NOW - 12 * DAY - HOUR / 2, 0, 1], [NOW - 1.5 * HOUR, 0, 2], [null, 0, 1]];
  const first = await counted(spent);
  assert.deepEqual(first.skipped, skipped);
  assert.equal(day(first)[0].at(-1), 1);
  await spent.settled();
  spent.stop();
  const snapshot = JSON.stringify(first) + fs.readFileSync(spent.files("claude").spent, "utf8");
  for (const word of ["hidden-session", "private", "privat", "Geheimprojekt", "someone", "wrong", home]) assert.ok(!snapshot.includes(word), word);
  write(file, [half.slice(-2), "\n"], { append: true });
  const next = make();
  const second = await counted(next);
  assert.deepEqual(second.skipped, skipped);
  assert.equal(day(second)[0].at(-1), 2);
  await next.settled();
  write(file + ".tmp", [claude("a"), claude("b"), broken(NOW - HOUR)]);
  fs.renameSync(file + ".tmp", file);
  assert.deepEqual((await counted(next)).skipped, [[NOW - 1.5 * HOUR, 0, 1]]);
  await next.settled();
  next.restrict([]);
  assert.deepEqual(next.look().skipped, []);
  assert.ok(next.choose("claude", false, next.revision));
  assert.ok(!fs.existsSync(next.files("claude").spent));
  assert.deepEqual(make().look().skipped, []);
});

for (const distance of [4096, 4097]) {
  test(`an in-place change ${distance} bytes before the cursor of a growing file`, async t => {
    const { home, spent, make } = computer(t, ["claude"]);
    const file = project(home, "a.jsonl");
    const line = id => JSON.stringify(claude(id)) + "\n";
    const first = line("A"), changed = line("B");
    const offset = first.indexOf('"A"') + 1;
    const padding = " ".repeat(distance - Buffer.byteLength(first.slice(offset)) - 3) + "{}\n";
    assert.equal(Buffer.byteLength(first.slice(offset) + padding), distance);
    write(file, [first, padding]);
    spent.look();
    await spent.settled();
    spent.stop();
    const before = fs.statSync(file, { bigint: true });
    write(file, [changed, padding, line("C")], { time: NOW + 1000 });
    const after = fs.statSync(file, { bigint: true });
    assert.equal(after.ino, before.ino);
    assert.equal(after.birthtimeNs, before.birthtimeNs);
    const next = make();
    const lines = t.mock.method(next.readers.get("claude"), "lines");
    const answer = await counted(next);
    // A remains counted. B is only found if the differing byte was sampled.
    assert.equal(day(answer)[0].at(-1), distance === 4096 ? 3 : 2);
    assert.equal(lines.mock.calls[0].arguments[0].length, distance === 4096 ? Number(after.size) : Buffer.byteLength(line("C")));
    await next.settled();
    next.stop();
  });
}

test("the open file's identity wins even when the previous boundary still matches", async t => {
  const { home, spent } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  const padding = { type: "user", text: "p".repeat(8192) };
  write(file, [claude("a"), padding]);
  assert.equal(day(await counted(spent))[0].at(-1), 1);
  await spent.settled();
  write(file + ".tmp", [claude("b"), padding, claude("a")]);
  fs.renameSync(file + ".tmp", file);
  assert.equal(day(await counted(spent))[0].at(-1), 2);
});

test("bad fields cannot expose private strings, stop the reader or mix providers' counters", async t => {
  const { home, spent } = computer(t);
  write(project(home, "hidden-session.jsonl"), [claude({ invalid: true }), claude("x", {}, { model: SECRET }),
    claude("y", {}, { model: "hidden-session.jsonl" }), claude("a")]);
  write(rollout(home), [...opened("person@example.com"), codex(10), ...opened(), codex(11),
    { type: "event_msg", payload: { type: "token_count", info: null } }]);
  const result = await counted(spent);
  assert.deepEqual(result.skipped, [[NOW - 1.5 * HOUR, 0, 3], [NOW - 1.5 * HOUR, 1, 1]]);
  assert.deepEqual(day(result).map(row => row.at(-1)), [1, 1]);
  await spent.settled();
  const saved = JSON.stringify(result) + result.plans.map(plan => fs.readFileSync(spent.files(plan).spent)).join("");
  for (const word of ["hidden-session", "Geheimprojekt", "person", "example.com"]) assert.ok(!saved.includes(word), word);
  assert.ok(spent.choose("claude", false, spent.revision));
  assert.deepEqual(spent.look().skipped, [[NOW - 1.5 * HOUR, 1, 1]]);
});

test("migrating a cursor without a fingerprint keeps own notes and deduplicates provider records", async t => {
  const { home, spent, make } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  write(file, [claude("a")]);
  spent.note("claude", "claude-opus-5-6", [1, 0, 0, 0, 1]);
  const requests = answer => day(answer).reduce((sum, row) => sum + row.at(-1), 0);
  assert.equal(requests(await counted(spent)), 2);
  await spent.settled();
  spent.stop();
  const index = spent.files("claude").spent;
  const kept = JSON.parse(fs.readFileSync(index));
  for (const entry of Object.values(kept.files)) {
    delete entry.identity;
    delete entry.guard;
    delete entry.changed;
  }
  fs.writeFileSync(index, JSON.stringify(kept));
  write(file, [claude("b"), claude("a")]);
  const next = make();
  assert.equal(requests(await counted(next)), 3);
  await next.settled();
  next.note("claude", "claude-opus-5-6", [1, 0, 0, 0, 1]);
  assert.equal(requests(await counted(next)), 4);
});

test("a damaged line waits for its newline and ages out without another change to the file", async t => {
  const { home, spent, at } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  write(file, [JSON.stringify(claude("broken")).slice(0, -4)]);
  assert.deepEqual((await counted(spent)).skipped, []);
  await spent.settled();
  write(file, ["\n"], { append: true });
  assert.deepEqual((await counted(spent)).skipped, [[NOW - 1.5 * HOUR, 0, 1]]);
  await spent.settled();
  at.now += 92 * DAY;
  assert.deepEqual((await counted(spent)).skipped, []);
});

test("a file that became shorter, a damaged line and a damaged index cost nothing twice", async (t) => {
  const { home, spent, make } = computer(t);
  const file = project(home, "a.jsonl");
  write(file, [claude("m1"), claude("m2"), claude("m3")]);
  assert.equal(day(await counted(spent))[0].at(-1), 3);
  write(file, ['{"type":"assistant","message":{"usage":{ broken\n', claude("m2"), claude("m9")], { time: NOW + 1000 });
  assert.equal(day(await counted(spent))[0].at(-1), 4);
  fs.writeFileSync(spent.files("claude").spent, "{ not json");
  assert.equal(day(await counted(make()))[0].at(-1), 2);
});

test("only sums leave: no text, no path, no name, neither in the answer nor in the program's own file", { skip: process.platform === "win32" }, async (t) => {
  const { home, spent } = computer(t);
  write(project(home, "a.jsonl"), [claude("msg_secret")]);
  write(rollout(home), [...opened(), codex(1)]);
  spent.note("claude", "claude-haiku-5-5", [1, 0, 0, 0, 1]);
  const files = [...Object.values(spent.files("claude")), spent.files("chatgpt").spent];
  const said = JSON.stringify(await counted(spent)) + files.map(file => fs.readFileSync(file, "utf8")).join("");
  for (const word of ["Geheimprojekt", "someone", "privat", "msg_secret", "rollout", home]) assert.ok(!said.includes(word), word);
  for (const file of files) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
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
  const reader = spent.readers.get("claude");
  reader.found = async () => { at.now += 30_000; return [{ file: project(home, "b.jsonl"), plan: "claude", key: "b", size: 1, time: NOW, new: 1 }]; };
  const take = t.mock.method(reader, "take");
  spent.look({});
  await spent.settled();
  assert.equal(take.mock.callCount(), 0);
});

test("one reader at a time, and none before somebody asks", async (t) => {
  const { spent } = computer(t);
  const read = t.mock.method(spent.readers.get("claude"), "read");
  assert.equal(read.mock.callCount(), 0);
  assert.ok(!fs.existsSync(spent.files("claude").spent));
  assert.ok(spent.look({}).reading);
  spent.look({}); spent.look({});
  await spent.settled();
  assert.equal(read.mock.callCount(), 1);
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

test("only an approved source is touched, including discovery, own notes and after restart", async (t) => {
  const { home, paths, make, spent } = computer(t, []);
  write(project(home, "a.jsonl"), [claude("m1")]);
  write(rollout(home), [...opened(), codex(1)]);
  const chat = path.join(paths.accounts, "k", "chats", "c");
  write(path.join(chat, "codex", "rollout-chat.jsonl"), [...opened(), codex(2)]);
  const calls = ["readdir", "stat", "open", "readFile"].map(name => t.mock.method(fs.promises, name));
  const touched = () => calls.flatMap(call => call.mock.calls.map(({ arguments: [file] }) => String(file))).filter(file => file.startsWith(home + path.sep));
  assert.deepEqual(spent.look().plans, []);
  assert.deepEqual(touched(), []);
  spent.note("chatgpt", "gpt-6", [1, 0, 0, 0, 0]);
  assert.ok(!fs.existsSync(spent.files("chatgpt").spentOwn));
  assert.ok(spent.choose("claude", true, spent.revision));
  assert.deepEqual(day(await counted(spent)).map(row => row[0]), [0]);
  await spent.settled();
  const next = make();
  assert.deepEqual(next.look().plans, ["claude"]);
  await next.settled();
  assert.ok(touched().includes(project(home, "a.jsonl")));
  assert.deepEqual(touched().filter(file => file.includes("codex")), []);
});

function holdRead(t, file, { closeBeforePause = false } = {}) {
  const blocked = Promise.withResolvers(), resume = Promise.withResolvers();
  const open = fs.promises.open;
  t.mock.method(fs.promises, "open", async (name, ...args) => {
    const handle = await open(name, ...args);
    if (name === file) {
      const read = handle.read.bind(handle);
      handle.read = async (...parts) => {
        const bytes = await read(...parts);
        // Windows can refuse to replace an open file. Only delivery of the old bytes needs to wait.
        if (closeBeforePause) await handle.close();
        blocked.resolve();
        await resume.promise;
        return bytes;
      };
    }
    return handle;
  });
  return { blocked: blocked.promise, resume: resume.resolve };
}

test("withdrawal during a file read discards the pending bytes and survives restart", async (t) => {
  const { home, make, spent } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  write(file, [claude("m1")]);
  spent.note("claude", "private-model", [2, 0, 0, 0, 0]);
  await counted(spent);
  await spent.settled();
  const files = Object.values(spent.files("claude"));
  assert.ok(files.every(name => fs.existsSync(name)));
  const { blocked, resume } = holdRead(t, file);
  write(file, [claude("m2")], { append: true, time: NOW + 1000 });
  const reader = spent.readers.get("claude");
  const lines = t.mock.method(reader, "lines");
  const { revision } = spent.look();
  await blocked;
  assert.ok(spent.choose("claude", false, revision));
  assert.ok(!spent.choose("claude", true, revision), "a delayed grant cannot undo withdrawal");
  assert.deepEqual(spent.look().days, []);
  resume();
  await spent.settled();
  assert.equal(lines.mock.callCount(), 0);
  assert.ok(files.every(name => !fs.existsSync(name)));
  assert.deepEqual(make().look().plans, []);
});

for (const end of ["withdrawal", "account change"]) {
  test(`a late read after ${end} cannot write an index or remove replacement notes`, async t => {
    const { spent, make } = computer(t, ["claude"]);
    spent.stop();
    let current = true;
    const active = make({ current: () => current });
    const { spentOwn, spent: index } = active.files("claude");
    const reader = active.readers.get("claude");
    const lines = t.mock.method(reader, "lines");
    const save = t.mock.method(reader, "save");
    // Above the cleanup threshold the reader normally unlinks the notes after import.
    active.note("claude", "private-model", [2, 0, 0, 0, 0]);
    fs.appendFileSync(spentOwn, " ".repeat(512 * 1024) + "\n");
    const { blocked, resume } = holdRead(t, spentOwn, { closeBeforePause: true });
    t.after(resume);
    active.look();
    await blocked;
    if (end === "withdrawal") assert.ok(active.choose("claude", false, active.revision));
    else current = false;
    fs.writeFileSync(spentOwn + ".tmp", "replacement notes");
    fs.renameSync(spentOwn + ".tmp", spentOwn);
    fs.writeFileSync(index, "replacement index");
    resume();
    await active.settled();
    assert.equal(fs.readFileSync(spentOwn, "utf8"), "replacement notes");
    assert.equal(fs.readFileSync(index, "utf8"), "replacement index");
    assert.equal(lines.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 0);
    current = true;
    assert.deepEqual(active.look().plans, []);
  });
}

test("notes appended during a large import survive cleanup and count once on the next look", async t => {
  const { spent } = computer(t, ["claude"]);
  const { spentOwn } = spent.files("claude");
  spent.note("claude", "first", [2, 0, 0, 0, 0]);
  fs.appendFileSync(spentOwn, " ".repeat(512 * 1024) + "\n");
  const { blocked, resume } = holdRead(t, spentOwn);
  spent.look();
  await blocked;
  spent.note("claude", "second", [3, 0, 0, 0, 0]);
  resume();
  await spent.settled();
  assert.ok(fs.existsSync(spentOwn));
  const result = await counted(spent);
  assert.deepEqual(day(result).map(row => [row[1], row[5], row.at(-1)]), [["first", 2, 1], ["second", 3, 1]]);
  await spent.settled();
  assert.ok(!fs.existsSync(spentOwn));
});

test("a late boundary check cannot restore a locked withdrawal across a desktop pause", async t => {
  const { home, spent, make } = computer(t, ["claude"]);
  const file = project(home, "a.jsonl");
  write(file, [claude("a")]);
  spent.look();
  await spent.settled();
  const index = spent.files("claude").spent;
  const before = fs.readFileSync(index);
  write(file, [claude("b"), claude("broken", { input_tokens: -1 })], { append: true });
  const { blocked, resume } = holdRead(t, file);
  spent.look();
  await blocked;
  const unlock = denyHistory(t, spent.file);
  assert.throws(() => spent.choose("claude", false, spent.revision), { code: "EACCES" });
  spent.stop();
  const resumed = make();
  resume();
  await spent.settled();
  assert.deepEqual(fs.readFileSync(index), before);
  unlock();
  resumed.restrict(["claude"]);
  assert.deepEqual(resumed.look().plans, []);
  assert.ok(!fs.existsSync(index));
  assert.deepEqual(make().look().plans, []);
});

test("a new pairing starts empty, never scans another account's chat folders or adopts legacy data", async (t) => {
  const { home, paths, make, spent } = computer(t);
  write(rollout(home), [...opened(), codex(1)]);
  write(path.join(paths.accounts, "k", "chats", "c", "codex", "rollout-old.jsonl"), [...opened("old-model"), codex(2)]);
  await counted(spent);
  await spent.settled();
  const before = spent.revision;
  assert.ok(spent.choose("claude", false, before));
  assert.equal(spent.look().days.length, 2, "the other provider keeps its sums");
  await spent.settled();
  spent.stop();
  for (const file of [paths.spent, paths.spentOwn]) fs.writeFileSync(file, "private");
  const next = make({ device: { id: "another", dir: path.join(paths.accounts, "other") } });
  assert.deepEqual(next.look().plans, []);
  assert.deepEqual(next.look().days, []);
  for (const file of [paths.spent, paths.spentOwn, ...Object.values(spent.files("chatgpt"))]) assert.ok(!fs.existsSync(file));
  assert.ok(!next.choose("chatgpt", true, before));
  assert.ok(next.choose("chatgpt", true, next.revision));
  assert.deepEqual(day(await counted(next)).map(row => row[1]), ["gpt-6.3-astra"]);
});

test("only a signed choice starts history, quota and withdrawal need none", async (t) => {
  const { browser, server, app } = await granted(t, { hosts: { spent: { home: tempDir(t), env: {} } } });
  const route = "/usage/history";
  assert.equal((await server.ask("POST", "/usage", {})).status, 200);
  const { json: first } = await server.ask("POST", route, {});
  assert.deepEqual(first.plans, []);
  const choice = { plan: "claude", on: true, revision: first.revision };
  assert.equal((await server.ask("POST", route, choice)).status, 403);
  assert.equal((await server.ask("POST", route, { ...choice, on: 1 })).status, 422);
  const { json: enabled } = await browser.send(server, "POST " + route, choice);
  assert.deepEqual(enabled.plans, ["claude"]);
  const { json: disabled } = await server.ask("POST", route, { ...choice, on: false, revision: enabled.revision });
  assert.deepEqual(disabled.plans, []);
  assert.equal((await browser.send(server, "POST " + route, choice)).status, 409);
  assert.deepEqual(app.spent.look().plans, []);
});

test("a missing provider pauses its scan and notes but keeps its approval when another choice changes", async (t) => {
  const { make, spent } = computer(t);
  const read = t.mock.method(spent.readers.get("chatgpt"), "read");
  spent.look();
  spent.restrict(["claude"]);
  await spent.settled();
  assert.equal(read.mock.callCount(), 0);
  spent.note("chatgpt", "gpt-6", [1, 0, 0, 0, 0]);
  assert.ok(!fs.existsSync(spent.files("chatgpt").spentOwn));
  assert.deepEqual(spent.look().plans, ["claude"]);
  assert.ok(!spent.choose("chatgpt", true, spent.revision));
  assert.ok(spent.choose("claude", false, spent.revision));
  await spent.settled();
  const next = make({ allowed: [] });
  assert.deepEqual(next.look().plans, []);
  next.restrict(["claude", "chatgpt"]);
  assert.deepEqual(next.look().plans, ["chatgpt"]);
  await next.settled();
});

test("disabled pauses the same pairing, then welcome restores only approved and available providers", async (t) => {
  const { app, server } = await granted(t, { hosts: { spent: { home: tempDir(t), env: {}, strained: () => false } } });
  const { spent } = app;
  assert.ok(spent.choose("claude", true, spent.revision));
  spent.note("claude", "private-model", [2, 0, 0, 0, 0]);
  const before = await counted(spent);
  assert.equal(before.days.length, 1);
  const files = [spent.file, ...Object.values(spent.files("claude"))];
  const saved = files.map(file => fs.readFileSync(file, "utf8"));
  app.bye("disabled");
  assert.deepEqual(spent.look().plans, []);
  assert.deepEqual(spent.look().days, []);
  spent.note("claude", "hidden-model", [3, 0, 0, 0, 0]);
  assert.deepEqual(files.map(file => fs.readFileSync(file, "utf8")), saved);
  server.welcome({ providers: ["chatgpt"] });
  await until(() => app.providers.allowed.length === 1);
  assert.deepEqual(spent.look().days, []);
  server.welcome({ providers: ["claude", "chatgpt"] });
  await until(() => app.providers.allowed.length === 2);
  assert.deepEqual(spent.look().plans, ["claude"]);
  assert.deepEqual(spent.look({ timezone: "UTC" }).days, before.days);
  await spent.settled();
});

test("the first approval survives a temporary pause before any choice was made", (t) => {
  const { spent } = computer(t, []);
  const { revision } = spent.look();
  spent.restrict([]);
  spent.restrict(["claude"]);
  assert.equal(spent.look().revision, revision);
  assert.ok(!fs.existsSync(spent.file));
  assert.ok(spent.choose("claude", true, revision));
});

test("an empty selection after withdrawal is still a choice", (t) => {
  const { spent, make } = computer(t, ["claude"]);
  assert.ok(spent.choose("claude", false, spent.revision));
  const next = make();
  const { revision } = next.look();
  next.restrict([]);
  fs.rmSync(next.file);
  next.restrict(["claude"]);
  assert.ok(!next.choose("claude", true, revision));
});

for (const invalid of ["missing", "foreign"]) {
  test(`a pause invalidates a ${invalid} approval and its pending changes`, (t) => {
    const { spent } = computer(t, ["claude"]);
    const choice = JSON.parse(fs.readFileSync(spent.file, "utf8"));
    spent.restrict([]);
    if (invalid === "missing") fs.rmSync(spent.file);
    else fs.writeFileSync(spent.file, JSON.stringify({ ...choice, owner: "another:account" }));
    spent.restrict(["claude"]);
    assert.deepEqual(spent.look().plans, []);
    assert.notEqual(spent.revision, choice.revision);
    assert.ok(!spent.choose("claude", true, choice.revision));
  });
}

function blockRemoval(t, file) {
  const remove = fs.rmSync;
  return t.mock.method(fs, "rmSync", (target, options) => {
    if (target === file) throw Object.assign(new Error("locked"), { code: "EBUSY" });
    return remove(target, options);
  });
}

test("a locked note cannot re-enable a withdrawn source on the next choice", t => {
  const { spent, make } = computer(t, ["claude"]);
  const locked = blockRemoval(t, spent.files("claude").spentOwn);
  assert.throws(() => spent.choose("claude", false, spent.revision), { code: "EBUSY" });
  assert.ok(spent.choose("chatgpt", true, spent.revision));
  locked.mock.restore();
  assert.deepEqual(make().look().plans, ["chatgpt"]);
});

test("a stale pairing file does not prevent the first choice after a pause", t => {
  const { spent, make } = computer(t, ["claude"]);
  write(spent.file, [{ owner: "foreign", plans: ["claude"], revision: "foreign" }]);
  const next = make();
  const { revision } = next.look();
  next.restrict([]);
  next.restrict(["claude"]);
  assert.ok(next.choose("claude", true, revision));
});

test("a disconnect can finish removing a locked note without restoring its approval", t => {
  const { paths, spent } = computer(t, ["claude"]);
  const device = { id: "mac", dir: path.join(paths.accounts, "k") };
  const file = spent.files("claude").spentOwn;
  write(file, ["example"]);
  const locked = blockRemoval(t, file);
  forgetHistory(paths, device, () => {});
  assert.ok(fs.existsSync(file));
  assert.deepEqual(spent.approval()?.plans, []);
  locked.mock.restore();
  forgetHistory(paths, device, () => {});
  assert.ok(!fs.existsSync(file));
  assert.ok(!fs.existsSync(spent.file));
});

test("a locked unscoped history is ignored and cannot block a new explicit choice", t => {
  const { paths, make } = computer(t, []);
  write(paths.spent, ["legacy"]);
  const locked = blockRemoval(t, paths.spent);
  const errors = [];
  const next = make({ log: (_, error) => errors.push(error) });
  assert.equal(errors[0]?.step, "erase");
  assert.ok(next.look().revision);
  assert.ok(next.choose("claude", true, next.look().revision));
  locked.mock.restore();
});

test("a disconnect revokes access even when the approval file cannot be removed", t => {
  const { paths, spent } = computer(t, ["claude"]);
  const device = { id: "mac", dir: path.join(paths.accounts, "k") };
  const locked = blockRemoval(t, spent.file);
  forgetHistory(paths, device, () => {});
  assert.deepEqual(spent.approval()?.plans, []);
  locked.mock.restore();
  forgetHistory(paths, device, () => {});
  assert.ok(!fs.existsSync(spent.file));
});

function denyHistory(t, file) {
  const mocks = ["existsSync", "statSync", "readFileSync"].map(name => {
    const original = fs[name];
    return t.mock.method(fs, name, (target, ...args) => {
      if (target !== file) return original(target, ...args);
      if (name === "existsSync") return false;
      throw Object.assign(new Error("locked directory"), { code: "EACCES" });
    });
  });
  return () => mocks.forEach(method => method.mock.restore());
}

for (const lock of ["simulated", "chmod"]) {
  const skip = lock === "chmod" && (process.platform === "win32" || process.getuid() === 0);
  test(`a welcome after unlocking resumes only the remaining approval (${lock})`, { skip }, async t => {
    const { spent, make, paths } = computer(t);
    for (const plan of ["claude", "chatgpt"]) spent.note(plan, plan, [1, 0, 0, 0, 0]);
    spent.look();
    await spent.settled();
    const { revision } = spent;
    const unlock = lock === "chmod" ? () => fs.chmodSync(paths.history, 0o700) : denyHistory(t, spent.file);
    let resumed;
    try {
      if (lock === "chmod") fs.chmodSync(paths.history, 0);
      assert.throws(() => spent.choose("claude", false, revision), { code: "EACCES" });
      spent.stop();
      resumed = make({ allowed: [] });
      resumed.restrict(["claude", "chatgpt"]);
      assert.deepEqual(resumed.look().plans, []);
      assert.ok(!resumed.choose("claude", true, resumed.revision));
      assert.ok(!resumed.choose("chatgpt", false, resumed.revision));
    } finally {
      unlock();
    }
    resumed.restrict(["claude", "chatgpt"]);
    const answer = resumed.look();
    assert.deepEqual(answer.plans, ["chatgpt"]);
    assert.deepEqual(answer.days.map(row => row[2]), ["chatgpt"]);
    assert.ok(!resumed.choose("claude", true, revision));
    assert.deepEqual(JSON.parse(fs.readFileSync(spent.file, "utf8")).plans, ["chatgpt"]);
    assert.ok(Object.values(spent.files("claude")).every(file => !fs.existsSync(file)));
    await resumed.settled();
    resumed.stop();
    assert.deepEqual(make().look().plans, ["chatgpt"]);
  });
}

test("a locked note of a withdrawn source does not block the other reader or prevent later cleanup", t => {
  const { spent, make } = computer(t);
  const file = spent.files("claude").spentOwn;
  spent.note("claude", "private", [1, 0, 0, 0, 0]);
  const locked = blockRemoval(t, file);
  assert.throws(() => spent.choose("claude", false, spent.revision), { code: "EBUSY" });
  spent.stop();
  const resumed = make();
  assert.deepEqual(resumed.look().plans, ["chatgpt"]);
  assert.ok(fs.existsSync(file));
  locked.mock.restore();
  resumed.restrict(["claude", "chatgpt"]);
  assert.ok(!fs.existsSync(file));
  resumed.stop();
});

for (const end of ["stop", "account change", "provider missing"]) {
  test(`unlocking history respects ${end}`, t => {
    const { spent, make } = computer(t, ["chatgpt"]);
    spent.stop();
    let current = true;
    const unlock = denyHistory(t, spent.file);
    const resumed = make({ current: () => current });
    if (end === "stop") resumed.stop();
    if (end === "account change") current = false;
    unlock();
    resumed.restrict(["claude"]);
    assert.deepEqual(resumed.look().plans, []);
    current = true;
    resumed.restrict(["claude", "chatgpt"]);
    assert.deepEqual(resumed.look().plans, end === "provider missing" ? ["chatgpt"] : []);
    resumed.stop();
  });
}

for (const recovery of ["another choice", "reconnect", "desktop resume", "unlock before resume"]) {
  test(`a failed withdrawal stays effective during a lock and survives ${recovery}`, t => {
    const { spent, make } = computer(t, ["claude"]);
    const { openSync } = fs;
    const locked = t.mock.method(fs, "openSync", (file, flags, ...rest) => {
      if (String(file).startsWith(spent.file + ".") || (file === spent.file && flags === "r+")) {
        throw Object.assign(new Error("locked"), { code: "EBUSY" });
      }
      return openSync(file, flags, ...rest);
    });
    const revision = spent.revision;
    assert.throws(() => spent.choose("claude", false, revision), { code: "EBUSY" });
    spent.restrict([]);
    spent.restrict(["claude", "chatgpt"]);
    assert.deepEqual(spent.look().plans, []);
    assert.ok(!spent.choose("claude", true, revision));
    if (recovery.endsWith("resume")) {
      spent.stop();
      if (recovery === "unlock before resume") locked.mock.restore();
      const resumed = make();
      assert.deepEqual(resumed.look().plans, []);
      if (recovery === "desktop resume") locked.mock.restore();
      resumed.restrict(["claude", "chatgpt"]);
    } else locked.mock.restore();
    if (recovery === "another choice") assert.ok(spent.choose("chatgpt", true, spent.revision));
    else spent.restrict(["claude", "chatgpt"]);
    const next = make();
    assert.deepEqual(next.look().plans, recovery === "another choice" ? ["chatgpt"] : []);
    assert.ok(next.choose("claude", true, next.revision));
  });
}

test("a suspended grant remains removable without disclosing totals or suppressing independent quota readings", async t => {
  const { app, server, drivers } = await granted(t, { hosts: { spent: { home: tempDir(t), env: {}, strained: () => false } } });
  const { spent, providers } = app;
  const route = "/usage/history";
  assert.ok(spent.choose("claude", true, spent.revision));
  spent.note("claude", "private-model", [2, 0, 0, 0, 0]);
  assert.equal((await counted(spent)).days.length, 1);
  server.welcome({ providers: ["chatgpt"] });
  await until(() => providers.allowed.length === 1);
  const { json: paused } = await server.ask("POST", route, {});
  assert.deepEqual([paused.plans, paused.suspended, paused.days], [[], ["claude"], []]);
  const { json: off } = await server.ask("POST", route, { plan: "claude", on: false, revision: paused.revision });
  assert.deepEqual(off.plans, []);
  assert.ok(!off.suspended?.length);
  assert.ok(Object.values(spent.files("claude")).every(file => !fs.existsSync(file)));
  const slow = Promise.withResolvers();
  drivers.claude.says = () => slow.promise;
  providers.states.claude.usage_at = "";
  server.welcome();
  await until(() => Boolean(providers.asking.claude));
  slow.resolve([{ window: "five_hour", used: 0.3 }]);
  await providers.asking.claude;
  assert.equal(providers.shown().claude.usage[0].used, 0.3);
  assert.deepEqual(spent.look().plans, []);
  assert.ok(Object.values(spent.files("claude")).every(file => !fs.existsSync(file)));
});

test("withdrawing history while both measurements run cancels only the log reader", async t => {
  const home = tempDir(t);
  const { app: { spent, providers }, server, drivers } = await granted(t, { hosts: { spent: { home, env: {}, clock: () => NOW, strained: () => false } } });
  const file = project(home, "while-reading.jsonl");
  write(file, [claude("private")]);
  assert.ok(spent.choose("claude", true, spent.revision));
  const reader = spent.readers.get("claude");
  const found = reader.found.bind(reader);
  const resume = Promise.withResolvers();
  let discovered = false;
  reader.found = async () => {
    const files = await found();
    discovered = files.some(entry => entry.file === file);
    await resume.promise;
    return files;
  };
  const take = t.mock.method(reader, "take");
  const quota = Promise.withResolvers();
  drivers.claude.says = () => quota.promise;
  providers.asked = {};
  providers.states.claude.usage_at = "";
  assert.equal((await server.ask("POST", "/usage", {})).status, 200);
  const pending = providers.asking.claude;
  assert.ok(pending);
  const route = "/usage/history";
  const { json: before } = await server.ask("POST", route, {});
  await until(() => discovered);
  const { json: after } = await server.ask("POST", route, { plan: "claude", on: false, revision: before.revision });
  assert.deepEqual(after.plans, []);
  resume.resolve();
  quota.resolve([{ window: "five_hour", used: 0.6 }]);
  await Promise.all([pending, spent.settled()]);
  assert.equal(take.mock.callCount(), 0);
  assert.deepEqual(spent.look().days, []);
  assert.ok(Object.values(spent.files("claude")).every(name => !fs.existsSync(name)));
  assert.ok(fs.existsSync(file));
  assert.equal(providers.shown().claude.usage[0].used, 0.6);
});
