/** Which part of an answer belongs to which quoted passage (connect/quote_refs.mjs), on a real run. */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { quoteNote, withoutRefs } from "../../connect/quote_refs.mjs";
import { gistOf } from "../../connect/tasks.mjs";
import { computer, newChat, question as ask } from "./helpers.mjs";

const { strip, numbered } = JSON.parse(fs.readFileSync(new URL("../fixtures/quote_refs.json", import.meta.url), "utf8"));

test("the model is asked for them only where a message has several passages", () => {
  for (const [question, has] of numbered) assert.equal(quoteNote(question) !== "", has, question);
  for (const nothing of [undefined, null, ""]) assert.equal(quoteNote(nothing), "");
});

test("a list of chats names an answer without them", () => {
  for (const [from, to] of strip) assert.equal(withoutRefs(from), to);
  assert.equal(gistOf("↳ [1]\nThe line stays."), "The line stays.");
  assert.equal(gistOf("1. ↳ [1] **Line:** stays"), "Line: stays");
});

test("it is asked with the message itself, and only with that one", async (t) => {
  const { drivers, server } = await computer(t);
  const chat = await newChat(server), [[question]] = numbered;
  await server.ask("POST", "/agent", ask(chat, question));
  assert.ok(drivers.claude.log.at(-1).text.includes(`${question}${quoteNote(question)}`));
  await server.ask("POST", "/agent", ask(chat, "and now?"));
  assert.ok(!drivers.claude.log.at(-1).text.endsWith(quoteNote(question)));
});
