import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { App } from "../../connect/app.mjs";
import { tell } from "../../connect/control.mjs";
import { locate } from "../../connect/paths.mjs";
import { Updater } from "../../connect/update.mjs";
import { work } from "../../connect/work.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { FakeServer, connected, tempDir, until } from "./helpers.mjs";

test("a newer welcome retries an unsigned update even during a check, never on a reconnect alone", async t => {
  const home = tempDir(t);
  const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
  const server = await FakeServer.open(t, { providers: [], pages: {
    "/static/connect/manifest.json": () => [200, { signature: "" }],
  } });
  connected(paths, { base: server.base });
  const drivers = { claude: new FakeDriver("claude"), chatgpt: new FakeDriver("chatgpt") };
  let idle = true;
  const checks = t.mock.getter(App.prototype, "idle", () => idle);
  const settle = t.mock.method(Updater.prototype, "settle");
  const fetch = Updater.prototype.fetch;
  const release = Promise.withResolvers();
  let started = 0, finished = 0;
  t.mock.method(Updater.prototype, "fetch", async function () {
    if (++started === 2) await release.promise;
    const ready = await fetch.call(this);
    finished++;
    return ready;
  });
  const ended = work({ paths, entry: "x", drivers, pause: 10, updateKey: Buffer.alloc(32).toString("base64") });
  t.after(async () => {
    release.resolve();
    await tell(paths, "stop");
    await ended;
  });
  await until(() => settle.mock.callCount() > 0);
  const welcome = async version => {
    const before = settle.mock.callCount();
    server.welcome({ version });
    await until(() => settle.mock.callCount() > before);
  };
  await welcome("99.0.1");
  await until(() => finished === 1);
  server.greeting = { version: "99.0.1" };
  const welcomes = settle.mock.callCount();
  server.cut();
  await until(() => settle.mock.callCount() > welcomes);
  assert.equal(started, 1);
  await welcome("99.0.2");
  assert.equal(started, 2);
  await welcome("99.0.3");
  await welcome("99.0.4");
  assert.equal(started, 2);
  idle = false;
  const before = checks.mock.callCount();
  release.resolve();
  await until(() => checks.mock.callCount() > before);
  assert.equal(started, 2);
  idle = true;
  await until(() => finished === 3);
  await welcome("99.0.3");
  await welcome("99.0.4");
  assert.equal(started, 3);
  assert.equal(server.asked.filter(url => url === "/static/connect/manifest.json").length, 3);
});

test("a required update gets one extra check without a version, and stopping cancels the follow-up", async t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  connected(paths);
  const started = Promise.withResolvers();
  t.mock.method(App.prototype, "start", async function () { started.resolve(this); });
  t.mock.method(App.prototype, "stop", async () => {});
  t.mock.getter(App.prototype, "idle", () => true);
  const release = Promise.withResolvers();
  let attempts = 0;
  t.mock.method(Updater.prototype, "fetch", async () => {
    attempts++;
    if (attempts === 3) await release.promise;
    return attempts > 3;
  });
  const drivers = { claude: new FakeDriver("claude"), chatgpt: new FakeDriver("chatgpt") };
  const ended = work({ paths, entry: "x", drivers, updateKey: "test" });
  const app = await started.promise;
  try {
    app.onWelcome({ version: "99.0.1" });
    await Promise.resolve();
    app.onBye("update_required");
    await Promise.resolve();
    assert.equal(attempts, 2);
    app.onBye("update_required");
    assert.equal(attempts, 2);
    app.onWelcome({ version: "99.0.2" });
    assert.equal(attempts, 3);
    app.onWelcome({ version: "99.0.3" });
  } finally {
    await tell(paths, "stop");
    await ended;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    release.resolve();
  }
  // Let the pending fetch and its caller settle before advancing the mock clock.
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1);
  assert.equal(attempts, 3);
});

test("a pending launcher replacement holds later checks without losing the highest announcement", async t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  connected(paths);
  const started = Promise.withResolvers();
  t.mock.method(App.prototype, "start", async function () { started.resolve(this); });
  t.mock.method(App.prototype, "stop", async () => {});
  t.mock.getter(App.prototype, "idle", () => true);
  let installed = false;
  t.mock.method(Updater.prototype, "settle", () => installed);
  const fetch = t.mock.method(Updater.prototype, "fetch", async () => false);
  const drivers = { claude: new FakeDriver("claude"), chatgpt: new FakeDriver("chatgpt") };
  const ended = work({ paths, entry: "x", drivers, updateKey: "test", pause: 10 });
  const app = await started.promise;
  try {
    app.onWelcome({ version: "99.0.2" });
    app.onBye("update_required");
    app.onWelcome({ version: "1.0.0" });
    assert.equal((await tell(paths, "status")).update.pending, true);
    assert.equal(fetch.mock.callCount(), 0);
    installed = true;
    await until(() => fetch.mock.callCount() > 0);
    assert.equal((await tell(paths, "status")).update.pending, false);
    app.onWelcome({ version: "99.0.2" });
    assert.equal(fetch.mock.callCount(), 1);
    app.onWelcome({ version: "99.0.3" });
    assert.equal(fetch.mock.callCount(), 2);
  } finally {
    await tell(paths, "stop");
    await ended;
  }
});
