import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { accessOf } from "../../connect/app.mjs";
import { main } from "../../connect/cli.mjs";
import { listen } from "../../connect/control.mjs";
import { pair, readDevice } from "../../connect/pair.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { Browser } from "./browser.mjs";
import { FakeServer, tempDir, until } from "./helpers.mjs";

const CODE = "K7QXM-3PRTA";
const KEY = "c0".repeat(12);
const ACCOUNT = "owner@example.com";
const token = (id) => `cns_dev_${id.repeat(43)}`;
const inspected = { account: ACCOUNT, pairing_id: "a".repeat(32), order: 10 };
const device = { device_id: "new", token: token("b"), account_key: KEY, pending: true };

async function setup(t, pages = {}) {
  const calls = [];
  const paths = locate({ CONSENS_HOME: tempDir(t), CONSENS_FILES: tempDir(t) });
  const server = await FakeServer.open(t, { pages: {
    "/connect/pair/inspect": inspected,
    "/connect/pair": (body) => { calls.push(body); return [201, device]; },
    "/connect/device/pairing": (body) => { calls.push(body); return [204, ""]; },
    "/connect/device": () => [204, ""],
    "/connect/pair/decline": (body) => { calls.push(body); return [204, ""]; },
    ...pages,
  } });
  const printed = [];
  const run = (answers, command = ["pair", CODE], lang = "de") => main([...command, "--home", paths.home, "--base", server.base, "--no-service"], {
    ask: async (words) => { printed.push(words); return answers.shift() ?? null; },
    print: (line) => printed.push(line), env: { LANG: lang, CONSENS_FILES: paths.files },
  });
  return { paths, server, calls, run, text: () => printed.join("\n") };
}

for (const [answer, level] of [["", "own"], ["  ", "own"], ["bad", "own"], ["constructor", "own"], ["3", "own"], ["2", "folder"], ["1", "all"]]) {
  test(`first access: ${JSON.stringify(answer)} gives ${level} and full access needs a separate yes`, async t => {
    const { run, paths, calls, text } = await setup(t);
    assert.equal(await run(["j", answer, "ja"]), 0);
    assert.equal(accessOf(paths, readDevice(paths)).most, level);
    assert.equal(calls[0].awaiting, "access");
    assert.deepEqual(calls.at(-1), {});
    assert.match(text(), /Enter = 3/);
    if (level === "all") assert.match(text(), /Enter = [Nn]ein/);
  });
}

for (const answer of ["", "no", "ok", null]) {
  test(`no full access after ${JSON.stringify(answer)} during setup or an explicit access all`, async t => {
    const { run, paths, server } = await setup(t);
    writeJson(paths.device, { id: "original", token: token("a"), account: ACCOUNT, key: KEY, base: server.base });
    const original = readDevice(paths);
    accessOf(paths, original).begin("folder");
    assert.equal(await run(["ja", "1", answer]), 1);
    assert.equal(await run([answer], ["access", "all"]), 1);
    assert.equal(await run(["1", answer], ["access"]), 1);
    assert.equal(readDevice(paths).id, "original");
    assert.equal(accessOf(paths, original).most, "folder");
    assert.deepEqual(server.left, [`Bearer ${device.token}`]);
  });
}

test("no terminal or a cancelled access question leaves no partial device and keeps the chats", async t => {
  const { run, paths, server } = await setup(t);
  const chat = path.join(paths.accounts, KEY, "chats", "existing.json");
  writeJson(chat, { title: "Kept" });
  assert.equal(await run(["yes", null]), 1);
  assert.equal(readDevice(paths), null);
  assert.ok(!fs.existsSync(paths.pairing));
  assert.deepEqual(server.left, [`Bearer ${device.token}`]);
  assert.equal(await run(["yes", ""]), 0);
  assert.ok(fs.existsSync(chat));
});

test("declining the account or the number cancels the inspected code and never exchanges it", async t => {
  const browser = await Browser.make();
  for (const answers of [["n"], [null], ["j", "n"], ["j", ""], ["j", null]]) {
    const { paths, run, text, calls, server } = await setup(t, { "/connect/pair/inspect": { ...inspected, key: browser } });
    assert.equal(await run(answers), 1);
    assert.equal(readDevice(paths), null);
    assert.ok(!server.asked.includes("/connect/pair"));
    assert.deepEqual(calls, [{ code: CODE, pairing_id: inspected.pairing_id }]);
    assert.match(text(), /owner@example.com/);
    assert.match(text(), /neue Zeile/);
  }
});

test("old and invalid codes cannot stop a later connection while the access question is open", async t => {
  const { paths, run, server } = await setup(t);
  const waiting = Promise.withResolvers();
  let stops = 0;
  const door = await listen(paths, { status: () => ({}), stop: () => { stops++; } });
  t.after(() => door.close());
  const first = run(["j", waiting.promise]);
  await until(() => server.asked.includes("/connect/pair"));
  const other = { ...device, id: "other", token: token("z"), key: KEY, base: server.base, account: ACCOUNT, order: 20 };
  writeJson(paths.device, other);
  waiting.resolve("3");
  assert.equal(await first, 1);
  assert.equal(stops, 0);
  assert.equal(readDevice(paths).id, "other");
  assert.equal(await run(["yes", "3"]), 1);
  assert.equal(stops, 0);
});

test("a stale inspection and an invalid code cannot supersede the latest question", async t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const waiting = Promise.withResolvers();
  const confirm = Promise.withResolvers();
  const request = async (url, { body }) => {
    if (!url.endsWith("/inspect")) return Response.json({ ...device, pending: false });
    if (JSON.parse(body).code !== CODE) return Response.json({ code: "invalid_code" }, { status: 404 });
    return Response.json(inspected);
  };
  const latest = pair({ paths, code: CODE, request, confirm: () => { waiting.resolve(); return confirm.promise; } });
  await waiting.promise;
  await assert.rejects(pair({ paths, code: "BBBBB-BBBBB", request }), { code: "invalid_code" });
  confirm.resolve(true);
  assert.equal((await latest)?.id, "new");
});

test("each pairing refusal has its own next step in either language", async t => {
  for (const [code, de, en] of [
    ["expired_code", /abgelaufen/, /expired/], ["used_code", /verwendet/, /used/],
    ["replaced_code", /neuere/, /newer/], ["too_many_computers", /fünf Computer/, /Five computers/],
    ["network", /Internetverbindung/, /internet connection/],
  ]) {
    for (const [lang, words] of [["de", de], ["en", en]]) {
      const { run, text } = await setup(t, { "/connect/pair/inspect": () => [code === "network" ? 503 : 404, { code }] });
      assert.equal(await run([], undefined, lang), 1);
      assert.match(text(), words);
      assert.match(text(), /Zeile|line|[Ee]instellungen|settings|erneut|again|noch einmal/);
    }
  }
});

test("repair works on the existing connection only, never on a second installation", async t => {
  const { paths, run, text, server } = await setup(t);
  const { Service } = await import("../../connect/service.mjs");
  const calls = [];
  let reason = null;
  t.mock.method(Service.prototype, "ours", () => false);
  t.mock.method(Service.prototype, "repair", async function () { calls.push(this.paths.home); return { ok: !reason, reason }; });
  assert.equal(await run([], ["repair"]), 1);
  assert.deepEqual(calls, []);
  writeJson(paths.device, { id: "original", token: token("a"), account: ACCOUNT, key: KEY, base: server.base });
  assert.equal(await run([], ["repair"]), 0);
  reason = "other_installation";
  assert.equal(await run([], ["repair"]), 1);
  assert.match(text(), /anderen Installation/);
  assert.deepEqual(calls, [paths.home, paths.home]);
  assert.equal(readDevice(paths).id, "original");
  assert.deepEqual(server.asked, []);
});

test("Ctrl+C at the access question releases the registration and a new terminal starts cleanly", { skip: process.platform === "win32", timeout: 15_000 }, async t => {
  const { spawn } = await import("node:child_process");
  const { paths, server } = await setup(t);
  const type = input => new Promise((resolve, reject) => {
    const child = spawn("python3", [path.resolve("tests/connect/terminal.py"), process.execPath, path.resolve("connect/cli.mjs"),
      "pair", CODE, "--home", paths.home, "--base", server.base, "--no-service"], {
      env: { PATH: "/usr/bin:/bin", HOME: paths.home, CONSENS_FILES: paths.files, LANG: "de_DE.UTF-8" },
      timeout: 6000,
    });
    let text = "";
    child.stdout.on("data", bytes => { text += bytes; });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(text) : reject(new Error(text)));
    child.stdin.end(input);
  });
  assert.match(await type("j\n\x03"), /Neuer Ordner/);
  assert.deepEqual(server.left, [`Bearer ${device.token}`]);
  assert.equal(readDevice(paths), null);
  assert.equal(fs.existsSync(paths.pairing), false);
  assert.match(await type("j\n\n"), /Neuer Ordner\./);
  assert.equal(accessOf(paths, readDevice(paths)).most, "own");
});

test("after a hard exit a new run removes the old token and reserved files, never a saved connection", async t => {
  const { spawn } = await import("node:child_process");
  const { paths, server, run } = await setup(t);
  const source = `
    import { pair } from "./connect/pair.mjs";
    import { locate } from "./connect/paths.mjs";
    await pair({ paths: locate(), code: "${CODE}", base: "${server.base}", ask: async () => "yes",
      choose: () => { process.kill(process.pid, "SIGKILL"); } });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
    env: { CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, HOME: paths.home },
  });
  const [code, signal] = await new Promise(resolve => child.on("exit", (...args) => resolve(args)));
  if (process.platform !== "win32") assert.equal(signal, "SIGKILL");
  else assert.notEqual(code, 0);
  assert.equal(readDevice(paths), null);
  server.pages["/connect/pair/inspect"] = () => [404, { code: "used_code" }];
  assert.equal(await run([]), 1);
  assert.deepEqual(server.left, [`Bearer ${device.token}`]);
  assert.equal(fs.existsSync(paths.pairing), false);
  server.pages["/connect/pair/inspect"] = { ...inspected, order: 11 };
  server.pages["/connect/pair"] = { ...device, token: token("c") };
  assert.equal(await run(["yes", ""]), 0);
  assert.deepEqual(server.left, [`Bearer ${device.token}`]);
  assert.equal(readDevice(paths).token, token("c"));
  assert.deepEqual(fs.readdirSync(paths.home).filter(file => /^device\.json\.|^pairing\.json/.test(file)), []);
});

test("the access question renews a provisional registration only while it is open", async t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const calls = [];
  t.mock.timers.enable({ apis: ["setInterval"] });
  await pair({
    paths, code: CODE, ask: async () => "yes",
    request: async (url, { body, headers }) => {
      if (url.endsWith("/inspect")) return Response.json(inspected);
      if (url.endsWith("/pair")) return Response.json(device);
      assert.equal(headers.authorization, `Bearer ${device.token}`);
      calls.push(JSON.parse(body));
      return new Response(null, { status: 204 });
    },
    choose: async () => {
      assert.equal(readDevice(paths), null);
      t.mock.timers.tick(61_000);
      assert.deepEqual(calls, Array(3).fill({ awaiting: "access" }));
      return "own";
    },
  });
  t.mock.timers.tick(90_000);
  assert.deepEqual(calls, [...Array(3).fill({ awaiting: "access" }), {}]);
});

for (const late of ["older", "newer"]) {
  test(`two access questions when the ${late} decision arrives last`, async t => {
    const paths = locate({ CONSENS_HOME: tempDir(t) });
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const seen = [];
    const start = (order, decision) => pair({
      paths, code: CODE, ask: async () => "yes",
      request: async (url, { method, headers }) => {
        if (method === "DELETE") {
          assert.equal(headers.authorization, `Bearer ${token("a")}`);
          return Response.json({});
        }
        if (url.endsWith("/inspect")) return Response.json({ ...inspected, order });
        if (url.endsWith("/pair")) return Response.json({ ...device, token: token(order === 1 ? "a" : "b") });
        assert.equal(headers.authorization, `Bearer ${device.token}`);
        return Response.json({});
      },
      choose: () => { seen.push(order); return decision.promise; },
    });
    const older = start(1, first);
    await until(() => seen.length === 1);
    const newer = start(2, second);
    await until(() => seen.length === 2);
    if (late === "older") {
      second.resolve("own");
      await newer;
      first.resolve("all");
    } else {
      first.resolve("all");
      await older;
      second.resolve("own");
    }
    assert.equal(await older, null);
    assert.equal((await newer).level, "own");
    assert.equal(readDevice(paths).token, device.token);
    assert.equal(fs.existsSync(paths.pairing), false);
  });
}

test("a server from 1.17.17 ignores the extra fields and needs no progress or decline route", async t => {
  const { paths, run, calls } = await setup(t, {
    "/connect/pair/inspect": { account: ACCOUNT },
    "/connect/pair": { device_id: device.device_id, account_key: KEY, token: device.token },
  });
  assert.equal(await run(["n"]), 1);
  assert.equal(await run(["y", ""]), 0);
  assert.equal(accessOf(paths, readDevice(paths)).most, "own");
  assert.deepEqual(calls, []);
});
