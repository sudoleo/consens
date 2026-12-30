/** What Claude says with its tool while it works: word for word, and only where its provider would shorten it. */
import assert from "node:assert/strict";
import test from "node:test";

import { TellTool } from "../../connect/tell_tool.mjs";
import { Writer } from "../../connect/frames.mjs";
import { computer, newChat, question } from "./helpers.mjs";

const LIST = "Fünf Gründe:\n\n1. eins\n2. zwei\n3. drei\n4. vier\n5. fünf";

test("the words stand in the chat as they were written, each time as their own", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["tell_person", { text: ` ${LIST}\n` }], ["tell_person", { text: "Und weiter." }]])}`));
  const told = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.at(-1).agent_activity.filter((item) => item.told);
  assert.deepEqual(told.map(({ kind, text }) => [kind, text]), [["progress", LIST], ["progress", "Und weiter."]]);
  assert.equal(new Set(told.map(({ id }) => id)).size, 2);
  assert.ok(told.every(({ id, noted_at }) => id.endsWith("/note") && Date.parse(noted_at) > 0));
});

test("only Claude has it, and no question on the side", () => {
  const tool = new TellTool({ store: { get: (chat) => (chat === "side" ? { side_of: "x" } : {}) } });
  const names = (provider, chat = "c") => tool.tools({ provider, chat }).map(({ name }) => name);
  assert.deepEqual([names("claude"), names("chatgpt"), names("gemini"), names("claude", "side")], [["tell_person"], [], [], []]);
});

test("says nothing without words or without an answer", () => {
  const said = [], run = { entry: {}, writer: { tells: (text) => said.push(text) } };
  const tool = new TellTool({ running: new Map([["c", run]]), underWay() {}, after: null });
  const call = (input, gone = { aborted: false }) => tool.call(run.entry, "tell_person", input, gone).failed;
  assert.deepEqual([call({ text: " " }), call({}), call({ text: "x" }, { aborted: true })], [true, true, true]);
  run.over = true;
  assert.equal(call({ text: "x" }), true);
  assert.deepEqual(said, []);
  assert.equal(typeof Writer.prototype.tells, "function");
});
