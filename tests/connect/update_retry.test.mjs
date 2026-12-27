import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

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
  const ended = work({ paths, entry: "x", drivers, updateKey: Buffer.alloc(32).toString("base64") });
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
  await welcome("99.0.1");
  assert.equal(started, 1);
  await welcome("99.0.2");
  assert.equal(started, 2);
  await welcome("99.0.3");
  await welcome("99.0.4");
  assert.equal(started, 2);
  release.resolve();
  await until(() => finished === 3);
  await welcome("99.0.3");
  await welcome("99.0.4");
  assert.equal(started, 3);
  assert.equal(server.asked.filter(url => url === "/static/connect/manifest.json").length, 3);
});
