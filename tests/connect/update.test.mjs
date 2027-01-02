/** Building, installing and updating the shipped file, with throwaway keys. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";

import { ownName } from "../../connect/listed.mjs";
import { main } from "../../connect/cli.mjs";
import { Slots } from "../../connect/slots.mjs";
import { work } from "../../connect/work.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { listen, tell } from "../../connect/control.mjs";
import { locate, readJson, writeJson } from "../../connect/paths.mjs";
import { RESTART, Updater, newer, supervise, trusted } from "../../connect/update.mjs";
import { RELEASE_KEY } from "../../connect/release-key.mjs";
import { VERSION } from "../../connect/version.mjs";
import { broken, bundle, checkInstallation, describe } from "../../scripts/build_connect.mjs";
import { FakeServer, connected, newChat, question, sleep, tempDir, until, tied } from "./helpers.mjs";

const TOKEN = `cns_dev_${"a".repeat(43)}`;
const posix = { skip: process.platform === "win32", timeout: 90_000 };

function key(dir) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const file = path.join(dir, `${Math.random()}.pem`);
  fs.writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }));
  return { file, key: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") };
}

function shop(manifest, bytes) {
  return { "/static/connect/manifest.json": () => [200, manifest], [`/static/connect/consens-connect-${manifest.version}.mjs`]: () => [200, bytes] };
}

test("the program in static/connect is whole, signed and the version that is announced", () => {
  const { status, stderr } = spawnSync(process.execPath, ["scripts/build_connect.mjs", "--check"], { encoding: "utf8" });
  assert.equal(status, 0, stderr);
  const manifest = JSON.parse(fs.readFileSync("static/connect/manifest.json"));
  assert.ok(trusted(manifest), "Existing installations must be able to verify the shipped version.");
  checkInstallation();
});

test("a program that computers would refuse is found before it is shipped, one that is only older is not", () => {
  const out = tempDir(), bytes = Buffer.from("// an earlier state of connect/\n"), manifest = describe(bytes);
  const put = (more = {}, content = bytes) => {
    fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ ...manifest, ...more }));
    fs.writeFileSync(path.join(out, manifest.file), content);
  };
  const signed = () => true;
  assert.match(broken(out, signed), /cannot be read/);
  put();
  assert.equal(broken(out, signed), "");
  assert.match(broken(out), /signature/);
  put({}, Buffer.concat([bytes, Buffer.from(" ")]));
  assert.match(broken(out, signed), /not the one that was signed/);
  put({ version: "0.0.1" });
  assert.match(broken(out, signed), /version\.mjs says/);
  put({ file: "../x.mjs" });
  assert.match(broken(out, signed), /signature/);
});

test("the desktop bundle starts on its own with the requested version", async () => {
  const cwd = tempDir();
  const file = path.join(cwd, "connect.mjs");
  const bytes = await bundle("99.0.1", { desktop: true });
  assert.ok(bytes.length < (await bundle("99.0.1")).length);
  fs.writeFileSync(file, bytes);
  const { status, stdout, stderr } = spawnSync(process.execPath, [file, "--version"], { cwd, encoding: "utf8" });
  assert.equal(status, 0, stderr);
  assert.equal(stdout.trim(), "99.0.1");
});

test("the shipped file holds no test code and needs no package", async () => {
  const text = String(await bundle());
  assert.ok(!/FakeDriver|FakeServer|tests\/connect/.test(text));
  const imports = [...text.matchAll(/^import .* from "([^"]+)"/gm)].map((match) => match[1]);
  assert.ok(imports.length && imports.every((name) => name.startsWith("node:")), imports.join());
});

test("versions are compared as numbers and only upwards", () => {
  assert.ok(newer("1.0.10", "1.0.9") && newer("2.0.0", "1.9.9"));
  for (const [a, b] of [["1.0.0", "1.0.0"], ["1.0.9", "1.0.10"], ["2", "1.0.0"], ["1.0.0-x", "0.9.0"], [undefined, "1.0.0"]]) assert.ok(!newer(a, b));
});

test("only the pinned key vouches for exactly this file", (t) => {
  const dir = tempDir(t);
  const own = key(dir);
  const bytes = Buffer.from("program");
  const manifest = describe(bytes, "1.0.1", own.file);
  assert.ok(trusted(manifest, own.key));
  assert.ok(!trusted(manifest, key(dir).key));
  assert.ok(!trusted(manifest, ""));
  for (const change of [{ version: "1.0.2" }, { sha256: "0".repeat(64) }, { size: 1 }, { signature: "" }, { signature: 5 }]) assert.ok(!trusted({ ...manifest, ...change }, own.key));
});

test("an update is refused when unsigned, changed, older or recently failed", async (t) => {
  const dir = tempDir(t);
  const own = key(dir);
  const bytes = Buffer.from("program");
  const paths = locate({ CONSENS_HOME: path.join(dir, "home") });
  const attempt = async (manifest, body = bytes) => {
    const server = await FakeServer.open(t, { pages: shop(manifest, body) });
    return new Updater({ paths, base: server.base, key: own.key, version: "1.0.5" }).fetch();
  };
  assert.equal(await attempt(describe(bytes, "1.0.6")), false);
  assert.equal(await attempt(describe(bytes, "1.0.6", key(dir).file)), false);
  assert.equal(await attempt(describe(bytes, "1.0.6", own.file), Buffer.from("PROGRAM")), false);
  assert.equal(await attempt(describe(bytes, "1.0.4", own.file)), false);
  assert.ok(!fs.existsSync(paths.app));
  writeJson(path.join(paths.app, "current.json"), { version: "1.0.5", refused: "1.0.6", refused_at: Date.now() });
  assert.equal(await attempt(describe(bytes, "1.0.6", own.file)), false);
  assert.equal(await attempt(describe(bytes, "1.0.7", own.file)), true);
  assert.equal(fs.readFileSync(path.join(paths.app, "versions", "1.0.7.mjs"), "utf8"), "program");
});

test("an offline or invalid check keeps the last confirmed result and a later check can succeed", async (t) => {
  const dir = tempDir(t);
  const own = key(dir);
  const bytes = Buffer.from("program");
  const paths = locate({ CONSENS_HOME: dir });
  let response = describe(bytes, "1.0.5", own.file);
  const request = async () => {
    if (!response) throw new Error("offline");
    return Response.json(response);
  };
  const updater = new Updater({ paths, base: "https://example.invalid", key: own.key, version: "1.0.5", request });
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  assert.equal(await updater.fetch(), false);
  assert.deepEqual(updater.check, { result: "current", attemptedAt: 1000, confirmedAt: 1000, version: "1.0.5" });
  for (response of [null, describe(bytes, "1.0.6")]) {
    t.mock.timers.tick(1000);
    assert.equal(await updater.fetch(), false);
    assert.deepEqual(updater.check, { result: "failed", attemptedAt: Date.now(), confirmedAt: 1000, version: "1.0.5" });
  }
  response = describe(bytes, "1.0.5", own.file);
  t.mock.timers.tick(1000);
  assert.equal(await updater.fetch(), false);
  assert.deepEqual(updater.check, { result: "current", attemptedAt: 4000, confirmedAt: 4000, version: "1.0.5" });
});

async function staged(t) {
  const dir = tempDir(t);
  const paths = locate({ CONSENS_HOME: dir });
  const own = key(dir);
  const bytes = Buffer.from("new program");
  const manifest = describe(bytes, "1.0.1", own.file);
  const server = await FakeServer.open(t, { pages: shop(manifest, bytes) });
  const old = new Updater({ paths, version: "1.0.0", base: server.base, key: own.key });
  fs.mkdirSync(paths.app);
  fs.writeFileSync(old.launcher, "old program");
  assert.ok(await old.fetch());
  return { paths, old, bytes, manifest, next: new Updater({ paths, version: manifest.version }) };
}

function failOnce(t, when) {
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (!when(to)) return rename(from, to);
    mock.mock.restore();
    throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  });
}

test("the worker reports a welcome over its supervisor channel", { timeout: 30_000 }, async t => {
  const home = tempDir(t);
  const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
  const server = await FakeServer.open(t, { providers: [], pages: { "/connect/profile": () => [200, {}] } });
  connected(paths, { base: server.base, token: TOKEN });
  const entry = path.join(home, "worker.mjs");
  fs.writeFileSync(entry, await bundle());
  const worker = spawn(process.execPath, [entry, "work", "--home", home], {
    stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
    env: { ...process.env, CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files"), HOME: home, USERPROFILE: home },
  });
  const ended = new Promise(resolve => worker.once("exit", resolve));
  t.after(() => { if (worker.exitCode === null) worker.kill(); });
  const messages = [];
  worker.on("message", message => messages.push(message));
  await until(() => messages.length || worker.exitCode !== null, 15_000);
  assert.deepEqual(messages, ["welcome"]);
  await tell(paths, "stop");
  assert.equal(await ended, 0);
});

test("a welcome protects the trial even when the disk has no room for a lock", async t => {
  const { old, next } = await staged(t);
  const write = fs.writeFileSync;
  let blocked = true;
  const full = t.mock.method(fs, "writeFileSync", (file, ...args) => {
    if (blocked && file === next.stateFile + ".lock") throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return write(file, ...args);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const late of [false, true]) {
    const child = Promise.withResolvers();
    let welcome;
    const stop = t.mock.fn(() => child.resolve(1));
    const result = supervise({ updater: old, trialTime: 50, start(version, connected) {
      assert.equal(version, next.version);
      welcome = connected;
      return { ended: child.promise, stop };
    } });
    if (late) {
      t.mock.timers.tick(50);
      await new Promise(resolve => setImmediate(resolve));
    }
    welcome();
    assert.equal(next.settle(), false);
    blocked = false;
    t.mock.timers.tick(100);
    blocked = true;
    await new Promise(resolve => setImmediate(resolve));
    child.resolve(0);
    assert.equal(await result, 0);
    assert.equal(stop.mock.callCount(), 0);
    assert.ok(old.state.trial);
  }
  full.mock.restore();
  assert.ok(next.settle());
  assert.ok(!old.state.trial);
});

test("a failed forced upgrade preserves the unfinished launcher replacement on fallback", async t => {
  const { paths, next, bytes } = await staged(t);
  failOnce(t, file => file === next.launcher);
  assert.equal(next.settle(), false);
  assert.ok(next.state.pending);
  const own = key(paths.home);
  const upgrade = Buffer.from("forced upgrade");
  const server = await FakeServer.open(t, { pages: shop(describe(upgrade, "1.0.2", own.file), upgrade) });
  const forced = new Updater({ paths, base: server.base, key: own.key, version: next.version });
  assert.ok(await forced.fetch());
  assert.ok(forced.back({ version: "1.0.2" }));
  assert.ok(next.state.pending);
  assert.ok(next.settle());
  assert.ok(fs.readFileSync(next.launcher).equals(bytes));
  assert.equal(next.state.refused, "1.0.2");
  assert.equal(await forced.fetch(), false);
});

test("a full disk during launcher replacement leaves a retryable welcome, including after a restart", async (t) => {
  const { paths, old, bytes, manifest, next } = await staged(t);
  const obsolete = next.file("0.9.9");
  fs.writeFileSync(obsolete, "obsolete");
  failOnce(t, (file) => file === next.launcher);
  assert.equal(next.settle(), false);
  assert.equal(old.state.pending, true);
  assert.equal(fs.readFileSync(old.launcher, "utf8"), "old program");
  assert.ok(fs.readFileSync(next.file(next.version)).equals(bytes));
  assert.ok(fs.existsSync(obsolete));
  const started = [];
  await supervise({ updater: old, start(version) {
    started.push(version);
    const restarted = new Updater({ paths, version });
    assert.ok(restarted.settle());
    assert.ok(restarted.settle());
    return { ended: Promise.resolve(0) };
  } });
  assert.deepEqual(started, [next.version]);
  assert.ok(fs.readFileSync(old.launcher).equals(bytes));
  assert.deepEqual(old.state, { version: next.version, previous: old.version, sha256: manifest.sha256 });
  assert.ok(!fs.existsSync(obsolete));
});

test("after a failed final state write the complete launcher can restore the missing version", async (t) => {
  const { next, old, bytes } = await staged(t);
  failOnce(t, (file) => file === next.stateFile && fs.readFileSync(next.launcher).equals(bytes));
  assert.equal(next.settle(), false);
  assert.equal(old.state.pending, true);
  assert.equal(old.back(), false);
  fs.unlinkSync(next.file(next.version));
  await supervise({ updater: old, start(version) {
    assert.equal(version, null);
    assert.ok(next.settle());
    return { ended: Promise.resolve(0) };
  } });
  assert.ok(!old.state.pending);
  assert.ok(fs.readFileSync(next.file(next.version)).equals(bytes));
});

test("a partial trial is never started or copied, even after a welcome", async (t) => {
  for (const welcomed of [false, true]) {
    const { old, next } = await staged(t);
    if (welcomed) {
      failOnce(t, (file) => file === next.launcher);
      assert.equal(next.settle(), false);
    }
    fs.writeFileSync(next.file(next.version), "new");
    assert.equal(next.settle(), false);
    assert.equal(fs.readFileSync(old.launcher, "utf8"), "old program");
    const started = [];
    await supervise({ updater: old, start(version) {
      started.push(version);
      return { ended: Promise.resolve(0) };
    } });
    assert.deepEqual(started, [welcomed ? old.version : null]);
    assert.equal(old.state.version, old.version);
    assert.equal(old.state.refused, next.version);
  }
});

test("the supervisor refuses a partial fallback as well", async (t) => {
  const { old, next } = await staged(t);
  fs.unlinkSync(next.file(next.version));
  fs.writeFileSync(old.launcher, "old");
  assert.equal(await supervise({ updater: old, start: () => assert.fail("incomplete launcher") }), 1);
});

test("a welcome retries the failed replacement without needing to reconnect", { timeout: 30_000 }, async (t) => {
  const home = tempDir(t);
  const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
  const server = await FakeServer.open(t);
  connected(paths, { base: server.base });
  const updater = new Updater({ paths });
  fs.mkdirSync(path.dirname(updater.file(VERSION)), { recursive: true });
  fs.writeFileSync(updater.launcher, "old");
  fs.writeFileSync(updater.file(VERSION), "new");
  writeJson(updater.stateFile, { version: VERSION, previous: "1.0.0", trial: true });
  failOnce(t, (file) => file === updater.launcher);
  const drivers = { claude: new FakeDriver("claude"), chatgpt: new FakeDriver("chatgpt") };
  const ended = work({ paths, entry: updater.file(VERSION), drivers, pause: 20 });
  try {
    await until(() => updater.state.sha256 && !updater.state.pending);
    assert.ok(fs.readFileSync(paths.log, "utf8").includes("update_pending"));
    assert.equal(fs.readFileSync(updater.launcher, "utf8"), "new");
    assert.equal(server.lines, 1);
  } finally {
    await tell(paths, "stop");
    assert.equal(await ended, 0);
  }
});

test("a welcome also reconciles an older installation marked complete with the old launcher", (t) => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const next = new Updater({ paths, version: "1.0.1" });
  writeJson(next.stateFile, { version: next.version, previous: "1.0.0" });
  fs.mkdirSync(path.dirname(next.file(next.version)));
  fs.writeFileSync(next.file(next.version), "new");
  fs.writeFileSync(next.launcher, "old");
  assert.ok(next.settle());
  assert.equal(fs.readFileSync(next.launcher, "utf8"), "new");
  assert.ok(next.state.sha256);
});

test("a new version that ends or stays silent gives way to the old one", async (t) => {
  for (const kind of ["crash", "silent", "good"]) {
    const paths = locate({ CONSENS_HOME: path.join(tempDir(t), kind) });
    const updater = new Updater({ paths, version: "1.0.0" });
    fs.mkdirSync(path.join(paths.app, "versions"), { recursive: true });
    fs.writeFileSync(updater.file("1.0.1"), "new");
    const started = [];
    const start = (version) => {
      started.push(version);
      if (started.length === 1) {
        writeJson(updater.stateFile, { version: "1.0.1", previous: "1.0.0", trial: true });
        return { ended: Promise.resolve(RESTART), stop: () => {} };
      }
      if (started.length === 3) return { ended: Promise.resolve(0), stop: () => {} };
      if (kind === "crash") return { ended: Promise.resolve(1), stop: () => {} };
      let stop;
      const ended = new Promise((resolve) => { stop = () => resolve(null); });
      if (kind === "good") {
        new Updater({ paths, version: "1.0.1" }).settle();
        setTimeout(stop, 60);
      }
      return { ended, stop };
    };
    const code = await supervise({ updater, start, trialTime: 30 });
    if (kind === "good") {
      assert.deepEqual([started, code], [[null, "1.0.1"], null]);
      assert.equal(fs.readFileSync(path.join(paths.app, "consens-connect.mjs"), "utf8"), "new");
    } else {
      assert.deepEqual([started, code], [[null, "1.0.1", null], 0], kind);
      assert.equal(updater.state.refused, "1.0.1");
    }
  }
});

test("status distinguishes the failed attempt from the last successful check", async (t) => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  connected(paths);
  const update = { result: "failed", attemptedAt: 2000, confirmedAt: 1000, version: "1.0.5" };
  const door = await listen(paths, { status: () => ({ update, providers: {} }) });
  t.after(() => door.close());
  const lines = [];
  await main(["status", "--home", paths.home], { env: { LANG: "de" }, print: (line) => lines.push(line) });
  assert.match(lines[1], /fehlgeschlagen.*00:00:02/);
  assert.match(lines[2], /Letzte erfolgreiche Prüfung.*00:00:01.*1\.0\.5/);
});

test("an answer begun during a download finishes even when a queued request is stopped", { timeout: 30_000 }, async (t) => {
  const dir = tempDir(t);
  const paths = locate({ CONSENS_HOME: dir, CONSENS_FILES: path.join(dir, "files") });
  const own = key(dir);
  const version = "99.0.1";
  const bytes = Buffer.from("new program");
  const server = await FakeServer.open(t, { pages: shop(describe(bytes, version, own.file), bytes), providers: ["claude"] });
  connected(paths, { base: server.base });
  const download = Promise.withResolvers();
  const page = server.page.bind(server);
  const file = `/static/connect/consens-connect-${version}.mjs`;
  t.mock.method(server, "page", async (request, response) => {
    if (request.url === file) await download.promise;
    return page(request, response);
  });
  const claude = new FakeDriver("claude");
  t.mock.method(claude, "open");
  t.mock.method(Slots.prototype, "left", (running) => running ? 0 : 1);
  const ended = work({ paths, entry: "x", drivers: { claude, chatgpt: new FakeDriver("chatgpt") }, updateKey: own.key, pause: 20 });
  t.after(async () => { download.resolve(); await tell(paths, "stop"); });
  await until(() => server.said.some((message) => message.t === "providers"));
  const chat = await newChat(server);
  const waiting = question(await newChat(server), "wait");
  server.welcome({ version });
  await until(() => server.page.mock.calls.some(({ arguments: [request] }) => request.url === file));
  const answer = server.request("POST", "/agent", question(chat, "hush"));
  await until(() => answer.text().includes("Hello"));
  const live = await tell(paths, "status");
  assert.equal(live.busy, true);
  assert.deepEqual([live.holding.answers, live.holding.projects, live.holding.viewing], [1, [], false]);
  assert.deepEqual(await tell(paths, "stop " + JSON.stringify({ pid: live.pid, idle: true })), { error: "busy" });
  assert.deepEqual(await tell(paths, "stop " + JSON.stringify({ pid: live.pid + 1 })), { error: "over" });
  const queued = server.request("POST", "/agent", waiting);
  await until(() => queued.text().includes("queued"));
  download.resolve();
  await until(async () => (await tell(paths, "status"))?.update.result === "ready");
  await server.ask("POST", `/agent/chats/${waiting.chat_id}/requests/${waiting.client_request_id}/stop`, {});
  assert.equal((await queued.finish()).frames.at(-1).data.code, "cancelled");
  server.welcome({ version });
  assert.equal((await tell(paths, "status")).update.result, "ready");
  const sessions = await Promise.all(claude.open.mock.calls.map((call) => call.result));
  sessions.find((session) => session.id === claude.log[0].id).hurried = true;
  assert.equal((await answer.finish()).frames.at(-1).type, "final");
  assert.equal(await ended, RESTART);
  assert.equal(claude.log.length, 1);
  assert.equal(server.asked.filter((address) => address === file).length, 1);
  assert.equal(readJson(path.join(paths.app, "current.json")).trial, true);
});

function installed(t, base, pinnedKey) {
  const installer = path.join(tempDir(t), "install.sh");
  fs.writeFileSync(installer, fs.readFileSync("connect/install.sh", "utf8").replace(RELEASE_KEY, pinnedKey));
  const dir = tempDir(t);
  const paths = locate({ CONSENS_HOME: path.join(dir, ".consens"), CONSENS_FILES: path.join(dir, "consens") });
  // Stands in for the pinned Node, which is too large to download in a test.
  fs.mkdirSync(path.join(paths.home, "node", "bin"), { recursive: true });
  const pinned = /node_version=(\S+)/.exec(fs.readFileSync("connect/install.sh", "utf8"))[1];
  fs.writeFileSync(path.join(paths.home, "node", "bin", "node"), `#!/bin/sh\n[ "$1" = --version ] && { echo v${pinned}; exit; }\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const env = { SSH_CONNECTION: "test", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: dir, CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, LANG: "de_DE.UTF-8", CONSENS_BASE: base };
  const install = (...args) => new Promise((resolve) => {
    const child = spawn("/bin/sh", [installer, ...args], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { text += chunk; });
    child.on("close", (code) => resolve({ code, text }));
  });
  return { paths, env, install };
}

test("the install script checks the program and changes nothing when it is damaged", posix, async (t) => {
  const bytes = await bundle();
  const own = key(tempDir(t));
  const pages = shop(describe(bytes, VERSION, own.file), bytes);
  const server = await FakeServer.open(t, { pages });
  const { paths, install } = installed(t, server.base, own.key);
  // Without a terminal nobody can say yes, so it ends at the question.
  const first = await install("K7QXM-3PRTA");
  assert.match(first.text, /consens wird eingerichtet/);
  assert.equal(first.code, 1);
  assert.ok(fs.readFileSync(path.join(paths.app, "consens-connect.mjs")).equals(bytes));
  assert.ok(!fs.existsSync(paths.device));
  assert.equal(fs.statSync(paths.home).mode & 0o777, 0o700);
  const node = path.join(paths.home, "node", "bin", "node");
  const named = path.join(path.dirname(node), "consens");
  assert.equal(fs.existsSync(named), process.platform === "darwin");
  if (process.platform === "darwin") {
    assert.ok(fs.readFileSync(named).equals(fs.readFileSync(node)));
    assert.ok(fs.statSync(named).mode & 0o100);
    assert.equal(ownName(node), named);
  }
  const unsigned = describe(Buffer.from("process.exit(0)"));
  Object.assign(pages, shop(unsigned, Buffer.from("process.exit(0)")));
  assert.match((await install()).text, /Signatur.*Es wurde nichts verändert/);
  assert.ok(fs.readFileSync(path.join(paths.app, "consens-connect.mjs")).equals(bytes));
  Object.assign(pages, shop(describe(bytes, VERSION, own.file), bytes));
  pages[`/static/connect/consens-connect-${VERSION}.mjs`] = () => [200, Buffer.concat([bytes, Buffer.from("//")])];
  const second = await install("K7QXM-3PRTA");
  assert.match(second.text, /Es wurde nichts verändert/);
  assert.ok(fs.readFileSync(path.join(paths.app, "consens-connect.mjs")).equals(bytes));
  pages["/static/connect/manifest.json"] = () => [200, { ...describe(bytes), file: "../../etc/x.mjs" }];
  assert.match((await install()).text, /nichts verändert/);
  assert.deepEqual(fs.readdirSync(paths.home).filter((name) => name.startsWith("install.")), []);
});

test("the running program replaces itself, and comes back when the new one never arrives", posix, async (t) => {
  const own = key(tempDir(t));
  const withKey = (bytes) => Buffer.from(String(bytes).replace(/RELEASE_KEY = "[^"]*"/, `RELEASE_KEY = "${own.key}"`));
  const [now, next, broken] = [withKey(await bundle()), withKey(await bundle("99.0.1")), Buffer.from("process.exit(1);")];
  const pages = { ...shop(describe(now, VERSION, own.file), now), "/connect/profile": () => [200, {}] };
  const server = await FakeServer.open(t, { pages, providers: [] });
  const { paths, env, install } = installed(t, server.base, own.key);
  await install("K7QXM-3PRTA");
  writeJson(paths.device, { id: "d", token: TOKEN, account: "a@example.com", key: "c0".repeat(12), base: server.base, name: "Test" });
  const running = tied(t, path.join(paths.home, "bin", "consens-connect"), ["run"], { env });
  const ended = new Promise((resolve) => { running.once("exit", resolve); });
  const version = async () => { const live = await tell(paths, "status"); return live?.online && live.version; };
  await until(async () => await version() === VERSION, 15_000);

  Object.assign(pages, shop(describe(next, "99.0.1", own.file), next));
  server.welcome({ version: "99.0.1" });
  await until(async () => await version() === "99.0.1", 15_000);
  await until(() => {
    const state = readJson(path.join(paths.app, "current.json"));
    return !state.trial && !state.pending;
  });
  assert.ok(fs.readFileSync(path.join(paths.app, "consens-connect.mjs")).equals(next));

  Object.assign(pages, shop(describe(broken, "99.0.2", own.file), broken));
  server.welcome({ version: "99.0.2" });
  await until(() => readJson(path.join(paths.app, "current.json")).refused === "99.0.2", 15_000);
  await until(async () => await version() === "99.0.1", 15_000);
  await sleep(300);
  assert.equal(await version(), "99.0.1");
  // A normal end stays an end: the service only brings back what crashed.
  running.kill("SIGTERM");
  assert.equal(await ended, 0);
  assert.equal(await tell(paths, "status"), null);
});

test("the replacement worker reports the failed trial even before checking for another update", async t => {
  const { paths, old, next } = await staged(t);
  old.back();
  const fallback = new Updater({ paths, base: old.base, version: old.version, key: old.key });
  assert.equal(fallback.check.result, "rolled_back");
  assert.equal(fallback.check.rolledBackFrom, next.version);
  assert.equal(fallback.check.rolledBackAt, old.state.refused_at);
  assert.equal(await fallback.fetch(), false);
  assert.equal(fallback.check.result, "rolled_back");
  assert.equal(fallback.check.version, next.version);
});

test("a full disk recording the crash cannot keep the last verified program from starting", async t => {
  const { old, next } = await staged(t);
  failOnce(t, file => file === old.stateFile);
  const started = [];
  assert.equal(await supervise({ updater: old, start(version) {
    started.push(version);
    return { ended: Promise.resolve(version ? 1 : 0) };
  } }), 0);
  assert.deepEqual(started, [next.version, null]);
});

test("a locked trial and a synchronous spawn error both leave the verified launcher running", async t => {
  for (const kind of ["locked", "spawn"]) {
    const { old, next } = await staged(t);
    const read = fs.readFileSync;
    const mock = t.mock.method(fs, "readFileSync", (file, ...args) => {
      if (kind === "locked" && file === next.file(next.version)) throw Object.assign(new Error(), { code: "EBUSY" });
      return read(file, ...args);
    });
    let fallback = false;
    assert.equal(await supervise({ updater: old, start(version) {
      if (version) throw Object.assign(new Error(), { code: "EACCES" });
      fallback = true;
      return { ended: Promise.resolve(0) };
    } }), 0);
    mock.mock.restore();
    assert.ok(fallback);
    assert.equal(old.state.refused, next.version);
  }
});

test("a broken candidate requesting its own restart cannot loop forever", async t => {
  const { old, next } = await staged(t);
  const started = [];
  await supervise({ updater: old, start(version) {
    started.push(version);
    return { ended: Promise.resolve(version && started.length < 3 ? RESTART : 0) };
  } });
  assert.deepEqual(started, [next.version, null]);
});

test("even when the disk stays full, a previous worker sees the refused trial and will not fetch it again", async t => {
  const { paths, old, next } = await staged(t);
  const lock = t.mock.method(fs, "writeFileSync", () => { throw Object.assign(new Error(), { code: "ENOSPC" }); });
  const result = await supervise({ updater: old, start(version) {
    if (version) return { ended: Promise.resolve(1) };
    const restored = new Updater({ paths, base: old.base, version: old.version, key: old.key });
    assert.equal(restored.check.rolledBackFrom, next.version);
    assert.equal(restored.check.result, "rolled_back");
    return { ended: Promise.resolve(0) };
  } });
  lock.mock.restore();
  assert.equal(result, 0);
});

test("an existing connection survives the installer, even with a release without a repair command", posix, async t => {
  const own = key(tempDir(t));
  const bytes = Buffer.from(`
    if (process.argv[2] === "--version") console.log("${VERSION}");
    else if (process.argv[2] === "repair") { console.log("help text"); process.exit(2); }
    else if (process.argv[2] === "status") console.log("still running");
    else process.exit(3);
  `);
  const server = await FakeServer.open(t, { pages: shop(describe(bytes, VERSION, own.file), bytes) });
  const { paths, install } = installed(t, server.base, own.key);
  connected(paths);
  const device = fs.readFileSync(paths.device);
  const result = await install("K7QXM-3PRTA");
  assert.equal(result.code, 0, result.text);
  assert.match(result.text, /still running/);
  assert.doesNotMatch(result.text, /help text/);
  assert.deepEqual(fs.readFileSync(paths.device), device);
});

test("a silent trial with no space left gets a last chance for a welcome, then the verified worker resumes", async t => {
  const { old, next } = await staged(t);
  const started = [];
  const child = Promise.withResolvers();
  const lock = t.mock.method(fs, "writeFileSync", () => { throw Object.assign(new Error(), { code: "ENOSPC" }); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = supervise({ updater: old, trialTime: 50, start(version) {
    started.push(version);
    return version ? { ended: child.promise, stop: () => child.resolve(1) } : { ended: Promise.resolve(0) };
  } });
  t.mock.timers.tick(50);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, [next.version]);
  t.mock.timers.tick(50);
  await new Promise(resolve => setImmediate(resolve));
  lock.mock.restore();
  assert.deepEqual(started, [next.version, null]);
  assert.equal(await result, 0);
});

for (const phase of ["trial", "pending"]) {
  test("a crashed " + phase + " after welcome gives way to the verified predecessor", async t => {
    const { old, next } = await staged(t);
    if (phase === "pending") {
      failOnce(t, file => file === next.launcher);
      assert.equal(next.settle(), false);
    }
    const starts = [];
    const result = await supervise({ updater: old, start(version, welcome) {
      starts.push(version);
      assert.ok(starts.length <= 3);
      welcome();
      return { ended: Promise.resolve(version === next.version ? 1 : 0) };
    } });
    assert.equal(result, 0);
    assert.deepEqual(starts, [next.version, phase === "pending" ? old.version : null]);
    assert.equal(old.state.refused, next.version);
  });

  test("a second supervisor leaves the " + phase + " untouched", async t => {
    const { old, next } = await staged(t);
    if (phase === "pending") {
      failOnce(t, file => file === next.launcher);
      assert.equal(next.settle(), false);
    }
    const before = fs.readFileSync(old.stateFile);
    assert.equal(await supervise({ updater: old, start(version) {
      assert.equal(version, next.version);
      return { ended: Promise.resolve(3) };
    } }), 3);
    assert.deepEqual(fs.readFileSync(old.stateFile), before);
  });
}

test("a crash after the launcher rename still has a verified predecessor", async t => {
  const { old, next } = await staged(t);
  failOnce(t, file => file === next.stateFile && fs.readFileSync(next.launcher, "utf8") === "new program");
  assert.equal(next.settle(), false);
  assert.ok(old.state.pending);
  const started = [];
  assert.equal(await supervise({ updater: old, start(version) {
    started.push(version);
    return { ended: Promise.resolve(version === old.version ? 0 : 1) };
  } }), 0);
  assert.deepEqual(started, [next.version, old.version]);
  assert.equal(fs.readFileSync(old.launcher, "utf8"), "old program");
});

test("release check uses both installer guards and the access saved by the bundled CLI", async () => {
  const out = tempDir();
  const own = key(out);
  const trusts = manifest => trusted(manifest, own.key);
  const install = name => path.join(out, "install." + name);
  for (const ext of ["ps1", "sh"]) fs.writeFileSync(install(ext), fs.readFileSync("connect/install." + ext, "utf8").replace(RELEASE_KEY, own.key));
  const publish = bytes => {
    const manifest = describe(bytes, VERSION, own.file);
    writeJson(path.join(out, "manifest.json"), manifest);
    fs.writeFileSync(path.join(out, manifest.file), bytes);
  };
  const bytes = await bundle();
  publish(bytes);
  assert.throws(() => checkInstallation(out, trusts, { version: VERSION, sha256: "0".repeat(64) }), /higher version/);
  const previous = { version: "0.0.1" };
  checkInstallation(out, trusts, previous);
  const unsafe = String(bytes).replace(/(answer\.trim\(\) === "2" \? "folder" : )"own"/, '$1"all"');
  assert.ok(unsafe !== String(bytes));
  publish(Buffer.from(unsafe));
  assert.throws(() => checkInstallation(out, trusts, previous), /Enter must grant only New folder/);
  publish(bytes);
  fs.writeFileSync(install("ps1"), fs.readFileSync(install("ps1"), "utf8").replace(own.key, RELEASE_KEY));
  assert.throws(() => checkInstallation(out, trusts, previous), /signature checks differ/);
});

for (const v of ["1.17.13", "1.17.17"]) {
  const file = "static/connect/consens-connect-" + v + ".mjs";
  test("the " + v + " supervisor can return to the verified launcher after an incomplete first update", { skip: !fs.existsSync(file) }, async t => {
    const dir = tempDir(t), paths = locate({ CONSENS_HOME: dir });
    const packaged = path.join(dir, "distribution.mjs");
    fs.writeFileSync(packaged, fs.readFileSync(file, "utf8") + "\nexport { supervise, Updater };");
    const legacy = await import((await import("node:url")).pathToFileURL(packaged).href);
    const old = new legacy.Updater({ paths });
    const next = new Updater({ paths, version: "2.0.0" });
    const bytes = Buffer.from("candidate");
    fs.mkdirSync(path.dirname(next.file(next.version)), { recursive: true });
    fs.copyFileSync(file, next.launcher);
    fs.writeFileSync(next.file(next.version), bytes);
    writeJson(next.stateFile, { version: next.version, previous: v, trial: true,
      sha256: describe(bytes).sha256, previousSha256: describe(fs.readFileSync(file)).sha256 });
    const starts = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = await legacy.supervise({ updater: old, start(version, connected) {
        starts.push(version);
        if (version === v) return { ended: Promise.resolve(0) };
        connected();
        failOnce(t, file => file === next.launcher);
        assert.equal(next.settle(), false);
        return { ended: Promise.resolve(1) };
      } });
      if (!code) break;
    }
    assert.deepEqual(starts, [next.version, v]);
    assert.equal(next.state.refused, next.version);
  });
}

test("the builder keeps the previous manifest's download through repeated builds", t => {
  const dir = tempDir(t), own = key(dir);
  const out = path.join(dir, "static", "connect");
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.mkdirSync(path.join(dir, "connect"));
  fs.symlinkSync(path.resolve("node_modules"), path.join(dir, "scripts", "node_modules"), "junction");
  for (const file of ["scripts/build_connect.mjs", "connect/update.mjs", "connect/log.mjs", "connect/paths.mjs"]) {
    fs.copyFileSync(file, path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, "scripts", "connect-release.json"), '{"version":"0.0.0"}');
  fs.writeFileSync(path.join(dir, "connect", "release-key.mjs"), `export const RELEASE_KEY = "${own.key}";`);
  fs.writeFileSync(path.join(dir, "connect", "cli.mjs"), 'import { VERSION } from "./version.mjs"; console.log(VERSION);');
  const installers = ["install.sh", "install.ps1"];
  for (const file of installers) fs.copyFileSync(path.join("connect", file), path.join(dir, "connect", file));
  const build = version => {
    fs.writeFileSync(path.join(dir, "connect", "version.mjs"), `export const VERSION = "${version}";`);
    const result = spawnSync(process.execPath, ["scripts/build_connect.mjs"], {
      cwd: dir, env: { ...process.env, CONSENS_CONNECT_SIGNING_KEY: own.file }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json")));
    assert.equal(manifest.version, version);
    assert.ok(trusted(manifest, own.key));
    for (const file of installers) {
      assert.deepEqual(fs.readFileSync(path.join(out, file)), fs.readFileSync(path.join(dir, "connect", file)));
    }
    return manifest;
  };
  const first = build("0.0.1"), second = build("0.0.2");
  const check = manifest => {
    assert.deepEqual(describe(fs.readFileSync(path.join(out, manifest.file)), manifest.version, own.file), manifest);
  };
  check(first);
  assert.deepEqual(build("0.0.2"), second);
  check(first);
  const third = build("0.0.3");
  check(second);
  check(third);
  assert.ok(!fs.existsSync(path.join(out, first.file)));
});
