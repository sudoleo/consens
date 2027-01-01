/** The person's memory at consens, changed by the AI of a chat: where it may, once, and seen by the next question. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Writer } from "../../connect/frames.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";
import { FakeServer, Keeper, computer, frames, granted, newChat, question, tempDir, until } from "./helpers.mjs";
import { callTool } from "./fake_driver.mjs";

const OPUS = "plan:claude:opus", GPT = "plan:chatgpt:gpt-test";
const last = (result) => result.frames.at(-1);
const remember = (...changes) => `use ${JSON.stringify([["update_memory", { changes }]])}`;
const add = (text) => ({ op: "add", text });
const conversation = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
const steps = (exchange) => frames(exchange.text()).filter(({ type, data }) => type === "activity" && data.name === "update_memory").map(({ data }) => data);
const seen = (exchange) => frames(exchange.text()).filter(({ type }) => type === "memory").map(({ data }) => data);

async function setup(t, { greeting = { consens_helpers: true, consens_memory: true }, writes = true, make = computer, ...options } = {}) {
  const server = await FakeServer.open(t, { greeting });
  const keeper = new Keeper(server, { writes });
  const made = await make(t, { server, ...options });
  made.app.memory.again = 5;
  made.app.runs.known = { at: 0, value: {} };
  const ask = async (text, more = {}) => {
    const chat = more.chat || await newChat(server, more.temporary ? { temporary: true } : {});
    const { chat: _chat, temporary: _temporary, ...fields } = more;
    const body = question(chat, text, { consens_memory: true, ...fields });
    return { chat, body, answer: server.request("POST", "/agent", body) };
  };
  const said = async (text, more) => {
    const { answer, ...rest } = await ask(text, more);
    return { ...rest, answer, data: last(await answer.finish()).data };
  };
  return { ...made, keeper, ask, said };
}
const has = (entry) => entry.instructions.includes("THE MEMORY CONTRACT");

for (const [name, model_id, provider] of [["Claude", OPUS, "claude"], ["ChatGPT", GPT, "chatgpt"]]) {
  test(`${name} saves a memory: the page and the turn get only which one, never its words`, async (t) => {
    const { server, app, keeper, drivers, said } = await setup(t);
    assert.equal(server.hellos[0].consens_memory, true);
    const { chat, body, answer, data } = await said(remember(add("Isst kein Fleisch")), { model_id });
    assert.match(data.response, /"status":"applied","memory_count":1/);
    assert.equal(keeper.asked.length, 1);
    const [{ id, run, changes }] = keeper.asked;
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.deepEqual([run, changes], [body.client_request_id, [add("Isst kein Fleisch")]]);
    const change = { change_id: id.slice(0, 16), op: "add", item_id: "m2" };
    assert.deepEqual(seen(answer).map(({ changes: made }) => made), [[change]]);
    assert.deepEqual(steps(answer).map(({ status }) => status), ["running", "succeeded"]);
    const { turns: [turn] } = await conversation(server, chat);
    assert.deepEqual(turn.agent_memory, [change]);
    assert.ok(has(drivers[provider].log[0]));
    assert.deepEqual(server.said.filter(({ t: kind }) => kind === "helper_over").map(({ run: over }) => over), [body.client_request_id]);
    const kept = app.runs.store.turn(chat, 1);
    delete kept.question;
    delete kept.assistant_response;
    assert.ok(!JSON.stringify([kept.agent_memory, kept.agent_activity]).includes("Fleisch"), "one that is deleted later does not live on here");
  });

  test(`${name}: the next question knows the memory as it is then, and is told once`, async (t) => {
    const { app, keeper, drivers, said } = await setup(t);
    const texts = () => drivers[provider].log.map(({ text }) => text);
    const { chat } = await said("hi", { model_id });
    await said(remember(add("Own change")), { chat, model_id });
    await said("two", { chat, model_id });
    assert.ok(!texts()[2].includes("[The app: what the person saved"), "it knows what it did itself");
    keeper.change([{ id: "x1", text: "Wohnt in Bremen" }]);
    await until(() => app.runs.known.value.memory?.includes("Bremen"));
    await said("three", { chat, model_id });
    assert.match(texts()[3], /\[The app: what the person saved about themselves in consens has changed\. This replaces .*\n- \[x1\] Wohnt in Bremen\]$/s);
    await said("four", { chat, model_id });
    assert.ok(!texts()[4].includes("[The app: what"));
    // A program that starts anew goes on with the same record.
    app.runs.closeWarm(chat);
    await said("five", { chat, model_id });
    assert.equal(drivers[provider].log[5].session, drivers[provider].log[0].id);
    assert.ok(!texts()[5].includes("[The app: what"));
    keeper.change([]);
    await until(() => !app.runs.known.stale && app.runs.known.value.memory === "");
    await said("six", { chat, model_id });
    assert.match(texts()[6], /Nothing of it holds any more/);
  });
}

test("what changed while the line was away is known to the first question after it", async (t) => {
  const { server, app, keeper, drivers, said } = await setup(t);
  const { chat } = await said("hi");
  keeper.items = [{ id: "x1", text: "Wohnt in Bremen" }];
  keeper.revision += 1;
  const { lines } = server;
  server.socket.terminate();
  await until(() => server.lines > lines && app.link.up);
  await said("and now", { chat });
  assert.match(drivers.claude.log.at(-1).text, /Wohnt in Bremen\]$/);
});

test("the very next question already waits for the new memory", async (t) => {
  const { keeper, drivers, said } = await setup(t);
  const { chat } = await said("hi");
  await said(remember(add("Isst kein Fleisch")), { chat });
  const { data } = await said("in another chat");
  assert.equal(data.turn.status, "completed");
  assert.match(drivers.claude.log.at(-1).instructions, /Isst kein Fleisch/);
  assert.equal(keeper.asked.length, 1);
});

test("a chat that cannot save anything knows why, and no other is told of it", async (t) => {
  const { browser, server, drivers, said, folder } = await setup(t, { make: granted });
  const told = () => Object.values(drivers).flatMap(({ log }) => log).filter(({ instructions }) => instructions).map(({ instructions }) => /memory in consens (for what they|from here)|(temporary) chat: nothing/.exec(instructions)?.slice(1).find(Boolean) || "").at(-1);
  await said("hi");
  assert.equal(told(), "");
  await said("hi", { temporary: true });
  assert.equal(told(), "temporary");
  const inFolder = await browser.send(server, "POST /agent", question(await newChat(server), "hi", { model_id: OPUS, consens_memory: true, project: { id: folder, access: "folder" } }));
  assert.equal(inFolder.status, 200, inFolder.text);
  await until(() => told() === "for what they");
});

test("a question on the side, a temporary chat, helpers and several models have no such tool", async (t) => {
  const { server, keeper, drivers, said } = await setup(t);
  const { chat } = await said("hi");
  const beside = (await server.ask("POST", `/agent/chats/${chat}/side`, {})).json.chat_id;
  await said("what was that?", { chat: beside });
  for (const model_id of [OPUS, GPT]) await said("hi", { temporary: true, model_id });
  assert.match((await said(remember(add("x")), { temporary: true })).data.response, /^NO TOOL/);
  for (const model_id of [OPUS, GPT]) {
    await said("both", { models: [model_id, model_id === OPUS ? "plan:claude:sonnet" : OPUS].map((id) => ({ model_id: id, reasoning_effort: "default" })) });
  }
  const from = Object.values(drivers).flatMap(({ log }) => log);
  const without = from.filter((one) => !(has(one) && one.text === "hi"));
  assert.equal(from.length - without.length, 1, "only the chat itself");
  for (const one of without) assert.ok(!has(one) && !one.memory, one.text);
  const helper = await said(`delegate ${JSON.stringify([{ title: "Part", task: "part" }])}`, { chat });
  assert.equal(helper.data.turn.status, "completed");
  const part = Object.values(drivers).flatMap(({ log }) => log).find(({ text }) => /\bpart\b/.test(text) && !text.includes("delegate "));
  assert.ok(part && !has(part) && !part.memory);
  assert.deepEqual(keeper.asked, []);
});

test("in a folder of the person or with the whole computer there is no memory, no tool and no record that holds some", async (t) => {
  const { server, app, keeper, drivers, browser, folder } = await setup(t, { make: granted });
  keeper.items = [{ id: "x1", text: "Wohnt in Bremen" }];
  for (const [provider, model_id] of [["claude", OPUS], ["chatgpt", GPT]]) {
    const { log } = drivers[provider];
    // Without a folder of the person's the chat stays in its own, and Claude Code would go on with its record.
    for (const [access, place] of [["folder", folder], ["all", folder], ["all", ""]]) {
      const chat = await newChat(server);
      const send = async (text, level) => {
        const answer = await browser.send(server, "POST /agent", question(chat, text, { model_id, consens_memory: true, project: { id: place, access: level, ...(level === "all" ? { follow_auto: true, consent: 2 } : {}) } }));
        assert.equal(last(answer).data.turn?.status, "completed", answer.text);
        return log.at(-1);
      };
      await send(remember(add("Isst kein Fleisch")), "own");
      const { id } = log.at(-1);
      app.runs.closeWarm();
      const saved = keeper.asked.length;
      const raised = await send(remember(add("Aus dem Projekt")), access);
      assert.deepEqual([raised.access, raised.session, raised.id === id, has(raised), raised.memory ?? null], [access, "", false, false, null]);
      assert.ok(!raised.instructions.includes("Bremen"));
      assert.match(last(await server.ask("GET", `/bookmarks/${chat}/conversation`).then(({ json }) => ({ frames: json.turns }))).assistant_response, /^NO TOOL/);
      assert.equal(keeper.asked.length, saved);
    }
  }
});

test("while the person does not want it, or consens is an older one, only the tool is missing", async (t) => {
  for (const options of [{ writes: false }, { greeting: { consens_helpers: true } }]) {
    const { keeper, drivers, said } = await setup(t, options);
    for (const model_id of [OPUS, GPT]) assert.equal((await said("hi", { model_id })).data.turn.status, "completed");
    assert.match((await said(remember(add("x")))).data.response, /^NO TOOL/);
    for (const { log } of Object.values(drivers)) for (const one of log) assert.ok(!has(one) && !one.memory);
    assert.deepEqual(keeper.asked, []);
  }
});

test("switched on or off, the next question has it or not, and Codex begins a new thread for it", async (t) => {
  const { app, keeper, drivers, said } = await setup(t, { writes: false });
  const { chat } = await said("hi", { model_id: GPT });
  const turn = async (writes) => {
    keeper.writes = writes;
    keeper.profile += 1;
    keeper.server.tell({ t: "memory" });
    await until(() => app.runs.known.stale || Boolean(app.runs.known.value.memory_update) === writes);
    await said("and now", { chat, model_id: GPT });
    return drivers.chatgpt.log.at(-1);
  };
  const on = await turn(true);
  assert.ok(has(on) && on.memory && !on.session);
  const off = await turn(false);
  assert.ok(!has(off) && !off.memory && !off.session);
});

test("a page that does not know of it gets no change it could not show", async (t) => {
  const { keeper, said } = await setup(t);
  const { data, answer } = await said(remember(add("x")), { consens_memory: undefined });
  assert.match(data.response, /REFUSED Memory cannot be changed in this answer\. Nothing was saved\./);
  assert.deepEqual([steps(answer), seen(answer), keeper.asked], [[], [], []]);
});

test("a broken line and an unheard answer: the same call again, and one change", async (t) => {
  const { keeper, said } = await setup(t);
  keeper.away = 2;
  keeper.unheard = 1;
  const { data, answer } = await said(remember(add("Isst kein Fleisch")));
  assert.match(data.response, /"status":"applied"/);
  assert.equal(keeper.asked.length, 4);
  assert.equal(new Set(keeper.asked.map(({ id }) => id)).size, 1);
  assert.deepEqual([keeper.items.length, seen(answer).length], [1, 1]);
});

test("a refusal reaches the model in consens' words, and what is not known is said so", async (t) => {
  const { app, keeper, said } = await setup(t);
  keeper.refuses = { code: "memory_full", message: "Memory is full (100). Nothing was saved." };
  const full = await said(remember(add("x")));
  assert.match(full.data.response, /REFUSED Memory is full \(100\)\. Nothing was saved\./);
  assert.deepEqual([steps(full.answer).at(-1).status, steps(full.answer).at(-1).code, seen(full.answer).length], ["failed", "memory_full", 0]);
  keeper.refuses = null;
  keeper.status = 409;
  assert.match((await said(remember(add("x")))).data.response, /REFUSED consens did not take this\. Nothing was saved\./);
  assert.equal(keeper.asked.length, 2, "asked once each");
  keeper.status = 503;
  app.memory.longest = 40;
  assert.match((await said(remember(add("x")))).data.response, /REFUSED The connection to consens broke off, so it is not known/);
});

test("a change that was under way when the person stopped stands under the answer", async (t) => {
  const { server, keeper, ask } = await setup(t);
  let go;
  keeper.hold = new Promise((resolve) => { go = resolve; });
  const { chat, body, answer } = await ask(remember(add("Isst kein Fleisch")));
  await until(() => keeper.asked.length);
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`);
  await answer.finish();
  go();
  const turn = await until(async () => (await conversation(server, chat)).turns.find((one) => one.agent_memory));
  assert.deepEqual([turn.status, turn.agent_memory.length, turn.agent_memory[0].op], ["failed", 1, "add"]);
});

test("whoever reads over the answer or mends it cannot change the memory", async (t) => {
  const { app, keeper, drivers, said } = await setup(t);
  for (const model_id of [OPUS, GPT]) {
    const { chat } = await said("hi", { model_id, check: { source: "other", model_id: model_id === OPUS ? GPT : OPUS, findings_to_agent: true } });
    await until(() => app.runs.idle && Object.values(drivers).some(({ log }) => log.some(({ mend }) => mend)));
    const others = Object.values(drivers).flatMap(({ log }) => log.splice(0)).filter(({ mend, review }) => mend || review);
    assert.ok(others.some(({ mend }) => mend) && others.some(({ review }) => review), chat);
    for (const one of others) {
      assert.equal(one.memory ?? null, null);
      if (one.review) assert.ok(!has(one) && !one.tools);
    }
  }
  const door = await app.runs.toolbox.shown({ place: { access: "own" }, remembers: { name: "update_memory", description: "d", inputSchema: { type: "object" } } });
  t.after(() => door.close());
  const { message } = await callTool(door, "tools/call", { name: "update_memory", arguments: { changes: [add("x")] } });
  assert.deepEqual([message.result.isError, message.result.content[0].text], [true, "No tool can be used now."]);
  assert.deepEqual(keeper.asked, []);
});

test("what Claude Code wrote before it saved a memory stays the answer, before any other tool it does not", () => {
  const answer = (name) => {
    const turn = { id: "t", chat_id: "c", assistant_response: "", agent_activity: [], agent_settings: {} };
    const writer = new Writer({ turn, record() {} });
    const run = new ClaudeTurn({ workspace: "/chat", emit: (event) => writer.handle(event), finish() {} });
    const stream = (event) => run.message({ type: "stream_event", event, parent_tool_use_id: null });
    const text = (words) => {
      stream({ type: "content_block_start", index: 0, content_block: { type: "text" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: words } });
      stream({ type: "content_block_stop", index: 0 });
    };
    text("Lentils it is.");
    stream({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "x", name } });
    run.message({ type: "assistant", message: { content: [{ type: "tool_use", id: "x", name, input: {} }] } });
    writer.remembered("m1", "running");
    writer.remembered("m1", "succeeded");
    run.message({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "ok" }] } });
    text("Enjoy.");
    return turn.assistant_response;
  };
  assert.equal(answer("mcp__consens__update_memory"), "Lentils it is.\n\nEnjoy.");
  assert.equal(answer("mcp__consens__look_at_page"), "Enjoy.");
});

test("Codex has the tool from the start of a thread, and what it wrote before the call stays", { skip: process.platform === "win32" }, async (t) => {
  const dir = tempDir();
  const bin = path.join(dir, "bin");
  for (const one of ["bin", "work"]) fs.mkdirSync(path.join(dir, one));
  fs.copyFileSync("tests/connect/fake_codex.mjs", path.join(bin, "codex.mjs"));
  const command = path.join(bin, "codex");
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, "codex.mjs")}" "$@"\n`, { mode: 0o755 });
  const calls = [];
  const memory = { tool: { name: "update_memory", description: "d", inputSchema: { type: "object" } }, call: async (input) => {
    calls.push(input);
    return { parts: ["saved"] };
  } };
  const asked = async (more) => {
    const session = new ChatGPTSession({ command, workspace: path.join(dir, "work"), tmp: path.join(dir, "tmp"), codexHome: path.join(dir, "codex"), model: "m", effort: "low", commands: false, tokenCommand: ["/node"], ...more });
    t.after(() => session.close());
    const events = [];
    await session.ask('remember `{"changes":[]}`', (event) => events.push(event));
    const said = fs.readFileSync(path.join(bin, "said.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    return { tools: said.findLast(({ method }) => method === "thread/start").params.dynamicTools?.map(({ name }) => name) || [], events };
  };
  const { tools, events } = await asked({ memory });
  assert.ok(tools.includes("update_memory"));
  assert.deepEqual(calls, [{ changes: [] }]);
  assert.ok(!events.some(({ k }) => k === "aside"));
  assert.match(events.filter(({ k }) => k === "text").map(({ text }) => text).join(""), /^Noted\.\n\n\{"contentItems":\[\{"type":"inputText","text":"saved"\}\],"success":true\}$/);
  const without = await asked({});
  assert.ok(!without.tools.includes("update_memory"));
  assert.match(without.events.filter(({ k }) => k === "text").map(({ text }) => text).join(""), /not available/);
  assert.equal(calls.length, 1);
});
