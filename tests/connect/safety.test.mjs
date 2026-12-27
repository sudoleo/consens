/** What must hold whatever a model, a web page, the line or a full disk does. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";

import { Arrival } from "../../connect/arrival.mjs";
import { listen, tell } from "../../connect/control.mjs";
import { Guard, isPublic, ownProxy } from "../../connect/guard.mjs";
import { locate } from "../../connect/paths.mjs";
import { endStrays, strays } from "../../connect/process.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession, readClaudeModels } from "../../connect/providers/claude.mjs";
import { ChatGPTAccount } from "../../connect/providers/siwc.mjs";
import { supervise } from "../../connect/update.mjs";
import { FakeServer, computer, fullDisk, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
function claude(t, behaviour, more = {}) {
  const dir = tempDir(t);
  const command = path.join(dir, "claude");
  fs.copyFileSync("tests/connect/fake_claude.mjs", path.join(dir, "claude.mjs"));
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, "claude.mjs")}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "fake.json"), JSON.stringify(behaviour));
  const workspace = path.join(dir, "work");
  fs.mkdirSync(workspace);
  const open = () => {
    const session = new ClaudeSession({ command, workspace, tmp: path.join(dir, "tmp"), model: "opus", commands: false, ...more });
    t.after(() => session.close());
    return session;
  };
  return { dir, command, open, asked: () => fs.existsSync(path.join(dir, "asked")) };
}

test("a file for ChatGPT comes from this program's copy, not from the folder", posix, async (t) => {
  const { server, drivers, home } = await computer(t);
  const chat = await newChat(server);
  const secret = path.join(home, "secret");
  fs.writeFileSync(secret, "SECRET");
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async (options) => {
    fs.symlinkSync(secret, path.join(options.workspace, "notes-abcdef.txt"));
    return open(options);
  };
  await server.ask("POST", "/agent", question(chat, "hi"));
  const command = path.join(home, "codex");
  fs.copyFileSync("tests/connect/fake_codex.mjs", path.join(home, "codex.mjs"));
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${path.join(home, "codex.mjs")}"\n`, { mode: 0o755 });
  drivers.chatgpt.open = async (options) => new ChatGPTSession({ ...options, command, codexHome: path.join(home, "ch"), tokenCommand: ["x"] });
  const id = `abcdef${"0".repeat(26)}`;
  await server.ask("PUT", `/files/${chat}/${id}?name=notes.txt`, Buffer.from("harmless"));
  await server.ask("POST", "/agent", question(chat, "read it", { model_id: "plan:chatgpt:gpt-test", file_ids: [id] }));
  const said = fs.readFileSync(path.join(home, "said.jsonl"), "utf8");
  assert.match(said, /harmless/);
  assert.ok(!said.includes("SECRET"));
});

test("without a question Claude Code does no work", posix, async (t) => {
  const fake = claude(t, {});
  const session = fake.open();
  assert.equal((await session.ask("wake", () => {})).k, "done");
  await until(() => !session.alive, 2000);
  await sleep(100);
  const seen = JSON.parse(fs.readFileSync(path.join(fake.dir, "seen.jsonl"), "utf8").split("\n")[0]);
  assert.equal(seen.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, "1");
});

test("nothing is asked where a key would pay instead of the plan", posix, async (t) => {
  for (const account of [{ apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" }, { subscriptionType: "Claude Max", apiKeySource: "/login managed key" }, { subscriptionType: "x", apiProvider: "bedrock" }, {}]) {
    const fake = claude(t, { account });
    const session = fake.open();
    assert.equal((await session.ask("hi", () => {})).code, "signed_out");
    await until(() => !session.alive);
    assert.ok(!fake.asked(), JSON.stringify(account));
    assert.equal(await session.note("a", "b"), false);
    assert.equal(await readClaudeModels({ command: fake.command }), null);
  }
  // It only says so with the answer: then the program ends before a second word.
  const late = claude(t, { key: "ANTHROPIC_API_KEY" });
  const session = late.open();
  assert.equal((await session.ask("hi", () => {})).code, "signed_out");
  await until(() => !session.alive);
});

test("a provider program that says something odd ends its answer and nothing else", posix, async (t) => {
  const session = claude(t, {}).open();
  assert.equal((await session.ask("odd", () => {})).code, "provider_error");
});

test("anybody on this computer may knock at the open port", async (t) => {
  const knock = (port) => new Promise((resolve) => {
    http.get({ host: "127.0.0.1", port, path: "//" }, (response) => { response.resume(); resolve(response.statusCode); });
  });
  const account = new ChatGPTAccount(tempDir(t));
  const attempt = account.signIn(async (url) => {
    assert.equal(await knock(new URL(new URL(url).searchParams.get("redirect_uri")).port), 400);
    account.cancel();
  });
  await assert.rejects(attempt, { code: "cancelled" });
  const arrival = new Arrival({ base: "http://127.0.0.1:1" });
  assert.equal(await knock(new URL(await arrival.start()).searchParams.get("port")), 400);
  arrival.settle({ over: true });
});

test("a message of the wrong form ends the line, not the program", async (t) => {
  const { app, server } = await computer(t);
  const request = { t: "req", id: 90, method: "POST", path: "/chats", query: {}, type: "", length: 5 };
  for (const [first, odd] of [
    [request, { t: "chunk", id: 90, data: 5 }], [request, { t: "chunk", id: 90 }], [request, { t: "pull", id: 90, bytes: "9" }],
    [null, { t: "req", id: 90, method: 5, path: "/chats", length: 0 }], [null, { t: "req", id: 90, method: "GET", path: "/bookmarks", length: 0, query: { limit: {} } }],
    [null, { ...request, id: "90" }], [null, { ...request, length: -1 }], [null, { t: 7 }], [null, { t: "bye" }],
  ]) {
    const { lines } = server;
    if (first) server.tell(first);
    server.tell(odd);
    await until(() => server.lines > lines && app.link.up);
  }
  server.tell({ t: "something new", id: {} });
  assert.equal((await server.ask("GET", "/bookmarks")).status, 200);
});

test("a full disk ends the answer, not the program, and nothing is lost", async (t) => {
  const { app, server } = await computer(t, { pace: 20 });
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "before"));
  const asked = question(chat, "slow please");
  const answer = server.request("POST", "/agent", asked);
  await until(() => answer.text().includes("Hello"));
  const room = fullDisk(t);
  app.runs.keep(app.runs.running.get(chat));
  app.note();
  const { frames } = await answer.finish();
  assert.equal(frames.at(-1).type, "error");
  assert.equal(frames.at(-1).data.code, "disk_full");
  assert.match(frames.at(-1).data.saved_answer.response, /from the fake plan/);
  assert.ok(app.runs.idle);
  const refused = await server.ask("POST", "/agent", question(chat, "now"));
  assert.deepEqual([refused.status, refused.json.code], [500, "disk_full"]);
  const shown = async () => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
  assert.deepEqual([(await shown()).turns.map((turn) => turn.question), (await shown()).running], [["before", "slow please"], null]);
  assert.deepEqual(fs.readdirSync(app.store.path(chat)).filter((name) => /\.\d+\.[0-9a-f]+$/.test(name)), []);
  room();
  assert.equal(app.store.flush(), null);
  assert.equal(JSON.parse(fs.readFileSync(app.store.turnFile(chat, 2))).agent_failure.code, "disk_full");
  assert.equal((await server.ask("POST", "/agent", question(chat, "again"))).frames.at(-1).type, "final");
});

test("the chats are there on a full disk as well", async (t) => {
  const one = await computer(t);
  const chat = await newChat(one.server);
  await one.server.ask("POST", "/agent", question(chat, "hi"));
  one.app.store.save({ ...one.app.store.get(chat), running: 1 });
  await one.app.stop();
  fullDisk(t);
  const two = await computer(t, { server: one.server, home: one.home });
  assert.equal((await two.server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.length, 1);
});

test("Stop while the provider program is still being opened works at once and leaves nothing behind", async (t) => {
  const { app, server, drivers } = await computer(t);
  const chat = await newChat(server);
  const open = drivers.claude.open.bind(drivers.claude);
  let late;
  let opened;
  const opening = new Promise((resolve) => { opened = resolve; });
  drivers.claude.open = async (options) => {
    await opening;
    late = await open(options);
    return late;
  };
  const asked = question(chat, "hi");
  const answer = server.request("POST", "/agent", asked);
  await until(() => !app.runs.idle);
  await sleep(50);
  await server.ask("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/stop`, {});
  assert.equal((await answer.finish()).frames.at(-1).data.code, "cancelled");
  assert.equal(late, undefined);
  opened();
  await until(() => late && !late.alive);
  assert.equal(app.runs.warm, null);
});

test("a command that cut itself loose is found by the session's folder", { skip: !["darwin", "linux"].includes(process.platform) }, async (t) => {
  const [tmp, workspace] = [tempDir(t), tempDir(t)];
  const since = Date.now();
  const env = { PATH: "/usr/bin:/bin", TMPDIR: tmp };
  const quiet = { detached: true, stdio: "ignore" };
  const marked = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { ...quiet, cwd: "/", env });
  const others = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { ...quiet, cwd: workspace, env: { PATH: "/usr/bin:/bin" } });
  t.after(() => marked.kill("SIGKILL"));
  t.after(() => others.kill("SIGKILL"));
  const wanted = [marked.pid];
  if (process.platform === "darwin") {
    const loose = `use POSIX; if (fork) { exit } setsid(); if (fork) { exit } print "$$\\n"; open(STDOUT, ">/dev/null"); sleep 30`;
    wanted.push(Number(spawnSync("/usr/bin/perl", ["-e", loose], { cwd: workspace, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).stdout));
  }
  const session = { tmp, workspace, since };
  const found = await until(async () => {
    const pids = await strays(session);
    return wanted.every((pid) => pids.includes(pid)) && pids;
  });
  assert.deepEqual(found.sort(), wanted.sort());
  await endStrays(session);
  // Sending SIGKILL can return while Linux still exposes the process in /proc.
  await until(() => marked.signalCode !== null || marked.exitCode !== null);
  assert.equal(marked.signalCode, "SIGKILL");
  await until(async () => (await strays(session)).length === 0);
  assert.equal(others.exitCode ?? others.signalCode, null);
});

test("a command's leftovers go with the session", posix, async (t) => {
  const fake = claude(t, {}, { commands: true });
  const session = fake.open();
  await session.ask("hi", () => {});
  const left = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore", cwd: "/", env: { TMPDIR: path.join(fake.dir, "tmp") } });
  const ended = new Promise((resolve) => { left.once("exit", resolve); });
  session.close();
  await session.gone;
  await ended;
});

test("two programs that start together beside a dead one's socket: one gets the lock", posix, async (t) => {
  for (let round = 0; round < 12; round += 1) {
    const paths = locate({ CONSENS_HOME: tempDir(t) });
    spawnSync(process.execPath, ["-e", `require("net").createServer().listen(${JSON.stringify(path.join(paths.home, "connect.sock"))}, () => process.kill(process.pid, "SIGKILL"))`]);
    const doors = await Promise.all([1, 2, 3].map(() => listen(paths, { status: () => ({}) })));
    assert.equal(doors.filter(Boolean).length, 1);
    assert.ok(await tell(paths, "status"));
    doors.find(Boolean).close();
  }
});

test("a program that is asked to end during its trial ends", async () => {
  const started = [];
  const updater = { state: { version: "2.0.0", trial: true }, file: () => process.execPath, back: () => assert.fail("undone") };
  assert.equal(await supervise({ updater, start: (version) => { started.push(version); return { ended: Promise.resolve(0), stop: () => {} }; } }), 0);
  assert.deepEqual(started, ["2.0.0"]);
});

test("a page's address decides, not its name", async (t) => {
  const home = { en0: [{ cidr: "2a01:db9:1:2::5/64" }] };
  for (const [address, open] of [
    ["1.1.1.1", true], ["2606:4700::1111", true], ["127.0.0.1", false], ["10.1.2.3", false], ["192.168.178.1", false], ["172.20.0.1", false],
    ["100.64.0.1", false], ["169.254.169.254", false], ["0.0.0.0", false], ["255.255.255.255", false], ["::1", false], ["fd00::1", false],
    ["fe80::1", false], ["fe80::1%en0", false], ["::ffff:192.168.1.1", false], ["2002:7f00:1::", false], ["64:ff9b::7f00:1", false], ["2a01:db9:1:2::9", false], ["x", false],
  ]) assert.equal(isPublic(address, home), open, address);

  const target = net.createServer((socket) => socket.end("page")).listen(0, "127.0.0.1");
  await new Promise((resolve) => { target.once("listening", resolve); });
  t.after(() => target.close());
  const names = { "public.example": "1.1.1.1", "router.example": "192.168.178.1" };
  const dialled = [];
  const guard = new Guard({
    find: async (name) => (names[name] ? [{ address: names[name] }] : Promise.reject(new Error("unknown"))),
    dial: ({ host }) => { dialled.push(host); return net.connect(target.address().port, "127.0.0.1"); },
  });
  const url = new URL(await guard.address());
  const ask = (line, secret = url.password) => new Promise((resolve) => {
    const socket = net.connect(url.port, "127.0.0.1", () => socket.write(`CONNECT ${line} HTTP/1.1\r\nhost: x\r\nproxy-authorization: Basic ${Buffer.from(`consens:${secret}`).toString("base64")}\r\n\r\n`));
    let text = "";
    socket.on("data", (part) => { text += part; });
    socket.on("error", () => {});
    socket.on("close", () => resolve(text));
  });
  assert.match(await ask("public.example:443"), /^HTTP\/1\.1 200[^]*page$/);
  for (const [line, status] of [["router.example:443", 403], ["127.0.0.1:443", 403], ["[::1]:443", 403], ["nowhere.example:443", 502], ["public.example", 400]]) {
    assert.match(await ask(line), new RegExp(`^HTTP/1\\.1 ${status}`), line);
  }
  assert.match(await ask("public.example:443", "guess"), /^HTTP\/1\.1 407/);
  assert.deepEqual(dialled, ["1.1.1.1"]);
  assert.ok(ownProxy({ https_proxy: "http://proxy" }) && !ownProxy({ NO_PROXY: "x", HTTPS_PROXY: "" }));
});

test("pages are only read through the guard", posix, async (t) => {
  for (const proxy of ["", "http://consens:x@127.0.0.1:9"]) {
    const fake = claude(t, {}, { proxy, commands: true });
    await fake.open().ask("hi", () => {});
    const { args, env } = JSON.parse(fs.readFileSync(path.join(fake.dir, "seen.jsonl"), "utf8").split("\n")[0]);
    assert.equal(args[args.indexOf("--tools") + 1].includes("WebFetch"), Boolean(proxy));
    assert.equal(env.HTTPS_PROXY || "", proxy);
    assert.equal(Boolean(env.CLAUDE_ENV_FILE), Boolean(proxy));
    if (!proxy) continue;
    // A command goes its own way out, or the one its sandbox gave it.
    for (const [given, left] of [[proxy, ""], ["http://srt.x:y@127.0.0.1:8", "http://srt.x:y@127.0.0.1:8"]]) {
      const { stdout } = spawnSync("/bin/sh", ["-c", `. "$CLAUDE_ENV_FILE"; printf %s "$HTTPS_PROXY$http_proxy"`], { env: { CLAUDE_ENV_FILE: env.CLAUDE_ENV_FILE, HTTPS_PROXY: given, http_proxy: given }, encoding: "utf8" });
      assert.equal(stdout, left + left);
    }
  }
});

test("the program ends with its supervisor", { ...posix, timeout: 30_000 }, async (t) => {
  const server = await FakeServer.open(t, { pages: { "/connect/profile": {} } });
  const dir = tempDir(t);
  const paths = locate({ CONSENS_HOME: path.join(dir, "home"), CONSENS_FILES: path.join(dir, "files") });
  fs.mkdirSync(paths.home);
  fs.writeFileSync(paths.device, JSON.stringify({ id: "d", token: `cns_dev_${"a".repeat(43)}`, account: "a@example.com", key: "c0".repeat(12), base: server.base, name: "Test" }));
  const env = { PATH: "/usr/bin:/bin", HOME: dir, CONSENS_HOME: paths.home, CONSENS_FILES: paths.files };
  const supervisor = spawn(process.execPath, [path.resolve("connect/cli.mjs"), "run"], { env, stdio: "ignore" });
  t.after(() => supervisor.kill("SIGKILL"));
  const { pid } = await until(() => tell(paths, "status"), 10_000);
  supervisor.kill("SIGKILL");
  await until(() => {
    try {
      return !process.kill(pid, 0);
    } catch {
      return true;
    }
  }, 10_000);
});
