/** What a command prints while it runs: the last lines, every now and then, for whoever watches. */
import assert from "node:assert/strict";
import path from "node:path";
import test, { mock } from "node:test";

import { Writer } from "../../connect/frames.mjs";
import { Runs } from "../../connect/runs.mjs";
import { ranOver } from "../../connect/whose.mjs";
import { LiveRun } from "../../connect/live.mjs";
import { SHOWN, printed } from "../../connect/printed.mjs";
import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";

test("colours and lines that were drawn over are not shown", () => {
  assert.equal(printed("\x1b[32mok\x1b[0m 1\r\n10%\r50%\r100%\ndone\x1b]0;title\x07\n"), "ok 1\n100%\ndone\n");
});

test("a long command of Codex shows its last lines while it runs, and the turn keeps only the end", (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  const live = new LiveRun();
  const turn = { id: "t", chat_id: "c", agent_activity: [], agent_settings: {}, assistant_response: "" };
  const writer = new Writer({ turn, record: (...given) => live.record(...given) });
  const run = new ChatGPTTurn({ workspace: "/chat", emit: (event) => writer.handle(event), finish: () => {}, thread: "", model: "m" });
  const outputs = () => live.read(0).events.filter(({ data }) => data.id?.endsWith("/tool")).map(({ data }) => [data.status, data.output, data.output_truncated]);
  const item = { type: "commandExecution", id: "c1", command: "npm test", status: "inProgress" };
  const say = (delta) => run.notification("item/commandExecution/outputDelta", { itemId: "c1", delta });
  run.notification("item/started", { item });
  say("test 1\n");
  say("test 2\n");
  assert.deepEqual(outputs(), [["running", undefined, undefined]], "a short one is only told at its end");
  run.notification("item/commandExecution/outputDelta", { itemId: "c9", delta: "nobody was told of this command" });
  mock.timers.tick(1500);
  assert.deepEqual(outputs().at(-1), ["running", "test 1\ntest 2\n", false]);
  const told = live.seq;
  mock.timers.tick(60_000);
  assert.equal(live.seq, told, "nothing new, nothing said");
  say(`${"x".repeat(98)}\n`.repeat(100));
  mock.timers.tick(1500);
  const [status, text, cut] = outputs().at(-1);
  assert.deepEqual([status, text.length <= SHOWN, text.startsWith("x".repeat(98)), cut], ["running", true, true, true]);
  assert.equal(outputs().length, 2, "only the newest of them is kept for who comes later");
  assert.deepEqual(live.read(0).events.map(({ seq }) => seq), Array.from({ length: live.seq }, (_, i) => i + 1));
  assert.equal(turn.agent_activity.find(({ kind }) => kind === "tool").output, undefined);
  say("late");
  run.notification("item/completed", { item: { ...item, status: "completed", exitCode: 1, aggregatedOutput: "all of it" } });
  mock.timers.tick(5000);
  assert.deepEqual(outputs().at(-1), ["succeeded", "all of it", false]);
  assert.equal(turn.agent_activity.find(({ kind }) => kind === "tool").output, "all of it");
});

test("nothing of it comes once the answer is over", (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  const seen = [];
  const run = new ChatGPTTurn({ workspace: "/w", emit: ({ k }) => seen.push(k), finish: () => {}, thread: "", model: "m" });
  run.notification("item/started", { item: { type: "commandExecution", id: "c1", command: "npm test", status: "inProgress" } });
  run.notification("item/commandExecution/outputDelta", { itemId: "c1", delta: "a\n" });
  run.fail("cancelled");
  mock.timers.tick(5000);
  assert.ok(!seen.includes("printed"));
});

test("the working directory of a Codex command applies to undo but never reaches the page or history", () => {
  const folder = path.resolve("project"), child = path.join(folder, "src");
  const files = ["index.js", "src/index.js"].map(name => ({ name }));
  const runs = Object.create(Runs.prototype);
  function matched(cwd, full = false, command = "/bin/zsh -lc 'touch index.js'") {
    const turn = { provider: "chatgpt", agent_activity: [] }, frames = [];
    if (full) turn.agent_activity = Array.from({ length: 400 }, (_, i) => ({ id: "kept-" + i }));
    const writer = new Writer({ turn, record: (_, data) => frames.push(data) });
    const run = new ChatGPTTurn({ workspace: folder, emit: event => writer.handle(event), finish() {}, thread: "", model: "m" });
    const item = { type: "commandExecution", id: "c", command, cwd };
    run.notification("item/started", { item: { ...item, status: "inProgress" } });
    run.notification("item/completed", { item: { ...item, status: "completed", exitCode: 0 } });
    for (const row of [...turn.agent_activity, ...frames]) assert.equal("cwd" in row, false);
    return [...ranOver(folder, files, runs.ran({ turn, writer, folder }))];
  }
  assert.deepEqual(matched(child), ["src/index.js"]);
  assert.deepEqual(matched(child, true), ["src/index.js"]);
  assert.deepEqual(matched(folder), ["index.js"]);
  assert.deepEqual(matched(undefined), []);
  assert.deepEqual(matched(path.dirname(folder)), []);
  assert.deepEqual(matched(child, false, "/bin/zsh -lc 'cd .. && touch index.js'"), []);
});
