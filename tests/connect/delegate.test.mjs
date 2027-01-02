/** A chat's agent hands parts of its task to helpers: who runs, who waits, what the page sees and what must never happen. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";

import { Helpers } from "../../connect/helpers.mjs";
import { BETWEEN_STEPS, instructions } from "../../connect/instructions.mjs";
import { claudeSettings, codexConfig } from "../../connect/policy.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession, ClaudeTurn } from "../../connect/providers/claude.mjs";
import { Slots } from "../../connect/slots.mjs";
import { ToolServer } from "../../connect/tools.mjs";
import { callTool } from "./fake_driver.mjs";
import { computer, frames, newChat, question, roomy, sleep, tempDir, until } from "./helpers.mjs";

const GB = 1024 ** 3;
const GPT = "plan:chatgpt:gpt-test";
const last = (result) => result.frames.at(-1);
const conversation = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
const hand = (...tasks) => `delegate ${JSON.stringify(tasks.map((task, index) => ({ title: `Part ${index + 1}`, ...(typeof task === "string" ? { task } : task) })))}`;
const entry = (turn) => turn.agent_activity.find((item) => item.name === "delegate");
/** The newest state of the first call, as a page that follows the answer has it. */
const live = (exchange) => frames(exchange.text()).findLast((frame) => frame.type === "activity" && frame.data.name === "delegate")?.data;
const children = (app, chat) => app.store.children(chat);

test("two helpers of both plans work at once in the chat's folder, and the answer gets both texts", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const page = server.request("GET", "/tasks");
  const body = question(chat, hand("think slow command", { task: "slow", model: GPT }));
  const answer = server.request("POST", "/agent", body);
  await until(() => live(answer)?.helpers.every(({ state }) => state === "running"));
  const [first, second] = live(answer).helpers;
  assert.deepEqual(Object.keys(first).sort(), ["code", "ended_at", "gist", "id", "label", "provider", "request", "since", "state", "step", "title"]);
  assert.deepEqual([first.provider, first.label, second.provider, second.label], ["claude", "Claude Opus", "chatgpt", "GPT Test"]);
  const task = () => frames(page.text()).flatMap((frame) => frame.data.tasks).findLast((one) => one.id === chat);
  await until(() => task()?.helpers);
  assert.deepEqual([task().state, task().helpers, task().plans], ["running", { done: 0, total: 2 }, ["claude", "chatgpt"]]);
  await until(() => live(answer).helpers[0].step);

  const parts = `/agent/chats/${second.id}`;
  assert.equal((await conversation(server, second.id)).running.client_request_id, second.request);
  assert.ok((await server.ask("GET", `${parts}/live?request_id=${second.request}&after=0`)).json.events.length);
  const { data } = last(await answer.finish());
  assert.match(data.response, /^1\. Part 1 \(Claude Opus\): done\n\nHello .* from the fake plan\.\n--\n2\. Part 2 \(GPT Test\): done\n\nHello/);
  const saved = entry((await conversation(server, chat)).turns[0]);
  assert.deepEqual([saved.version, saved.kind, saved.status, saved.helpers.map(({ state, step, code }) => [state, step, code])], [1, "tool", "succeeded", [["done", null, ""], ["done", null, ""]]]);
  assert.ok(saved.helpers.every((helper) => helper.gist.startsWith("Hello") && helper.ended_at >= helper.since));

  const [parent, ...helpers] = [...drivers.claude.log, ...drivers.chatgpt.log].sort((a, b) => Boolean(b.tools) - Boolean(a.tools));
  assert.ok(parent.tools.token && helpers.length === 2 && helpers.every((one) => one.tools === null && one.workspace === parent.workspace && one.id !== parent.id));
  assert.ok(helpers.every((one) => one.text.startsWith("think slow") || one.text === "slow"), "a helper reads its task and nothing else");
  assert.equal(app.runs.ready.size, 1, "only the chat's own program stays ready");

  const listed = (await server.ask("GET", "/bookmarks")).json;
  assert.deepEqual(listed.bookmarks.map(({ id }) => id), [chat]);
  await until(() => task().state === "done");
  assert.deepEqual([task().helpers, task().plans], [{ done: 2, total: 2 }, ["claude", "chatgpt"]]);
  for (const { id } of [first, second]) {
    assert.ok(!page.text().includes(id));
    assert.equal((await conversation(server, id)).turns[0].status, "completed");
    const refused = [["POST", "/agent", question(id, "more")], ["PATCH", `/bookmarks/${id}/title`, { title: "x" }], ["PATCH", `/bookmarks/${id}/pin`, { pinned: true }], ["DELETE", `/chats/${id}`]];
    for (const [method, target, json] of refused) assert.equal((await server.ask(method, target, json)).json.code, "helper_chat", target);
  }
});

test("an answer that is too large after its helpers worked does not hand out the work twice", async (t) => {
  const { server, drivers, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "first"));
  app.runs.closeWarm();
  const { open } = drivers.claude;
  let asked = 0;
  drivers.claude.open = async (options) => {
    const session = await open.call(drivers.claude, options);
    if (!options.tools) return session;
    return Object.assign(session, { ask: async () => {
      asked += 1;
      await callTool(options.tools, "tools/call", { name: "delegate", arguments: { tasks: [{ title: "One", task: "hi" }] } });
      return { k: "failed", code: "too_large", session: session.id };
    } });
  };
  assert.equal((await server.ask("POST", "/agent", question(chat, "second"))).frames.at(-1).data.code, "too_large");
  assert.equal(asked, 1);
});

test("a Stop on one helper is its result, a Stop on the answer ends them all", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, hand("hush", "slow")));
  await until(() => live(answer)?.helpers.every(({ state }) => state === "running"));
  const [one] = live(answer).helpers;
  await server.ask("POST", `/agent/chats/${one.id}/requests/${one.request}/stop`, {});
  const { data } = last(await answer.finish());
  assert.match(data.response, /1\. Part 1 \(Claude Opus\): failed: stopped by the user\n--\n2\. Part 2 \(Claude Opus\): done/);
  assert.deepEqual(entry(data.turn).helpers.map(({ state, code }) => [state, code]), [["failed", "cancelled"], ["done", ""]]);

  const body = question(chat, hand("hush", { task: "hush", model: GPT }));
  const again = server.request("POST", "/agent", body);
  await until(() => live(again)?.helpers.every(({ state }) => state === "running"));
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
  const ended = last(await again.finish()).data;
  assert.equal(ended.code, "cancelled");
  assert.deepEqual(entry(ended.saved_answer.turn).helpers.map(({ state, code }) => [state, code]), [["failed", "cancelled"], ["failed", "cancelled"]]);
  await until(() => app.runs.idle);
  assert.ok(children(app, chat).every((child) => !child.running && !child.unseen));
});

test("with room for two, two answers that delegate at once never wait for each other", async (t) => {
  for (const free of [64 * GB, 1 * GB]) {
    const { server, app, drivers } = await computer(t, { slots: 2, pace: 1 });
    app.runs.slots.free = async () => free;
    const all = [await newChat(server), await newChat(server)];
    let most = 0;
    const next = app.runs.next.bind(app.runs);
    app.runs.next = () => { next(); most = Math.max(most, app.runs.busy.filter((run) => run.parent).length); };
    const answers = all.map((chat) => server.request("POST", "/agent", question(chat, hand("slow", "slow", { task: "slow", model: GPT }, "hi"))));
    for (const answer of answers) {
      const { type, data } = last(await answer.finish());
      assert.equal(type, "final");
      assert.equal(data.response.match(/: done/g).length, 4);
    }
    assert.equal(drivers.claude.log.length + drivers.chatgpt.log.length, 10);
    assert.equal(most, free > GB ? 2 : 1, "memory that is not there is not used, and one always gets through");
    assert.ok(app.runs.idle);
  }
});

test("helpers stand in line before new tasks", async (t) => {
  const { server, app, drivers } = await computer(t, { slots: 2 });
  const [chat, other, third] = [await newChat(server), await newChat(server), await newChat(server)];
  const running = server.request("POST", "/agent", question(other, "slow"));
  await until(() => running.text().includes("Hello"));
  let go;
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async (options) => { await new Promise((resolve) => { go = resolve; }); return open(options); };
  const answer = server.request("POST", "/agent", question(chat, hand("slow", "slow")));
  await until(() => go);
  const late = server.request("POST", "/agent", question(third, "slow late"));
  await until(() => late.text().includes("queued"));
  drivers.claude.open = open;
  go();
  await Promise.all([running, answer, late].map((one) => one.finish()));
  assert.deepEqual(drivers.claude.log.map(({ text }) => text.slice(0, 9)), ["slow", "delegate ", "slow", "slow", "slow late"]);
  assert.ok(app.runs.idle);
});

test("what cannot be is refused as a whole and in words, never exchanged for something else", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const said = async (text) => last(await server.ask("POST", "/agent", question(chat, text))).data;
  for (const [text, reason] of [
    [hand("hi", { task: "hi", model: "plan:claude:gpt-5" }), /REFUSED "plan:claude:gpt-5" cannot be used: This model is not available\. Models right now: plan:claude:opus \(Claude Opus\), .*Nothing was started/],
    [hand("hi", { task: "hi", model: "opus" }), /REFUSED "opus" cannot be used/],
    [hand("a", "b", "c", "d", "e"), /REFUSED One answer can have 4 helpers/],
    [hand({ task: " " }), /REFUSED Every entry/],
    [use(["delegate", { ...tasksOf("review"), read_only: true }]), /Set `read_only` on each task.*Nothing was started/],
    [hand("hi", { task: "review", readOnly: true }), /REFUSED Each task accepts only.*Nothing was started/],
    [hand("hi", { task: "review", read_only: "true" }), /REFUSED `read_only` must be true or false.*Nothing was started/],
    ["delegate []", /REFUSED `tasks` must be/],
  ]) assert.match((await said(text)).response, reason);
  app.providers.allowed = ["claude"];
  assert.match((await said(hand({ task: "hi", model: GPT }))).response, /REFUSED "plan:chatgpt:gpt-test" cannot be used: This plan cannot be used here/);
  app.providers.allowed = ["claude", "chatgpt"];
  assert.equal(children(app, chat).length, 0);
  assert.equal(drivers.chatgpt.log.length, 0);

  const { response, turn } = await said(hand({ task: "limit", model: GPT }, { task: "crash", model: "plan:claude:sonnet" }, "hi"));
  assert.match(response, /1\. Part 1 \(GPT Test\): failed: The plan's limit is reached\. It is free again at 2030-03-17T17:46:40\.000Z\.\n--\n2\. Part 2 \(Claude Sonnet\): failed: The provider reported an error\.\n\n\[Incomplete helper response\]\nHello\n--\n3\. .*: done/);
  assert.deepEqual(entry(turn).helpers.map(({ code }) => code), ["limit_reached", "provider_error", ""]);
  assert.equal(drivers.chatgpt.log.length, 1, "neither tried again nor moved to the other plan");
  assert.match(app.runs.helpers.tools()[0].description, /plan:chatgpt:gpt-test \(GPT Test, its plan's limit is reached\)/);
});

test("four in one answer, over all its calls together", async (t) => {
  const { server, app, drivers } = await computer(t, { pace: 15 });
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "slow"));
  await until(() => drivers.claude.log[0]);
  const { tools } = drivers.claude.log[0];
  const call = (count) => callTool(tools, "tools/call", { name: "delegate", arguments: { tasks: Array.from({ length: count }, () => ({ title: "x", task: "hi" })) } });
  const [one, two] = await Promise.all([call(1), call(2)]);
  assert.ok(!one.message.result.isError && !two.message.result.isError);
  assert.match((await call(2)).message.result.content[0].text, /3 have been used and this call asks for 2/);
  assert.ok(!(await call(1)).message.result.isError);
  assert.equal(children(app, chat).length, 4);
  assert.equal(app.runs.running.get(chat).helping, 0);
  await answer.finish();
  assert.match((await call(1)).message.result.content[0].text, /No answer is running/, "the program stays ready, but nobody asked it anything");
  app.runs.closeWarm();
  assert.equal((await call(1)).status, 401);
});

test("after a crash the answer and its helpers are interrupted and nothing begins again", async (t) => {
  const { server, app, home } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, hand("hi", "hush", { task: "hush", model: GPT })));
  await until(() => live(answer)?.helpers.filter(({ state }) => state === "running").length === 2 && live(answer).helpers[0].state === "done");
  // As the disk was when the answer was last written down: while all of them were still at work.
  const run = app.runs.running.get(chat);
  entry(run.turn).helpers.forEach((helper) => { Object.assign(helper, { state: "running", gist: "", ended_at: null }); });
  app.store.saveTurn(run.turn);
  const kept = path.join(home, "kept");
  fs.cpSync(path.join(home, "accounts"), kept, { recursive: true });
  await app.stop();
  assert.deepEqual(children(app, chat).map((child) => app.store.turn(child.id, 1).error_code || "ok").sort(), ["interrupted", "interrupted", "ok"]);
  fs.rmSync(path.join(home, "accounts"), { recursive: true });
  fs.renameSync(kept, path.join(home, "accounts"));

  const next = await computer(t, { server, home });
  const { turns } = await conversation(server, chat);
  assert.equal(turns[0].error_code, "interrupted");
  assert.deepEqual(entry(turns[0]).helpers.map(({ state, code, gist }) => [state, code, gist]), [["done", "", "Hello from the fake plan."], ["failed", "interrupted", ""], ["failed", "interrupted", ""]]);
  await sleep(50);
  assert.equal(next.drivers.claude.log.length + next.drivers.chatgpt.log.length, 0);
  assert.ok(next.app.runs.idle);
});

test("waiting for helpers is no silence, a silent helper is", async (t) => {
  const { server, app } = await computer(t, { pace: 10 });
  app.runs.silence = 200;
  const chat = await newChat(server);
  const { type, data } = last(await server.ask("POST", "/agent", question(chat, hand("slow", { task: "hush", model: GPT }))));
  assert.equal(type, "final");
  assert.match(data.response, /1\. .*: done[\s\S]*2\. .*: failed: The provider reported an error\./);
  assert.ok(Date.parse(entry(data.turn).helpers[0].ended_at) - Date.parse(entry(data.turn).helpers[0].since) > 500);
});

test("helpers go with the chat they belong to, and what they wrote belongs to its answer", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server, { temporary: true });
  const { data } = last(await server.ask("POST", "/agent", question(chat, hand("file"))));
  assert.deepEqual(data.turn.agent_activity.filter((item) => item.name === "vm_share_file").map((item) => item.path), ["ergebnis.csv"]);
  const [child] = children(app, chat);
  assert.ok(child.temporary && !app.store.files(child.id).length && app.store.files(chat).length === 1);
  assert.deepEqual(app.store.expired(Date.now() + 48 * 3600_000).map(({ id }) => id), [chat]);

  const answer = server.request("POST", "/agent", question(chat, hand("hush", "hush")));
  await until(() => live(answer)?.helpers.every(({ state }) => state === "running"));
  const { folder } = app.store.get(chat);
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.folder_kept, true);
  assert.equal(app.store.chats.size, 0);
  assert.ok(app.runs.idle && fs.existsSync(path.join(folder, "ergebnis.csv")));
  assert.deepEqual(fs.readdirSync(app.store.dir), []);
});

test("many steps of helpers become few messages", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, hand("hush", "hush")));
  await until(() => live(answer)?.helpers.every(({ state }) => state === "running"));
  const count = () => frames(answer.text()).filter((frame) => frame.data.name === "delegate").length;
  const [before, begun] = [count(), performance.now()];
  const [one, two] = [...app.runs.running.values()].filter((run) => run.parent);
  for (let i = 0; i < 100; i += 1) {
    for (const run of [one, two]) app.runs.step(run, { kind: "tool", name: "vm_read_file", status: "running", path: `${i}.txt` });
    await sleep(5);
  }
  await until(() => live(answer).helpers.every(({ step }) => step.path === "99.txt"));
  const most = (performance.now() - begun) / 400 + 2;
  assert.ok(count() - before <= most, `${count() - before} of ${most}`);
  app.runs.stopAll();
  await answer.finish();
});

test("the door opens for its own session only, and closes with it", async (t) => {
  const server = new ToolServer({ signOfLife: 10 });
  t.after(() => server.close());
  let calls = 0;
  let left = 0;
  let finish;
  const call = (_name, _input, gone) => {
    calls += 1;
    return new Promise((resolve) => {
      finish = () => resolve({ parts: ["done"] });
      gone.addEventListener("abort", () => { left += 1; finish(); });
    });
  };
  const door = await server.open({ tools: () => [{ name: "delegate" }], call });
  const other = await server.open({ tools: () => [{ name: "delegate" }], call });
  const status = async (method, more, { url, token } = door) => (await callTool({ url, token }, method, {}, more)).status;
  assert.equal(await status("ping"), 200);
  assert.equal(await status("ping", {}, { url: door.url, token: `${door.token}x` }), 401);
  assert.equal(await status("ping", { headers: { origin: "http://127.0.0.1" } }), 403);
  assert.equal(await status("ping", {}, { url: door.url.replace("/mcp", "/"), token: door.token }), 404);
  assert.equal(await status("ping", { headers: { "content-type": "text/plain" } }), 415);
  // fetch sets Host itself, so a name that leads here is tried by hand.
  const { port } = new URL(door.url);
  const named = await new Promise((resolve) => {
    http.request({ host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { host: `evil.example:${port}`, authorization: `Bearer ${door.token}`, "content-type": "application/json" } }, (response) => { response.resume(); resolve(response.statusCode); }).end("{}");
  });
  assert.equal(named, 403);
  assert.equal((await fetch(door.url, { headers: { authorization: `Bearer ${door.token}` } })).status, 405);

  const hello = await callTool(door, "initialize", { protocolVersion: "2025-06-18" });
  assert.deepEqual([hello.message.result.protocolVersion, Object.keys(hello.message.result.capabilities)], ["2025-06-18", ["tools"]]);
  assert.equal((await callTool(door, "server/discover", {})).message.error.code, -32601);
  assert.deepEqual((await callTool(door, "tools/list", {})).message.result.tools, [{ name: "delegate" }]);
  assert.equal((await callTool(door, "tools/call", { name: "other" })).message.error.code, -32602);

  const params = { name: "delegate", arguments: {}, _meta: { progressToken: "p" } };
  const both = [callTool(door, "tools/call", params, { id: 77 }), callTool(door, "tools/call", params, { id: 77 })];
  await until(() => calls === 1);
  await sleep(60);
  finish();
  const [first, second] = await Promise.all(both);
  assert.equal(calls, 1, "the same request once more starts nothing");
  assert.deepEqual([first.message.result, second.message.result].map(({ content }) => content[0].text), ["done", "done"]);
  const elsewhere = callTool(door, "tools/call", params, { id: 77, headers: { "mcp-session-id": "another" } });
  await until(() => calls === 2);
  finish();
  await elsewhere;
  assert.ok(first.events.filter((event) => event.method === "notifications/progress" && event.params.progressToken === "p").length >= 3, "signs of life");

  const leaving = new AbortController();
  const gone = callTool(door, "tools/call", params, { signal: leaving.signal }).catch(() => "gone");
  await until(() => calls === 3);
  leaving.abort();
  assert.equal(await gone, "gone");
  await until(() => left === 1);
  const open = callTool(door, "tools/call", params);
  await until(() => calls === 4);
  door.close();
  await open;
  assert.equal(left, 2);
  assert.equal(await status("ping"), 401);
  assert.equal(await status("ping", {}, other), 200);
});

test("the token stands in a file of the chat, not in arguments or the environment", { skip: process.platform === "win32" }, async (t) => {
  const tools = { url: "http://127.0.0.1:1/mcp", token: "SECRET-TOKEN" };
  const start = (name, make) => {
    const dir = tempDir(t);
    const command = path.join(dir, name);
    fs.copyFileSync(`tests/connect/fake_${name}.mjs`, path.join(dir, `${name}.mjs`));
    fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, `${name}.mjs`)}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "fake.json"), "{}");
    fs.mkdirSync(path.join(dir, "work"));
    const session = make({ command, workspace: path.join(dir, "work"), tmp: path.join(dir, "tmp"), model: "opus", commands: true, tools, env: { ...process.env, HTTP_PROXY: "http://proxy.example", NO_PROXY: "a.example" } }, dir);
    t.after(() => session.close());
    return { session, dir };
  };
  const one = start("claude", (options, dir) => new ClaudeSession({ ...options, home: path.join(dir, "chat") }));
  const two = start("codex", (options, dir) => new ChatGPTSession({ ...options, codexHome: path.join(dir, "chat"), tokenCommand: ["x"] }));
  for (const [{ session, dir }, file] of [[one, "claude-tools.json"], [two, "config.toml"]]) {
    assert.equal((await session.ask("hi", () => {})).k, "done");
    const seen = fs.readFileSync(path.join(dir, "seen.jsonl"), "utf8");
    assert.ok(!seen.includes("SECRET-TOKEN"));
    assert.equal(JSON.parse(seen.split("\n")[0]).env.NO_PROXY, "a.example,127.0.0.1");
    const kept = path.join(dir, "chat", file);
    assert.ok(fs.readFileSync(kept, "utf8").includes("SECRET-TOKEN"));
    assert.equal(fs.statSync(kept).mode & 0o777, 0o600);
  }
  const { args } = JSON.parse(fs.readFileSync(path.join(one.dir, "seen.jsonl"), "utf8").split("\n")[0]);
  assert.equal(args[args.indexOf("--mcp-config") + 1], path.join(one.dir, "chat", "claude-tools.json"));
  assert.ok(args.includes("--strict-mcp-config"));
  const plain = { workspace: "/w", tmp: "/t", commands: true, tokenCommand: ["x"] };
  assert.ok(!claudeSettings(plain).permissions.allow.some((rule) => rule.startsWith("mcp")));
  assert.deepEqual(claudeSettings({ ...plain, delegate: true }).permissions.allow.filter((rule) => rule.startsWith("mcp")), ["delegate", "wait_for_helpers", "message_helper", "stop_helper", "review_helper", "helpers_at_work", "start_project", "running_project", "look_at_page", "act_on_page", "show_in_browser", "run_in_simulator", "use_simulator", "look_at_computer", "use_computer", "create_image", "use_cloud_computer", "update_memory", "read_handbook", "prepare_schedule", "nothing_new", "list_chats", "search_chats", "read_chat", "message_chat", "start_chat", "merge_chat", "post_update", "ask_for_access", "work_in_folder", "show_pictures", "tell_person", "leave_questions", "plan_limits"].map((name) => `mcp__consens__${name}`));
  assert.ok(!codexConfig(plain).includes("mcp_servers"));
  // Codex cuts a result without a word when nothing is set.
  assert.match(codexConfig({ ...plain, tools: { url: "http://127.0.0.1:1/mcp", token: "t" } }), /\[mcp_servers\.consens\.tools\.delegate\]\noutput_token_limit = 25000\n/);
});

test("Claude's own word for the call does not stand beside the program's entry", () => {
  const events = [];
  const turn = new ClaudeTurn({ workspace: "/w", emit: (event) => events.push(event), finish: () => {} });
  turn.message({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "I will ask two." } } });
  turn.message({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use" } } });
  turn.message({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__consens__delegate", input: { tasks: [] } }] } });
  turn.message({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "x" }] } });
  assert.deepEqual(events.map(({ k }) => k), ["model", "text", "aside"]);
  assert.equal(events[0].model, "");
});

test("room while answers wait for their helpers", async () => {
  let free = 32 * GB;
  const slots = new Slots({ free: async () => free });
  assert.deepEqual([slots.left(0, 1), slots.left(0, 2), slots.left(1, 2)], [1, 1, 0], "before anybody looked: one, so that nobody waits for ever");
  await slots.look();
  assert.deepEqual([slots.left(0, 2), slots.left(1, 2), slots.left(2, 1)], [50, 50, 50]);
  free = GB;
  await slots.look();
  assert.deepEqual([slots.left(0, 2), slots.left(1, 1), slots.left(1, 2), slots.tight(1, 1)], [1, 0, 0, true]);
});

test("what the models are told are facts, and it stays short enough for both programs", () => {
  const offers = () => Array.from({ length: 60 }, (_, i) => ({ id: `plan:chatgpt:a-rather-long-model-name-${i}`, label: `A rather long label ${i}` }));
  const { description, inputSchema } = new Helpers({ log() {}, commands: () => false }, { offers }).tools()[0];
  assert.ok(description.length <= 4096, String(description.length));
  assert.ok(description.includes("only when the person asked for helpers"));
  const everything = { log() {}, commands: () => false, consens: { able: true }, store: { get: () => ({}) } };
  const [longest] = new Helpers(everything, { offers }).tools({ chat: "c", place: { access: "folder" } });
  assert.ok(longest.description.includes("can overwrite the other") && longest.description.includes("model of consens"));
  assert.ok(longest.description.length <= 4096, String(longest.description.length));
  assert.ok(description.includes("cannot open files") && !description.includes("A helper with a plan:claude"));
  assert.ok(JSON.stringify(inputSchema).length < 5000);
  assert.equal(inputSchema.properties.tasks.items.properties.read_only.type, "boolean");
  const told = instructions({ commands: true, helper: true });
  // What is written between steps goes to a person only from the answer itself.
  assert.deepEqual([{ helper: true }, { side: true, commands: "" }, {}].map((one) => instructions({ commands: true, ...one }).includes(BETWEEN_STEPS)), [false, false, true]);
  assert.ok(!told.includes("this chat alone") && told.includes("share the working folder"));
  assert.ok(instructions({ commands: true }).includes("this chat alone"));
});

const use = (...calls) => `use ${JSON.stringify(calls)}`;
const tasksOf = (...tasks) => ({ tasks: tasks.map((task, index) => ({ title: `Part ${index + 1}`, ...(typeof task === "string" ? { task } : task) })) });
const working = (exchange) => live(exchange)?.helpers.every(({ state }) => state === "running");
const NOTE = "0123456789ab";

test("what the person writes ends the waiting, not the helpers, and the agent can wait again", async (t) => {
  const { server, app } = await computer(t, { pace: 10 });
  const chat = await newChat(server);
  const body = question(chat, use(["delegate", tasksOf("slow", "hi")], ["wait_for_helpers", {}], ["wait_for_helpers", {}]));
  const answer = server.request("POST", "/agent", body);
  await until(() => live(answer)?.helpers[1].state === "done");
  const run = app.runs.running.get(chat);
  assert.equal(run.helping, 1);
  const notes = `/agent/chats/${chat}/requests/${body.client_request_id}/notes`;
  assert.deepEqual((await server.ask("POST", notes, { text: "only trains", note_id: NOTE, now: true })).json, { status: "added", id: NOTE, now: true });
  await until(() => answer.text().includes("[only trains]"));
  await until(() => run.helping === 1);
  const { type, data } = last(await answer.finish());
  assert.equal(type, "final");
  assert.match(data.response, /^A message arrived, so this returned before all helpers were over\.\n--\n1\. Part 1 \(Claude Opus\): still at work\n--\n2\. Part 2 \(Claude Opus\): done\n\nHello from the fake plan\.\n \[only trains\]1\. Part 1 \(Claude Opus\): done\n\nHello 0 1 .*\nNo helper is at work, and every result has been returned\.\n/);
  assert.equal(data.turn.unread_notes, undefined);
  assert.deepEqual(entry(data.turn).helpers.map(({ state }) => state), ["done", "done"]);
  assert.ok(app.runs.idle && run.helping === 0);
});

test("written while the model still writes the call, a message does not wait for the helpers either", async (t) => {
  const { server, app, drivers } = await computer(t, { pace: 10 });
  const chat = await newChat(server);
  let go;
  drivers.claude.before = () => new Promise((resolve) => { go ||= resolve; if (go !== resolve) resolve(); });
  const body = question(chat, hand("slow"));
  const answer = server.request("POST", "/agent", body);
  await until(() => go && app.runs.running.get(chat).session);
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/notes`, { text: "wait", note_id: NOTE });
  go();
  const { data } = last(await answer.finish());
  assert.match(data.response, /^A message arrived.*\n--\n1\. Part 1 \(Claude Opus\): still at work\n \[wait\]/);
  assert.deepEqual(entry(data.turn).helpers.map(({ state, code }) => [state, code]), [["failed", "cancelled"]], "nobody waits for it any more");
  await until(() => app.runs.idle);
});

test("a message written while the model asks to wait again ends that waiting too", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "hush");
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("Hello"));
  const { tools } = drivers.claude.log[0];
  const say = (text, id) => server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/notes`, { text, note_id: id });
  const started = callTool(tools, "tools/call", { name: "delegate", arguments: tasksOf("hush") });
  await until(() => working(answer));
  await say("one", NOTE);
  assert.match((await started).text, /A message arrived/);
  await say("two", "ab0123456789");
  const waited = await Promise.race([callTool(tools, "tools/call", { name: "wait_for_helpers", arguments: {} }), sleep(2000)]);
  assert.match(waited?.text || "still waiting", /A message arrived/);
  app.runs.stopAll();
  await answer.finish();
});

test("the agent tells one helper something and stops another, and the person writes to a helper as well", async (t) => {
  const { server, app } = await computer(t, { pace: 10 });
  const chat = await newChat(server);
  const body = question(chat, use(["delegate", tasksOf("slow", "hush", { task: "slow", model: GPT })], ["message_helper", { helper: 1, message: "shorter" }], ["stop_helper", { helper: 2 }],
    ["message_helper", { helper: 9, message: "x" }], ["wait_for_helpers", {}], ["message_helper", { helper: 2, message: "late" }]));
  const answer = server.request("POST", "/agent", body);
  await until(() => working(answer));
  const [, , third] = live(answer).helpers;
  await server.ask("POST", `/agent/chats/${third.id}/requests/${third.request}/notes`, { text: "from me", note_id: NOTE });
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/notes`, { text: "go on", note_id: "ab0123456789" });
  const { data } = last(await answer.finish());
  assert.match(data.response, /Helper 1 has the message\.\nHelper 2 is being stopped\.\nREFUSED There is no helper 9\. This answer has 3\.\n1\. Part 1 .*: done\n\nHello.* \[shorter\][^]*2\. .*: failed: stopped by you\n--\n3\. .*: done\n\nHello.* \[from me\][^]*REFUSED Helper 2 was stopped and stays so\./);
  const [first] = children(app, chat).filter((child) => app.store.turn(child.id, 1).agent_activity.some((item) => item.from_agent));
  const said = app.store.turn(first.id, 1).agent_activity.find((item) => item.from_agent);
  assert.deepEqual([said.text, said.from_user], ["shorter", undefined], "nobody takes the agent's words for the person's");
  const told = app.store.turn(chat, 1).agent_activity.flatMap(({ messages = [] }) => messages.map(({ from, from_title: who, to, text }) => [from, who, to, text]));
  assert.deepEqual(told, [[0, "Agent", 1, "shorter"]], "and what did not arrive is not shown as said");
});

test("Send now breaks off what runs, or says that it cannot be sooner", async (t) => {
  const { server, app } = await computer(t, { slots: 1 });
  const chat = await newChat(server);
  const body = question(chat, "hush");
  const notes = `/agent/chats/${chat}/requests/${body.client_request_id}/notes`;
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("Hello"));
  await server.ask("POST", notes, { text: "sooner", note_id: NOTE });
  assert.equal((await server.ask("POST", `${notes}/${NOTE}/now`, {})).json.status, "now");
  assert.match(last(await answer.finish()).data.response, /\[sooner\]/);
  assert.equal((await server.ask("POST", `${notes}/${NOTE}/now`, {})).json.code, "not_running");
  const busy = server.request("POST", "/agent", question(await newChat(server), "slow"));
  const [second, third] = [await newChat(server), await newChat(server)].map((id) => question(id, "slow"));
  const open = [second, third].map((asked) => server.request("POST", "/agent", asked));
  await until(() => open[1].text().includes("queued"));
  const later = await server.ask("POST", `/agent/chats/${third.chat_id}/requests/${third.client_request_id}/notes`, { text: "x", note_id: NOTE, now: true });
  assert.deepEqual([later.json.now, later.json.status], [false, "waiting"], "the page reads the word (connect.js readData)");
  app.runs.stopAll();
  await Promise.all([busy, ...open].map((one) => one.finish()));
});

test("a plan that is used up is not asked by anything that was already on its way", async (t) => {
  const { server, app, drivers } = await computer(t);
  const [chat, other, third] = [await newChat(server), await newChat(server), await newChat(server)];
  let go;
  drivers.chatgpt.before = () => new Promise((resolve) => { go = resolve; });
  const to = (id, text) => ({ ...question(id, text), model_id: GPT });
  const slow = server.request("POST", "/agent", to(chat, "hi"));
  await until(() => go);
  drivers.chatgpt.before = null;
  assert.equal(last(await server.ask("POST", "/agent", to(other, "limit"))).data.code, "limit_reached");
  assert.equal(app.providers.states.chatgpt.state, "limited");
  // The model may not try what only the person may.
  assert.match(last(await server.ask("POST", "/agent", question(third, hand({ task: "hi", model: GPT })))).data.response, /REFUSED "plan:chatgpt:gpt-test" cannot be used: The plan's limit is reached/);
  // Also when nothing is known of its models: an update of the program can lose them for a while.
  const { models } = app.providers.states.chatgpt;
  app.providers.states.chatgpt.models = [];
  assert.match(last(await server.ask("POST", "/agent", question(third, hand({ task: "hi", model: GPT })))).data.response, /REFUSED .* The plan's limit is reached/);
  app.providers.states.chatgpt.models = models;
  // The person does, and it is free again: what the slow one ends with is old by then.
  assert.equal(last(await server.ask("POST", "/agent", to(other, "hi"))).type, "final");
  go();
  assert.equal(last(await slow.finish()).data.code, "limit_reached");
  assert.equal(app.providers.states.chatgpt.state, "ready");
  assert.deepEqual(drivers.chatgpt.log.map(({ text }) => text.split("\n").at(-1)), ["limit", "hi"]);
});

test("helpers are on the disk before they begin, and in the answer however long it is", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const start = app.runs.start.bind(app.runs);
  const known = [];
  app.runs.start = (id, options) => {
    if (options.parent) known.push(app.store.turn(chat, 1).agent_activity.flatMap((item) => item.helpers || []).map((helper) => helper.id).includes(id));
    else setImmediate(() => { for (let i = 0; i < 400; i += 1) app.runs.running.get(chat).writer.activity("x", `${i}`, "tool", { name: "vm_exec", status: "succeeded" }); });
    return start(id, options);
  };
  const { data } = last(await server.ask("POST", "/agent", question(chat, hand("hi", "hi"))));
  assert.deepEqual(known, [true, true]);
  assert.equal(entry(data.turn).helpers.length, 2);
});

test("an old result is never the answer to a later call", async (t) => {
  const server = new ToolServer();
  t.after(() => server.close());
  let calls = 0;
  const door = await server.open({ tools: () => [{ name: "delegate" }], call: async () => ({ parts: [String(calls += 1)] }) });
  const call = async (input) => { const { message } = await callTool(door, "tools/call", { name: "delegate", arguments: input }, { id: 5 }); return message.result?.content[0].text || message.error.code; };
  assert.deepEqual([await call({ a: 1 }), await call({ a: 1 }), await call({ a: 2 })], ["1", "1", -32602]);
  door.forget();
  assert.equal(await call({ a: 2 }), "2");

  // One that is still at work when the answer ends is no answer to the next one either.
  const left = [];
  const slow = await server.open({ tools: () => [{ name: "delegate" }], call: async (_name, { a }, gone) => {
    if (a === 1) await new Promise((resolve) => { gone.addEventListener("abort", () => { left.push(a); resolve(); }); });
    return { parts: [`${a}`] };
  } });
  const ask = (a) => callTool(slow, "tools/call", { name: "delegate", arguments: { a } }, { id: 5 });
  const first = ask(1);
  await sleep(50);
  slow.forget();
  assert.equal((await ask(2)).message.result?.content[0].text, "2");
  await first;
  assert.deepEqual(left, [1]);
});

test("losing a waiting call interrupts its helper without claiming the person stopped it", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "hush"));
  await until(() => answer.text().includes("Hello"));
  const run = app.runs.running.get(chat);
  const gone = new AbortController();
  const waiting = app.runs.helpers.call(run.entry, "delegate", { tasks: [{ task: "hush", title: "Work", model: GPT }] }, gone.signal);
  await until(() => drivers.chatgpt.log.length);
  gone.abort();
  const result = await waiting;
  assert.equal(run.helpers[0].helper.code, "interrupted");
  assert.doesNotMatch(result.parts[0], /stopped by the user/);
  assert.equal(drivers.chatgpt.log.length, 1);
  app.runs.stop(chat, run.request);
  await answer.finish();
});

test("a note cannot start a paused Claude helper before its first request", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const opening = Promise.withResolvers(), release = Promise.withResolvers();
  drivers.claude.before = () => { opening.resolve(); return release.promise; };
  const task = hand({ task: "finish-on-note", model: "plan:claude:opus" });
  const answer = server.request("POST", "/agent", question(chat, task, { model_id: GPT }));
  await opening.promise;
  const run = app.runs.running.get(chat);
  const [{ helper }] = run.helpers;
  const child = app.runs.running.get(helper.id);
  const { session } = child;
  const sent = [];
  const note = session.note.bind(session);
  session.note = (id, text) => {
    sent.push([text, drivers.claude.log.length]);
    return note(id, text);
  };
  assert.ok(run.pause({ kind: "safety", reason: "Check this step." }));
  release.resolve();
  await until(() => !run.entry.session.alive);
  const notes = `/agent/chats/${helper.id}/requests/${helper.request}/notes`;
  const post = (id, text) => server.ask("POST", notes, { text, note_id: id, now: true });
  const first = await post(NOTE, "withdraw this");
  assert.deepEqual(sent, []);
  assert.equal(first.json.now, false);
  assert.equal((await server.ask("POST", `${notes}/${NOTE}/now`, {})).json.status, "waiting");
  assert.equal((await server.ask("DELETE", `${notes}/${NOTE}`)).status, 200);
  const keep = "ab0123456789";
  assert.equal((await post(keep, "keep this")).json.now, false);
  assert.deepEqual(child.turn.unread_notes, [{ id: keep, text: "keep this" }]);
  assert.deepEqual(sent, []);
  assert.equal(drivers.claude.log.length, 0);
  run.holds.decide(run.holds.hold.id, { action: "continue" });
  await answer.finish();
  await until(() => app.runs.idle);
  assert.deepEqual(sent, [["keep this", 1]]);
  assert.equal(drivers.claude.log.length, 1);
});
