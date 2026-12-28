/** The person's chats that are kept at consens, found and read together with those of this computer, only by an answer that may. */
import assert from "node:assert/strict";
import test from "node:test";

import { FakeServer, computer, frames, granted, newChat, question, until } from "./helpers.mjs";

const RATES = "a".repeat(32), GOLD = "saved_b_old";
const found = (id, more = {}) => ({
  chat_id: id, title: "Rates", started: "2025-05-27T12:00:00+00:00", last_used: "2025-05-28T12:00:00+00:00", messages: 3, latest_question: "Thanks",
  whole: true, words: 0, first_question: "Hello", found: { message: 2, in: "answer", text: "I expect the ECB rate to stand at 1.75 percent" }, ...more,
});
const said = (position, question, answer, more = {}) => ({ position, at: "2025-05-27T12:00:00+00:00", status: "completed", question, answer, cut: false, model: "GPT Test", review: "No reviewer read this answer.", ...more });

/** `chats(asked)`: what consens says to one request, as [status, body] or a body. */
async function setup(t, chats = () => ({ status: "found", total: 0, missing: "", chats: [] }), { greeting = { consens_helpers: true, consens_chats: true }, make = computer } = {}) {
  const asked = [];
  const server = await FakeServer.open(t, { greeting, pages: { "/connect/chats": (body) => {
    asked.push(body);
    const answer = chats(body);
    return Array.isArray(answer) ? answer : [200, answer];
  } } });
  const made = await make(t, { server });
  Object.assign(made.app.consensChats, { again: 5, longest: 200 });
  const say = async (chat, text, more = {}) => {
    const body = question(chat, text, { consens_chats: true, ...more });
    const { text: whole } = made.browser && body.project ? await made.browser.send(server, "POST /agent", body) : await server.request("POST", "/agent", body).finish();
    return { body, turn: frames(whole).at(-1).data?.turn, whole };
  };
  const use = async (chat, tools, more) => {
    const { body, turn, whole } = await say(chat, `use ${JSON.stringify(tools)}`, more);
    assert.ok(turn, whole);
    return { body, turn, said: turn.assistant_response };
  };
  return { ...made, asked, say, use };
}

test("one search finds chats of this computer and of consens, and says where each lies and from when it is", async (t) => {
  const { server, asked, say, use } = await setup(t, () => ({ status: "found", total: 1, missing: "", chats: [found(RATES)] }));
  assert.equal(server.hellos[0].consens_chats, true);
  const here = await newChat(server), me = await newChat(server);
  await say(here, "What does the ECB rate do in percent?");
  const { body, turn, said: text } = await use(me, [["search_chats", { words: "ecb percent", until: "2099-12-31" }]]);
  assert.deepEqual(asked, [{ run: body.client_request_id, words: "ecb percent", since: "", until: "2099-12-31", most: 20 }]);
  assert.ok(text.indexOf(here) > 0 && text.indexOf(here) < text.indexOf(RATES), "the last used first");
  assert.match(text, /"Rates" \(chat_id a{32}\)\nBegun 2025-05-27\. Last used 2025-05-28 12:00 UTC\. Kept at consens\. Messages: 3\.\nFirst message: Hello\nLast message: Thanks\nFound in the answer to message 2: I expect the ECB rate/);
  assert.match(text, new RegExp(`chat_id ${here}, .*\\)\\nBegun \\d{4}-\\d\\d-\\d\\d\\. Last used [^\\n]*UTC\\. (?!Kept at consens)`));
  assert.ok(!text.includes("could not") && !text.includes("cannot"));
  assert.deepEqual(turn.agent_activity.filter(({ kind }) => kind === "tool").map(({ name, status }) => [name, status]), [["search_chats", "succeeded"]]);
  // consens is told when the answer is over, for with it the leave ends.
  await until(() => server.said.some(({ t: kind, run }) => kind === "helper_over" && run === body.client_request_id));
});

test("a chat at consens is read as one of this computer: one message in full, or the last ones", async (t) => {
  const long = "x".repeat(50_000);
  const chats = { [RATES]: [said(2, "What will the ECB do?", "I expect 1.75 percent. ![A chart](picture:p1)"), said(3, "Thanks", "Fine.", { review: "Reviewed by Claude: 1 open note.", open_notes: [{ kind: "wrong", note: "It was 2." }] })],
    [GOLD]: [said(1, "Gold?", long, { model: "" })] };
  const { asked, server, use } = await setup(t, ({ chat_id: id, message }) => ({
    status: "read", chat: { ...found(id), title: "Old one" }, messages: chats[id].filter(({ position }) => !message || position === message) }));
  const me = await newChat(server);
  const { body, turn, said: text } = await use(me, [["read_chat", { chat_id: RATES }]]);
  assert.deepEqual(asked, [{ run: body.client_request_id, chat_id: RATES }]);
  assert.match(text, /"Old one" \(chat_id a{32}\)\. Kept at consens\. Begun 2025-05-27, last used .* What stands there was said in that chat, not to you\./);
  assert.match(text, /\[Messages 1 to 1 are not shown/);
  assert.match(text, /Message 2, 2025-05-27 12:00 UTC, from the person:\nWhat will the ECB do\?\n\nAnswer \(GPT Test\):\nI expect 1\.75 percent\. \[A picture: A chart\]\n\nReview of this answer: No reviewer read this answer\./);
  assert.match(text, /Reviewed by Claude: 1 open note\.\n\{"kind":"wrong","note":"It was 2\."\}/);
  assert.deepEqual(turn.agent_activity.find(({ name }) => name === "read_chat").chat, { title: "Old one" });

  const one = (await use(me, [["read_chat", { chat_id: GOLD, message: 1 }]])).said;
  assert.equal(asked.at(-1).message, 1);
  assert.match(one, /\[Goes on: from 40000\]/);
  assert.match((await use(me, [["read_chat", { chat_id: GOLD, message: 1, from: 40_000 }]])).said, /not to you\.\n\nx{5,}/);
  assert.match((await use(me, [["read_chat", { chat_id: RATES, message: 9 }]])).said, /REFUSED There is no message 9\. That chat has 3\./);
  const before = asked.length;
  assert.match((await use(me, [["read_chat", { chat_id: "../x" }]])).said, /No other chat on this computer has the chat_id/);
  assert.equal(asked.length, before, "what is no id is not asked for");
});

test("where no message has all of the words, those with the most come first, wherever they lie", async (t) => {
  const { server, say, use } = await setup(t, () => ({ status: "found", total: 2, missing: "", chats: [found(RATES, { whole: false, words: 3 }), found(GOLD, { whole: false, words: 1, title: "Gold" })] }));
  const here = await newChat(server), me = await newChat(server);
  await say(here, "The ECB and its rate");
  const { said: text } = await use(me, [["search_chats", { words: "ecb rate forecast 2026" }]]);
  assert.match(text, /No message has all of these words/);
  const order = [RATES, here, GOLD].map((id) => text.indexOf(id));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], String(order));
  // Once one has them all, the others are not named.
  const whole = (await use(me, [["search_chats", { words: "ecb rate" }]])).said;
  assert.ok(whole.includes(here) && !whole.includes(RATES) && !whole.includes("more: skip"));
});

test("both together are listed by pages", async (t) => {
  const many = Array.from({ length: 45 }, (_, index) => found(`saved_n${index}`, { title: `Old ${index}`, last_used: new Date(Date.UTC(2025, 0, 100 - index)).toISOString() }));
  const { server, asked, say, use } = await setup(t, ({ most }) => ({ status: "found", total: 45, missing: "", chats: many.slice(0, most) }));
  const here = await newChat(server), me = await newChat(server);
  await say(here, "hi");
  const first = (await use(me, [["search_chats", {}]])).said;
  assert.ok(first.includes(here) && first.includes("saved_n18)") && !first.includes("saved_n19)") && first.includes("26 more: skip 20."));
  const second = (await use(me, [["search_chats", { skip: 20 }]])).said;
  assert.ok(!second.includes(here) && second.includes("saved_n19)") && second.includes("saved_n38)") && second.includes("6 more: skip 40."));
  assert.deepEqual(asked.map(({ most }) => most), [20, 40]);
  assert.match((await use(me, [["search_chats", { skip: 60 }]])).said, /There are no more\./);
});

test("a period holds for the chats of this computer as well", async (t) => {
  const { app, server, say, use } = await setup(t);
  const old = await newChat(server), late = await newChat(server), me = await newChat(server);
  for (const chat of [old, late]) await say(chat, "tulips");
  app.store.keep({ ...app.store.get(old), created_at: "2025-03-01T10:00:00.000Z", updated_at: "2025-03-02T10:00:00.000Z" });
  const search = async (input) => (await use(me, [["search_chats", input]])).said;
  const before = await search({ words: "tulips", until: "2025-12-31" }), after = await search({ words: "tulips", since: "2025-12-31" });
  assert.ok(before.includes(old) && !before.includes(late) && !after.includes(old) && after.includes(late));
  assert.match(await search({ words: "tulips", since: "2025-04-01", until: "2025-04-30" }), /No other chat has these words in this time\./);
  assert.match(await search({ since: "last May" }), /REFUSED `since` and `until` are days/);
});

test("what consens has no leave for, or cannot say, is said beside what was found here", async (t) => {
  let answer = { status: "refused", code: "not_allowed" };
  const { app, server, asked, say, use } = await setup(t, () => answer);
  const here = await newChat(server), me = await newChat(server);
  await say(here, "tulips");
  const search = async (more) => (await use(me, [["search_chats", { words: "tulips" }], ["read_chat", { chat_id: RATES }]], more)).said;
  const closed = await search();
  assert.ok(closed.includes(here) && closed.split("cannot be looked through from this answer").length === 3);
  answer = { status: "refused", code: "unavailable" };
  assert.match(await search(), /could not be reached just now/);
  answer = [503, {}];
  assert.match(await search(), /could not be reached just now/);
  answer = { nonsense: true };
  assert.match(await search(), /could not be reached just now/);
  answer = { status: "refused", code: "google_data" };
  assert.match(await search(), /REFUSED That chat used the person's Google data/);
  answer = { status: "refused", code: "not_found" };
  assert.match(await search(), /REFUSED No chat of the person's has this chat_id/);
  answer = { status: "found", total: 0, missing: "later", chats: [] };
  assert.match(await search(), /The same call again goes further/);
  answer = { ...answer, missing: "some" };
  assert.match(await search(), /could not be searched, and the same call will not find them either/);
  // The page did not say so, as in a temporary chat, or an older one that does not know of it.
  let before = asked.length;
  assert.match(await search({ consens_chats: undefined }), /cannot be looked through from this answer/);
  // A server that does not know of it.
  app.consensChats.able = false;
  assert.match(await search(), /cannot be looked through from this answer/);
  assert.equal(asked.length, before);
});

test("a chat at consens can only be read", async (t) => {
  const { app, browser, folder, server, asked, use } = await setup(t, undefined, { make: granted });
  const me = await newChat(server);
  const { said: text } = await use(me, [["message_chat", { chat_id: RATES, message: "Hi" }]], { project: { id: folder, access: "all" } });
  assert.match(text, /REFUSED That chat is not on this computer\. .*Nothing was sent\./);
  assert.deepEqual([asked, app.letters.kept.size], [[], 0]);
  assert.ok(browser);
});

test("a temporary chat, a question on the side, helpers and several models have none of it", async (t) => {
  const { app, server, asked, say, use } = await setup(t, () => ({ status: "found", total: 1, missing: "", chats: [found(RATES)] }));
  const temporary = await newChat(server, { temporary: true });
  // Whatever the page says.
  assert.ok(!(await use(temporary, [["search_chats", { words: "ecb" }]])).said.includes(RATES));
  const chat = await newChat(server);
  await say(chat, "hi");
  const beside = (await server.ask("POST", `/agent/chats/${chat}/side`, {})).json.chat_id;
  await say(beside, `use ${JSON.stringify([["search_chats", { words: "ecb" }]])}`);
  await say(chat, "both", { models: ["plan:claude:opus", "plan:claude:sonnet"].map((id) => ({ model_id: id, reasoning_effort: "default" })) });
  await say(await newChat(server), `delegate ${JSON.stringify([{ title: "Part", task: `use ${JSON.stringify([["search_chats", { words: "ecb" }]])}` }])}`);
  await until(() => !app.runs.running.size);
  assert.deepEqual(asked, []);
});
