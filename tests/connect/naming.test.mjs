/** A chat on a plan gets a name of its topic from that plan, beside its answer. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { smallest } from "../../connect/aside.mjs";
import { NAMING, readTitle, readTopic, titleRequest } from "../../connect/naming.mjs";
import { claudeReviewArgs, claudeReviewSettings } from "../../connect/policy.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { computer, FakeServer, frames, newChat, question, tempDir, until } from "./helpers.mjs";

// The program stays at 1.17.19 in this release, while consens also asks for a topic.
const rules = JSON.parse(fs.readFileSync("tests/fixtures/connect_titles_1.17.19.json", "utf8"));
const ASKED = "zeig mir mal kurz wie consens.io aussieht auf nem screenshot";
const named = (t, options = {}) => computer(t, { ...options, naming: { room: async () => true, ...options.naming } });
const ask = (server, chat, text, more) => server.ask("POST", "/agent", question(chat, text, more));
const titleOf = ({ store }, chat) => { const { title, title_source: source } = store.get(chat); return [title, source]; };
const quiet = async (app) => { await app.runs.naming.line; await until(() => !app.runs.leaving.size); };
/** What answers only once it is let go. */
const gated = (reply) => {
  let go;
  const free = new Promise((resolve) => { go = resolve; });
  return { titles: async () => { await free; return reply; }, go };
};

test("the words and the cleaning are those of consens' own chats", () => {
  assert.equal(NAMING, rules.system);
  assert.equal(titleRequest(rules.question), rules.prompt);
  for (const { title, named: wanted } of rules.cases) assert.equal(readTitle(JSON.stringify({ title }), rules.question), wanted, title);
  for (const { topic, named: wanted } of rules.topics) assert.equal(readTopic(JSON.stringify({ title: "Heat pump", topic })), wanted, String(topic));
  for (const reply of ["", "Heat pump", "[]", "null", '{"title": "Heat pump"}']) assert.equal(readTopic(reply), "", reply);
  assert.equal(readTitle('Sure!\n```json\n{"title": "Heat pump"}\n```', "q"), "Heat pump");
  for (const reply of ["", "Heat pump", "[]", "null", '{"title": 7}', '{"name": "x"}']) assert.equal(readTitle(reply, "q"), "", reply);
  const long = `${ASKED} und danach noch einen von der Handy-Ansicht`;
  assert.equal(readTitle(JSON.stringify({ title: long.slice(0, 58) }), long), "", "the beginning of the question is no name of its own");
  assert.equal(readTitle('{"title": "Heat pump"}', `heat pump ${"or gas ".repeat(20)}`), "Heat pump");
});

test("what goes out holds no key and only the beginning of a long question", () => {
  const text = titleRequest(`my key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345 ${"word ".repeat(1000)}`, "and now?");
  assert.ok(text.includes("[removed]") && !text.includes("abcdefghijkl") && text.length < 2600);
  assert.match(text, /<CHAT_NEWEST_QUESTION>\nand now\?\n<\/CHAT_NEWEST_QUESTION>$/);
});

test("the smallest model of the plan with its lowest effort", () => {
  const list = (...ids) => ids.map((id) => ({ id, label: id, efforts: ["medium", "low", "high"] }));
  assert.deepEqual(smallest("claude", list("opus", "sonnet", "haiku")), { model: "haiku", effort: "low" });
  assert.deepEqual(smallest("claude", list("opus", "sonnet")), { model: "sonnet", effort: "low" });
  assert.deepEqual(smallest("claude", [{ id: "x1", label: "Claude Haiku 5.5", efforts: [] }, { id: "x2", label: "Claude Opus", efforts: [] }]), { model: "x1", effort: "" });
  assert.equal(smallest("chatgpt", list("gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna")).model, "gpt-6-luna");
  assert.equal(smallest("chatgpt", list("gemini-like", "gpt-9-new", "gpt-9-newer")).model, "gpt-9-newer");
  assert.equal(smallest("claude", []), null);
});

test("the first question gives the chat a name on every page, and the next one leaves it", async (t) => {
  const { app, server, drivers } = await named(t);
  const page = server.request("GET", "/tasks");
  const chat = await newChat(server);
  const { status } = await ask(server, chat, ASKED);
  assert.equal(status, 200);
  await quiet(app);
  assert.deepEqual(titleOf(app, chat), ["The fake topic", "generated"]);
  const [asked] = drivers.claude.named;
  assert.deepEqual([asked.model, asked.effort, asked.review, asked.search, asked.once, asked.commands, asked.session], ["sonnet", "low", true, false, true, false, ""]);
  assert.ok(asked.text.includes(ASKED) && !asked.text.includes("NEWEST"));
  assert.ok(!fs.existsSync(asked.home), "its folder is gone");
  await until(() => frames(page.text()).some(({ data }) => data.rows?.some(({ id, title }) => id === chat && title === "The fake topic")));
  await ask(server, chat, "and now?");
  await quiet(app);
  assert.equal(drivers.claude.named.length, 1);
  assert.deepEqual(titleOf(app, chat), ["The fake topic", "generated"]);
  const { json } = await server.ask("GET", "/bookmarks");
  assert.deepEqual(json.bookmarks.map(({ title, title_source: source }) => [title, source]), [["The fake topic", "generated"]]);
});

test("the topic comes to the pages with the name, and no longer once the person gives another", async (t) => {
  const { app, server, drivers } = await named(t);
  drivers.claude.titles = async () => '{"title": "Heat pump for a 1978 house", "topic": "Heat pump"}';
  const chat = await newChat(server);
  await ask(server, chat, ASKED);
  await quiet(app);
  const entry = async () => { const [{ title, topic }] = (await server.ask("GET", "/bookmarks")).json.bookmarks; return [title, topic]; };
  assert.deepEqual(await entry(), ["Heat pump for a 1978 house", "Heat pump"]);
  await server.ask("PATCH", `/bookmarks/${chat}/title`, { title: "Our cellar" });
  assert.deepEqual(await entry(), ["Our cellar", undefined]);
});

test("a program that names the chat by itself is not asked, and its first real name stays", async (t) => {
  const drivers = Object.fromEntries(["claude", "chatgpt", "gemini"].map((id) => [id, new FakeDriver(id, { pace: 5 })]));
  const server = await FakeServer.open(t, { providers: Object.keys(drivers) });
  const { app } = await named(t, { server, drivers });
  await until(() => app.providers.states.gemini.state === "ready");
  const on = { model_id: "plan:gemini:gemini-test" }, chat = await newChat(server);
  const first = 'heat pump? names it "Heat pump"';
  await ask(server, chat, first, on);
  assert.deepEqual(titleOf(app, chat), [first, ""], "the beginning of the question is no name");
  await ask(server, chat, 'names it "Heat pump names it…"', on);
  assert.deepEqual(titleOf(app, chat), [first, ""], "nor is one that was cut off, whatever signs it leaves out");
  await ask(server, chat, 'names it "Heat pump for a 1978 house."', on);
  assert.deepEqual(titleOf(app, chat), ["Heat pump for a 1978 house", "generated"]);
  await ask(server, chat, 'names it "Another topic"', on);
  assert.deepEqual(titleOf(app, chat), ["Heat pump for a 1978 house", "generated"]);
  await quiet(app);
  assert.deepEqual(drivers.gemini.named, []);
});

test("a chat that is still being answered shows its name already, and its end keeps it", async (t) => {
  const { app, server } = await named(t);
  const page = server.request("GET", "/tasks");
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "hush"));
  await until(() => titleOf(app, chat)[1] === "generated");
  assert.equal(app.runs.running.get(chat)?.over, undefined);
  await until(() => frames(page.text()).some(({ data }) => data.tasks.some(({ id, state, title }) => id === chat && state === "running" && title === "The fake topic")));
  app.runs.running.get(chat).session.hurried = true;
  const { text } = await answer.finish();
  assert.equal(frames(text).at(-1).data.bookmark_meta.title, "The fake topic");
  assert.deepEqual(titleOf(app, chat), ["The fake topic", "generated"]);
});

test("the answer never waits for the name, and a name the person gave meanwhile stays", async (t) => {
  const { app, server, drivers } = await named(t);
  const slow = gated('{"title": "Too late"}');
  drivers.claude.titles = slow.titles;
  const chat = await newChat(server);
  assert.equal(frames((await ask(server, chat, ASKED)).text).at(-1).type, "final");
  assert.equal(drivers.claude.named.length, 1);
  assert.equal(app.runs.running.size, 0, "it takes no place");
  await server.ask("PATCH", `/bookmarks/${chat}/title`, { title: "Mine" });
  slow.go();
  await quiet(app);
  assert.deepEqual(titleOf(app, chat), ["Mine", "user"]);
});

test("what fails says nothing, and the next question tries again with the newest one beside the first", async (t) => {
  const { app, server, drivers } = await named(t, { naming: { longest: 200 } });
  const chat = await newChat(server);
  const replies = ["no idea", { code: "provider_busy" }, new Promise(() => {}), '{"title": "At last"}'];
  drivers.claude.titles = async () => replies.shift();
  for (const text of [ASKED, "two", "three", "four"]) {
    assert.equal(frames((await ask(server, chat, text)).text).at(-1).type, "final");
    await quiet(app);
  }
  assert.deepEqual(app.runs.slots.eased, {}, "how busy the provider is, only answers say");
  assert.equal(app.providers.states.claude.state, "ready");
  assert.deepEqual(titleOf(app, chat), ["At last", "generated"]);
  assert.match(drivers.claude.named.at(-1).text, new RegExp(`${ASKED}[^]*<CHAT_NEWEST_QUESTION>\nfour\n`));
});

test("a plan that refuses the name is used up for everybody, and is not asked for one again", async (t) => {
  const { app, server, drivers } = await named(t);
  drivers.claude.titles = async () => ({ code: "limit_reached", spent: true, resets_at: Math.ceil(Date.now() / 1000) + 3600 });
  const [one, two] = [await newChat(server), await newChat(server)];
  await ask(server, one, ASKED);
  await quiet(app);
  assert.equal(app.providers.states.claude.state, "limited");
  const usedUp = app.providers.spentUntil("claude");
  assert.ok(usedUp > Date.now());
  // The person may try, and an answer shows that the plan is free. The naming beside it begins before that is known.
  const answer = server.request("POST", "/agent", question(two, "hush"));
  await until(() => app.runs.running.get(two)?.begun);
  await quiet(app);
  assert.equal(drivers.claude.named.length, 1);
  app.runs.running.get(two).session.hurried = true;
  await answer.finish();
});

test("a chat that is deleted or a program that ends does not wait for a name", async (t) => {
  const { app, server, drivers } = await named(t);
  drivers.claude.titles = () => new Promise(() => {});
  const chat = await newChat(server);
  await ask(server, chat, ASKED);
  assert.equal(app.runs.naming.open.size, 1);
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).status, 200);
  await quiet(app);
  await ask(server, await newChat(server), ASKED);
  await until(() => drivers.claude.named.length === 2);
  const begun = Date.now();
  await app.stop();
  assert.ok(Date.now() - begun < 3000);
});

test("a stopped answer takes its request for a name along", async (t) => {
  const { app, server, drivers } = await named(t);
  drivers.claude.titles = () => new Promise(() => {});
  const chat = await newChat(server);
  const body = question(chat, "hush");
  const answer = server.request("POST", "/agent", body);
  await until(() => drivers.claude.named.length);
  app.runs.stop(chat, body.client_request_id);
  await answer.finish();
  await quiet(app);
  assert.equal(titleOf(app, chat)[1], "");
});

test("temporary chats, helpers, several models and computers without memory ask for no name", async (t) => {
  const { app, server, drivers } = await named(t);
  await ask(server, await newChat(server, { temporary: true }), ASKED);
  const helped = await newChat(server);
  await server.ask("PATCH", `/bookmarks/${helped}/title`, { title: "Helped" });
  await ask(server, helped, 'delegate [{"title": "Look", "task": "hi"}]');
  await quiet(app);
  assert.equal(app.store.chats.size, 3, "the helper has a chat of its own");
  app.runs.naming.room = async () => false;
  const tight = await newChat(server);
  await ask(server, tight, ASKED);
  await quiet(app);
  assert.equal(titleOf(app, tight)[0], ASKED);
  app.runs.naming.room = async () => true;
  const run = (more) => ({ chat: tight, turn: { position: 1 }, provider: "claude", halted: new Promise(() => {}), ...more });
  for (const more of [{ several: [] }, { side: true }, { parent: {} }, { unprompted: true }]) app.runs.naming.begun(run(more));
  await quiet(app);
  assert.deepEqual([...drivers.claude.named, ...drivers.chatgpt.named], []);
});

test("a chat with a name keeps it, whoever gave it; one called by its question gets one, a branch of it too", async (t) => {
  const { app, server, drivers } = await named(t);
  const kept = async (title, more = {}) => {
    const chat = await newChat(server);
    app.runs.naming.room = async () => false;
    await ask(server, chat, ASKED);
    await quiet(app);
    app.runs.naming.room = async () => true;
    app.store.save({ ...app.store.get(chat), title });
    const first = app.store.turn(chat, 1);
    app.store.saveTurn({ ...first, agent_settings: { ...first.agent_settings, ...more } });
    await ask(server, chat, "go on");
    await quiet(app);
    return titleOf(app, chat)[0];
  };
  // Brought along from consens, or the name of the task that began it.
  assert.equal(await kept("Screenshot der Startseite"), "Screenshot der Startseite");
  assert.equal(await kept(ASKED, { planned: { task: "t" } }), ASKED);
  assert.equal(drivers.claude.named.length, 0);
  assert.equal(await kept(ASKED), "The fake topic");
  assert.equal(await kept(`${ASKED} (2)`), "The fake topic");
  assert.equal(await kept(`Screenshot (2)`), "Screenshot (2)");
});

test("the request has no tools, not even the search", async (t) => {
  const options = { settingsFile: "s", promptFile: "p", model: "haiku", search: false };
  const args = claudeReviewArgs(options);
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(claudeReviewArgs({ ...options, search: true })[args.indexOf("--tools") + 1], "WebSearch");
  const { permissions } = claudeReviewSettings({ search: false });
  assert.deepEqual([permissions.allow, permissions.deny.includes("WebSearch")], [[], true]);
  if (process.platform === "win32") return;
  const dir = tempDir();
  fs.copyFileSync("tests/connect/fake_codex.mjs", path.join(dir, "codex.mjs"));
  fs.writeFileSync(path.join(dir, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, "codex.mjs")}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "fake.json"), "{}");
  fs.mkdirSync(path.join(dir, "empty"));
  const session = new ChatGPTSession({ command: path.join(dir, "codex"), workspace: path.join(dir, "empty"), tmp: path.join(dir, "t"), codexHome: path.join(dir, "home"), model: "gpt-6-luna", effort: "low", commands: false, session: "", instructions: NAMING, review: true, search: false, tokenCommand: ["x"], token: async () => "key" });
  t.after(() => session.close());
  assert.equal((await session.ask("{}", () => {})).k, "done");
  const started = fs.readFileSync(path.join(dir, "said.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).find(({ method }) => method === "thread/start");
  assert.deepEqual(started.params.dynamicTools, []);
});
