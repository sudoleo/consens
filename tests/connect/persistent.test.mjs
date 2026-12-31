/** OpenAI's Persistent (connect/policy.mjs LASTING): offered as Codex names it, seen while it waits, and handed on to nobody. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { levelOf } from "../../connect/balance.mjs";
import { TOOLS } from "../../connect/frames.mjs";
import { Helpers } from "../../connect/helpers.mjs";
import { LASTING, LONGEST_COMMAND, codexConfig, passedOn, validEffort } from "../../connect/policy.mjs";
import { ChatGPTSession, ChatGPTTurn, readChatGPTModels } from "../../connect/providers/chatgpt.mjs";
import { Providers } from "../../connect/providers/index.mjs";
import { stepOf } from "../../connect/tasks.mjs";
import { collect, program } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

test("it is offered where OpenAI names it, and only there", async () => {
  const levels = (...efforts) => efforts.map((effort) => ({ effort }));
  const models = [{ slug: "gpt-a", visibility: "list", supported_reasoning_levels: levels("low", "max", "ultra", LASTING) }, { slug: "gpt-b", visibility: "list", supported_reasoning_levels: levels("low", "max") }];
  const read = await readChatGPTModels("t", { request: async () => Response.json({ models }) });
  assert.deepEqual(read.map(({ efforts }) => efforts), [["low", "max", LASTING], ["low", "max"]]);
  assert.equal(validEffort(LASTING), true);
});

const open = (t, effort) => {
  const fake = program(t, "codex");
  const codexHome = path.join(fake.dir, "codex");
  const session = new ChatGPTSession({ ...fake, codexHome, model: "gpt-test", effort, commands: false, tokenCommand: ["/node", "/x.mjs", "token"], env: process.env });
  t.after(() => session.close());
  return { fake, session, config: fs.readFileSync(path.join(codexHome, "config.toml"), "utf8") };
};

test("Codex is told the level and may wait only with it", posix, async (t) => {
  const { fake, session, config } = open(t, LASTING);
  assert.match(config, /^sleep_tool = true$/m);
  assert.match(open(t, "max").config, /^sleep_tool = false$/m);
  assert.match(codexConfig({ tokenCommand: ["x"], commands: false, workspace: "/w", tmp: "/t" }), /^sleep_tool = false$/m);
  const events = collect();
  const end = await session.ask("recorded watched", events);
  assert.equal(fake.said().find(({ method }) => method === "turn/start").params.effort, LASTING);
  assert.deepEqual([end.k, end.text], ["done", "TWO"], "what it said on the way is not said again at the end");
  assert.deepEqual(events.events.filter(({ k }) => k === "aside").map(({ text }) => text), ["ONE", "Still green."]);
  assert.deepEqual(events.events.filter(({ k }) => k === "tool").map(({ name, state, ends_at }) => [name, state, ends_at]),
    [["wait", "running", "2026-12-31T16:14:33.602Z"], ["wait", "succeeded", "2026-12-31T16:14:33.602Z"]]);
});

test("a wait may be quiet as long as it said, and not for ever", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const turn = new ChatGPTTurn({ workspace: "/w", emit: () => {}, finish: () => {}, thread: "t", model: "m" });
  turn.notification("item/started", { item: { type: "sleep", id: "s", durationMs: 12 * 3600_000, startedAtMs: 1_000_000 } });
  t.mock.timers.tick(12 * 3600_000);
  assert.equal(turn.atWork, true);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(turn.atWork, false);
  turn.notification("item/started", { item: { type: "commandExecution", id: "c", command: "make" } });
  t.mock.timers.tick(LONGEST_COMMAND + 1);
  assert.equal(turn.atWork, false, "a command keeps its own limit");
  turn.answer.settle("succeeded");
  turn.retries.over();
});

test("nobody takes it over from a chat", () => {
  assert.deepEqual([passedOn(LASTING), passedOn(LASTING, ""), passedOn("max")], ["default", "", "max"]);
  const offers = Providers.prototype.offers.call({ ids: ["chatgpt"], allowed: ["chatgpt"], helperLimited: () => false,
    states: { chatgpt: { state: "ready", models: [{ id: "gpt-a", label: "A", efforts: ["low", "max", LASTING] }] } } });
  assert.deepEqual(offers[0].efforts, ["low", "max"]);
  const thinks = (model, wanted) => Helpers.prototype.thinks.call({ offers: () => offers }, model, wanted, { selection: { model_id: "plan:chatgpt:gpt-a", reasoning_effort: LASTING } });
  assert.equal(thinks("plan:chatgpt:gpt-a").effortId, "default");
  assert.match(thinks("plan:chatgpt:gpt-a", LASTING), /is no `effort`/);
  assert.equal(levelOf(["low", "max", LASTING], LASTING), "default");
});

test("the lists hear until when it waits", () => {
  assert.deepEqual(stepOf({ kind: "tool", name: TOOLS.wait, status: "running", ends_at: "2026-12-31T16:14:33.602Z" }),
    { kind: "tool", name: "wait", status: "running", ends_at: "2026-12-31T16:14:33.602Z" });
});
