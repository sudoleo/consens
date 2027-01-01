/** Servers of the person's that want them to log in: what is known of them, and the way there through the provider's own program. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Logins, loginThrough } from "../../connect/logins.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession } from "../../connect/providers/claude.mjs";
import { lendKeys } from "../../connect/providers/server_keys.mjs";
import { granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const config = { type: "http", url: "https://mcp.example.com/x", headers: {} };

/** A copy of the fake program with a folder of its own, and how a session of it is opened. */
function program(name, behaviour = {}) {
  const dir = tempDir();
  const script = path.join(dir, `${name}.mjs`);
  fs.copyFileSync(`tests/connect/fake_${name}.mjs`, script);
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "fake.json"), JSON.stringify(behaviour));
  const command = path.join(dir, name);
  const shared = path.join(dir, "servers.json");
  const open = async (options) => {
    if (name === "claude") return new ClaudeSession({ ...options, command });
    const codexHome = path.join(options.home, "codex");
    fs.mkdirSync(codexHome, { recursive: true });
    const takeBack = lendKeys(shared, codexHome, Boolean(options.servers?.length));
    const session = new ChatGPTSession({ ...options, command, codexHome, tokenCommand: ["/x"] });
    session.gone.then(takeBack);
    return session;
  };
  return { dir, shared, open, read: (file) => fs.readFileSync(path.join(dir, file), "utf8") };
}

test("finishing a login cannot clear another session's files under the same temporary root", async t => {
  const { app, server, drivers } = await granted(t);
  const chat = await newChat(server);
  const open = drivers.claude.open.bind(drivers.claude);
  // Two non-exclusive random names usually differ, even when they could collide.
  const allocated = t.mock.method(fs, "mkdtempSync");
  const exclusive = folder => allocated.mock.calls.some(call => call.result === folder);
  let live;
  drivers.claude.open = async options => {
    live = options.tmp;
    return open(options);
  };
  await server.ask("POST", "/agent", question(chat, "hello"));
  assert.ok(exclusive(live));
  const file = path.join(live, "still-in-use");
  fs.writeFileSync(file, "keep");
  const driver = { open: async ({ tmp }) => {
    assert.ok(exclusive(path.dirname(tmp)));
    if (process.platform !== "win32") assert.ok(tmp.length <= 33, tmp);
    return { logIn: async () => true, close() {} };
  } };
  const enter = loginThrough({ drivers: { claude: driver }, model: () => "opus", tmp: () => app.runs.tmp() });
  assert.equal(await enter({ provider: "claude", server: { name: "test" }, signal: new AbortController().signal }), true);
  assert.equal(fs.readFileSync(file, "utf8"), "keep");
});

for (const [provider, name] of [["claude", "claude"], ["chatgpt", "codex"]]) {
  test(`${provider}: an answer says which server wants a login, the page opens here, and the next one is let in`, posix, async (t) => {
    const fake = program(name, { closed: ["closed"], down: ["down"] });
    const root = tempDir();
    const at = (one) => { const dir = path.join(root, one); fs.mkdirSync(dir, { recursive: true }); return dir; };
    const states = [];
    const servers = [{ id: "0123456789ab", name: "closed", title: "Tickets", config, became: (state) => states.push(state) }, { id: "1".repeat(12), name: "down", title: "Down", config }];
    const events = [];
    const chat = async (home) => {
      const session = await fake.open({ workspace: at("work"), tmp: at("tmp"), home: at(home), model: "m", effort: "low", commands: "free", access: "all", instructions: "", servers });
      t.after(() => session.close());
      const end = await session.ask("hi", (event) => events.push(event));
      session.close();
      await session.gone;
      return end.k;
    };
    assert.equal(await chat("one"), "done", "the answer goes on without it");
    assert.deepEqual(events.filter(({ k }) => k === "unstarted").flatMap(({ logins = [] }) => logins), [{ id: "0123456789ab", name: "Tickets" }]);
    assert.deepEqual(events.filter(({ k }) => k === "unstarted").flatMap(({ names }) => names), ["Down"]);
    assert.equal(states.at(-1), "login");

    const opened = [];
    const enter = loginThrough({ drivers: { [provider]: fake }, model: () => "m", tmp: () => at("t") });
    assert.equal(await enter({ provider, server: servers[0], open: async (page) => opened.push(page), signal: new AbortController().signal }), true);
    assert.deepEqual(opened, ["https://login.example/authorize?state=secret"]);
    assert.deepEqual(fs.readdirSync(at("t")), [], "nothing of it stays");
    assert.ok(!/"type":"user"|turn\/start/.test(name === "codex" ? fake.read("said.jsonl").split("mcpServer/oauth/login")[1] : fake.read("seen.jsonl")), "and no model is asked");

    // In another chat, with a folder of its own.
    assert.equal(await chat("two"), "done");
    assert.equal(states.at(-1), "up");
    assert.equal(await enter({ provider, server: { ...servers[0], name: "other" }, open: async () => {}, signal: AbortSignal.timeout(provider === "claude" ? 5000 : 1) }).catch(() => false), false);
  });
}

test("a key in Codex' own file comes along to every chat that may use servers, and to no other", () => {
  const dir = tempDir();
  const shared = path.join(dir, "servers.json");
  const chat = (name) => { const home = path.join(dir, name); fs.mkdirSync(home, { recursive: true }); return { home, file: path.join(home, ".credentials.json") }; };
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
  const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
  const [one, two] = [chat("one"), chat("two")];

  const first = lendKeys(shared, one.home, true);
  assert.ok(!fs.existsSync(one.file), "where the system keeps them there is no file");
  first();
  assert.ok(!fs.existsSync(shared));
  write(one.file, { "docs|1": { access_token: "a", expires_at: 10 } });
  first();
  assert.deepEqual(read(shared), { "docs|1": { access_token: "a", expires_at: 10 } });
  if (process.platform !== "win32") assert.equal(fs.statSync(shared).mode & 0o777, 0o600);

  const second = lendKeys(shared, two.home, true);
  assert.deepEqual(read(two.file), read(shared));
  // Two chats at once: each brings back only what it has renewed.
  write(one.file, { "docs|1": { access_token: "a", expires_at: 10 }, "mail|1": { access_token: "m", expires_at: 5 } });
  first();
  write(two.file, { "docs|1": { access_token: "b", expires_at: 20 } });
  second();
  assert.deepEqual(read(shared), { "docs|1": { access_token: "b", expires_at: 20 }, "mail|1": { access_token: "m", expires_at: 5 } });
  write(one.file, { "docs|1": { access_token: "a", expires_at: 10 }, "mail|1": { access_token: "n", expires_at: 6 } });
  first();
  assert.equal(read(shared)["docs|1"].access_token, "b", "an older key does not come back");
  // A program that ended hard before it gave back what it had renewed.
  write(two.file, { "docs|1": { access_token: "c", expires_at: 30 } });
  lendKeys(shared, two.home, true)();
  assert.equal(read(two.file)["docs|1"].access_token, "c");

  lendKeys(shared, two.home, false)();
  assert.ok(!fs.existsSync(two.file));
  fs.writeFileSync(shared, "half a fi");
  lendKeys(shared, one.home, true)();
  assert.equal(read(one.file)["mail|1"].access_token, "n");
});

const entry = { id: "0123456789ab", print: "p", kind: "server", name: "My docs", on: true, providers: ["claude", "chatgpt"] };
function logins(more = {}) {
  const jobs = [];
  const pages = [];
  const all = new Logins({
    configFor: () => config, openPage: async (page) => { pages.push(page); },
    enter: (job) => new Promise((resolve, reject) => { jobs.push({ ...job, resolve, reject }); }), ...more,
  });
  return { all, jobs, pages, state: () => all.shown(entry) };
}

test("one login after the other: opening, open, in; and asked again it begins anew", async () => {
  const { all, jobs, pages, state } = logins();
  assert.deepEqual(state(), {});
  all.heard(entry, "claude", "up", "My_docs");
  assert.deepEqual(state(), {}, "one that never asked for a login is not called logged in");
  all.heard(entry, "claude", "login", "My_docs_2");
  all.heard(entry, "claude", "down", "My_docs_2");
  assert.deepEqual([state(), all.mark([entry], "claude")], [{ claude: "needed" }, ""]);

  assert.ok(all.begin(entry, "claude"));
  assert.deepEqual([state(), jobs[0].server.name], [{ claude: "opening" }, "My_docs_2"], "under the name it has in a chat");
  await jobs[0].open("https://login.example/a");
  all.heard(entry, "claude", "login", "My_docs_2");
  assert.deepEqual([state(), pages], [{ claude: "open" }, ["https://login.example/a"]]);
  // The tab was closed.
  all.begin(entry, "claude");
  assert.ok(jobs[0].signal.aborted);
  jobs[0].resolve(true);
  await sleep(1);
  assert.deepEqual(state(), { claude: "opening" });
  await jobs[0].open("https://login.example/late");
  assert.equal(pages.length, 1);
  await jobs[1].open("https://login.example/b");
  jobs[1].resolve(true);
  await until(() => state().claude === "in");
  assert.deepEqual([all.mark([entry], "claude"), all.mark([entry], "chatgpt")], ["1", ""]);
  // Another plan's program has a login of its own, and the first one's stays.
  all.begin(entry, "chatgpt");
  jobs[2].reject(new Error("no"));
  await until(() => state().chatgpt === "failed");
  assert.equal(state().claude, "in");
  assert.deepEqual(all.shown({ ...entry, print: "q" }), {}, "with another address nothing is known of it");
});

test("nothing begins that cannot be one, and only a page of the web is opened", async () => {
  const { all, jobs, pages, state } = logins();
  for (const wrong of [{ on: false }, { kind: "skill" }, { providers: ["chatgpt"] }]) assert.equal(all.begin({ ...entry, ...wrong }, "claude"), false, JSON.stringify(wrong));
  assert.equal(logins({ configFor: () => ({ command: "docs" }) }).all.begin(entry, "claude"), false);
  assert.equal(logins({ configFor: () => null }).all.begin(entry, "claude"), false);
  const without = logins({ openPage: null }).all;
  assert.equal(without.begin(entry, "claude"), false);
  for (const page of ["file:///etc/passwd", "-a Calculator", "javascript:alert(1)", undefined]) {
    all.begin(entry, "claude");
    const job = jobs.at(-1);
    job.open(page).then(job.resolve, job.reject);
    await until(() => state().claude === "failed");
  }
  assert.deepEqual(pages, []);
});

test("whoever never comes back does not hold it up forever", async () => {
  const { all, jobs, state } = logins({ startFor: 30, openFor: 60 });
  all.begin(entry, "claude");
  await until(() => state().claude === "failed");
  all.begin(entry, "claude");
  await jobs[1].open("https://login.example/a");
  await until(() => state().claude === "failed");
  assert.ok(jobs[1].signal.aborted);
});

test("from the page: signed, only what is switched on, and the next question has the tools", async (t) => {
  const pages = [];
  const { app, server, user, drivers, browser } = await granted(t, { openPage: async (page) => { pages.push(page); } });
  fs.writeFileSync(path.join(user, ".claude.json"), JSON.stringify({ mcpServers: { tickets: { type: "http", url: "https://mcp.example.com/x" } } }));
  const [found] = app.extras.local();
  const target = `/access/tools/${found.id}/login`;
  const ask = async (body, path = target) => server.ask("POST", path, await browser.sign(`POST ${path}`, body));
  assert.deepEqual([(await ask({ provider: "claude" })).json.code, (await ask({ provider: "x" })).json.code, (await ask({ provider: "claude" }, `/access/tools/${"0".repeat(12)}/login`)).json.code], ["tool_unknown", "invalid_request", "tool_unknown"]);
  assert.ok(app.extras.enable(found));
  assert.equal((await server.ask("POST", target, { provider: "claude" })).json.code, "proof_required");
  assert.deepEqual(pages, []);

  drivers.claude.closed.add("tickets");
  const chat = await newChat(server);
  const says = async (text) => {
    const { frames } = await (await server.request("POST", "/agent", await browser.sign("POST /agent", question(chat, text, { project: { id: "", access: "all", follow_auto: true, consent: 2 } })))).finish();
    return frames.at(-1).data.turn;
  };
  const list = async () => (await server.ask("GET", "/access")).json.tools[0];
  assert.deepEqual((await list()).logins, {});
  const turn = await says("one");
  const [step] = turn.agent_activity.filter(({ name }) => name === "own_tool");
  assert.deepEqual([turn.status, step.server, step.tool, step.status, step.login], ["completed", "tickets", "", "failed", found.id]);
  assert.deepEqual((await list()).logins, { claude: "needed" });

  let comes;
  drivers.claude.logs = () => new Promise((resolve) => { comes = resolve; });
  const asked = await ask({ provider: "claude" });
  assert.deepEqual([asked.status, asked.json], [202, { state: "opening" }]);
  await until(() => comes);
  assert.deepEqual([pages, (await list()).logins], [["https://login.example/tickets"], { claude: "open" }]);
  assert.ok(!JSON.stringify([asked.json, await list()]).includes("login.example"), "the address stays here");
  const before = drivers.claude.log.length;
  comes(true);
  await until(async () => (await list()).logins.claude === "in");
  const after = await says("two");
  assert.ok(!after.agent_activity.some(({ name }) => name === "own_tool"));
  const [, second] = drivers.claude.log.slice(before - 1);
  assert.ok(second.session, "the chat goes on, in a program that is let in");
  assert.deepEqual((await list()).logins, { claude: "in" });
});

test("turned off, or with the program at its end, a login under way is over", async (t) => {
  for (const how of ["off", "stop"]) {
    const { app, server, user, drivers, browser } = await granted(t, { openPage: async () => {} });
    fs.writeFileSync(path.join(user, ".claude.json"), JSON.stringify({ mcpServers: { tickets: { type: "http", url: "https://mcp.example.com/x" } } }));
    const [found] = app.extras.local();
    app.extras.enable(found);
    drivers.claude.logs = () => new Promise(() => {});
    assert.equal((await browser.send(server, `POST /access/tools/${found.id}/login`, { provider: "claude" })).status, 202);
    await until(() => app.extras.logins.of(found, "claude")?.state === "open");
    const { signal } = app.extras.logins.current.leaving;
    if (how === "off") await server.ask("DELETE", `/access/tools/${found.id}`);
    else await app.stop();
    assert.deepEqual([signal.aborted, app.extras.logins.current], [true, null], how);
  }
});
