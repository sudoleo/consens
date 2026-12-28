/** A long chat is summarized in the provider's record of it, on a click and only then. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { claudeArgs } from "../../connect/policy.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession } from "../../connect/providers/claude.mjs";
import { Browser } from "./browser.mjs";
import { computer, granted, newChat, question, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
let clicks = 0;
const click = () => ({ client_request_id: `short-${clicks += 1}` });
const shorten = (server, chat, body = click()) => server.ask("POST", `/agent/chats/${chat}/shorten`, body);
const turns = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;

async function full(t, more = {}, options) {
  const setup = await computer(t, options);
  const chat = await newChat(setup.server);
  await setup.server.ask("POST", "/agent", question(chat, "full", more));
  return { ...setup, chat, of: setup.drivers[more.model_id ? "chatgpt" : "claude"] };
}

test("the record is summarized with what the waiting program was opened with, and the next question goes on with it", async (t) => {
  for (const more of [{}, { model_id: "plan:chatgpt:gpt-test" }]) {
    const { server, chat, of, app } = await full(t, more);
    assert.deepEqual((await turns(server, chat))[0].agent_context, { used: 160_000, window: 200_000 });
    const [first] = of.log;
    const { frames } = await shorten(server, chat);
    assert.deepEqual(frames.map(({ type }) => type), ["accepted", "final"]);
    assert.deepEqual(frames.at(-1).data.context, { used: 9000, window: 200_000, shortened: true });
    const made = of.log.at(-1);
    assert.deepEqual([made.shortened, made.shorten, made.session], [true, true, first.id]);
    for (const name of ["workspace", "model", "effort", "commands", "access", "instructions", "home", "reads", "tools", "servers", "tmp"]) assert.deepEqual(made[name], first[name], name);
    const [turn] = await turns(server, chat);
    assert.deepEqual([turn.agent_context, turn.status], [{ used: 9000, window: 200_000, shortened: true }, "completed"]);
    await server.ask("POST", "/agent", question(chat, "and now?", more));
    const next = of.log.at(-1);
    assert.deepEqual([next.session, next.text, next.shorten], [first.id, "and now?", undefined], "nothing is told twice");
    await until(() => !app.runs.leaving.size);
    assert.equal(fs.existsSync(first.tmp), false);
  }
});

test("without a program that waits, one with the rights of the chat does it", async (t) => {
  const { server, chat, drivers, app } = await full(t);
  app.runs.closeWarm(chat);
  await app.runs.quiet();
  assert.equal((await shorten(server, chat)).frames.at(-1).type, "final");
  const [first, made] = drivers.claude.log;
  assert.deepEqual([made.session, made.workspace, made.access, made.commands, made.home, made.tools], [first.id, first.workspace, "own", first.commands, first.home, undefined]);
  await until(() => !app.runs.leaving.size);
  assert.equal(fs.existsSync(made.tmp), false);
});

test("meanwhile the chat takes no question, and a second click sees the first one through", async (t) => {
  const { server, chat, drivers, app } = await full(t);
  drivers.claude.shortens = "pause";
  const one = click();
  const first = shorten(server, chat, one);
  await until(() => drivers.claude.log.at(-1).shortened);
  assert.equal((await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.shortening, one.client_request_id);
  assert.equal((await server.ask("POST", "/agent", question(chat, "now"))).json.code, "busy");
  const second = shorten(server, chat);
  await server.ask("POST", `/agent/chats/${chat}/requests/${one.client_request_id}/stop`, {});
  for (const { frames } of [await first, await second]) assert.equal(frames.at(-1).data.code, "cancelled");
  assert.equal(drivers.claude.log.filter(({ shortened }) => shortened).length, 1);
  assert.equal((await turns(server, chat))[0].agent_context.used, 160_000, "it is as full as before");
  assert.equal((await server.ask("POST", "/agent", question(chat, "now"))).frames.at(-1).type, "final");
  assert.equal(app.runs.running.size, 0);
});

test("why it did not work is said, and the chat goes on as it was", async (t) => {
  const { server, chat, drivers } = await full(t);
  drivers.claude.shortens = "fails";
  assert.equal((await shorten(server, chat)).frames.at(-1).data.code, "not_shortened");
  const [{ id }] = drivers.claude.log;
  await server.ask("POST", "/agent", question(chat, "go on"));
  assert.equal(drivers.claude.log.at(-1).session, id);
  drivers.claude.shortens = "quota";
  const { data } = (await shorten(server, chat)).frames.at(-1);
  assert.deepEqual([data.code, data.resets_at], ["limit_reached", "2030-03-17T17:46:40.000Z"]);
  const asked = drivers.claude.log.length;
  assert.equal((await shorten(server, chat)).frames.at(-1).data.code, "limit_reached");
  assert.equal(drivers.claude.log.length, asked, "a plan that is known to be used up is not asked");
});

test("there is nothing to summarize without a record that holds the last answer", async (t) => {
  const { server, chat, drivers, app } = await full(t);
  const none = async (id) => { const { status, json } = await shorten(server, id); return [status, json.code]; };
  assert.deepEqual(await none(await newChat(server)), [409, "nothing_to_shorten"]);
  app.runs.remember(chat, "claude", null);
  assert.deepEqual(await none(chat), [409, "nothing_to_shorten"]);
  const running = server.ask("POST", "/agent", question(chat, "slow"));
  await until(() => drivers.claude.log.length === 2);
  assert.equal((await shorten(server, chat)).status, 409);
  await server.ask("DELETE", `/chats/${chat}`);
  await running;
});

test("it goes with its chat, with its right and with this program", async (t) => {
  const { server, chat, drivers, app } = await full(t);
  drivers.claude.shortens = "pause";
  const cut = shorten(server, chat);
  await until(() => drivers.claude.log.at(-1).shortened);
  await app.runs.shutdown();
  assert.equal((await cut).frames.at(-1).data.code, "interrupted");
  assert.equal(app.runs.leaving.size, 0);
  const again = await full(t);
  again.drivers.claude.shortens = "pause";
  const gone = shorten(again.server, again.chat);
  await until(() => again.drivers.claude.log.at(-1).shortened);
  assert.equal((await again.server.ask("DELETE", `/chats/${again.chat}`)).status, 200);
  assert.equal((await gone).frames.at(-1).data.code, "cancelled");
  assert.equal(again.app.store.get(again.chat), null);
});

test("it needs the signature that a message there needs, and holds to the browser that asked", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  const chat = await newChat(server);
  const route = `POST /agent/chats/${chat}/shorten`;
  const codeOf = ({ status, json }) => [status, json?.code];
  await browser.send(server, "POST /agent", question(chat, "full", { project: { id: folder, access: "folder" } }));
  const asked = () => drivers.claude.log.filter(({ shortened }) => shortened).length;
  const stranger = await Browser.make("Other");
  const refused = async (count) => {
    assert.deepEqual(codeOf(await shorten(server, chat)), [403, "proof_required"]);
    assert.deepEqual(codeOf(await stranger.send(server, route, click())), [403, "device_unknown"]);
    assert.deepEqual([asked(), app.store.get(chat).signed], [count, true], "what was refused changes nothing");
  };
  await refused(0);
  drivers.claude.shortens = "pause";
  const begun = browser.send(server, route, click());
  await until(() => asked() === 1);
  app.access.removeDevice(browser.id);
  assert.equal((await begun).frames.at(-1).data.code, "cancelled");
  // A chat that has worked in a folder stays with it on every level.
  assert.equal((await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" })).status, 200);
  await refused(1);
});

test("a browser that is taken away before the program is asked has nothing summarized", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "full", { project: { id: folder, access: "folder" } }));
  let look;
  const { settled } = app.runs.gate;
  app.runs.gate.settled = (provider) => new Promise((resolve) => { look = () => resolve(settled.call(app.runs.gate, provider)); });
  const begun = browser.send(server, `POST /agent/chats/${chat}/shorten`, click());
  await until(() => look);
  app.access.removeDevice(browser.id);
  look();
  assert.equal((await begun).frames.at(-1).data.code, "cancelled");
  assert.equal(drivers.claude.log.some(({ shortened }) => shortened), false);
});

test("a chat in its own folder takes it unsigned, and then stays on its access as after a message", async (t) => {
  const { server, app, browser } = await granted(t);
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "full"));
  assert.equal(app.store.get(chat).signed, true);
  assert.equal((await browser.send(server, `POST /agent/chats/${chat}/shorten`, click())).frames.at(-1).type, "final");
  assert.equal(app.store.get(chat).signed, true);
  await browser.send(server, "POST /agent", question(chat, "full"));
  assert.equal((await shorten(server, chat)).frames.at(-1).type, "final");
  assert.equal(app.store.get(chat).signed, false);
});

function program(t, name, behaviour = {}) {
  const dir = tempDir(t);
  const script = path.join(dir, `${name}.mjs`);
  fs.copyFileSync(`tests/connect/fake_${name}.mjs`, script);
  const command = path.join(dir, name);
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "fake.json"), JSON.stringify(behaviour));
  fs.mkdirSync(path.join(dir, "work"));
  const options = { command, workspace: path.join(dir, "work"), tmp: path.join(dir, "tmp"), model: "opus", effort: "low", commands: false, shorten: true };
  const session = name === "claude" ? new ClaudeSession({ ...options, session: "s-1" }) : new ChatGPTSession({ ...options, session: "t-1", codexHome: path.join(dir, "home"), tokenCommand: ["/node"] });
  t.after(() => session.close());
  return { dir, session };
}

test("Claude Code takes the word itself, only here and only from this program", posix, async (t) => {
  const context = { totalTokens: 9000, maxTokens: 200_000 };
  const { session } = program(t, "claude", { context });
  const events = [];
  const end = await session.shorten((event) => events.push(event));
  assert.deepEqual([end.k, end.session, end.context], ["done", "s-1", { used: 9000, window: 200_000 }]);
  assert.deepEqual(events.filter(({ k }) => k === "compact").map(({ state }) => state), ["compacting", "compacted"]);
  const failed = await program(t, "claude", { compact: "failed" }).session.shorten(() => {});
  assert.deepEqual([failed.k, failed.code], ["failed", "not_shortened"]);
  const hanging = program(t, "claude", { compact: "hangs" });
  const stopped = hanging.session.shorten(({ state }) => { if (state === "compacting") hanging.session.stop(); });
  assert.equal((await stopped).code, "cancelled");
  const args = { settingsFile: "s", model: "opus", effort: "low", session: "s-1", commands: "" };
  assert.deepEqual(claudeArgs(args).filter((one) => !claudeArgs({ ...args, shorten: true }).includes(one)), ["--disable-slash-commands"]);
});

test("Codex does it as a turn of its own", posix, async (t) => {
  const { session, dir } = program(t, "codex");
  const end = await session.shorten(() => {});
  assert.deepEqual([end.k, end.session, end.context], ["done", "t-1", { used: 5168, window: 258_400 }]);
  assert.equal((await session.ask("and now?", () => {})).k, "done", "it goes on as it was");
  fs.writeFileSync(path.join(dir, "exhausted"), "");
  assert.deepEqual([(await session.shorten(() => {})).k], ["failed"]);
});

const models = { claude: "plan:claude:opus", chatgpt: "plan:chatgpt:gpt-test" };
const ask = (server, chat, provider, text) => server.ask("POST", "/agent", question(chat, text, { model_id: models[provider] }));

for (const provider of Object.keys(models)) {
  const other = provider === "claude" ? "chatgpt" : "claude";

  test(`${provider}: revoking the folder during a summary by ${other} stops both the summary and the next question`, async (t) => {
    const { server, app, drivers, folder, browser } = await granted(t);
    const chat = await newChat(server);
    const signed = browser.at(server, { id: folder, access: "folder" });
    await ask(signed, chat, provider, "colour is blue");
    await ask(signed, chat, other, "correction to red");
    const records = app.store.get(chat).sessions;
    drivers[other].shortens = "pause";
    const pending = shorten(signed, chat);
    await until(() => drivers[other].log.at(-1)?.shortened);
    app.access.removeFolder(folder);
    assert.equal((await pending).frames.at(-1).data.code, "cancelled");
    assert.deepEqual(app.store.get(chat).sessions, records);
    assert.equal((await ask(signed, chat, provider, "what colour?")).status, 409);
    assert.equal(drivers[provider].log.length, 1);
  });

  for (const fails of [false, true]) {
    test(`${provider}: a ${fails ? "rejected" : "successful"} summary by ${other} ${fails ? "keeps" : "retires"} the older record`, async (t) => {
      const { server, app, drivers } = await computer(t);
      const chat = await newChat(server);
      await ask(server, chat, provider, "colour is blue");
      await ask(server, chat, other, "correction to red");
      const old = drivers[provider].log[0].id;
      if (fails) drivers[other].shortens = "fails";
      const { frames } = await shorten(server, chat);
      assert.equal(frames.at(-1).type, fails ? "error" : "final");
      assert.equal(app.store.get(chat).sessions[other].id, drivers[other].log[0].id);
      assert.equal((await ask(server, chat, provider, "what colour?")).frames.at(-1).type, "final");
      const next = drivers[provider].log.at(-1);
      assert.equal(next.session, fails ? old : "");
      assert.deepEqual(next.text.match(/colour is blue|correction to red|what colour\?/g), [...(fails ? [] : ["colour is blue"]), "correction to red", "what colour?"]);
      assert.ok(app.store.get(chat).past.some(({ id }) => id === old));
      assert.deepEqual((await turns(server, chat)).map(({ question }) => question), ["colour is blue", "correction to red", "what colour?"]);
    });
  }
}

test("a summary for another session leaves both records and the visible context alone", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  await ask(server, chat, "claude", "first");
  await ask(server, chat, "chatgpt", "full");
  const records = app.store.get(chat).sessions;
  const open = drivers.chatgpt.open.bind(drivers.chatgpt);
  drivers.chatgpt.open = async (options) => Object.assign(await open(options), {
    shorten: async () => ({ k: "done", session: "unrelated", context: { used: 1, window: 200_000 } }),
  });
  const { frames } = await shorten(server, chat);
  assert.equal(frames.at(-1).data.code, "not_shortened");
  assert.deepEqual(app.store.get(chat).sessions, records);
  assert.equal(app.store.turn(chat, 2).agent_context.used, 160_000);
});
