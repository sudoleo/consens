/** A message the person dictated: every model that reads it is told, and the chat shows the words alone. */
import assert from "node:assert/strict";
import test from "node:test";

import { WorkLog } from "../../connect/worklog.mjs";
import { goesOn, pausable } from "../../connect/pause.mjs";
import { attributed, heardWords, ownWords } from "../../connect/spoken.mjs";
import { computer, newChat, question, until } from "./helpers.mjs";

const OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";
const last = (result) => result.frames.at(-1);
const FACT = heardWords("", true);

test("only a dictated question says so, to its model, a reviewer and the next provider", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const { data } = last(await server.ask("POST", "/agent", question(chat, "Read the male", { dictated: true })));
  assert.match(FACT, /dictated.*speech recognition/);
  assert.equal(drivers.claude.log.at(-1).text, `${FACT}Read the male`);
  assert.deepEqual([data.turn.question, data.turn.agent_settings.dictated], ["Read the male", true]);
  assert.equal(attributed(data.turn), `${FACT}Read the male`);

  // What a page that does not know the field yet sends, and one that says it wrongly.
  for (const more of [{}, { dictated: "true" }]) {
    const typed = last(await server.ask("POST", "/agent", question(chat, "Typed", more))).data.turn;
    assert.equal(drivers.claude.log.at(-1).text, "Typed");
    assert.equal(typed.agent_settings.dictated, undefined);
    assert.equal(attributed(typed), "Typed");
  }

  await server.ask("POST", "/agent", question(chat, "Go on", { model_id: GPT }));
  const told = drivers.chatgpt.log.at(-1).text;
  assert.ok(told.includes(`Person: ${FACT}Read the male\n`) && told.endsWith("Go on"));
  assert.equal(told.split(FACT).length, 2);
});

test("a dictated message into an answer says so to the model and keeps its words in the chat", async (t) => {
  const { app, server, drivers } = await computer(t, { pace: 10 });
  const chat = await newChat(server);
  const asked = question(chat, "slow", { dictated: true });
  const answer = server.request("POST", "/agent", asked);
  await until(() => answer.text().includes("Hello"));
  // Another page that opens the chat now sends the same words again after a failure.
  assert.equal((await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.running.agent_settings.dictated, true);
  const heard = [], { session } = app.runs.running.get(chat), pass = session.note.bind(session);
  session.note = (id, text, how) => { heard.push(text); return pass(id, text, how); };
  const send = (body) => server.ask("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/notes`, body);
  assert.equal((await send({ text: "Shorter", note_id: "a".repeat(12), dictated: true })).status, 200);
  // The same one again, because its answer got lost.
  assert.equal((await send({ text: "Shorter", note_id: "a".repeat(12), dictated: true })).status, 200);
  assert.equal((await send({ text: "Typed", note_id: "b".repeat(12) })).status, 200);
  const { turn } = last(await answer.finish()).data;
  assert.deepEqual(heard, [`${FACT}Shorter`, "Typed"]);
  const said = turn.agent_activity.filter((item) => item.from_user);
  assert.deepEqual(said.map(({ text, dictated }) => [text, dictated]), [["Shorter", true], ["Typed", undefined]]);
  const read = WorkLog.of(turn, "").entries.filter(({ kind }) => kind === "user").map((entry) => entry.user_added);
  assert.ok(read[0].includes("dictated") && read[0].endsWith("Shorter"));
  assert.equal(read[1], "Typed");
  assert.equal(drivers.claude.log.length, 1);
});

test("what nobody read comes back dictated, from several models as well", async (t) => {
  const { app, server, drivers } = await computer(t, { pace: 10 });
  const chat = await newChat(server);
  const several = { dictated: true, models: [OPUS, GPT].map((model_id) => ({ model_id, reasoning_effort: "default" })) };
  const asked = question(chat, "slow deaf", several);
  const answer = server.request("POST", "/agent", asked);
  await until(() => [...app.runs.running.values()].filter((run) => run.parent?.run.chat === chat && run.turn.assistant_response).length === 2);
  const note = { text: "Shorter", note_id: "c".repeat(12), dictated: true };
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/notes`, note)).status, 200);
  const { turn } = last(await answer.finish()).data;
  assert.deepEqual(turn.unread_notes, [{ id: note.note_id, text: "Shorter", dictated: true }]);
  assert.ok([...drivers.claude.log, ...drivers.chatgpt.log].every(({ text }) => text === `${FACT}slow deaf`));
});

test("a dictated way on after a pause stands in the chat as it was said", async () => {
  const shown = [], text = `${FACT}Leave the folder alone`;
  const run = { session: { stop() {} }, halted: new Promise(() => {}), writer: { handle: (event) => shown.push(event) },
    holds: { open: null, ask: async () => ({ action: "steer", text }) } };
  pausable(run, () => {});
  run.pause({ reason: "" });
  const said = await run.cut.until;
  assert.ok(goesOn(said.text).endsWith(text));
  assert.deepEqual(shown.map((event) => [event.text, event.dictated]), [["Leave the folder alone", true]]);
});

test("the words come out as they went in", () => {
  assert.equal(ownWords(heardWords("Read\nthe male", true)), "Read\nthe male");
  assert.equal(ownWords("Read the male"), "Read the male");
});
