import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { describe, planChecks, serviceProblem, startup, versionCheck } from "../../connect/doctor.mjs";
import { Doctor } from "../../connect/repair.mjs";
import { Service } from "../../connect/service.mjs";
import { say } from "../../connect/text.mjs";
import { Browser } from "./browser.mjs";
import { granted, until } from "./helpers.mjs";

const ready = { state: "ready", models: [{ id: "one" }], usage: [] };
const lookup = checks => Object.fromEntries(checks.map(row => [row.id, row]));
const words = row => {
  for (const lang of ["en", "de"]) assert.doesNotMatch(say(row.key, lang, row.values), /undefined|[{}]/);
};

async function fixture(t) {
  const { app, server, browser, paths } = await granted(t);
  const hits = [];
  let started = false;
  const service = {
    inspect: async () => ({ ok: started, reason: started ? null : "missing" }),
    repair: async () => { hits.push("service"); started = true; return { ok: true }; },
  };
  const measure = {
    service, terminal: true, status: async () => ({}), codex: () => true,
    statfs: async () => { hits.push("disk"); return { bsize: 1024, blocks: 1e8, bavail: 1e7 }; },
    minutes: async () => { hits.push("sleep"); return 0; },
  };
  app.api.doctor = new Doctor(app, measure);
  const repair = id => browser.send(server, "POST /doctor/repair", { id, ...(id === "claude.update" && { target: app.providers.states.claude.target }) });
  return { app, providers: app.providers, server, browser, paths, hits, service, repair, measure };
}

test("diagnostics return the shared checks, no secrets, no provider calls and no changes even with an unapproved key", async t => {
  const { app, providers, server, browser, hits, paths } = await fixture(t);
  const before = fs.readFileSync(app.access.file);
  const privateText = "cns_dev_test /Users/private/folder bob@example.org chat title";
  providers.states.claude = { ...ready, account: privateText, path: paths.device, models: [{ id: privateText }], detail: privateText };
  providers.states.chatgpt = { ...ready, state: "limited", resets_at: Date.now() + 3600000 };
  for (const id of providers.allowed) t.mock.method(providers.drivers[id], "look", () => hits.push("look"));
  const response = await server.ask("GET", "/doctor?key=" + browser.id);
  assert.equal(response.status, 200);
  assert.doesNotMatch(response.text, /cns_dev|private|@|chat title|gemini|Users/);
  const rows = lookup(response.json.checks);
  for (const id of ["account", "server", "browser", "version", "sleep", "disk.files", "disk.chats", "disk.home", "claude.login", "claude.program", "claude.version", "claude.models"]) assert.equal(rows[id].state, "ok", id);
  assert.equal(rows["claude.models"].values.count, 1);
  assert.equal(rows["claude.limit"].state, "info");
  assert.equal(rows["chatgpt.limit"].state, "warn");
  assert.equal(Date.parse(rows["chatgpt.limit"].values.until), providers.states.chatgpt.resets_at);
  assert.equal(rows.service.repair, "service");
  response.json.checks.forEach(words);
  const [unapproved] = (await server.ask("GET", "/doctor?id=browser")).json.checks;
  assert.equal(unapproved.repair, "approve");
  assert.deepEqual(fs.readFileSync(app.access.file), before);
  assert.deepEqual(hits, ["sleep", "disk", "disk", "disk"]);
  fs.writeFileSync(paths.device, "oops");
  assert.deepEqual((await server.ask("GET", "/doctor")).json.checks.map(row => row.key), ["doctor.pair_damaged"]);
});

test("remote repairs require a fresh proof from the approved browser, reject unknown actions and wait for idle", async t => {
  const { server, app, browser, repair, hits } = await fixture(t);
  const action = "POST /doctor/repair";
  assert.equal((await server.ask("POST", "/doctor/repair", { id: "service" })).status, 403);
  const stranger = await Browser.make();
  assert.equal((await stranger.send(server, action, { id: "service" })).status, 403);
  assert.equal((await repair("other")).status, 422);
  assert.equal((await repair("claude.constructor")).status, 422);
  assert.equal((await repair("gemini.install")).status, 403);
  Object.defineProperty(app, "idle", { configurable: true, value: false });
  assert.equal((await repair("service")).json.code, "busy");
  assert.deepEqual(hits, []);
  delete app.idle;
  const signed = await browser.sign(action, { id: "service" });
  assert.equal((await server.ask("POST", "/doctor/repair", signed)).json.key, "doctor.running");
  assert.equal((await server.ask("POST", "/doctor/repair", signed)).status, 403);
  assert.equal((await repair("service")).json.state, "ok");
  assert.deepEqual(hits, ["service"]);
});

test("a busy local service returns a translated warning through the signed repair route", async t => {
  const { paths, service, repair } = await fixture(t);
  const local = new Service({ paths, home: paths.home, status: async () => ({ pid: 3, busy: true }) });
  service.repair = () => local.repair();
  const { status, json } = await repair("service");
  assert.deepEqual([status, json.state, json.key, json.repair], [200, "warn", "doctor.busy", "service"]);
  words(json);
});

test("a model list refresh affects only its own plan and never runs a question", async t => {
  const { providers, repair, hits } = await fixture(t);
  providers.states.claude = { ...ready, models: [] };
  t.mock.method(providers, "refresh", async id => { hits.push(id); providers.states[id] = ready; });
  const result = await repair("claude.models");
  assert.equal(result.json.id, "claude.models");
  assert.equal(result.json.state, "ok");
  await repair("claude.models");
  assert.deepEqual(hits, ["claude"]);
});

test("an install is a single job across tabs, an update respects a foreign installation and the keeper", async t => {
  const { app, providers, repair, hits, server } = await fixture(t);
  const job = Promise.withResolvers();
  providers.states.claude = { state: "absent" };
  const driver = providers.drivers.claude;
  driver.installer = { end() {} };
  t.mock.method(app.api, "install", async id => { hits.push(id); await job.promise; providers.states[id] = ready; });
  const request = repair("claude.install");
  await until(() => hits.length);
  assert.equal((await repair("claude.install")).json.code, "busy");
  job.resolve();
  await request;
  assert.equal((await server.ask("GET", "/doctor?id=claude.program")).json.checks[0].state, "ok");
  providers.states.claude = { state: "error", target: "a".repeat(32), detail: "update_required" };
  driver.program = { outdated: true, command: "/test" };
  driver.keeper = { own: () => false, off: () => false, keep: async () => { hits.push("update"); driver.program.outdated = false; } };
  assert.equal((await repair("claude.update")).json.key, "doctor.update_manual");
  driver.keeper.own = () => true;
  t.mock.method(providers, "refresh", async id => { providers.states[id] = ready; });
  assert.equal((await repair("claude.update")).json.key, "doctor.compatible");
  assert.deepEqual(hits, ["claude", "update"]);
});

test("an explicit Claude update uses only the package manager identified by the installer", async t => {
  const { app, providers, repair, hits } = await fixture(t);
  const driver = providers.drivers.claude;
  const program = { command: "/test/claude", outdated: true };
  driver.program = program;
  driver.installer = { end() {}, updateFor: () => null };
  providers.states.claude = { state: "error", target: "a".repeat(32), detail: "update_required" };
  t.mock.method(app.api, "install", async id => { hits.push(id); providers.states[id] = ready; });
  assert.equal((await repair("claude.update")).json.key, "doctor.update_manual");
  assert.deepEqual(hits, []);
  for (const manager of ["brew", "npm", "winget"]) {
    providers.states.claude = { state: "error", target: "a".repeat(32), detail: "update_failed" };
    driver.installer.updateFor = command => command === program.command ? [manager, []] : null;
    assert.equal((await repair("claude.update")).json.key, "doctor.compatible");
    await repair("claude.update");
  }
  assert.deepEqual(hits, ["claude", "claude", "claude"]);
});

test("sign-in and switching use the provider's login without signing out, then inspect that account", async t => {
  const { providers, repair, hits, measure, app } = await fixture(t);
  providers.states.chatgpt = { state: "signed_out" };
  t.mock.method(providers, "login", async () => { hits.push("login"); providers.states.chatgpt = ready; });
  t.mock.method(providers, "logout", () => hits.push("logout"));
  assert.equal((await repair("chatgpt.login")).json.key, "doctor.signed_in");
  assert.equal((await repair("chatgpt.switch")).json.key, "doctor.signed_in");
  let installed = false;
  app.api.doctor = new Doctor(app, { ...measure, codex: () => installed });
  providers.states.chatgpt = { state: "signed_out" };
  t.mock.method(providers, "login", async () => { installed = true; hits.push("download"); providers.states.chatgpt = ready; });
  assert.equal((await repair("chatgpt.install")).json.key, "doctor.installed");
  assert.deepEqual(hits, ["login", "login", "download"]);
});

test("both systems distinguish desktop from service, update rollback from availability and login paths from shell syntax", async () => {
  for (const platform of ["darwin", "win32"]) {
    for (const autostart of [true, false, null]) {
      const row = await startup({ host: "desktop", autostart }, { inspect: () => assert.fail() });
      assert.equal(row.state, autostart ? "ok" : "warn");
      words(row);
    }
    const file = platform === "win32" ? "C:\\User's Files\\claude.exe" : "/Users/User's Files/claude";
    const [, { login }] = describe("claude", { state: "signed_out", path: file }, platform);
    assert.equal(login, platform === "win32" ? "& 'C:\\User''s Files\\claude.exe' auth login" : "'/Users/User'\\''s Files/claude' auth login");
  }
  for (const reason of ["other_installation", "missing", "desktop", "disabled", "disk_full", "permission", "scheduler", "systemd", "launchagent", "not_running"]) words(serviceProblem(reason));
  assert.equal(serviceProblem("other_installation").repair, undefined);
  assert.equal(versionCheck({ version: "1.2.3", update: { available: "1.10.0" } }).repair, "update");
  assert.equal(versionCheck({ version: "1.2.3", update: { result: "rolled_back" } }).key, "doctor.rollback");
});

test("each provider reports only known reasons, model counts and reported reset times", () => {
  for (const id of ["claude", "chatgpt", "gemini"]) {
    for (const [state, detail] of [["signed_out", "browser_failed"], ["signed_out", "login_expired"], ["signed_out", "claude_free"], ["error", "not_eligible"], ["error", "plan_permission"], ["error", "update_required"], ["error", "update_manual"], ["absent", "network_unreachable"], ["signed_out", "verification_required"], ["ready", "models_unavailable"], ["error", "abc@example.org"]]) {
      const rows = planChecks(id, { state, detail, models: [] }, true);
      assert.equal(rows.length, 5);
      assert.doesNotMatch(JSON.stringify(rows), /abc@example/);
      rows.forEach(words);
    }
    const limit = status => planChecks(id, { ...ready, ...status }, true).at(-1);
    assert.equal(limit({ state: "limited" }).values.until, undefined);
    assert.equal(limit({ usage: [{ used: 1, resets_at: new Date(Date.now() + 50000).toISOString() }] }).state, "warn");
  }
});

test("restoring a missing ChatGPT program keeps an existing sign-in, even while a download is pending", async t => {
  const { providers, repair, hits, app, measure, server } = await fixture(t);
  const download = Promise.withResolvers();
  let installed = false;
  providers.states.chatgpt = ready;
  providers.drivers.chatgpt.program = { ensure: async () => { hits.push("install"); await download.promise; installed = true; } };
  t.mock.method(providers, "login", () => hits.push("login"));
  app.api.doctor = new Doctor(app, { ...measure, codex: () => installed });
  try {
    assert.equal((await repair("chatgpt.install")).json.key, "doctor.working");
    assert.equal((await repair("chatgpt.install")).json.code, "busy");
  } finally { download.resolve(); }
  await until(() => !app.api.doctor.pending.size);
  assert.equal((await server.ask("GET", "/doctor?id=chatgpt.program")).json.checks[0].key, "doctor.installed");
  assert.deepEqual(hits, ["install"]);
});

test("Gemini installation and login, and a manual Claude sign-in, refresh only their own status", async t => {
  const { app, providers, repair, hits } = await fixture(t);
  providers.allowed = [...providers.allowed, "gemini"];
  providers.drivers.gemini = { installer: { end() {} }, signIn: { stop() {} } };
  providers.states.gemini = { state: "absent" };
  t.mock.method(app.api, "install", async id => { hits.push(id); providers.states[id] = { state: "signed_out" }; });
  t.mock.method(app.api, "signIn", async verify => { hits.push(verify); providers.states.gemini = ready; });
  assert.equal((await repair("gemini.install")).json.key, "doctor.installed");
  assert.equal((await repair("gemini.login")).json.key, "doctor.signed_in");
  providers.states.claude = { state: "signed_out" };
  t.mock.method(providers, "refresh", async id => { hits.push(id); providers.states[id] = ready; });
  assert.equal((await repair("claude.refresh")).json.key, "doctor.signed_in");
  assert.deepEqual(hits, ["gemini", false, "claude"]);
});

test("service failures give the right help, a foreign service and an app cannot be replaced", async t => {
  const { app, service, repair, measure, hits } = await fixture(t);
  service.repair = async () => { hits.push("attempt"); return { ok: false, reason: "scheduler" }; };
  assert.equal((await repair("service")).json.key, "doctor.scheduler");
  service.inspect = async () => ({ ok: false, reason: "other_installation" });
  assert.equal((await repair("service")).json.key, "doctor.other");
  app.api.doctor = new Doctor(app, { ...measure, terminal: false, status: async () => ({ autostart: false }) });
  assert.equal((await repair("service")).json.repair, "settings");
  assert.deepEqual(hits, ["attempt"]);
});

test("diagnostics preserve setup details even when the previous account is ready", () => {
  for (const [plan, state, detail, part] of [
    ["claude", "absent", "claude_missing", "program"], ["claude", "error", "update_manual", "version"],
    ["claude", "error", "update_failed", "version"], ["claude", "signed_out", "claude_free", "login"],
    ["claude", "signed_out", "claude_api", "login"], ["claude", "signed_out", "login_expired", "login"],
    ["chatgpt", "ready", "browser_failed", "login"], ["chatgpt", "ready", "models_empty", "models"],
    ["chatgpt", "ready", "models_unavailable", "models"], ["claude", "ready", "network_unreachable", "models"],
  ]) {
    const rows = lookup(planChecks(plan, { state, detail, models: detail === "browser_failed" ? ready.models : [] }, true));
    const problem = rows[plan + "." + part];
    assert.equal(problem.key, "doctor." + detail);
    words(problem);
    if (detail === "browser_failed") assert.equal(problem.repair, "chatgpt.switch");
  }
});

test("a removed program cannot remain installed or signed in", async t => {
  const { providers, server, paths } = await fixture(t);
  providers.states.claude = { ...ready, path: paths.home + "/gone" };
  const rows = lookup((await server.ask("GET", "/doctor?id=claude")).json.checks);
  for (const id of ["program", "version", "login"]) assert.notEqual(rows["claude." + id].state, "ok");
});

test("a failed switch, a stale model list and a full window without time all require attention", () => {
  const rows = lookup(planChecks("chatgpt", { ...ready, attempt: { result: "rejected", detail: "provider_busy" },
    models_stale: true, usage: [{ used: 1 }] }, true));
  for (const id of ["models", "login", "limit"]) assert.equal(rows["chatgpt." + id].state, "warn");
  assert.equal(rows["chatgpt.limit"].values.until, undefined);
});

test("terminal status explains setup errors and a disabled service has steps", () => {
  for (const detail of ["models_unavailable", "browser_failed", "plan_permission", "update_manual", "claude_api", "update_failed"]) {
    const [key, values] = describe("claude", { state: detail === "models_unavailable" ? "ready" : "error", detail });
    for (const lang of ["de", "en"]) assert.doesNotMatch(say(key, lang, values), new RegExp(detail + "|ready|bereit"));
  }
  assert.equal(serviceProblem("disabled").repair, "settings");
  assert.equal(serviceProblem("busy").key, "doctor.busy");
  assert.equal(versionCheck({ version: "1.2.3", update: { result: "failed", available: "1.2.3" } }).repair, undefined);
});

test("the diagnostic switch reports busy work alongside the usable account", async t => {
  const { app, providers, repair } = await fixture(t);
  providers.states.chatgpt = ready;
  app.runs.running.set("test", { provider: "chatgpt" });
  try {
    assert.equal((await repair("chatgpt.switch")).json.key, "doctor.provider_busy");
    assert.equal(providers.shown().chatgpt.state, "ready");
    assert.equal(providers.shown().chatgpt.attempt?.detail, "provider_busy");
  } finally { app.runs.running.clear(); }
});
