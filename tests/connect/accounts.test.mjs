/** Which accounts a page showed at the click, and who is signed in once the message arrives (connect/providers/index.mjs unlike). */
import assert from "node:assert/strict";
import test from "node:test";

import { accounts as shown, computer, newChat, question } from "./helpers.mjs";

const OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";

/** `people` says who is signed in where. Changed without a word, as from a terminal: nobody has looked yet. */
async function signedIn(t) {
  const setup = await computer(t);
  const people = { claude: "a", chatgpt: "one", plan: true, touched: 0 };
  const { claude, chatgpt } = setup.drivers;
  const [asClaude, asChatGPT] = [claude.look.bind(claude), chatgpt.look.bind(chatgpt)];
  claude.marks = () => `${people.claude} ${people.touched}`;
  claude.look = claude.whose = async () => (people.claude ? { ...await asClaude(), owner: people.claude }
    : { state: "signed_out", detail: "signed_out", account: "", models: [] });
  chatgpt.marks = () => `${people.chatgpt} ${people.plan}`;
  chatgpt.account = { get registration() { return people.chatgpt; } };
  chatgpt.look = chatgpt.whose = async () => ({ ...await asChatGPT(), owner: people.chatgpt, registration: people.chatgpt,
    ...(people.plan ? {} : { state: "error", detail: "not_eligible", models: [] }) });
  await setup.app.providers.refresh();
  return { ...setup, people, send: (chat, text, more) => setup.server.ask("POST", "/agent", question(chat, text, more)) };
}

test("a message for Claude goes to the account that stood there at the click, or nowhere", async (t) => {
  const { app, server, drivers, people, send } = await signedIn(t);
  const chat = await newChat(server);
  const atClick = shown(app);
  people.claude = "b";
  const refused = await send(chat, "private", { model_id: OPUS, sign_in: atClick });
  assert.deepEqual([refused.status, refused.json?.code, refused.json?.recoverable], [409, "claude_account_changed", false]);
  assert.deepEqual([app.store.get(chat).turn_count, drivers.claude.log.length], [0, 0]);
  assert.notEqual(shown(app), atClick, "the page can show the new account at once");
  assert.equal((await send(chat, "private", { model_id: OPUS })).status, 200);
  assert.equal(drivers.claude.log.length, 1);
});

test("every other way to begin work compares Claude's account as well", async (t) => {
  const { app, server, people } = await signedIn(t);
  const chat = await newChat(server);
  const sign_in = shown(app);
  people.claude = "b";
  const turn = "e".repeat(32), base = `/agent/chats/${chat}`;
  for (const [method, path, more] of [["POST", "/chats/warm"], ["POST", `${base}/requests/req-1/notes`], ["POST", `${base}/turns/${turn}/review`],
    ["POST", `${base}/turns/${turn}/pick`], ["POST", `${base}/git/review`], ["POST", `${base}/later`], ["POST", `${base}/shorten`],
    ["POST", "/planned"], ["PATCH", `/planned/${turn}`, { text: "new" }], ["POST", `/planned/${turn}/run`]]) {
    const reply = await server.ask(method, path, { ...more, sign_in });
    assert.equal(reply.json?.code, "claude_account_changed", `${method} ${path}`);
  }
});

test("a message for ChatGPT does not open Claude to a helper under another account", async (t) => {
  const { app, server, drivers, people, send } = await signedIn(t);
  const hands = `delegate ${JSON.stringify([{ title: "Colour", model: OPUS, task: "blue" }])}`;
  const before = await newChat(server);
  const atClick = shown(app);
  people.claude = "b";
  const refused = await send(before, hands, { model_id: GPT, sign_in: atClick });
  assert.deepEqual([refused.status, refused.json?.code, drivers.chatgpt.log.length], [409, "claude_account_changed", 0]);

  // Accepted first and switched afterwards: the answer goes on, the helper does not begin.
  const chat = await newChat(server);
  drivers.chatgpt.before = async () => { people.claude = "c"; };
  const answer = await send(chat, hands, { model_id: GPT });
  assert.equal(answer.status, 200);
  assert.deepEqual([drivers.chatgpt.log.length, drivers.claude.log.length], [1, 0]);
});

test("files that changed without a switch hold nothing back", async (t) => {
  const { server, drivers, people, send } = await signedIn(t);
  const chat = await newChat(server);
  people.touched += 1;
  assert.equal((await send(chat, "hi", { model_id: OPUS })).status, 200);
  assert.equal(drivers.claude.log.length, 1);
});

test("a plan without an account now is no switch and says its own reason", async (t) => {
  const { app, server, drivers, people, send } = await signedIn(t);
  const atClick = shown(app);
  people.plan = false;
  await app.providers.refresh("chatgpt");
  assert.equal(app.providers.shown().chatgpt.sign_in, undefined);
  const own = await send(await newChat(server), "hi", { model_id: GPT, sign_in: atClick });
  assert.deepEqual([own.status, own.json?.code], [409, "not_eligible"]);
  assert.equal((await send(await newChat(server), "hi", { model_id: OPUS, sign_in: atClick })).status, 200);
  assert.equal(drivers.claude.log.length, 1);

  people.claude = "";
  const out = await send(await newChat(server), "hi", { model_id: OPUS, sign_in: atClick });
  assert.deepEqual([out.status, out.json?.code], [409, "signed_out"]);
});

test("an account that is only known since the click is named as that, not as a switch", async (t) => {
  const { app, server, people, send } = await signedIn(t);
  people.plan = false;
  await app.providers.refresh("chatgpt");
  const atClick = shown(app);
  people.plan = true;
  await app.providers.refresh("chatgpt");
  const held = await send(await newChat(server), "hi", { model_id: OPUS, sign_in: atClick });
  assert.deepEqual([held.status, held.json?.code], [409, "chatgpt_account_new"]);
  assert.equal((await send(await newChat(server), "hi", { model_id: OPUS })).status, 200);
});

test("another account that cannot be used yet is a switch all the same", async (t) => {
  const { app, server, people, send } = await signedIn(t);
  const atClick = shown(app);
  Object.assign(people, { plan: false, chatgpt: "two" });
  await app.providers.refresh("chatgpt");
  const held = await send(await newChat(server), "hi", { model_id: OPUS, sign_in: atClick });
  assert.deepEqual([held.status, held.json?.code], [409, "chatgpt_account_changed"]);
});

/** What a program of before reports for ChatGPT: whose plan it is, without the sign-in (routers/connect.py _legacy_registration). */
const ofBefore = ({ providers }) => `${providers.accountTag("chatgpt", providers.who.chatgpt)}.${providers.shown().claude.subscription}`;

test("a message written while a program of before was asleep goes out after the update, to the same accounts only", async (t) => {
  const { app, server, drivers, people, send } = await signedIn(t);
  const sign_in = ofBefore(app);
  assert.notEqual(sign_in, shown(app));
  for (const model_id of [OPUS, GPT]) assert.equal((await send(await newChat(server), "hi", { model_id, sign_in })).status, 200);
  assert.deepEqual([drivers.claude.log.length, drivers.chatgpt.log.length], [1, 1]);
  people.chatgpt = "two";
  for (const model_id of [OPUS, GPT]) {
    const held = await send(await newChat(server), "hi", { model_id, sign_in });
    assert.deepEqual([held.status, held.json?.code], [409, "chatgpt_account_changed"]);
  }
  assert.deepEqual([drivers.claude.log.length, drivers.chatgpt.log.length], [1, 1]);
});

test("where both accounts are unknown to the page, the one of the chosen model is named", async (t) => {
  const { server, send } = await signedIn(t);
  for (const [model_id, code] of [[OPUS, "claude_account_new"], [GPT, "chatgpt_account_new"]]) {
    assert.equal((await send(await newChat(server), "hi", { model_id, sign_in: "." })).json?.code, code);
  }
});
