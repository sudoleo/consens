/** The measuring script itself, with plans that cost nothing. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { locate } from "../../connect/paths.mjs";
import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { tempDir } from "./helpers.mjs";
import { listen, measure, weighed } from "./measure_checks.mjs";

const task = (name, more = {}) => ({ name, kind: "short", question: "hi", by: "plan:claude:opus", checker: "plan:chatgpt:gpt-test", estimate: 1000, ...more });

function setUp(t, { tokens = 100, left = 0.9 } = {}) {
  const home = tempDir(t);
  const drivers = Object.fromEntries(["claude", "chatgpt"].map((id) => [id, new FakeDriver(id, { pace: 1 })]));
  let count;
  for (const driver of Object.values(drivers)) {
    driver.says = () => [{ window: "five_hour", used: 1 - left, resets_at: 1_900_000_000 }];
    const open = driver.open.bind(driver);
    driver.open = async (options) => {
      const session = await open(options);
      const ask = session.ask.bind(session);
      session.ask = (...given) => {
        const turn = {};
        session.turn = turn;
        setImmediate(() => count({ new: tokens, cached: 10, stored: 0, stored_short: 0, written: 1, requests: 1 }, turn));
        return ask(...given);
      };
      return session;
    };
  }
  const paths = locate({ CONSENS_HOME: path.join(home, "h"), CONSENS_FILES: path.join(home, "f") });
  const out = path.join(home, "out");
  const files = path.join(home, "mine");
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(files, "notes.txt"), "mine\n");
  return { drivers, paths, out, files, run: (tasks) => measure({ tasks, out, drivers, paths, say: () => {}, room: async () => true, counting: (given) => { count = given; return () => {}; } }) };
}

test("each step has its own numbers, and nothing but numbers is kept", async (t) => {
  const { run, out, files, drivers } = setUp(t);
  const { done, over } = await run([task("one", { files }), task("two", { by: "chatgpt", checker: "claude", question: "a secret" })]);
  assert.equal(over, "");
  assert.deepEqual(done.map(({ models }) => models), [["opus", "gpt-test"], ["gpt-test", "opus"]]);
  const one = { new: 100, cached: 10, stored: 0, stored_short: 0, written: 1, requests: 1 };
  const none = { new: 0, cached: 0, stored: 0, stored_short: 0, written: 0, requests: 0 };
  // Nothing was done on the computer: one check is all three.
  for (const { steps, same_in_every_depth: same, rounds } of done) assert.deepEqual([steps, same, rounds], [{ work: one, along: one, refine: one, answer: none, work_check: none }, true, 0]);
  assert.deepEqual([done[0].claude_limits, done[0].refined.corrected, done[0].chatgpt_read_anew_to_refine, done[1].chatgpt_read_anew_to_refine],
    [{ before: { five_hour: 10 }, after: { five_hour: 10 } }, 1, undefined, 100]);
  assert.equal(fs.readFileSync(path.join(files, "notes.txt"), "utf8"), "mine\n");
  assert.doesNotMatch(fs.readFileSync(path.join(out, "numbers.json"), "utf8"), /secret|fake plan|real plan|such plan/);
  // Not a second time.
  const asked = drivers.claude.log.length;
  assert.equal((await run([task("one")])).done.length, 2);
  assert.equal(drivers.claude.log.length, asked);
});

test("work is done once and checked in all three depths, and nobody has to sit there", async (t) => {
  const { run, drivers } = setUp(t);
  for (const driver of Object.values(drivers)) driver.pace = 40;
  const { done: [{ steps, results, ...numbers }], over } = await run([task("long", { kind: "long", question: "risky steps, misstep", estimate: 10_000 })]);
  assert.equal(over, "");
  assert.deepEqual([numbers.halts, numbers.refused, numbers.answered, numbers.same_in_every_depth, numbers.refined.corrected], [1, 0, true, false, 1]);
  assert.ok(numbers.rounds >= 1);
  assert.equal(steps.along.requests, numbers.rounds + 1, "every round and the last word");
  assert.deepEqual([steps.work.requests, steps.refine.requests, steps.answer.requests, steps.work_check.requests], [2, 1, 1, 1]);
  assert.deepEqual([results.along.checked, results.answer.on_the_work, results.work_check.on_the_work], ["succeeded", 0, 1]);
  const asked = drivers.chatgpt.log.map(({ text }) => JSON.parse(text)).slice(-2);
  assert.deepEqual(asked.map(({ answer, work }) => [answer, Boolean(work)]), [["Hello from the fake plan.", false], ["Hello from the fake plan.", true]], "both read the answer as it was before refining");
});

test("it ends by itself: twice the estimate, or a limit that runs low", async (t) => {
  const dear = setUp(t, { tokens: 700 });
  const { done, over } = await dear.run([task("dear", { estimate: 500 }), task("never")]);
  assert.match(over, /twice/);
  assert.deepEqual(done.map(({ name, ended_early: why }) => [name, why]), [["dear", over]]);
  const low = setUp(t, { left: 0.29 });
  assert.match((await low.run([task("never")])).over, /30 % left/);
  assert.equal(low.drivers.claude.log.length, 0);
  await assert.rejects(low.run(Array.from({ length: 11 }, (_, i) => task(`t${i}`))), /10 tasks/);
});

test("the ten tasks for it fit", () => {
  const tasks = JSON.parse(fs.readFileSync(new URL("measure_checks.json", import.meta.url), "utf8"));
  assert.equal(tasks.length, 10);
  for (const [kind, both] of [["short", [3, 2]], ["long", [2, 3]]]) assert.deepEqual(["claude", "chatgpt"].map((by) => tasks.filter((item) => item.by === by && item.kind === kind).length), both);
});

test("what the providers report is counted once, by request", () => {
  const sum = { new: 0, cached: 0, stored: 0, stored_short: 0, written: 0, requests: 0 };
  const quiet = listen((more) => { for (const name of Object.keys(sum)) sum[name] += more[name]; });
  try {
    const claude = new ClaudeTurn({ workspace: "/tmp", emit() {}, finish() {} });
    const said = (id, output) => ({ type: "assistant", message: { id, content: [], usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, cache_creation: { ephemeral_1h_input_tokens: 5, ephemeral_5m_input_tokens: 15 }, output_tokens: output } } });
    for (const event of [said("a", 1), said("a", 1), said("b", 2), { type: "result", subtype: "success", usage: { output_tokens: 50 } }]) claude.message(event);
    assert.deepEqual(sum, { new: 10, cached: 200, stored: 10, stored_short: 30, written: 50, requests: 2 });
    const chatgpt = new ChatGPTTurn({ workspace: "/tmp", emit() {}, finish() {}, thread: "t", model: "m" });
    for (const last of [{ inputTokens: 100, cachedInputTokens: 0, outputTokens: 5 }, { inputTokens: 150, cachedInputTokens: 100, outputTokens: 5 }]) chatgpt.notification("thread/tokenUsage/updated", { threadId: "t", tokenUsage: { last } });
    assert.deepEqual(sum, { new: 160, cached: 300, stored: 10, stored_short: 30, written: 60, requests: 4 });
  } finally {
    quiet();
  }
  assert.equal(weighed({ new: 0, cached: 0, stored: 100, stored_short: 100, written: 0 }, "claude"), 325);
  assert.equal(weighed({ new: 10, cached: 100, stored: 0, stored_short: 0, written: 1 }, "claude"), 25);
});
