/** What the person could write next, from the plan that answered. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { PREDICTING, nextRequest, readNext } from "../../connect/next.mjs";
import { ClaudeSession } from "../../connect/providers/claude.mjs";
import { computer, frames, newChat, question, tempDir, until } from "./helpers.mjs";

const rules = JSON.parse(fs.readFileSync("tests/fixtures/connect_next.json", "utf8"));
const predicting = (t, options = {}) => computer(t, { ...options, suggesting: { room: async () => true, ...options.suggesting } });
const ask = (server, chat, text, more = {}) => server.ask("POST", "/agent", question(chat, text, { suggest_next: true, ...more }));
const gpt = { model_id: "plan:chatgpt:gpt-test" };
const settled = async (app) => { await until(() => !app.runs.running.size && !app.runs.suggesting.open.size); await app.runs.suggesting.line; };
const last = ({ store }, chat) => store.turn(chat, store.get(chat).turn_count);
const heard = (page) => frames(page.text()).flatMap(({ data }) => data.suggested || []);

test("the words and the cleaning are those of consens' own chats", () => {
  assert.equal(PREDICTING, rules.system);
  assert.equal(nextRequest(rules.question, rules.answer, rules.before), rules.prompt);
  assert.equal(nextRequest(rules.question, "Ja."), rules.alone);
  for (const { message, shown } of rules.cases) assert.equal(readNext(JSON.stringify({ message }), rules.question), shown, message);
  for (const reply of ["", "ja", "[]", "null", '{"message": 7}', '{"title": "x"}']) assert.equal(readNext(reply, "q"), "", reply);
});

test("ChatGPT's smallest model is asked after the answer, every page hears of it and the turn keeps it", async (t) => {
  const { app, server, drivers } = await predicting(t);
  const page = server.request("GET", "/tasks");
  const chat = await newChat(server);
  const { text } = await ask(server, chat, "eins suggest: ja, bau beides", gpt);
  assert.equal(frames(text).at(-1).type, "final");
  assert.equal(frames(text).at(-1).data.turn.suggested_next, undefined, "the answer does not wait for it");
  await settled(app);
  const [asked] = drivers.chatgpt.predicted;
  assert.deepEqual([asked.review, asked.search, asked.once, asked.commands, asked.session, asked.effort], [true, false, true, false, "", "low"]);
  assert.ok(asked.text.includes("eins suggest: ja, bau beides") && !asked.text.includes("EARLIER"));
  await until(() => !fs.existsSync(asked.home));
  const { id } = last(app, chat);
  await until(() => heard(page).length);
  assert.deepEqual(heard(page), [{ chat, turn: id, text: "ja, bau beides" }]);
  const { json } = await server.ask("GET", `/bookmarks/${chat}/conversation`);
  assert.equal(json.turns.at(-1).suggested_next, "ja, bau beides");
  // A page that comes back hears of it as well.
  const again = server.request("GET", "/tasks");
  await until(() => heard(again).length);
  for (const more of ["zwei", "drei", "vier", "fünf"]) { await ask(server, chat, more, gpt); await settled(app); }
  assert.match(drivers.chatgpt.predicted[1].text, /<EARLIER_USER_MESSAGE>\neins [^]*<LAST_USER_MESSAGE>\nzwei\n/);
  assert.deepEqual([...drivers.chatgpt.predicted[4].text.matchAll(/_MESSAGE>\n(.+)\n<\//g)].map(([, words]) => words), ["zwei", "drei", "vier", "fünf"], "oldest first");
  assert.equal(last(app, chat).suggested_next, undefined, "nothing worth asking, so nothing is shown");
  const third = server.request("GET", "/tasks");
  await until(() => frames(third.text()).length);
  assert.deepEqual(heard(third), []);
});

test("a suggestion never forwards a repair stopped by a checkout change or a withheld question", async (t) => {
  const { app, server, drivers } = await predicting(t);
  const chat = await newChat(server);
  for (const text of ["erste", "zweite", "zulässig"]) {
    await ask(server, chat, text, gpt);
    await settled(app);
  }
  app.store.saveTurn({ ...app.store.turn(chat, 1), status: "failed", error_code: "checkout_changed", question: "abgebrochene Reparatur" });
  app.store.saveTurn({ ...app.store.turn(chat, 2), status: "failed", withheld: true, question: "zurückgehalten" });
  await ask(server, chat, "aktuell", gpt);
  await settled(app);
  const prompt = drivers.chatgpt.predicted.at(-1).text;
  assert.match(prompt, /zulässig[^]*aktuell/);
  assert.doesNotMatch(prompt, /abgebrochene Reparatur|zurückgehalten/);
});

test("Claude Code says it itself, but for the first answer of its record", async (t) => {
  const { app, server, drivers } = await predicting(t);
  const chat = await newChat(server);
  await ask(server, chat, "eins suggest: und fürs Handy?");
  await settled(app);
  assert.equal(drivers.claude.predicted.length, 1);
  assert.equal(drivers.claude.predicted[0].model, "sonnet", "the smallest of this plan");
  assert.equal(last(app, chat).suggested_next, "und fürs Handy?");
  await ask(server, chat, "zwei suggest: jetzt deployen");
  await settled(app);
  assert.equal(drivers.claude.predicted.length, 1, "nobody else is asked");
  assert.equal(last(app, chat).suggested_next, "jetzt deployen");
  // Nothing from it means nothing: nobody pays for a second try.
  app.runs.suggesting.patience = 20;
  await ask(server, chat, "drei");
  await settled(app);
  assert.deepEqual([drivers.claude.predicted.length, last(app, chat).suggested_next], [1, undefined]);
});

test("a program that may not stay ready is kept for that word, and no longer", async (t) => {
  const { app, server } = await predicting(t);
  const chat = await newChat(server);
  await ask(server, chat, "eins");
  await settled(app);
  app.runs.mayWarm = async () => false;
  // Receiving the answer can take longer than the provider takes to suggest a word.
  await ask(server, chat, "zwei");
  assert.equal(app.runs.ready.size, 1);
  const entry = app.runs.ready.get(chat);
  assert.ok(entry?.session.alive);
  entry.session.options.onSuggestion("weiter so");
  await settled(app);
  assert.equal(last(app, chat).suggested_next, "weiter so");
  await until(() => !app.runs.ready.size);
  app.runs.suggesting.patience = 30;
  await ask(server, chat, "drei");
  await until(() => !app.runs.ready.size);
});

test("a word before the end of the answer is known here counts, one of an answer before does not", async (t) => {
  const { app, server } = await predicting(t);
  const chat = await newChat(server);
  await ask(server, chat, "eins");
  await settled(app);
  const { suggesting } = app.runs;
  const ended = suggesting.ended.bind(suggesting);
  suggesting.ended = (run) => { suggesting.heard(run.entry, "schon da"); ended(run); };
  await ask(server, chat, "zwei");
  await settled(app);
  assert.equal(last(app, chat).suggested_next, "schon da");
  suggesting.ended = ended;
  suggesting.heard(app.runs.ready.get(chat), "zu spät");
  suggesting.patience = 20;
  await ask(server, chat, "drei");
  await settled(app);
  assert.equal(last(app, chat).suggested_next, undefined);
});

test("the next question takes back what is still expected, and never waits for it", async (t) => {
  const { app, server, drivers } = await predicting(t);
  let go;
  drivers.chatgpt.predicts = () => new Promise((resolve) => { go = () => resolve('{"message": "zu spät"}'); });
  const chat = await newChat(server);
  await ask(server, chat, "eins", gpt);
  await until(() => go);
  const first = go;
  drivers.chatgpt.predicts = async () => '{"message": "passt"}';
  await ask(server, chat, "zwei", gpt);
  first();
  await settled(app);
  assert.equal(app.store.turn(chat, 1).suggested_next, undefined);
  assert.equal(last(app, chat).suggested_next, "passt");
});

test("nobody is asked where nobody wants it or would see it", async (t) => {
  const { app, server, drivers } = await predicting(t);
  const words = "hi suggest: ja";
  await ask(server, await newChat(server), words, { ...gpt, suggest_next: undefined });
  await ask(server, await newChat(server), words, { ...gpt, suggest_next: "yes" });
  await ask(server, await newChat(server, { temporary: true }), words, gpt);
  await ask(server, await newChat(server), "limit suggest: ja", gpt);
  await ask(server, await newChat(server), 'delegate [{"title": "Look", "task": "hi"}]');
  await settled(app);
  assert.equal(drivers.chatgpt.predicted.length, 0);
  assert.equal(drivers.claude.predicted.length, 1, "the answer, not its helper");
  const run = { chat: await newChat(server), suggests: true };
  assert.equal(app.runs.suggesting.wants(run), true);
  for (const more of [{ several: [] }, { side: true }, { parent: {} }, { unprompted: true }, { apart: {} }]) assert.equal(app.runs.suggesting.wants({ ...run, ...more }), false);
  app.runs.suggesting.room = async () => false;
  await ask(server, await newChat(server), words);
  await settled(app);
  assert.equal(drivers.claude.predicted.length, 1, "no memory for a second program");
});

test("what fails says nothing, a refusal counts for the plan, and the end of the program waits for nobody", async (t) => {
  const { app, server, drivers } = await predicting(t, { suggesting: { longest: 100 } });
  const chat = await newChat(server);
  const replies = ["no idea", { code: "provider_busy" }, new Promise(() => {}), '{"message": "schau https://example.org an"}', { code: "limit_reached", spent: true, resets_at: Math.ceil(Date.now() / 1000) + 3600 }];
  const count = replies.length;
  drivers.chatgpt.predicts = async () => replies.shift();
  for (let at = 0; at < count; at += 1) {
    assert.equal(frames((await ask(server, chat, `frage ${at}`, gpt)).text).at(-1).type, "final");
    await settled(app);
    assert.equal(last(app, chat).suggested_next, undefined);
  }
  assert.equal(app.providers.states.chatgpt.state, "limited");
  drivers.claude.predicts = () => new Promise(() => {});
  app.runs.suggesting.longest = 60_000;
  await ask(server, await newChat(server), "hi");
  await until(() => drivers.claude.predicted.length);
  const begun = Date.now();
  await app.stop();
  assert.ok(Date.now() - begun < 3000);
});

test("Claude Code is asked for it as it opens, and only its word after an answer counts", async (t) => {
  if (process.platform === "win32") return;
  const open = async (more) => {
    const dir = tempDir(t);
    fs.copyFileSync("tests/connect/fake_claude.mjs", path.join(dir, "claude.mjs"));
    fs.writeFileSync(path.join(dir, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, "claude.mjs")}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "fake.json"), "{}");
    fs.mkdirSync(path.join(dir, "work"));
    const session = new ClaudeSession({ command: path.join(dir, "claude"), workspace: path.join(dir, "work"), tmp: path.join(dir, "t"), model: "opus", effort: "low", instructions: "", session: "", commands: false, ...more });
    t.after(() => session.close());
    await session.checked;
    session.wished = JSON.parse(fs.readFileSync(path.join(dir, "opened.jsonl"), "utf8").trim()).promptSuggestions;
    return session;
  };
  const said = [];
  assert.equal((await open({ onSuggestion: () => {}, review: true })).wished, undefined);
  const session = await open({ onSuggestion: (text) => said.push(text) });
  const event = { type: "prompt_suggestion", suggestion: "ja, bau beides" };
  assert.equal(session.wished, true);
  session.turn = { over: false, message: () => {}, fail: () => {} };
  session.receive(event);
  assert.deepEqual(said, []);
  session.turn = { over: true, fail: () => {} };
  session.receive(event);
  session.turn = null;
  session.receive(event);
  assert.deepEqual(said, ["ja, bau beides", "ja, bau beides"]);
  assert.ok(session.alive, "it is no work of its own");
  const silent = await open({});
  assert.equal(silent.wished, undefined);
  silent.receive(event);
  assert.ok(silent.alive);
});
