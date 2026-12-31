import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { agree, departs } from "../../connect/agreed.mjs";
import { Balancer } from "../../connect/balancer.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { Providers, RealChatGPT } from "../../connect/providers/index.mjs";
import { ChatGPTAccount, PLAN_SCOPE } from "../../connect/providers/siwc.mjs";
import { accountKey, maskAccount } from "../../connect/text.mjs";
import { computer, program, tempDir } from "./helpers.mjs";

const record = id => ({ client_id: id, email: "one@example.org", issuer: "test", subject: "person",
  access_token: id, refresh_token: "r", expires_at: Date.now() / 1000 + 3000, scopes: [PLAN_SCOPE] });
const models = id => Response.json({ models: [{ slug: id, visibility: "list" }] });
const legacy = "static/connect/consens-connect-1.17.17.mjs";

async function setup(t, answer = () => models("second"), candidate = record("b")) {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const first = record("a");
  writeJson(path.join(paths.chatgpt, "active.json"), { account: "1".repeat(16) });
  writeJson(path.join(paths.chatgpt, "1111111111111111.json"), first);
  const original = globalThis.fetch;
  const driver = new RealChatGPT({ paths, program: { command: "codex" }, openPage: async url => {
    const params = new URL(url).searchParams;
    const back = new URL(params.get("redirect_uri"));
    back.searchParams.set("state", params.get("state"));
    await original(back);
  } });
  driver.usage = null;
  driver.account.exchange = async () => candidate;
  t.mock.method(globalThis, "fetch", async (_, { headers }) => headers.authorization === "Bearer a" ? models("first") : answer());
  const start = async () => {
    const plans = new Providers({ paths, drivers: { chatgpt: driver }, scope: "test" });
    plans.allowed = ["chatgpt"];
    t.after(() => plans.stop());
    await plans.refresh();
    return plans;
  };
  return { paths, driver, start, plans: await start() };
}

for (const reason of ["scope", 403, 503, "offline", "empty", "write", "pointer", "cleanup", "lock"]) {
  test("registration, visible account and active token agree after " + reason, async t => {
    const candidate = record("b");
    if (reason === "scope") candidate.scopes = [];
    const { plans, paths, driver } = await setup(t, () => {
      if (reason === "offline") throw new Error("offline");
      if (reason === "empty") return Response.json({ models: [] });
      return typeof reason === "number" ? new Response("", { status: reason }) : models("second");
    }, candidate);
    const old = driver.account.file;
    const fail = () => { throw Object.assign(new Error("locked"), { code: "EPERM" }); };
    const { rmSync, renameSync } = fs;
    const remove = t.mock.method(fs, "rmSync", (file, ...args) =>
      (reason === "cleanup" && file === old) || (reason === "lock" && file === driver.account.lockFile) ? fail() : rmSync(file, ...args));
    const rename = t.mock.method(fs, "renameSync", (file, to) => {
      if ((reason === "write" && /[a-f0-9]{16}\.json$/.test(to)) || (reason === "pointer" && to.endsWith("active.json"))) fail();
      return renameSync(file, to);
    });
    await plans.login();
    remove.mock.restore();
    rename.mock.restore();
    const switched = reason === "cleanup" || reason === "lock";
    assert.equal(await new ChatGPTAccount(paths.chatgpt).accessToken(), switched ? "b" : "a");
    const status = plans.shown().chatgpt;
    assert.equal(status.models[0]?.id, switched ? "second" : "first");
    assert.equal(Boolean(status.attempt), !switched);
    if (!switched) assert.ok(fs.existsSync(old));
  });
}

test("a new registration does not inherit approval or consumption, even after restart", async t => {
  const { plans, paths, start } = await setup(t);
  const file = path.join(paths.home, "balance.json");
  const balancer = new Balancer({ providers: plans, file });
  await balancer.set(true, "de");
  const order = await agree(plans, { plans: ["chatgpt"] });
  plans.report("chatgpt", [{ window: "five_hour", used: 1, resets_at: Date.now() / 1000 + 600 }]);
  const first = plans.shown().chatgpt;
  await plans.login();
  for (const providers of [plans, await start()]) {
    assert.equal(new Balancer({ providers, file }).holds("chatgpt"), false);
    assert.equal(departs(providers, order, { plans: ["chatgpt"] }), "account");
    assert.notEqual(providers.shown().chatgpt.subscription, first.subscription);
    assert.deepEqual(providers.shown().chatgpt.usage, []);
    assert.equal(providers.usedUp("chatgpt"), false);
  }
});

test("the 1.17.17 registration keeps approval and usage on upgrade", async t => {
  const { paths, driver, plans, start } = await setup(t);
  const read = (file, ...args) => spawnSync(process.execPath, [file, "token", "--home", paths.home, ...args], { encoding: "utf8" });
  const old = path.basename(driver.account.file, ".json");
  const order = { who: { chatgpt: accountKey(record("a").email) } };
  const usage = [{ used: 1, window: "five_hour", resets_at: new Date(Date.now() + 600000).toISOString() }];
  writeJson(paths.usage, { chatgpt: { account: maskAccount(record("a").email), owner: order.who.chatgpt, usage } });
  const upgraded = await start();
  assert.equal(departs(upgraded, order, { plans: ["chatgpt"] }), "");
  assert.deepEqual(upgraded.shown().chatgpt.usage, usage);
  assert.equal(upgraded.usedUp("chatgpt"), true);
  assert.equal(read("connect/cli.mjs", old).stdout, "a");
  await plans.login();
  assert.equal(read("connect/cli.mjs", old).stdout, "");
});

// A rollback fixture is available as long as it is one of the two published versions.
test("the distributed 1.17.17 program can read the registration on rollback", { skip: !fs.existsSync(legacy) }, async t => {
  const { paths, plans } = await setup(t);
  const read = () => spawnSync(process.execPath, [legacy, "token", "--home", paths.home], { encoding: "utf8" }).stdout;
  assert.equal(read(), "a");
  await plans.login();
  assert.equal(read(), "b");
});

test("an account switch waits for answers, reviews, helpers and background work and drops warm sessions", async t => {
  const { app, drivers } = await computer(t, { start: false, naming: {}, suggesting: {} });
  const plans = app.providers;
  plans.allowed = ["chatgpt"];
  await plans.refresh("chatgpt");
  const login = t.mock.method(drivers.chatgpt, "login", async progress => progress("signing_in"));
  const close = t.mock.method(app.runs, "closeWarm", () => {});
  for (const run of [{}, { review: true }, { parent: {} }, { effort: "persistent" }, { planned: {} },
    { provider: "claude", check: { provider: "chatgpt" } }]) {
    app.runs.running.set("test", { provider: "chatgpt", ...run });
    try { await plans.login(); } finally { app.runs.running.clear(); }
    assert.equal(login.mock.callCount(), 0);
    assert.equal(plans.shown().chatgpt.attempt?.detail, "provider_busy");
  }
  for (const work of [app.runs.naming, app.runs.suggesting]) {
    work.open.set("test", {});
    try { await plans.login(); } finally { work.open.clear(); }
    assert.equal(login.mock.callCount(), 0);
  }
  await plans.login();
  assert.equal(login.mock.callCount(), 1);
  assert.equal(close.mock.callCount(), 1);
  assert.equal(plans.shown().chatgpt.attempt, undefined);
});

test("transient model failures keep only the current registration's known models", async t => {
  const { plans, driver } = await setup(t);
  globalThis.fetch.mock.mockImplementation(async () => new Response("", { status: 503 }));
  await plans.refresh();
  assert.equal(plans.shown().chatgpt.models[0]?.id, "first");
  assert.equal(plans.shown().chatgpt.models_stale, true);
  driver.account.save(record("b"));
  await plans.refresh();
  assert.deepEqual(plans.shown().chatgpt.models, []);
});

test("an overtaken login can always refresh again", async t => {
  const { plans, driver } = await setup(t);
  driver.login = async progress => progress("signing_in");
  const look = driver.look.bind(driver);
  driver.look = async () => { await plans.find("chatgpt"); return look(); };
  await plans.login();
  driver.look = look;
  await plans.refresh();
  assert.equal(plans.shown().chatgpt.state, "ready");
});

test("confirmed limits accept seconds or milliseconds, stale times cannot release a refusal", async t => {
  const { plans } = await setup(t);
  const at = Math.ceil(Date.now() / 1000) * 1000 + 30000;
  plans.outcome("chatgpt", { code: "limit_reached", resets_at: at - 60000 });
  assert.equal(plans.usedUp("chatgpt"), true);
  assert.equal(plans.shown().chatgpt.resets_at, undefined);
  plans.outcome("chatgpt", { code: "limit_reached", resets_at: at });
  assert.equal(plans.shown().chatgpt.resets_at, at);
  plans.report("chatgpt", [{ window: "five_hour", used: 1, resets_at: at + 60000 }]);
  assert.equal(plans.shown().chatgpt.resets_at, at + 60000);
});

test("work started while OpenAI was open still owns the original session", async t => {
  const { plans, driver } = await setup(t, () => {
    plans.busy = () => true;
    return models("second");
  });
  await plans.login();
  assert.equal(plans.shown().chatgpt.attempt?.detail, "provider_busy");
  assert.equal(await driver.account.accessToken(), "a");
});

test("a session's web search and token helper are bound to its registration", { skip: process.platform === "win32" }, async t => {
  const { paths, driver, plans } = await setup(t);
  const fake = program(t, "codex");
  const home = path.join(fake.dir, "chat");
  driver.program.ensure = async () => fake.command;
  driver.tokenCommand = [process.execPath, "connect/cli.mjs", "token", "--home", paths.home];
  const session = await driver.open({ ...fake, home, model: "gpt-test", effort: "low", commands: false, instructions: "" });
  t.after(() => session.close());
  await session.ready;
  const config = fs.readFileSync(path.join(home, "codex/config.toml"), "utf8");
  const args = JSON.parse(config.match(/^args = (\[.*\])/m)[1]);
  const read = () => spawnSync(process.execPath, args, { encoding: "utf8" }).stdout;
  assert.equal(read(), "a");
  const sent = [];
  const search = () => session.look({ question: "test" }, { request: async (_, { headers }) => {
    sent.push(headers.authorization);
    return new Response("", { status: 503 });
  } });
  await search().catch(() => {});
  assert.deepEqual(sent, ["Bearer a"]);
  await plans.login();
  assert.equal(await driver.account.accessToken(), "b");
  await assert.rejects(search(), { code: "signed_out" });
  assert.equal(read(), "");
  assert.deepEqual(sent, ["Bearer a"]);
});

test("only an active pointer is considered after an interrupted registration or renewal", async t => {
  const { paths, driver } = await setup(t);
  const current = driver.account.record();
  writeJson(path.join(paths.chatgpt, "2222222222222222.json"), record("b"));
  writeJson(driver.account.renewed, { ...current, registration: "2".repeat(16), access_token: "other" });
  const restarted = new ChatGPTAccount(paths.chatgpt);
  restarted.settle();
  assert.equal(await restarted.accessToken(), "a");
});

test("an unchanged verified workspace keeps approval but a different one asks again", async t => {
  const verified = { ...record("a"), workspace: "first", user: "one" };
  const { plans, paths, start, driver } = await setup(t, () => models("second"), Object.freeze(verified));
  await plans.login();
  assert.equal(plans.shown().chatgpt.attempt, undefined);
  const original = plans.shown().chatgpt.subscription;
  const initial = plans.shown().chatgpt.sign_in;
  assert.match(initial, /^[0-9a-f]{24}$/);
  assert.notEqual(initial, original);
  const file = path.join(paths.home, "balance.json");
  const balancer = new Balancer({ providers: plans, file });
  await balancer.set(true, "de");
  const order = await agree(plans, { plans: ["chatgpt"] });
  for (const workspace of ["first", "second"]) {
    driver.account.exchange = async () => ({ ...verified, client_id: "b", workspace });
    await plans.login();
    for (const providers of [plans, await start()]) {
      assert.equal(new Balancer({ providers, file }).holds("chatgpt"), workspace === "first");
      assert.equal(departs(providers, order, { plans: ["chatgpt"] }), workspace === "first" ? "" : "account");
      const current = providers.shown().chatgpt;
      assert.equal(current.subscription === original, workspace === "first");
      assert.notEqual(current.sign_in, initial);
      assert.equal(current.sign_in, plans.shown().chatgpt.sign_in);
      assert.ok(!JSON.stringify(current).includes(driver.account.registration));
    }
  }
});

test("a full window in the past stays expired after being reported again", async t => {
  const { plans } = await setup(t);
  plans.report("chatgpt", [{ window: "five_hour", used: 1, resets_at: Date.now() - 30000 }]);
  assert.equal(plans.shown().chatgpt.usage.length, 0);
  assert.equal(plans.usedUp("chatgpt"), false);
});

for (const refused of [false, true]) test("a superseded renewal leaves the active registration and its lock alone " + refused, async t => {
  const { driver: { account }, paths } = await setup(t);
  const started = Promise.withResolvers(), answer = Promise.withResolvers();
  account.post = () => { started.resolve(); return answer.promise; };
  const renewing = account.accessToken({ margin: 5000 });
  await started.promise;
  const other = new ChatGPTAccount(paths.chatgpt);
  fs.writeFileSync(other.lockFile, "another");
  other.save(record("b"));
  writeJson(other.renewed, { ...other.record(), access_token: "b2" });
  if (refused) answer.reject(Object.assign(new Error(), { code: "signed_out" }));
  else answer.resolve({ access_token: "a2", refresh_token: "rotated" });
  await assert.rejects(renewing, { code: "signed_out" });
  assert.equal(await other.accessToken(), "b2");
  assert.equal(fs.readFileSync(other.lockFile, "utf8"), "another");
});

test("only the holder can use a still valid token when renewal is temporarily unavailable", async t => {
  const { driver: { account } } = await setup(t);
  account.request = async () => new Response("", { status: 503 });
  assert.equal(await account.accessToken({ margin: 5000 }), "a");
  account.request = async () => {
    fs.writeFileSync(account.lockFile, "another");
    return new Response("", { status: 503 });
  };
  await assert.rejects(account.accessToken({ margin: 5000 }), { code: "provider_busy" });
  assert.equal(fs.readFileSync(account.lockFile, "utf8"), "another");
});

test("a sleeping owner retains the registration lock, a dead owner releases it", async t => {
  const { driver: { account }, paths } = await setup(t);
  const started = Promise.withResolvers(), answer = Promise.withResolvers();
  account.post = () => { started.resolve(); return answer.promise; };
  const renewing = account.accessToken({ margin: 5000 });
  await started.promise;
  const ago = new Date(Date.now() - 61000);
  fs.utimesSync(account.lockFile, ago, ago);
  const second = new ChatGPTAccount(paths.chatgpt);
  const other = t.mock.method(second, "post", async () => ({ access_token: "wrong" }));
  const waiting = second.accessToken({ margin: 3100 });
  await new Promise(resolve => setTimeout(resolve, 120));
  answer.resolve({ access_token: "new" });
  assert.deepEqual(await Promise.all([renewing, waiting]), ["new", "new"]);
  assert.equal(other.mock.callCount(), 0);
  fs.writeFileSync(account.lockFile, "2147483647 dead");
  assert.equal(await second.accessToken({ margin: 5000 }), "wrong");
});

test("the distributed program respects the approval boundary on rollback", { skip: !fs.existsSync(legacy) }, async t => {
  const { paths, plans } = await setup(t);
  const fixture = path.join(tempDir(t), "distributed.mjs");
  fs.writeFileSync(fixture, fs.readFileSync(legacy, "utf8") + "\nexport { RealChatGPT, Providers, Balancer, departs };");
  const old = await import((await import("node:url")).pathToFileURL(fixture).href);
  const file = path.join(paths.home, "balance.json");
  await new Balancer({ providers: plans, file }).set(true, "en");
  const order = await agree(plans, { plans: ["chatgpt"] });
  plans.report("chatgpt", [{ window: "five_hour", used: 1, resets_at: Date.now() / 1000 + 600 }]);
  const check = async same => {
    const providers = new old.Providers({ paths, drivers: { chatgpt: new old.RealChatGPT({ paths }) } });
    providers.allowed = ["chatgpt"];
    t.after(() => providers.stop());
    await providers.refresh();
    assert.equal(new old.Balancer({ providers, file }).holds("chatgpt"), same);
    assert.equal(old.departs(providers, order, { plans: ["chatgpt"] }) === "", same);
    assert.equal(providers.usedUp("chatgpt"), same);
  };
  await check(true);
  await plans.login();
  await check(false);
});

test("an ambiguous legacy account is measured per computer", async t => {
  const { plans } = await setup(t);
  assert.equal(plans.shown().chatgpt.subscription, "");
});

test("sign-out remains possible when a full disk leaves an empty lock", async t => {
  const { driver: { account }, paths } = await setup(t);
  const inactive = path.join(paths.chatgpt, "2222222222222222.json");
  writeJson(inactive, { ...record("other"), registration: "2".repeat(16) });
  const { writeFileSync } = fs;
  t.mock.method(fs, "writeFileSync", (file, value, options) => {
    if (file !== account.lockFile) return writeFileSync(file, value, options);
    writeFileSync(file, "", options);
    throw Object.assign(new Error(), { code: "ENOSPC" });
  });
  assert.equal(await account.signOut({ attempts: 0 }), false);
  assert.equal(account.registration, null);
  assert.ok(!fs.existsSync(account.lockFile));
  assert.ok(fs.existsSync(inactive));
});

test("a failed local sign-out while signing in can be retried", async t => {
  const { plans, driver } = await setup(t);
  driver.account.getJson = async () => ({ revocation_endpoint: "https://auth.openai.com/revoke" });
  driver.account.request = async () => new Response("");
  const pending = Promise.withResolvers();
  const login = driver.login.bind(driver);
  driver.login = async progress => { progress("signing_in"); await pending.promise; };
  const signing = plans.login();
  const { rmSync } = fs;
  const fail = t.mock.method(fs, "rmSync", (file, ...args) => {
    if (file === driver.account.file) throw Object.assign(new Error(), { code: "EPERM" });
    return rmSync(file, ...args);
  });
  await assert.rejects(plans.logout(), { code: "EPERM" });
  fail.mock.restore();
  pending.resolve();
  await signing;
  await plans.refresh();
  assert.equal(plans.shown().chatgpt.state, "ready");
  driver.login = login;
  await plans.login();
  assert.equal(await driver.account.accessToken(), "b");
});

for (const phase of ["startup", "logout"]) test("only inactive registrations of this program are removed on " + phase, async t => {
  const { driver: { account }, paths } = await setup(t);
  const active = account.file;
  const left = path.join(paths.chatgpt, "2222222222222222.json");
  const foreign = path.join(paths.chatgpt, "3333333333333333.json");
  const temporary = left + ".2147483647.01234567";
  writeJson(left, { ...record("other"), registration: "2".repeat(16) });
  writeJson(foreign, { client_id: "unrelated" });
  writeJson(temporary, record("other"));
  if (phase === "startup") {
    const driver = new RealChatGPT({ paths });
    await driver.look();
    assert.equal(await driver.account.accessToken(), "a");
    assert.ok(fs.existsSync(active));
  } else await account.signOut({ attempts: 0 });
  assert.ok(fs.existsSync(foreign));
  assert.ok(!fs.existsSync(left));
  assert.ok(!fs.existsSync(temporary));
});

for (const restart of [true, false]) test("a reused registration lock PID after " + (restart ? "reboot" : "a crash"), async t => {
  const { driver: { account } } = await setup(t);
  const old = restart ? "legacy" : "owner different-start";
  fs.writeFileSync(account.lockFile, process.ppid + " " + old);
  if (restart) fs.utimesSync(account.lockFile, 1, 1);
  assert.equal(await account.cleanup(), true);
  account.post = async () => ({ access_token: "renewed" });
  assert.equal(await account.accessToken({ margin: 5000 }), "renewed");
  await account.signOut({ attempts: 0 });
  assert.equal(account.record(), null);
});

test("a live registration lock survives sleep and a clock change across processes", async t => {
  const { driver: { account } } = await setup(t);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { ChatGPTAccount } from "./connect/providers/siwc.mjs";
    const account = new ChatGPTAccount(process.argv[1]);
    account.post = () => new Promise(resolve => {
      process.once("message", () => resolve({ access_token: "renewed" }));
      process.send("locked");
    });
    await account.accessToken({ margin: 5000 });
  `, account.dir], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(() => child.kill());
  await once(child, "message");
  const owner = fs.readFileSync(account.lockFile, "utf8");
  fs.utimesSync(account.lockFile, 1, 1);
  const clock = Date.now();
  t.mock.method(Date, "now", () => clock + 365 * 86400_000);
  assert.equal(await account.cleanup(), false);
  Date.now.mock.restore();
  assert.equal(fs.readFileSync(account.lockFile, "utf8"), owner);
  const exit = once(child, "exit");
  child.send("resume");
  assert.equal((await exit)[0], 0);
  assert.equal(await account.accessToken(), "renewed");
});
