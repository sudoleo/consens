import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { locate, writeJson } from "../../connect/paths.mjs";
import { Providers, RealChatGPT, RealClaude } from "../../connect/providers/index.mjs";
import { claudePrograms, claudeSignedOut, claudeStatus } from "../../connect/providers/claude.mjs";
import { PLAN_SCOPE } from "../../connect/providers/siwc.mjs";
import { ClaudeInstaller, GeminiSignIn } from "../../connect/vendor.mjs";
import { program, tempDir } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const temporary = t => locate({ CONSENS_HOME: tempDir(t) });

function watch(t, id, driver) {
  const states = [];
  const plans = new Providers({ paths: temporary(t), drivers: { [id]: driver },
    onChange: () => states.push(plans.shown()[id]) });
  plans.allowed = [id];
  t.after(() => plans.stop());
  return { plans, states };
}

test("Claude search includes both Homebrews, npm and both WinGet links without the terminal PATH", t => {
  const home = tempDir(t);
  const local = path.join(home, "Öffentlicher Ordner");
  const env = { LOCALAPPDATA: local, APPDATA: home, ProgramFiles: path.join(home, "Program Files"), PATH: "" };
  const expected = [
    path.join(local, "Microsoft/WinGet/Links/claude.exe"),
    path.join(env.ProgramFiles, "WinGet/Links/claude.exe"),
    path.join(home, "npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe"),
  ];
  for (const file of expected) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  const found = [...claudePrograms({ home, env, platform: "win32" })];
  for (const file of expected) assert.ok(found.includes(file), file);
  const paths = [];
  t.mock.method(fs, "existsSync", file => { paths.push(file); return false; });
  [...claudePrograms({ home, env: { PATH: "" }, platform: "darwin" })];
  assert.ok(paths.includes(path.join("/opt/homebrew/bin", "claude")) && paths.includes(path.join("/usr/local/bin", "claude")));
});

test("Claude is checked and signed into at the path saved by the terminal", posix, async t => {
  const fake = program(t, "claude", { auth: { loggedIn: false } });
  const command = path.join(fake.dir, "Büro O'Neil $HOME", "claude");
  fs.mkdirSync(path.dirname(command));
  fs.symlinkSync(fake.command, command);
  const paths = temporary(t);
  writeJson(paths.settings, { claude: command });
  const driver = new RealClaude({ paths });
  driver.accounts.seal = async () => "";
  const status = await driver.look();
  assert.equal(status.path, command);
  driver.signIn.ended = Date.now();
  assert.deepEqual((await driver.look()).attempt, { at: driver.signIn.ended });
});

test("missing Claude Code, Free, API billing and a signed-out user have distinct reasons", posix, async t => {
  const fake = program(t, "claude");
  for (const [auth, detail] of [
    [{ loggedIn: false }, "signed_out"],
    [{ loggedIn: true, authMethod: "claude.ai", subscriptionType: "free" }, "claude_free"],
    [{ loggedIn: true, authMethod: "claude.ai", subscriptionType: "Claude Free" }, "claude_free"],
    [{ loggedIn: false, loginExpiresAt: "2001-02-03T00:00:00Z" }, "login_expired"],
    [{ loggedIn: true, authMethod: "api_key" }, "claude_api"],
    [{ loggedIn: true, authMethod: "console" }, "claude_api"],
    [{ loggedIn: true, authMethod: "unknown" }, "claude_plan_unknown"],
    [{ loggedIn: true, authMethod: "claude.ai" }, "claude_plan_unknown"],
  ]) {
    fake.set({ auth });
    assert.equal((await claudeStatus(fake.command)).detail, detail);
    assert.equal(await claudeSignedOut(fake.command), auth.loggedIn === false);
  }
  const driver = new RealClaude({ paths: temporary(t), find: async () => null });
  assert.equal((await driver.look()).detail, "claude_missing");
});

function registered(t, options = {}) {
  const driver = new RealChatGPT({ paths: temporary(t), program: { command: "codex", ensure: async () => "codex" }, ...options });
  driver.usage = null;
  driver.account.save({ client_id: "old", email: "old@example.org", access_token: "before", id_token: "hint",
    refresh_token: "refresh", scopes: [PLAN_SCOPE], expires_at: Date.now() / 1000 + 3000 });
  return driver;
}

for (const refused of [true, false]) test("Other account starts clean and cancellation preserves a working account, denied models " + refused, async t => {
  let query;
  const driver = registered(t, { openPage: async url => { query = Object.fromEntries(new URL(url).searchParams); driver.cancelLogin(); } });
  t.mock.method(globalThis, "fetch", async () => refused ? new Response("", { status: 403 })
    : Response.json({ models: [{ slug: "gpt-test", visibility: "list" }] }));
  const { plans, states } = watch(t, "chatgpt", driver);
  await plans.refresh();
  const before = plans.states.chatgpt;
  assert.equal(before.detail, refused ? "not_eligible" : "");
  states.length = 0;
  await plans.login();
  assert.deepEqual([query.client_id, query.login_hint, query.id_token_hint], ["dynamic_agent_client", undefined, undefined]);
  const { pending, ...visible } = states[0];
  assert.ok(pending);
  if (refused) assert.deepEqual([visible.state, visible.detail, visible.account, visible.models], ["signing_in", "", "", []]);
  else assert.deepEqual(visible, before);
  if (!refused) {
    const { attempt, ...kept } = plans.states.chatgpt;
    assert.equal(attempt.result, "canceled");
    assert.deepEqual(kept, before);
  }
  assert.equal(await driver.account.accessToken(), "before");
});

test("ChatGPT reports a missing browser, connection and grant separately and never infers a workspace", async t => {
  const driver = registered(t, { openPage: async () => { throw new Error("private browser URL"); } });
  await assert.rejects(driver.login(() => true), { code: "browser_failed" });
  const request = t.mock.method(globalThis, "fetch", async () => { throw Object.assign(new TypeError(), { cause: { code: "ENETUNREACH" } }); });
  assert.equal((await driver.look()).detail, "network_unreachable");
  for (const [status, code, detail] of [[403, "chatpass_v2_scope_not_authorized", "plan_permission"],
    [403, "subscription_sharing_user_not_eligible", "not_eligible"], [503, "", "models_unavailable"]]) {
    request.mock.mockImplementation(async () => Response.json({ error: { code } }, { status }));
    assert.equal((await driver.look()).detail, detail);
  }
  request.mock.mockImplementation(async () => Response.json({ models: [] }));
  assert.equal((await driver.look()).detail, "models_empty");
});

test("a successful ChatGPT sign-in publishes the new models directly without the last error or a signed-out step", async t => {
  const driver = { marks: () => "", login: async tell => tell("signing_in"),
    look: async () => ({ state: "ready", account: "new", models: [{ id: "fresh" }] }) };
  const { plans, states } = watch(t, "chatgpt", driver);
  plans.set("chatgpt", { state: "error", detail: "not_eligible", account: "old" });
  await plans.login();
  assert.deepEqual(states.slice(1).map(s => [s.state, s.account, s.detail]), [["signing_in", "", ""], ["ready", "new", ""]]);
  assert.equal(states.at(-1).models[0].id, "fresh");
});

test("an empty model list replaces a stale one and is checked again on the next short refresh", async t => {
  for (const id of ["chatgpt", "claude", "gemini"]) {
    let list = ["old"];
    const driver = { marks: () => "", look: async () => ({ state: "ready", owner: "one", models: list.map(id => ({ id })) }) };
    const { plans } = watch(t, id, driver);
    await plans.refresh();
    list = [];
    await plans.refresh();
    assert.deepEqual(plans.shown()[id].models, []);
    assert.equal(plans.shown()[id].detail, "models_empty");
    list = ["fresh"];
    plans.looked[id] -= 11_000;
    await plans.seen();
    assert.equal(plans.shown()[id].models[0].id, "fresh");
    assert.equal(plans.shown()[id].detail, "");
  }
});

test("a previous answer can still change the limit on the active account during a switch", async t => {
  const driver = { marks: () => "", login: async tell => {
    tell("signing_in");
    plans.outcome("chatgpt", { k: "done" });
    plans.outcome("chatgpt", { code: "limit_reached", resets_at: Math.ceil(Date.now() / 1000) + 3600 });
    throw Object.assign(new Error(), { code: "cancelled" });
  } };
  const { plans, states } = watch(t, "chatgpt", driver);
  plans.set("chatgpt", { state: "ready", account: "old", models: [{ id: "gpt-test" }] });
  await plans.login();
  assert.deepEqual(states.map(s => [s.state, s.account]), [["ready", "old"], ["ready", "old"], ["limited", "old"], ["limited", "old"]]);
  assert.ok(states.at(-1).resets_at > Date.now());
});

test("a terminal sign-in supersedes an unfinished Claude status check without publishing the stale error", async t => {
  let mark = 0;
  const driver = { marks: () => mark, look: async () => {
    if (!mark++) return { state: "signed_out", detail: "signed_out" };
    mark = 1;
    return { state: "ready", account: "new", models: [{ id: "opus" }] };
  } };
  const { plans, states } = watch(t, "claude", driver);
  await plans.refresh();
  assert.deepEqual(states.map(s => s.state), ["ready"]);
});

test("limits publish only known times in milliseconds, including later full windows, and clear on recovery", async t => {
  const driver = { marks: () => "", look: async () => ({ state: "ready", owner: "a", models: [{ id: "opus" }] }) };
  const { plans } = watch(t, "claude", driver);
  await plans.refresh();
  const at = Math.ceil(Date.now() / 1000) + 3600;
  plans.outcome("claude", { code: "limit_reached" });
  assert.ok(!("resets_at" in plans.shown().claude));
  plans.outcome("claude", { code: "limit_reached", resets_at: at });
  await plans.refresh();
  assert.equal(plans.shown().claude.resets_at, at * 1000);
  plans.report("claude", [{ window: "seven_day", used: 1, resets_at: at + 60 }]);
  assert.equal(plans.shown().claude.resets_at, at * 1000 + 60000);
  plans.outcome("claude", { k: "done" }, Date.now() + 1);
  assert.ok(!("resets_at" in plans.shown().claude));
});

test("ChatGPT announces the extra download and a retry starts without a stale failure", async t => {
  let attempt = 0;
  const driver = registered(t, { program: { ensure: async () => { if (!attempt++) throw Object.assign(new Error(), { code: "provider_busy" }); } } });
  driver.account.forgetAccount();
  driver.account.signIn = async () => {};
  driver.look = async () => ({ state: "ready", models: [{ id: "ok" }] });
  const { states, plans } = watch(t, "chatgpt", driver);
  await plans.login();
  await plans.login();
  assert.deepEqual(states.map(s => [s.state, s.download_mb, s.detail]), [
    ["installing", 150, ""], ["signed_out", undefined, "provider_busy"], ["installing", 150, ""],
    ["signing_in", undefined, ""], ["ready", undefined, ""]]);
});

test("Gemini must not continue with the refused account if logout failed", async () => {
  const asked = [];
  const signIn = new GeminiSignIn({ env: { DISPLAY: ":0" }, run: async (_, [name]) => { asked.push(name); return { code: 1 }; } });
  signIn.anew = true;
  assert.equal(await signIn.login("agy", { signal: new AbortController().signal }), "provider_error");
  assert.deepEqual(asked, ["logout"]);
});

test("only an explicit install request updates the identified Claude installation with its own manager", posix, async t => {
  for (const [file, link, manager, args] of [
    [".local/share/claude/versions/2.0.0", ".local/bin/claude", ".local/bin/claude", ["update"]],
    ["Caskroom/claude-code@latest/2.0.0/claude", "bin/claude", "bin/brew", ["upgrade", "claude-code@latest"]],
    ["Caskroom/claude-code/2.0.0/claude", "bin/claude", "bin/brew", ["upgrade", "claude-code"]],
    ["lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe", "bin/claude", "bin/node", ["lib/node_modules/npm/bin/npm-cli.js", "install", "-g", "--prefix", ".", "@anthropic-ai/claude-code@latest"]],
    ["bin/unknown", "bin/claude", "", []],
  ]) {
    const home = path.join(tempDir(t), "Büro Setup");
    const command = path.join(home, link), target = path.join(home, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.mkdirSync(path.dirname(command), { recursive: true });
    fs.writeFileSync(target, "");
    fs.symlinkSync(target, command);
    if (manager && manager !== link) fs.writeFileSync(path.join(home, manager), "", { mode: 0o755 });
    if (manager === "bin/node") {
      const cli = path.join(home, args[0]);
      fs.mkdirSync(path.dirname(cli), { recursive: true });
      fs.writeFileSync(cli, "");
      args[0] = cli;
    }
    const calls = [];
    let old = true;
    const find = async () => ({ command, version: "2.0.0", outdated: old });
    const installer = new ClaudeInstaller({ home, env: { HOME: home, PATH: path.join(home, "bin") }, find,
      upgrade: async (...call) => { calls.push(call); old = false; return { code: 0 }; },
      run: async () => assert.fail("must not reinstall") });
    const driver = { installer, program: await find(), marks: () => "", look: async () => old
      ? { state: "error", detail: "update_required", path: command }
      : { state: "signed_out", detail: "signed_out", path: command } };
    const { plans, states } = watch(t, "claude", driver);
    await plans.refresh();
    await installer.install();
    assert.equal(calls.length, 0);
    const tag = installer.offer(driver.program);
    if (!manager) {
      await assert.rejects(installer.serve(plans, "update"), { code: "program_changed" });
      assert.equal(calls.length, 0);
      continue;
    }
    await installer.serve(plans, "update", undefined, tag);
    assert.deepEqual(calls.map(c => c.slice(0, 2)), [[path.join(home, manager), args.map(a => a === "." ? home : a)]]);
    assert.deepEqual(states.map(s => s.state), ["error", "installing", "signed_out"]);
  }
});

test("the first delayed answer from the keychain is rechecked before reporting sign-out", async t => {
  let checks = 0;
  const driver = { marks: () => "", program: { command: "agy" }, look: async () => ++checks === 1
    ? { state: "signed_out", detail: "signed_out" }
    : { state: "ready", models: [{ id: "gemini" }] } };
  const { plans, states } = watch(t, "gemini", driver);
  plans.set("gemini", { state: "signed_out", detail: "signed_out" });
  const signIn = new GeminiSignIn({ env: { DISPLAY: ":0" }, run: async () => ({ code: 0 }) });
  await signIn.serve(plans);
  assert.deepEqual(states.map(s => s.state), ["signed_out", "signing_in", "ready"]);
});

test("a failed browser launch leaves an existing plan usable and explains the failed switch", async t => {
  const driver = registered(t, { openPage: async () => { throw new Error("private browser URL"); } });
  t.mock.method(globalThis, "fetch", async () => Response.json({ models: [{ slug: "gpt-test", visibility: "list" }] }));
  const { plans } = watch(t, "chatgpt", driver);
  await plans.refresh();
  await plans.login();
  const status = plans.shown().chatgpt;
  assert.deepEqual([status.state, status.attempt.detail, status.models[0].id], ["ready", "browser_failed", "gpt-test"]);
});

test("a sign-in failure remains visible over status polls until a retry", async t => {
  const driver = registered(t, { openPage: async () => { throw new Error("private browser URL"); } });
  driver.account.forgetAccount();
  const { plans } = watch(t, "chatgpt", driver);
  await plans.login();
  await plans.refresh();
  assert.equal(plans.shown().chatgpt.detail, "browser_failed");
});

test("missing and failed model lists never masquerade as a successful response", async t => {
  const driver = registered(t);
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [] }));
  assert.equal((await driver.look()).detail, "models_unavailable");
  request.mock.mockImplementation(async () => Response.json({ models: [{ visibility: "hide", slug: "gpt-a" }] }));
  assert.equal((await driver.look()).detail, "models_empty");
});

test("WinGet and global Windows npm update the matching installation without starting a shell", posix, t => {
  const home = tempDir(t), env = { LOCALAPPDATA: home, ProgramFiles: path.join(home, "Programme"), PATH: path.join(home, "node") };
  const file = name => {
    const target = path.join(home, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "");
    return target;
  };
  const installer = new ClaudeInstaller({ home, env });
  const winget = file("Microsoft/WindowsApps/winget.exe");
  for (const [prefix, scope] of [["Microsoft", "user"], ["Programme", "machine"]]) {
    const command = file(prefix + "/WinGet/Packages/Anthropic.ClaudeCode_source/claude.exe");
    assert.deepEqual(installer.updateFor(command, "win32"), scope === "machine" ? null : [winget, ["upgrade", "--id", "Anthropic.ClaudeCode", "--exact", "--scope", scope, "--disable-interactivity"]]);
  }
  file("node/node.exe");
  file("node/node_modules/npm/bin/npm-cli.js");
  const command = file("Büro/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe");
  assert.equal(installer.updateFor(command, "win32"), null);
  const node = file("Büro/npm/node.exe"), npm = file("Büro/npm/node_modules/npm/bin/npm-cli.js");
  assert.deepEqual(installer.updateFor(command, "win32"), [node, [npm, "install", "-g", "--prefix", path.join(home, "Büro/npm"), "@anthropic-ai/claude-code@latest"]]);
  assert.equal(installer.updateFor(file("Microsoft/WinGet/Links/claude.exe"), "win32"), null);
});

test("a new ChatGPT registration has fresh usage even if the workspace uses the same email", async t => {
  const driver = registered(t);
  const old = driver.account.record();
  driver.account.signIn = async () => driver.account.save({ ...old, client_id: "another-workspace", refresh_token: "another-token" });
  t.mock.method(globalThis, "fetch", async () => Response.json({ models: [{ slug: "gpt-test", visibility: "list" }] }));
  const { plans } = watch(t, "chatgpt", driver);
  await plans.refresh();
  const before = plans.now();
  plans.report("chatgpt", [{ window: "five_hour", used: 0.6 }]);
  await plans.login();
  assert.deepEqual(plans.shown().chatgpt.usage, []);
  assert.equal(plans.same("chatgpt", before), "?");
});

test("clearing a Claude installation drops its login path, update attempts do not run for unknown installs", async t => {
  const command = path.join(tempDir(t), "claude");
  fs.writeFileSync(command, "");
  const driver = new RealClaude({ paths: temporary(t), find: async () => ({ command, outdated: true }) });
  driver.marks = () => "";
  const { plans } = watch(t, "claude", driver);
  await plans.refresh();
  assert.equal(plans.shown().claude.detail, "update_manual");
  assert.equal(plans.shown().claude.path, command);
  driver.installer.install = t.mock.fn();
  await assert.rejects(driver.installer.serve(plans), { code: "program_changed" });
  assert.equal(driver.installer.install.mock.callCount(), 0);
  driver.find = async () => null;
  await plans.refresh();
  assert.equal(plans.shown().claude.detail, "claude_missing");
  assert.ok(!("path" in plans.shown().claude));
});

test("Gemini distinguishes an explicit launch or network failure from a generic login failure", async () => {
  for (const [said, expected] of [["Error: failed to open browser", "browser_failed"],
    ["Error: dial tcp: network is unreachable", "network_unreachable"],
    ["If the browser doesn't open automatically, visit the URL", "provider_error"]]) {
    const signIn = new GeminiSignIn({ env: { DISPLAY: ":0" }, run: async () => ({ code: 1, said }) });
    assert.equal(await signIn.login("agy", { signal: new AbortController().signal }), expected);
  }
});

test("Claude accepts the product name before the version and no API key in both replies", posix, async t => {
  const fake = program(t, "claude", { version: "Claude Code 2.1.355",
    auth: { loggedIn: true, authMethod: "claude.ai", subscriptionType: "max", apiKeySource: "none" },
    account: { subscriptionType: "max", apiKeySource: "none" } });
  const { findClaude, readClaudeModels } = await import("../../connect/providers/claude.mjs");
  const found = await findClaude({ hint: fake.command, home: fake.dir, env: { PATH: "" }, platform: "win32" });
  assert.equal(found?.version, "2.1.355");
  assert.equal((await claudeStatus(fake.command)).state, "ready");
  assert.ok((await readClaudeModels({ command: fake.command })).length);
});

test("Windows npm can provide a JavaScript entry point, without a native executable", t => {
  const home = tempDir(t), dir = path.join(home, "node_modules", "@anthropic-ai", "claude-code");
  fs.mkdirSync(dir, { recursive: true });
  const cli = path.join(dir, "cli.js");
  fs.writeFileSync(cli, "console.log('Claude Code 2.1.355')");
  fs.writeFileSync(path.join(home, "claude.cmd"), "");
  assert.ok([...claudePrograms({ home, env: { PATH: home }, platform: "win32" })].includes(cli));
});

test("a broken Claude link stays untouched with an actionable explanation", posix, async t => {
  const home = tempDir(t), installer = new ClaudeInstaller({ home, find: async () => null });
  fs.mkdirSync(path.dirname(installer.target), { recursive: true });
  fs.symlinkSync(path.join(home, "missing"), installer.target);
  await assert.rejects(installer.install(), { code: "claude_broken" });
  assert.ok(fs.lstatSync(installer.target).isSymbolicLink());
});

test("Claude status remains signed in when the models cannot confirm the account", posix, async t => {
  const fake = program(t, "claude", { auth: { loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro" }, account: {} });
  const driver = new RealClaude({ paths: temporary(t), find: async () => ({ command: fake.command }) });
  driver.accounts.seal = async () => "";
  const result = await driver.look();
  assert.deepEqual([result.state, result.detail, result.models], ["ready", "claude_models_unconfirmed", []]);
});
