/** How much of a plan is used: also without an answer, never at the user's cost, and never more than somebody wants to know. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { locate } from "../../connect/paths.mjs";
import { ChatGPTTurn, findCodex, planWindows, readCodexUsage } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession, readClaudeUsage } from "../../connect/providers/claude.mjs";
import { Providers } from "../../connect/providers/index.mjs";
import { accountKey } from "../../connect/text.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { FakeServer, computer, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const LIMITS = { subtype: "success", response: { rate_limits_available: true, rate_limits: {
  five_hour: { utilization: 12.5, resets_at: "2030-03-17T17:46:40+00:00" }, seven_day: { utilization: 140, resets_at: null }, seven_day_opus: { utilization: 3, resets_at: null },
} } };
const READ = [{ window: "five_hour", used: 0.125, resets_at: 1900000000 }, { window: "seven_day", used: 1, resets_at: null }];

function claude(t, behaviour) {
  const dir = tempDir(t);
  const command = path.join(dir, "claude");
  fs.copyFileSync("tests/connect/fake_claude.mjs", path.join(dir, "claude.mjs"));
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, "claude.mjs")}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "fake.json"), JSON.stringify(behaviour));
  const lines = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  return { dir, command, started: () => lines("seen.jsonl").length, asked: () => lines("usage.jsonl"), question: () => fs.existsSync(path.join(dir, "asked")) };
}

const seen = (usage) => usage.map(({ window, used, resets_at: until }) => [window, used, until]);

test("Claude Code says what is used without being asked a question", posix, async (t) => {
  const fake = claude(t, { usage: LIMITS });
  assert.deepEqual(await readClaudeUsage({ command: fake.command }), READ);
  assert.deepEqual(fake.asked(), [{ subtype: "get_usage", skip_behaviors: true }]);
  assert.ok(!fake.question());
});

test("whatever comes back instead of the usage is no usage, and no error", posix, async (t) => {
  for (const usage of [
    { subtype: "error", error: "unknown request" }, { subtype: "success", response: {} }, { subtype: "success", response: { rate_limits: null } },
    { subtype: "success", response: { rate_limits: { five_hour: "soon", seven_day: { utilization: null } } } },
  ]) assert.equal(await readClaudeUsage({ command: claude(t, { usage }).command }), null);
  const from = Date.now();
  assert.equal(await readClaudeUsage({ command: claude(t, {}).command, timeout: 600 }), null);
  assert.ok(Date.now() - from < 1500);
  assert.equal(await readClaudeUsage({ command: "/nowhere/claude", timeout: 600 }), null);
  const key = claude(t, { usage: LIMITS, account: { apiKeySource: "ANTHROPIC_API_KEY" } });
  assert.equal(await readClaudeUsage({ command: key.command }), null);
  assert.deepEqual(key.asked(), []);
});

const identity = { user: "person", workspace: "workspace" };
const signedIn = (account) => ({ result: { account, requiresOpenaiAuth: true } });
const CODEX = {
  // Only an extended response with an explicit workspace identifier can yield a reading.
  "account/read": { result: { userId: "person", account: { type: "chatgpt", email: "Max@example.org", chatgptAccountId: "workspace", planType: "plus" }, requiresOpenaiAuth: true } },
  "account/rateLimits/read": { result: {
    rateLimits: { limitId: "codex_one_model", primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 1 }, secondary: null },
    rateLimitsByLimitId: { codex: { limitId: "codex", primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null } } },
  } },
};

function codex(t, answers) {
  const home = tempDir(t);
  const dir = path.join(home, ".local", "bin");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync("tests/connect/fake_codex.mjs", path.join(dir, "codex.mjs"));
  fs.writeFileSync(path.join(dir, "codex"), `#!/bin/sh\n[ "$1" = --version ] && exit 0\nexec "${process.execPath}" "${path.join(dir, "codex.mjs")}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "fake.json"), JSON.stringify(answers));
  const said = () => fs.readFileSync(path.join(dir, "said.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).method);
  return { home, command: path.join(dir, "codex"), said, env: () => JSON.parse(fs.readFileSync(path.join(dir, "seen.jsonl"), "utf8")).env };
}

test("the person's own Codex says what is used of the same ChatGPT plan, and no model is asked", posix, async (t) => {
  const fake = codex(t, CODEX);
  const command = await findCodex({ home: fake.home, env: { PATH: "" } });
  assert.equal(command, fake.command);
  assert.deepEqual(await readCodexUsage({ command, ...identity }), [{ window: "five_hour", used: 0.12, resets_at: 1900000000 }, { window: "seven_day", used: 0.4, resets_at: null }]);
  assert.deepEqual(fake.said(), ["initialize", "initialized", "account/read", "account/rateLimits/read"]);
  assert.equal(fake.env().CODEX_HOME, undefined, "in the home it is signed in in");
});

test("another account's Codex, one without a plan and one that says nothing count for nothing", posix, async (t) => {
  for (const [answers, asked] of [
    [{ ...CODEX, "account/read": signedIn({ type: "chatgpt", email: "somebody@example.org" }) }, 3],
    [{ ...CODEX, "account/read": signedIn({ type: "chatgpt", email: null }) }, 3],
    [{ ...CODEX, "account/read": signedIn({ type: "chatgpt", email: "Max@example.org", chatgptUserId: "person", chatgptAccountId: "elsewhere" }) }, 3],
    [{ ...CODEX, "account/read": signedIn({ type: "apiKey" }) }, 3],
    [{ ...CODEX, "account/read": signedIn(null) }, 3],
    [{ ...CODEX, "account/rateLimits/read": { error: { message: "no" } } }, 4],
    [{ ...CODEX, "account/rateLimits/read": { result: { rateLimits: { primary: null, secondary: null } } } }, 4],
  ]) {
    const fake = codex(t, answers);
    assert.equal(await readCodexUsage({ command: fake.command, ...identity }), null);
    assert.equal(fake.said().length, asked);
  }
  assert.equal(await readCodexUsage({ command: codex(t, CODEX).command, user: "person", workspace: "" }), null);
  assert.equal(await readCodexUsage({ command: codex(t, {}).command, ...identity, timeout: 600 }), null);
  assert.equal(await readCodexUsage({ command: "/nowhere/codex", ...identity, timeout: 600 }), null);
});

test("an open Claude Code is asked instead of a new one, also in the middle of an answer", posix, async (t) => {
  const fake = claude(t, { usage: LIMITS });
  const workspace = path.join(fake.dir, "work");
  fs.mkdirSync(workspace);
  const { app, server, drivers } = await computer(t);
  drivers.claude.open = async (options) => new ClaudeSession({ ...options, command: fake.command, workspace });
  Object.defineProperty(drivers.claude, "usage", { value: async (session) => (session ? session.usage() : null) });
  const chat = await newChat(server);
  const states = app.providers.states.claude;
  const answer = server.request("POST", "/agent", question(chat, "hang"));
  await until(() => answer.text().includes("begun"));
  const read = async () => { app.providers.asked = {}; app.providers.states.claude.usage_at = ""; await app.providers.askUsage(); return seen(app.providers.states.claude.usage); };
  const wanted = [["five_hour", 0.125, "2030-03-17T17:46:40.000Z"], ["seven_day", 1, null]];
  assert.deepEqual(await read(), wanted);
  await server.ask("POST", `/agent/chats/${chat}/requests/${app.runs.running.get(chat).request}/stop`, {});
  await answer.finish();
  await server.ask("POST", "/agent", question(chat, "hi"));
  await until(() => app.runs.warm);
  assert.ok(states);
  const before = fake.started();
  assert.deepEqual(await read(), wanted);
  assert.equal(fake.started(), before);
});

test("an ordinary answer brings the state along, and what it leaves out stays", posix, async (t) => {
  const fake = claude(t, {});
  const workspace = path.join(fake.dir, "work");
  fs.mkdirSync(workspace);
  const { app, server, drivers } = await computer(t);
  await until(() => app.providers.states.claude.usage.length);
  drivers.claude.open = async (options) => new ClaudeSession({ ...options, command: fake.command, workspace });
  await server.ask("POST", "/agent", question(await newChat(server), "hi"));
  assert.deepEqual(seen(app.providers.states.claude.usage), [["five_hour", 0.1, "2030-03-17T17:46:40.000Z"], ["seven_day", 0.3, "2030-03-23T12:40:00.000Z"]]);
});

test("Codex reports changes, and nothing it leaves out is lost", () => {
  const said = [];
  const limits = {};
  const turn = () => new ChatGPTTurn({ workspace: "/w", emit: (event) => said.push(event), finish() {}, limits });
  const tell = (rateLimits) => { turn().notification("account/rateLimits/updated", { rateLimits }); return planWindows(limits); };
  const five = { window: "five_hour", used: 0.2, resets_at: 1900000000 };
  const week = { window: "seven_day", used: 0.5, resets_at: 1900500000 };
  assert.deepEqual(tell({ limitId: "codex", primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: 1900500000 } }), [five, week]);
  assert.deepEqual(tell({ limitId: null, primary: { usedPercent: 25, windowDurationMins: null, resetsAt: null }, secondary: null }), [{ ...five, used: 0.25 }, week]);
  assert.deepEqual(tell({ limitId: "codex_one_model", primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 1 }, secondary: null }), [{ ...five, used: 0.25 }, week]);
  tell({ limitId: "codex", primary: null, secondary: null });
  assert.equal(said.length, 2);
  assert.deepEqual(said.at(-1), { k: "limits", windows: [{ ...five, used: 0.25 }, week] });
});

test("a split ChatGPT measurement is published when its window is known", () => {
  const events = [];
  const turn = new ChatGPTTurn({ emit: event => events.push(event) });
  const tell = primary => turn.notification("account/rateLimits/updated", { rateLimits: { primary } });
  tell({ usedPercent: 0 });
  assert.equal(events.length, 0);
  tell({ windowDurationMins: 300, resetsAt: 1900000000 });
  assert.deepEqual(events, [{ k: "limits", windows: [{ window: "five_hour", used: 0, resets_at: 1900000000 }] }]);
});

function plans(t, { home = tempDir(t), account = "m…k@g…l.com" } = {}) {
  const claudeDriver = new FakeDriver("claude");
  const found = { state: "ready", detail: "", account, plan: "max", models: [], usage: [] };
  claudeDriver.look = async () => found;
  const providers = new Providers({ drivers: { claude: claudeDriver, chatgpt: new FakeDriver("chatgpt") }, paths: locate({ CONSENS_HOME: home }) });
  providers.allowed = ["claude", "chatgpt"];
  const count = () => (claudeDriver.usageAsked || []).length;
  return { providers, claude: claudeDriver, found, count, home, state: () => providers.states.claude };
}

test("asked once after the start, then only on request, at most once a minute and together", async (t) => {
  const { providers, claude: driver, count, state } = plans(t);
  await providers.refresh();
  await until(() => state().usage.length === 2);
  assert.ok(Math.abs(Date.parse(state().usage_at) - Date.now()) < 1000);
  for (let i = 0; i < 3; i += 1) await providers.refresh();
  await providers.askUsage();
  assert.equal(count(), 1);
  const later = () => { providers.asked = {}; state().usage_at = new Date(Date.now() - 61_000).toISOString(); };
  later();
  driver.says = async () => { await sleep(30); return [{ window: "five_hour", used: 0.7, resets_at: null }]; };
  await Promise.all([providers.askUsage(), providers.askUsage(), providers.askUsage("claude")]);
  assert.equal(count(), 2);
  // The whole state replaces the one before, also what is no longer in it.
  assert.deepEqual(state().usage.map((entry) => [entry.window, entry.used]), [["five_hour", 0.7]]);
  for (const says of [async () => null, async () => { throw new Error("gone"); }]) {
    later();
    const { usage_at: at } = state();
    driver.says = says;
    await providers.askUsage();
    await providers.askUsage();
    assert.deepEqual([state().usage[0].used, state().usage_at, state().state], [0.7, at, "ready"]);
  }
  assert.equal(count(), 4);
});

test("what is used is told of the account that was asked, also where two addresses look the same", async (t) => {
  const { providers, claude: driver, found, state } = plans(t);
  found.owner = "one";
  const asked = [];
  Object.defineProperty(driver, "usage", { value: async (_session, owner) => {
    asked.push(owner);
    if (asked.length > 1) return null;
    providers.who.claude = "two";
    return [{ window: "five_hour", used: 1, resets_at: null }];
  } });
  await providers.refresh();
  await until(() => asked.length);
  await sleep(20);
  assert.deepEqual([asked[0], state().usage], ["one", []]);
});

test("the state and its time survive a restart, but not another account or a sign-out", async (t) => {
  const one = plans(t);
  await one.providers.refresh();
  await until(() => one.state().usage.length);
  const { usage, usage_at: at } = one.state();
  const two = plans(t, { home: one.home });
  assert.deepEqual([two.state().usage, two.state().usage_at], [usage, at]);
  assert.deepEqual(two.providers.shown().claude.usage, [], "the cache stays private until the account is known");
  await two.providers.refresh();
  assert.deepEqual([two.state().usage_at, two.count()], [at, 0]);
  const file = fs.readFileSync(locate({ CONSENS_HOME: one.home }).usage, "utf8");
  assert.deepEqual(Object.keys(JSON.parse(file).claude).sort(), ["account", "owner", "usage", "usage_at"]);

  const other = plans(t, { home: one.home, account: "a…b@c…d.com" });
  other.claude.says = async () => null;
  await other.providers.refresh();
  await until(() => other.count() === 1);
  assert.deepEqual([other.state().usage, other.state().usage_at], [[], ""]);

  // Changed while this program was closed, to an address that looks the same.
  const alike = plans(t);
  alike.found.owner = "one";
  await alike.providers.refresh();
  await until(() => alike.state().usage.length);
  const after = plans(t, { home: alike.home });
  Object.assign(after.found, { owner: "two" });
  after.claude.says = async () => null;
  await after.providers.refresh();
  await until(() => after.count() === 1);
  assert.deepEqual([after.state().usage, after.state().usage_at], [[], ""]);

  const three = plans(t);
  await three.providers.refresh();
  await until(() => three.state().usage.length);
  const back = { ...three.found };
  Object.assign(three.found, { state: "signed_out", detail: "signed_out", account: "" });
  await three.providers.refresh();
  assert.deepEqual([three.state().usage, three.state().usage_at], [[], ""]);
  Object.assign(three.found, back);
  await three.providers.refresh();
  await until(() => three.count() === 2 && three.state().usage.length);
});

test("the page asks through the line and gets the state like any other", async (t) => {
  const { app, server, drivers } = await computer(t);
  const last = () => server.said.filter((message) => message.t === "providers").at(-1)?.providers;
  await until(() => last()?.claude.usage.length === 2);
  let tell;
  drivers.claude.says = async () => { await new Promise((resolve) => { tell = resolve; }); return [{ window: "five_hour", used: 0.9, resets_at: null }]; };
  app.providers.asked = {};
  app.providers.states.claude.usage_at = "";
  // The page has its answer while the provider still owes its own.
  const answer = await server.ask("POST", "/usage", {});
  assert.deepEqual([answer.status, answer.json], [200, { status: "success" }]);
  await until(() => tell);
  assert.notEqual(last().claude.usage[0].used, 0.9);
  tell();
  await until(() => last().claude.usage[0].used === 0.9);
  assert.match(last().claude.usage_at, /^\d{4}-.*Z$/);
  assert.deepEqual([last().chatgpt.usage, last().chatgpt.usage_at], [[], ""]);
  assert.equal((await server.ask("GET", "/usage")).status, 404);
});

test("nothing is asked for a plan the server does not allow", async (t) => {
  const line = await FakeServer.open(t, { providers: ["chatgpt"] });
  const { app, drivers } = await computer(t, { server: line });
  await app.providers.refresh();
  await app.providers.askUsage();
  assert.equal(drivers.claude.usageAsked, undefined);
});

test("each sign-in can poll at once, and late answers cannot replace a live reading or release another poll", async (t) => {
  const { providers, claude, found, state } = plans(t);
  const polls = [];
  claude.says = () => {
    const poll = Promise.withResolvers();
    polls.push(poll);
    return poll.promise;
  };
  const pending = [];
  for (const owner of ["a", "b", "a"]) {
    found.owner = owner;
    await providers.look("claude");
    pending.push(providers.asking.claude);
  }
  assert.equal(polls.length, 3);
  const windows = used => [{ window: "five_hour", used, resets_at: null }];
  for (const i of [1, 0]) {
    polls[i].resolve(windows(1));
    await pending[i];
    assert.deepEqual(state().usage, []);
    assert.equal(providers.asking.claude, pending[2]);
  }
  providers.report("claude", windows(0.25));
  polls[2].resolve(windows(0.8));
  await pending[2];
  assert.deepEqual(state().usage, windows(0.25));
  assert.deepEqual(providers.remembered().claude.usage, windows(0.25));
});

test("a poll from before logout cannot replace the reading when the same account without an email returns", async (t) => {
  const { providers, found } = plans(t, { account: "" });
  const slow = Promise.withResolvers();
  const current = [{ window: "five_hour", used: 0.25, resets_at: null }];
  const replies = [slow.promise, current];
  providers.drivers.chatgpt = {
    marks: () => "same", look: async () => ({ ...found, owner: "one" }),
    logout: async () => true, usage: async () => replies.shift(),
  };
  await providers.look("chatgpt");
  const old = providers.asking.chatgpt;
  assert.ok(old);
  await providers.logout();
  assert.equal(providers.shown().chatgpt.state, "signed_out");
  await providers.look("chatgpt");
  await providers.asking.chatgpt;
  assert.deepEqual(providers.shown().chatgpt.usage, current);
  slow.resolve([{ window: "five_hour", used: 1 }]);
  await old;
  assert.deepEqual(providers.shown().chatgpt.usage, current);
  assert.deepEqual(providers.remembered().chatgpt.usage, current);
});

test("only the same owner, provider and consens account share a subscription tag", async (t) => {
  async function shown(scope, owner, id = "claude") {
    const { providers, found } = plans(t, { account: "" });
    providers.scope = scope;
    providers.drivers[id].look = async () => ({ ...found, owner });
    await providers.look(id);
    return providers.shown()[id];
  }
  const a = accountKey("alice@example.org");
  const first = await shown("one", a);
  assert.match(first.subscription, /^[a-f0-9]{24}$/);
  assert.ok(!JSON.stringify(first).includes(a));
  assert.equal(first.subscription, (await shown("one", a)).subscription);
  assert.notEqual(first.subscription, (await shown("one", accountKey("anne@example.org"))).subscription);
  assert.notEqual(first.subscription, (await shown("two", a)).subscription);
  assert.notEqual(first.subscription, (await shown("one", a, "chatgpt")).subscription);
  assert.equal((await shown("one", "")).subscription, "");
});

test("a terminal switch while a poll is running is checked before accepting the numbers", async (t) => {
  const { providers, claude, found, state } = plans(t);
  found.owner = "a";
  claude.marks = () => found.owner;
  const slow = Promise.withResolvers();
  claude.says = () => slow.promise;
  await providers.look("claude");
  const old = providers.asking.claude;
  found.owner = "b";
  claude.says = async () => [{ window: "five_hour", used: 0.3 }];
  slow.resolve([{ window: "five_hour", used: 1 }]);
  await old;
  await providers.asking.claude;
  assert.equal(providers.account("claude"), "b");
  assert.equal(state().usage[0].used, 0.3);
});

test("losing a provider cancels only its poll, even when it returns before the reply", async t => {
  const { app, server, drivers } = await computer(t, { start: false });
  const polls = [];
  for (const driver of Object.values(drivers)) {
    Object.defineProperty(driver, "usage", { value: async (_session, _owner, signal) => {
      const poll = { ...Promise.withResolvers(), signal, id: driver.id };
      polls.push(poll);
      return poll.promise;
    } });
  }
  await app.start();
  await until(() => polls.length === 2);
  const { providers } = app;
  const old = providers.asking.claude;
  const first = polls.find(p => p.id === "claude");
  const other = polls.find(p => p.id === "chatgpt");
  const earlier = app.runs.asking("claude", () => ({ who: providers.account("claude") }));
  server.welcome({ providers: ["chatgpt"] });
  await until(() => providers.allowed.length === 1);
  assert.deepEqual(server.hellos[0].providers, {});
  assert.equal(first.signal.aborted, true);
  assert.equal(other.signal.aborted, false);
  assert.deepEqual(Object.keys(providers.shown()), ["chatgpt"]);
  server.welcome();
  await until(() => providers.allowed.length === 2);
  assert.equal(polls.length, 3);
  const windows = used => [{ window: "five_hour", used, resets_at: null }];
  first.resolve(windows(1));
  await old;
  earlier.heard({ k: "limits", windows: windows(1) });
  earlier.heard({ k: "spent", resets_at: 1_900_000_000 });
  assert.equal(providers.shown().claude.state, "ready");
  assert.deepEqual(providers.shown().claude.usage, []);
  assert.equal(providers.remembered().claude, undefined);
  other.resolve(windows(0.7));
  polls[2].resolve(windows(0.2));
  await providers.askUsage();
  assert.deepEqual(providers.remembered().chatgpt.usage, windows(0.7));
  assert.deepEqual(providers.remembered().claude.usage, windows(0.2));
});

for (const reason of ["disabled", "revoked"]) {
  test(reason + " discards a pending measurement and blocks further polls", async t => {
    const { app, drivers } = await computer(t, { start: false });
    const slow = Promise.withResolvers();
    drivers.claude.says = () => slow.promise;
    await app.start();
    await until(() => Boolean(app.providers.asking.claude));
    const old = app.providers.asking.claude;
    app.bye(reason);
    slow.resolve(READ);
    await old;
    assert.deepEqual(app.providers.shown(), {});
    assert.deepEqual(app.providers.remembered(), {});
    await app.providers.askUsage();
    assert.equal(drivers.claude.usageAsked.length, 1);
  });
}

test("returning permission checks the account before publishing even a fresh cached value", async t => {
  const { providers, found, claude } = plans(t);
  found.owner = "first";
  await providers.refresh("claude");
  await providers.askUsage("claude");
  assert.ok(providers.shown().claude.usage.length);
  providers.restrict(["chatgpt"]);
  const identity = Promise.withResolvers();
  claude.look = () => identity.promise;
  claude.says = async () => [{ window: "five_hour", used: 0.6 }];
  providers.restrict(["claude", "chatgpt"]);
  assert.deepEqual(providers.shown().claude.usage, []);
  identity.resolve({ ...found, owner: "second" });
  await providers.looking.claude;
  await providers.askUsage("claude");
  assert.equal(providers.shown().claude.usage[0].used, 0.6);
  assert.equal(providers.remembered().claude.owner, "second");
});

test("aborting a standalone poll ends the wait without a response from either provider", posix, async t => {
  const one = claude(t, {});
  const two = codex(t, {});
  const controller = new AbortController();
  const options = { signal: controller.signal, timeout: 60_000 };
  const pending = [
    readClaudeUsage({ ...options, command: one.command }),
    readCodexUsage({ ...options, command: two.command, ...identity }),
  ];
  // A file can already exist while its first JSON line is still being written.
  const logged = (command, file, request) => {
    const name = path.join(path.dirname(command), file);
    return fs.existsSync(name) && fs.readFileSync(name, "utf8").includes(request);
  };
  try {
    await until(() => logged(one.command, "usage.jsonl", "get_usage") && logged(two.command, "said.jsonl", "account/read"));
  } finally {
    controller.abort();
  }
  assert.deepEqual(await Promise.all(pending), [null, null]);
  assert.ok(!one.question());
});

test("Codex 0.179.0 names a user and a workspace label, leaving usage unknown", posix, async t => {
  const result = { userId: identity.user, requiresOpenaiAuth: true,
    account: { type: "chatgpt", email: "Max@example.org", workspaceName: identity.workspace, planType: "plus" } };
  const fake = codex(t, { ...CODEX, "account/read": { result } });
  assert.equal(await readCodexUsage({ command: fake.command, ...identity }), null);
  assert.deepEqual(fake.said(), ["initialize", "initialized", "account/read"]);
});
