import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

// The release build keeps only the currently distributed program.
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
      assert.equal(providers.shown().chatgpt.subscription === original, workspace === "first");
    }
  }
});

test("a full window in the past stays expired after being reported again", async t => {
  const { plans } = await setup(t);
  plans.report("chatgpt", [{ window: "five_hour", used: 1, resets_at: Date.now() - 30000 }]);
  assert.equal(plans.shown().chatgpt.usage.length, 0);
  assert.equal(plans.usedUp("chatgpt"), false);
});
