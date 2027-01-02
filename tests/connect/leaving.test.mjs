/** What is taken away, by whom, and what a full disk must not keep from ending. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { once } from "node:events";

import { listen, tell } from "../../connect/control.mjs";
import { Desktop } from "../../connect/desktop.mjs";
import { forgetToken, pair, readDevice, release, wasRevoked } from "../../connect/pair.mjs";
import { locate, readJson, writeJson } from "../../connect/paths.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ChatGPTAccount, PLAN_SCOPE } from "../../connect/providers/siwc.mjs";
import { Running } from "../../connect/running.mjs";
import { Service } from "../../connect/service.mjs";
import { uninstall } from "../../connect/uninstall.mjs";
import { RESTART, Updater } from "../../connect/update.mjs";
import { widenPath, work } from "../../connect/work.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { FakeServer, computer, fullDisk, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const KEY = "c0".repeat(12);
const TOKEN = `cns_dev_${"a".repeat(43)}`;
const DEVICE = { id: "d", token: TOKEN, account: "someone@example.com", key: KEY, name: "Test" };
const drivers = () => ({ claude: new FakeDriver("claude"), chatgpt: new FakeDriver("chatgpt") });
const nobody = { account: { record: () => null }, claude: { forget() {} } };

test("removing one installation leaves another one's service running", async (t) => {
  for (const platform of ["darwin", "linux", "win32"]) {
    const home = tempDir(t);
    const calls = [];
    const at = (dir) => new Service({
      paths: locate({ CONSENS_HOME: path.join(home, dir) }), command: ["node", "x", "run"], home, platform, uid: 1,
      execute: async (program, args) => {
        calls.push([program, ...args].join(" "));
        return { code: 0, stdout: args.includes("/Query") ? fs.readFileSync(at(dir).file, "utf16le") : "" };
      },
    });
    for (const dir of ["one", "two"]) fs.mkdirSync(path.join(home, dir));
    await at("two").install();
    await at("one").install();
    calls.length = 0;
    assert.deepEqual([at("one").ours(), at("two").ours()], [true, false], platform);
    await uninstall({ ...nobody, paths: locate({ CONSENS_HOME: path.join(home, "two") }), service: at("two"), chats: false });
    assert.deepEqual(calls, []);
    assert.ok(at("one").ours());
    await uninstall({ ...nobody, paths: locate({ CONSENS_HOME: path.join(home, "one") }), service: at("one"), chats: false });
    assert.ok(calls.length && !at("one").installed());
  }
});

test("Windows can release the runtime after the service has disappeared", async t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const dir = path.join(paths.home, "node");
  const runtime = path.join(dir, "node.exe");
  fs.mkdirSync(dir);
  fs.writeFileSync(runtime, "test");
  const remove = fs.rmSync;
  let locked = true;
  t.mock.method(fs, "rmSync", (target, options) => {
    if (target === dir && locked) {
      locked = false;
      throw Object.assign(new Error("still in use"), { code: "EBUSY" });
    }
    return remove(target, options);
  });
  const deferred = t.mock.fn(() => ({ unref() {} }));
  await uninstall({ ...nobody, paths, service: { ours: () => false }, platform: "win32", start: deferred, chats: false });
  assert.equal(locked, false);
  assert.equal(fs.existsSync(runtime), false);
  assert.equal(deferred.mock.callCount(), 0);
});

test("removing the program takes its own names only", async (t) => {
  const home = tempDir(t);
  const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
  const own = ["app", "node", "programs", "chatgpt", "device.json", "settings.json", "status.json", "connect.log", "connect.log.1", "device.json.12.0a1b2c3d", "status.json.4711.ffffffff"];
  const others = [
    "browser", "files", "install.sh", "install.md", "app.backup", "accounts.bak", "programs.mine", "tmp.x", "node_modules", "notes.txt",
    "device.json.bak", "device.json.12.ab", "app.12.0a1b2c3d.old", "connect.log.2", "connect.sock.old", "connect.log.gz",
  ];
  for (const name of [...own, ...others]) {
    fs.mkdirSync(path.join(home, name));
    fs.writeFileSync(path.join(home, name, "f"), "x");
  }
  fs.mkdirSync(path.join(home, "bin"));
  for (const name of ["consens-connect", "mine"]) fs.writeFileSync(path.join(home, "bin", name), "");
  fs.mkdirSync(path.join(paths.accounts, "a", "chats"), { recursive: true });
  const service = { ours: () => false, remove: async () => {} };
  await uninstall({ ...nobody, paths, service, chats: false });
  assert.deepEqual(fs.readdirSync(home).sort(), [...others, "accounts", "bin"].sort());
  assert.deepEqual(fs.readdirSync(path.join(home, "bin")), ["mine"]);
  await uninstall({ ...nobody, paths, service, chats: true });
  assert.deepEqual(fs.readdirSync(home).sort(), [...others, "bin"].sort());
});

/** OpenAI's side of a rotating token: each one works once. */
function rotating(t) {
  const sent = [];
  let valid = "r0";
  const account = (dir) => new ChatGPTAccount(dir, {
    endpoints: { token: "t", issuer: "https://i", resource: "r" },
    fetch: async (_url, { body }) => {
      sent.push(body.get("refresh_token"));
      if (sent.at(-1) !== valid) return new Response('{"error":"invalid_grant"}', { status: 400 });
      valid = `r${sent.length}`;
      account.meanwhile?.();
      return Response.json({ access_token: `a${sent.length}`, refresh_token: valid, expires_in: 60, scope: PLAN_SCOPE });
    },
  });
  const dir = tempDir(t);
  const one = account(dir);
  one.save({ client_id: "c", refresh_token: "r0", access_token: "a0", scopes: [PLAN_SCOPE], expires_at: Math.floor(Date.now() / 1000) + 120 });
  return { sent, account, dir, one };
}

test("without room for the new token the old one is not spent", async (t) => {
  const { sent, one, dir } = rotating(t);
  const free = fullDisk(t);
  assert.equal(await one.accessToken(), "a0");
  assert.deepEqual(sent, []);
  free();
  one.save({ ...one.record(), expires_at: 0 });
  const again = fullDisk(t);
  await assert.rejects(one.accessToken(), { code: "disk_full" });
  assert.deepEqual([sent, one.status().state], [[], "ready"]);
  again();
  assert.equal(await one.accessToken(), "a1");
  assert.deepEqual(sent, ["r0"]);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => !/^([0-9a-f]{16}|active)\.json$/.test(name)), []);
});

test("a disk that fills up during the renewal costs neither token", async (t) => {
  const { sent, account, dir, one } = rotating(t);
  let free;
  account.meanwhile = () => { free = fullDisk(t); };
  assert.equal(await one.accessToken(), "a1");
  // Another program of ours, for example the one Codex asks, reads the new one as well.
  assert.equal(account(dir).record().refresh_token, "r1");
  assert.equal(await account(dir).accessToken(), "a1");
  free();
  account.meanwhile = null;
  assert.equal(await account(dir).accessToken(), "a2");
  assert.equal(await one.accessToken(), "a3");
  assert.deepEqual(sent, ["r0", "r1", "r2"]);
});

test("a new token the disk refuses altogether stays in memory until it is written", async (t) => {
  const { sent, account, dir, one } = rotating(t);
  const { writeSync } = fs;
  t.after(() => { fs.writeSync = writeSync; });
  let free;
  account.meanwhile = () => {
    free = fullDisk(t);
    fs.writeSync = () => { throw Object.assign(new Error("io"), { code: "EIO" }); };
  };
  assert.equal(await one.accessToken(), "a1");
  assert.equal(await one.accessToken(), "a1");
  assert.deepEqual([sent, one.record().refresh_token], [["r0"], "r1"]);
  free();
  fs.writeSync = writeSync;
  account.meanwhile = null;
  assert.equal(await one.accessToken(), "a2");
  assert.equal(account(dir).record().refresh_token, "r2");
  assert.deepEqual(sent, ["r0", "r1"]);
});

test("signing out holds on a full disk, also after a restart", async (t) => {
  const { account, dir, one } = rotating(t);
  fullDisk(t);
  await one.signOut({ attempts: 1 });
  assert.equal(one.status().state, "signed_out");
  assert.equal(account(dir).status().state, "signed_out");
  const kept = fs.readdirSync(dir, { recursive: true }).map((name) => path.join(dir, name)).filter((name) => fs.statSync(name).isFile());
  assert.ok(!kept.some((name) => fs.readFileSync(name, "utf8").includes("r0")));
});

test("a new start on a full disk waits for room, touches nothing until then and goes on by itself", posix, async (t) => {
  const line = await FakeServer.open(t);
  const home = tempDir(t);
  const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
  writeJson(paths.device, { ...DEVICE, base: line.base });
  let ended;
  const run = () => { ended = work({ paths, entry: "x", drivers: drivers(), again: 20 }); };
  const up = (lines) => until(() => line.lines === lines && line.said.filter((message) => message.t === "providers").length);
  run();
  await up(1);
  const chat = await newChat(line);
  await line.ask("POST", "/agent", question(chat, "hi"));
  await tell(paths, "stop");
  assert.equal(await ended, 0);

  const free = fullDisk(t);
  // Measured on a full APFS image: a socket is a new file, too.
  const { listen: real } = net.Server.prototype;
  t.after(() => { net.Server.prototype.listen = real; });
  net.Server.prototype.listen = function refuse() {
    setImmediate(() => this.emit("error", Object.assign(new Error("no space"), { code: "ENOSPC" })));
    return this;
  };
  line.said.length = 0;
  const before = fs.readdirSync(home, { recursive: true }).sort();
  run();
  await sleep(200);
  assert.deepEqual([line.lines, fs.readdirSync(home, { recursive: true }).sort()], [1, before]);
  net.Server.prototype.listen = real;
  free();
  await up(2);
  assert.equal((await line.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.length, 1);
  assert.equal((await line.ask("POST", "/agent", question(chat, "again"))).frames.at(-1).type, "final");
  line.tell({ t: "bye", reason: "revoked" });
  assert.equal(await ended, 0);
});

test("a program that gets no lock on a full disk begins with it later, or not at all if another one has it", posix, async (t) => {
  const { listen: real } = net.Server.prototype;
  t.after(() => { net.Server.prototype.listen = real; });
  for (const taken of [false, true]) {
    const paths = locate({ CONSENS_HOME: tempDir(t) });
    net.Server.prototype.listen = function refuse() {
      setImmediate(() => this.emit("error", Object.assign(new Error("no space"), { code: "ENOSPC" })));
      return this;
    };
    let begun = false;
    const opening = listen(paths, { status: () => ({ who: "late" }) }, { again: 50 }).then((door) => { begun = true; return door; });
    await sleep(120);
    assert.equal(begun, false);
    net.Server.prototype.listen = real;
    const other = taken && await listen(paths, { status: () => ({ who: "other" }) });
    const door = await opening;
    assert.equal((await tell(paths, "status")).who, taken ? "other" : "late");
    assert.equal(Boolean(door), !taken);
    door?.close();
    if (other) other.close();
  }
});

test("without room the question fails, and what was made for it goes again", posix, async (t) => {
  const { app, server, paths } = await computer(t);
  assert.ok(!fs.existsSync(paths.tmp));
  const chat = await newChat(server);
  const { symlinkSync } = fs;
  t.after(() => { fs.symlinkSync = symlinkSync; });
  let left;
  fs.symlinkSync = (target) => { left = target; throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  assert.equal((await server.ask("POST", "/agent", question(chat, "hi"))).frames.at(-1).data.code, "disk_full");
  assert.ok(left && !fs.existsSync(left));
  fs.symlinkSync = symlinkSync;
  assert.equal((await server.ask("POST", "/agent", question(chat, "again"))).frames.at(-1).type, "final");
  const made = fs.readlinkSync(paths.tmp);
  await app.stop();
  assert.ok(!fs.existsSync(made) && !fs.existsSync(paths.tmp));
});

test("a computer removed on the website ends, whatever the disk says, and forgets its token as soon as it can", async (t) => {
  const line = await FakeServer.open(t);
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  writeJson(paths.device, { ...DEVICE, base: line.base });
  // Asked again after every start, consens says the same again.
  for (const full of [true, false]) {
    line.said.length = 0;
    const ended = work({ paths, entry: "x", drivers: drivers() });
    await until(() => line.said.some((message) => message.t === "providers"));
    const free = full ? fullDisk(t) : () => {};
    line.tell({ t: "bye", reason: "revoked" });
    assert.equal(await ended, 0);
    free();
    assert.equal(readDevice(paths) === null, !full);
  }
  assert.deepEqual([readJson(paths.device).token, wasRevoked(paths)], [undefined, true]);
});

test("commands find the person's own programs before those of the system, as in their terminal", posix, (t) => {
  const { PATH } = process.env;
  t.after(() => { process.env.PATH = PATH; });
  const own = path.join(os.homedir(), ".local", "bin");
  for (const [given, wanted] of [
    ["/usr/bin:/bin", [own, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]],
    ["/nvm/bin:/opt/homebrew/bin:/usr/bin", ["/nvm/bin", "/opt/homebrew/bin", own, "/usr/local/bin", "/usr/bin"]],
  ]) {
    process.env.PATH = given;
    widenPath();
    assert.deepEqual(process.env.PATH.split(":"), wanted);
  }
});

test("an update waits for a running project, unless consens refuses this version", async (t) => {
  const line = await FakeServer.open(t);
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  writeJson(paths.device, { ...DEVICE, base: line.base });
  t.mock.method(Updater.prototype, "fetch", async () => true);
  let active = [{}];
  t.mock.getter(Running.prototype, "active", () => active);
  for (const end of [() => { active = []; }, () => line.tell({ t: "bye", reason: "update_required" })]) {
    active = [{}];
    line.said.length = 0;
    line.greeting = { ...line.greeting, version: "99.0.0" };
    let code;
    const ended = work({ paths, entry: "x", drivers: drivers(), updateKey: "key", pause: 10 }).then((given) => { code = given; });
    await until(() => line.said.some((message) => message.t === "providers"));
    await sleep(150);
    assert.equal(code, undefined);
    end();
    await until(() => code !== undefined);
    await ended;
    assert.equal(code, RESTART);
  }
});

test("the desktop app does not connect again with a token it could not forget", async (t) => {
  const line = await FakeServer.open(t, { pages: { "/connect/device": () => [204, ""] } });
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const told = [];
  const open = async () => {
    const app = new Desktop({ paths, base: line.base, log: () => {}, send: (text) => told.push(JSON.parse(text)), open: async () => {}, drivers: drivers(), service: { ours: () => false }, app: { link: { times: { firstWait: 10, longestWait: 50 } } } });
    app.lookForClaude = async () => {};
    t.after(() => app.stop());
    await app.start();
    await until(() => told.at(-1)?.connection === "ready");
    // Not the app itself: it has a method called `then`.
    return { app };
  };
  for (const end of [() => line.tell({ t: "bye", reason: "revoked" }), (app) => app.receive("disconnect")]) {
    writeJson(paths.device, { ...DEVICE, base: line.base });
    const { app } = await open();
    const { lines } = line;
    const free = fullDisk(t);
    const { writeSync } = fs;
    fs.writeSync = () => { throw Object.assign(new Error("io"), { code: "EIO" }); };
    end(app);
    await until(() => told.at(-1).connection === "disconnected" && !app.app);
    await sleep(150);
    assert.deepEqual([line.lines, Boolean(app.app)], [lines, false]);
    fs.writeSync = writeSync;
    free();
    await app.stop();
  }
  assert.ok(line.asked.includes("/connect/device"));
});

test("parallel terminals: only the latest attempt can connect, whichever response comes first", async (t) => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const pending = [], released = [];
  const start = () => pair({
    paths, code: "K7QXM-3PRTA", confirm: async () => true,
    request: async (url, { method, headers }) => {
      if (method === "DELETE") { released.push(headers.authorization); return Response.json({}); }
      if (url.endsWith("/inspect")) return Response.json({ account: DEVICE.account });
      return new Promise((resolve) => pending.push((id, token) => resolve(Response.json({ device_id: id, token, account_key: KEY }))));
    },
  });
  const first = start();
  await until(() => pending.length === 1);
  const second = start();
  await until(() => pending.length === 2);
  const third = start();
  await until(() => pending.length === 3);
  const other = `cns_dev_${"b".repeat(43)}`;
  pending[1]("middle", other);
  assert.equal(await second, null);
  assert.equal(readDevice(paths), null);
  pending[2]("new", `cns_dev_${"c".repeat(43)}`);
  assert.equal((await third).id, "new");
  pending[0]("old", TOKEN);
  assert.equal(await first, null);
  assert.deepEqual(released, [`Bearer ${other}`, `Bearer ${TOKEN}`]);
  assert.equal(readDevice(paths).id, "new");
});

test("a computer that cannot keep the connection is not connected at all", async (t) => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const asked = [];
  let meanwhile = () => {};
  const connect = () => pair({
    paths, code: "K7QXM-3PRTA", base: "http://127.0.0.1:1", confirm: async () => true,
    request: async (url, { method }) => {
      const { pathname } = new URL(url);
      asked.push(`${method} ${pathname}`);
      if (pathname === "/connect/pair") meanwhile();
      return Response.json(pathname.endsWith("inspect") ? { account: DEVICE.account } : { device_id: "d", token: TOKEN, account_key: KEY });
    },
  });
  const free = fullDisk(t);
  await assert.rejects(connect(), { code: "disk_full" });
  assert.ok(!asked.includes("POST /connect/pair"));
  free();
  // Full only after consens has made the computer: it is taken back there.
  let late;
  meanwhile = () => { late = fullDisk(t); };
  asked.length = 0;
  await assert.rejects(connect(), { code: "disk_full" });
  assert.deepEqual(asked.slice(-2), ["POST /connect/pair", "DELETE /connect/device"]);
  late();
  meanwhile = () => {};
  assert.equal((await connect()).token, TOKEN);
  assert.deepEqual(fs.readdirSync(paths.home), ["device.json"]);
  const { openSync } = fs;
  t.after(() => { fs.openSync = openSync; });
  fs.openSync = () => { throw Object.assign(new Error("no"), { code: "EACCES" }); };
  await assert.rejects(connect(), { code: "not_writable" });
  fs.openSync = openSync;
});

test("a chat deleted while Codex is still being fetched does not come back", posix, async (t) => {
  const { app, server, drivers: fake, home } = await computer(t);
  const command = path.join(home, "codex");
  fs.copyFileSync("tests/connect/fake_codex.mjs", path.join(home, "codex.mjs"));
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${path.join(home, "codex.mjs")}"\n`, { mode: 0o755 });
  const fetching = [];
  for (const fails of [false, true]) {
    fake.chatgpt.open = async (options) => {
      await new Promise((resolve) => { fetching.push(resolve); });
      fs.mkdirSync(path.join(options.home, "codex"), { recursive: true });
      if (fails) throw Object.assign(new Error("signed_out"), { code: "signed_out" });
      return new ChatGPTSession({ ...options, command, codexHome: path.join(options.home, "codex"), tokenCommand: ["x"] });
    };
    const chat = await newChat(server);
    server.request("POST", "/agent", question(chat, "a secret", { model_id: "plan:chatgpt:gpt-test" }));
    await until(() => fetching.length);
    assert.equal((await server.ask("DELETE", `/chats/${chat}`)).status, 200);
    assert.ok(!fs.existsSync(app.store.path(chat)));
    let came = false;
    const { mkdirSync } = fs;
    fs.mkdirSync = (dir, ...rest) => { came ||= dir.startsWith(app.store.path(chat)); return mkdirSync(dir, ...rest); };
    fetching.pop()();
    await until(() => came);
    fs.mkdirSync = mkdirSync;
    await sleep(300);
    await until(() => !app.runs.leaving.size, 20_000);
    assert.ok(!fs.existsSync(app.store.path(chat)));
  }
});

test("forgetting the token keeps whose computer it was", (t) => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  writeJson(paths.device, { ...DEVICE, base: "https://x" });
  const free = fullDisk(t);
  // Without the lock nothing is written, also on a full disk.
  assert.throws(() => forgetToken(paths), { code: "ENOSPC" });
  assert.equal(readJson(paths.device).token, DEVICE.token);
  free();
  forgetToken(paths);
  assert.deepEqual(readJson(paths.device), { account: DEVICE.account, base: "https://x", name: "Test", revoked: true });
});

test("a program that ends while a question is still being prepared starts nothing any more", async (t) => {
  const { app, server, drivers: fake, paths } = await computer(t);
  app.runs.known = { at: 0, value: {} };
  app.runs.profile = () => sleep(300);
  let opened = 0;
  fake.claude.open = async () => { opened += 1; throw new Error("late"); };
  server.request("POST", "/agent", question(await newChat(server), "hi"));
  await until(() => !app.runs.idle);
  await app.stop();
  await sleep(500);
  assert.equal(opened, 0);
  assert.throws(() => fs.lstatSync(paths.tmp), { code: "ENOENT" });
});

test("a consens that does not answer holds nobody up for longer than three seconds", async (t) => {
  const server = http.createServer(() => {}).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const from = Date.now();
  assert.equal(await release({ base: `http://127.0.0.1:${server.address().port}`, token: TOKEN }), false);
  assert.ok(Date.now() - from < 3500);
  for (const [status, gone] of [[204, true], [401, true], [404, false], [500, false]]) {
    assert.equal(await release({ base: "https://x", token: TOKEN }, async () => new Response(null, { status })), gone, status);
  }
});
