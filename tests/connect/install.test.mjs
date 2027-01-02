/** Connecting a computer, the service, the lock and removing everything again. Nothing is installed for real. */
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";

import { main, startPaired } from "../../connect/cli.mjs";
import { address, listen, tell } from "../../connect/control.mjs";
import { describe, examine, sleepMinutes } from "../../connect/doctor.mjs";
import { checkBase, cleanCode, pair, plainAddress, readDevice } from "../../connect/pair.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { changeSettings, locate, privateDir, readJson, writeJson } from "../../connect/paths.mjs";
import { Service, launchAgent, systemdUnit, windowsTask } from "../../connect/service.mjs";
import { say } from "../../connect/text.mjs";
import { PROVIDERS } from "../../connect/providers/catalog.mjs";
import { countChats, uninstall } from "../../connect/uninstall.mjs";
import { backupSlot } from "../../connect/workspace.mjs";
import { accessOf } from "../../connect/app.mjs";
import { pairingNumber } from "../../connect/proof.mjs";
import { Browser } from "./browser.mjs";
import { FakeServer, connected, settled, sleep, tempDir, until, tied } from "./helpers.mjs";

const CLI = path.resolve("connect/cli.mjs");
const TOKEN = `cns_dev_${"a".repeat(43)}`;
const mac = { skip: process.platform !== "darwin" };

const KEY = "c0".repeat(12);
const account = (address = "someone@example.com", key = KEY) => ({
  "/connect/pair/inspect": ({ code }) => (code === "K7QXM-3PRTA" ? [200, { account: address }] : [404, { code: "invalid_code" }]),
  "/connect/pair": () => [201, { device_id: "d1", token: TOKEN, account_key: key }],
});

function place(t) {
  const home = tempDir(t);
  return locate({ CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens") });
}

test("codes are read the way people type them", () => {
  assert.equal(cleanCode(" k7qxm 3prta "), "K7QXM-3PRTA");
  assert.equal(cleanCode("K7QXM3PRTA"), "K7QXM-3PRTA");
  for (const wrong of ["", "K7QXM", "K7QXM-3PRTA-X", "K7QXM/3PRTA"]) assert.equal(cleanCode(wrong), "");
});

test("only https, except to this computer itself", () => {
  assert.equal(checkBase("https://www.consens.io/x"), "https://www.consens.io");
  assert.equal(checkBase("http://127.0.0.1:8000"), "http://127.0.0.1:8000");
  for (const wrong of ["http://www.consens.io", "http://127.0.0.1.evil.com", "file:///etc"]) assert.throws(() => checkBase(wrong));
});

test("chats stay with the account when its address changes, and its key can name no other folder", async (t) => {
  const paths = place(t);
  const connect = async (address, key) => {
    const server = await FakeServer.open(t, { pages: account(address, key) });
    return pair({ paths, code: "k7qxm3prta", base: server.base, lang: "de", print: () => {}, ask: async () => "j" });
  };
  await connect("old@example.com");
  const before = readDevice(paths).dir;
  await connect("new@example.com");
  assert.equal(readDevice(paths).dir, before);
  for (const wrong of [undefined, "", "../../evil", `${KEY}/x`]) await assert.rejects(connect("a@example.com", wrong ?? null), /account_key/);
});

test("the whole address is shown before anything is connected, and nothing happens without a yes", async (t) => {
  const server = await FakeServer.open(t, { pages: account() });
  const paths = place(t);
  const asked = [];
  for (const answer of ["n", "", null, "yes please"]) {
    const device = await pair({ paths, code: "k7qxm3prta", base: server.base, lang: "de", print: () => {}, ask: async (text) => { asked.push(text); return answer; } });
    assert.equal(device, null);
  }
  assert.match(asked[0], /someone@example\.com/);
  assert.ok(!server.asked.includes("/connect/pair"));
  assert.ok(!fs.existsSync(paths.device));
  await pair({ paths, code: "k7qxm3prta", base: server.base, lang: "de", print: () => {}, ask: async () => "J" });
  assert.equal(readDevice(paths).account, "someone@example.com");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(paths.device).mode & 0o777, 0o600);
    assert.equal(fs.statSync(paths.home).mode & 0o777, 0o700);
  }
});

test("an address that could rewrite the question is refused", async (t) => {
  for (const wrong of ["a@b.de\u001b[2K", "a@b.de\nc@d.de", "a @b.de", "", null, "аnna@example.com", "x".repeat(300)]) assert.equal(plainAddress(wrong), "");
  const server = await FakeServer.open(t, { pages: account("me@example.com\u001b[1A\u001b[2K") });
  await assert.rejects(pair({ paths: place(t), code: "K7QXM-3PRTA", base: server.base, print: () => {}, ask: async () => "j" }));
  assert.ok(!server.asked.includes("/connect/pair"));
});

test("a code can be typed, and another account's connection is announced first", async (t) => {
  const server = await FakeServer.open(t, { pages: account() });
  const paths = place(t);
  writeJson(paths.device, { id: "d0", token: TOKEN, account: "other@example.com", base: server.base });
  const printed = [];
  const answers = ["oops", "k7qxm-3prta", "j"];
  await pair({ paths, base: server.base, lang: "en", print: (line) => printed.push(line), ask: async () => answers.shift() });
  assert.match(printed.join("\n"), /ten characters[^]*other@example\.com/);
  assert.equal(readDevice(paths).account, "someone@example.com");
  await assert.rejects(pair({ paths, code: "AAAAA-AAAAA", base: server.base, ask: async () => "j" }), { code: "invalid_code" });
});

test("a browser and the computer are approved in the terminal only with a yes beside the number", async (t) => {
  assert.equal(pairingNumber("K7QXM-3PRTA", "00112233445566778899aabbccddeeff"), "9470 9092", "the example in docs/connect.md");
  const browser = await Browser.make("Safari\u202e, Mac");
  const number = pairingNumber("K7QXM-3PRTA", browser.id);
  assert.notEqual(pairingNumber("K7QXM-3PRTB", browser.id), number);
  assert.notEqual(pairingNumber("K7QXM-3PRTA", (await Browser.make()).id), number);
  const pages = { ...account(), "/connect/pair/inspect": () => [200, { account: "someone@example.com", key: { spki: browser.spki, name: browser.name } }] };
  const server = await FakeServer.open(t, { pages });
  const connect = async (answers, more = {}) => {
    const paths = place(t);
    const asked = [];
    const device = await pair({ paths, code: "k7qxm3prta", base: server.base, lang: "de", print: () => {}, ask: async (text) => { asked.push(text); return answers.shift() ?? null; }, ...more });
    assert.equal(readDevice(paths)?.id, device?.id);
    return [device?.browser || null, asked];
  };
  const [approved, asked] = await connect(["j", "j"]);
  assert.equal(approved.id, browser.id);
  assert.ok(asked[1].includes(number) && asked[1].includes("Safari, Mac"));
  // Enter, a no, no terminal, or typing a number instead of comparing it.
  for (const answer of ["", "n", undefined, "0000 0000", number]) assert.equal((await connect(["j", answer]))[0], null, String(answer));
});

/** Types into the program as it ships, in a home without any provider program, so that nobody's real plan is asked. */
const typed = (paths, base) => (args, input) => new Promise((resolve) => {
  const env = { PATH: "/usr/bin:/bin", HOME: path.dirname(paths.home), CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, LANG: "de_DE.UTF-8", CONSENS_BASE: base };
  const child = spawn("python3", [path.resolve("tests/connect/terminal.py"), process.execPath, CLI, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
  let text = "";
  child.stdout.on("data", (chunk) => { text += chunk; });
  child.stdin.end(input.map((line) => `${line}\n`).join(""));
  child.on("close", () => resolve(text));
});

test("connected anew: the program before ends first, and under the app nothing is granted here", { timeout: 60_000, skip: process.platform === "win32" }, async (t) => {
  let id = 0;
  const server = await FakeServer.open(t, { pages: { ...account(), "/connect/pair": () => { id += 1; return [201, { device_id: `d${id}`, token: TOKEN, account_key: KEY }]; } } });
  const paths = place(t);
  const type = typed(paths, server.base);
  await type(["pair", "K7QXM-3PRTA", "--no-service"], ["j", "1", "j"]);
  const now = () => accessOf(paths, readDevice(paths));
  assert.equal(now().most, "all");

  const before = now();
  const seen = [];
  const door = await listen(paths, {
    status: () => ({ online: true }),
    stop: () => { seen.push(readJson(before.file).most); setTimeout(() => { door.close(); seen.push("gone", readJson(before.file).most); }, 300); return {}; },
  });
  await type(["pair", "K7QXM-3PRTA", "--no-service"], ["j", "3"]);
  assert.deepEqual(seen, ["all", "gone", "all"], "nothing is written while it still runs");
  assert.equal(now().most, "own");
  assert.throws(() => before.grant("all"), { code: "access_denied" });
  assert.equal(now().most, "own");

  // With the app nothing is connected or granted here, also while it does not run.
  const written = [paths.device, before.file].map((file) => fs.readFileSync(file, "utf8"));
  const codes = [];
  let state = "declined";
  const app = await listen(paths, {
    status: () => ({ host: "desktop", online: true, pairing: { attempt: codes.length, state } }), connect: ({ code }) => { codes.push(code); return { attempt: codes.length }; },
  });
  assert.match(await type(["pair", "K7QXM-3PRTA"], []), /in der consens-App[^]*Nicht verbunden[^]*bleibt mit someone@example\.com verbunden/);
  state = "done";
  assert.match(await type(["pair"], ["k7qxm 3prta"]), /in der consens-App[^]*Fertig\./);
  assert.deepEqual(codes, ["K7QXM-3PRTA", "K7QXM-3PRTA"]);
  app.close();
  const installed = path.join(paths.home, "the-app.mjs");
  fs.writeFileSync(installed, "");
  changeSettings(paths, (settings) => ({ ...settings, app: installed }));
  for (const args of [["pair", "K7QXM-3PRTA"], ["access", "all"], ["commands", "on"]]) assert.match(await type(args, []), /Öffne dafür die consens-App/, args[0]);
  assert.deepEqual([paths.device, before.file].map((file) => fs.readFileSync(file, "utf8")), written);
  assert.equal(readJson(paths.settings).commands, undefined);
  // Without the app the terminal decides again.
  fs.rmSync(installed);
  await type(["access", "folder"], []);
  assert.equal(now().most, "folder");
});

test("the mac service starts at login, comes back after a crash and stays away after a normal end", mac, (t) => {
  const file = path.join(tempDir(t), "test.plist");
  fs.writeFileSync(file, launchAgent({ command: ["/a b/node", "/x/<&>\"'.mjs", "run"], home: "/tmp/ü & x" }));
  const { stdout, status } = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" });
  assert.equal(status, 0);
  const read = JSON.parse(stdout);
  assert.deepEqual(read.ProgramArguments, ["/a b/node", "/x/<&>\"'.mjs", "run"]);
  assert.equal(read.EnvironmentVariables.CONSENS_HOME, "/tmp/ü & x");
  assert.equal(read.RunAtLoad, true);
  assert.deepEqual(read.KeepAlive, { SuccessfulExit: false });
});

test("the linux and windows services quote what their systems would read as signs", () => {
  const unit = systemdUnit({ command: ["/home/a b/node", "/x/100%/$y.mjs", "run"], home: "/home/a b/.consens" });
  assert.match(unit, /ExecStart="\/home\/a b\/node" "\/x\/100%%\/\$\$y\.mjs" "run"/);
  assert.match(unit, /Restart=on-failure/);
  const task = windowsTask({ command: ["C:\\Users\\A & B\\node.exe", "C:\\x.mjs", "run"], home: "C:\\Users\\A & B\\.consens", user: "PC\\A" });
  assert.match(task, /--headless &#34;C:\\Users\\A &#38; B\\node\.exe&#34; C:\\x\.mjs run --home/);
  assert.match(task, /LeastPrivilege/);
});

test("after pairing, a Windows task that never starts falls back to this terminal", async () => {
  const start = (status, install = async () => true, platform = "win32") =>
    startPaired({ service: { platform, install }, wait: async () => {}, status });
  let calls = 0;
  assert.equal(await start(() => { calls++; return null; }), "foreground");
  assert.equal(calls, 20);
  assert.equal(await start(() => null, async () => false), "foreground");
  assert.equal(await start(() => null, async () => { throw new Error("unavailable"); }), "foreground");
  assert.equal(await start(() => ({ online: false })), "waiting", "a local process must not be started twice");
  const reports = [null, { online: false }, { online: true }];
  assert.equal(await start(() => reports.shift()), "done");
  assert.equal(await start(() => null, async () => false, "linux"), "no_service");
});

test("installing again replaces the running service, and removing takes the file away", async (t) => {
  for (const [platform, first] of [["darwin", "print-disabled"], ["linux", "--user daemon-reload"], ["win32", "/Create"]]) {
    const home = tempDir(t);
    const calls = [];
    const service = new Service({
      paths: locate({ CONSENS_HOME: home }), command: ["/node", "/x.mjs", "run"], home, platform, uid: 501,
      execute: async (program, args) => { calls.push([program, ...args].join(" ")); return { code: 0, stdout: args.includes("/Query") ? fs.readFileSync(service.file, "utf16le") : "" }; },
    });
    assert.equal(await service.install(), true);
    assert.match(calls[0], new RegExp(first));
    assert.ok(calls.every((call) => !/sudo/.test(call)));
    assert.ok(service.file.startsWith(home) && service.installed());
    await service.remove();
    assert.ok(!service.installed());
  }
});

test("a second program does not start beside the first, and a dead one's socket is no lock", async (t) => {
  const paths = place(t);
  fs.mkdirSync(paths.home, { recursive: true });
  const door = await listen(paths, { status: () => ({ online: true }), stop: async () => { throw new Error("x"); } });
  assert.deepEqual(await tell(paths, "status"), { online: true });
  assert.deepEqual(await tell(paths, "stop"), { error: true });
  assert.deepEqual(await tell(paths, "constructor"), { error: true });
  assert.equal(await listen(paths, {}), null);
  door.close();
  const child = spawn(process.execPath, ["-e", `require("net").createServer().listen(${JSON.stringify(address(paths))}, () => console.log("up"))`]);
  await new Promise((resolve) => { child.stdout.once("data", resolve); });
  child.kill("SIGKILL");
  await sleep(100);
  const again = await listen(paths, { status: () => ({}) });
  assert.ok(again);
  again.close();
});

test("a program that does not answer for a while keeps its place", { skip: process.platform === "win32", timeout: 20_000 }, async (t) => {
  const paths = place(t);
  fs.mkdirSync(paths.home, { recursive: true });
  const busy = net.createServer(() => {}).listen(address(paths));
  t.after(() => busy.close());
  await new Promise((resolve) => { busy.once("listening", resolve); });
  assert.equal(await listen(paths, { status: () => ({}) }), null);
  assert.ok(fs.existsSync(address(paths)));
});

test("from the code to the running program and away again, in the program as it ships", { timeout: 60_000, skip: process.platform === "win32" }, async (t) => {
  const server = await FakeServer.open(t, { pages: { ...account(), "/connect/profile": {} } });
  const paths = place(t);
  // A home without any provider program, so that nobody's real plan is asked.
  const env = { PATH: "/usr/bin:/bin", HOME: path.dirname(paths.home), CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, LANG: "de_DE.UTF-8", CONSENS_BASE: server.base };
  const type = (args, input) => new Promise((resolve) => {
    const child = spawn("python3", [path.resolve("tests/connect/terminal.py"), process.execPath, CLI, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let text = "";
    child.stdout.on("data", (chunk) => { text += chunk; });
    child.stdin.end(input.map((line) => `${line}\n`).join(""));
    child.on("close", () => resolve(text));
  });
  const paired = await type(["pair", "K7QXM-3PRTA", "--no-service"], ["j", "2"]);
  assert.match(paired, /someone@example\.com/);
  assert.equal(readDevice(paths)?.id, "d1", paired);
  assert.match(paired, /auf diesem Computer: Deine Ordner\./);

  const running = tied(t, process.execPath, [CLI, "run"], { env });
  await until(async () => (await tell(paths, "status"))?.online, 15_000);
  assert.equal(server.headers.at(-1).authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(await tell(paths, 'stop {"device":"previous"}'), { error: "over" });
  const status = spawnSync(process.execPath, [CLI, "status"], { env, encoding: "utf8" });
  assert.match(status.stdout, /Verbunden mit someone@example\.com/);
  const second = spawnSync(process.execPath, [CLI, "run"], { env, encoding: "utf8" });
  assert.deepEqual([second.stdout.trim(), second.status], ["Das Programm läuft schon.", 3]);

  // The other commands reach the program that runs, and only it writes the file.
  const project = path.join(path.dirname(paths.home), "Projekte", "mit Leerzeichen");
  fs.mkdirSync(project, { recursive: true });
  assert.match(spawnSync(process.execPath, [CLI, "folder", project], { env, encoding: "utf8" }).stdout, /Freigegeben: .*mit Leerzeichen/);
  assert.match(spawnSync(process.execPath, [CLI, "folder", path.dirname(paths.home)], { env, encoding: "utf8" }).stdout, /zum Schutz deiner Dateien.*Projektordner.*\.claude und \.git/);
  assert.match(spawnSync(process.execPath, [CLI, "asks"], { env, encoding: "utf8" }).stdout, /wartet nichts/);

  // A crash brings the program back through the service; here the supervisor reports it.
  const { pid } = await tell(paths, "status");
  process.kill(pid, "SIGKILL");
  assert.equal(await new Promise((resolve) => { running.once("exit", resolve); }), 1);

  // Removed on the page: the program ends, forgets its token and says what to do.
  const last = tied(t, process.execPath, [CLI, "run"], { env });
  await until(async () => (await tell(paths, "status"))?.online, 15_000);
  server.tell({ t: "bye", reason: "revoked" });
  assert.equal(await new Promise((resolve) => { last.once("exit", resolve); }), 0);
  assert.ok(!fs.readFileSync(paths.device, "utf8").includes("cns_dev"));
  assert.match(spawnSync(process.execPath, [CLI, "status"], { env, encoding: "utf8" }).stdout, /muss neu verbunden werden/);
  const log = fs.readFileSync(paths.log, "utf8");
  assert.ok(!log.includes("someone") && !log.includes("cns_dev"));
});

test("removing asks about the chats and leaves the user's own files", async (t) => {
  const paths = place(t);
  const folder = path.join(paths.files, "Chat-0a1b2c3d");
  const empty = path.join(paths.files, "Chat-00000000");
  const [older, unknown] = ["11111111", "22222222"].map((id) => path.join(paths.files, `Chat-${id}`));
  const asked = Date.now();
  for (const dir of [folder, empty, older, unknown]) fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(older, ".claude"));
  await settled(older);
  fs.writeFileSync(path.join(folder, "mine.txt"), "x");
  const seed = () => {
    writeJson(path.join(paths.accounts, "a", "chats", "c1", "chat.json"), { folder, sessions: { claude: { id: "s2", origin: folder } }, past: [{ provider: "claude", id: "s1", origin: "/u/shop" }] });
    writeJson(path.join(paths.accounts, "a", "chats", "c2", "chat.json"), { folder: empty, folder_at: identityOf(empty) });
    // From before that was written down, one with its question and one without.
    writeJson(path.join(paths.accounts, "a", "chats", "c3", "chat.json"), { folder: older });
    writeJson(path.join(paths.accounts, "a", "chats", "c3", "turns", "000001.json"), { created_at: new Date(asked).toISOString() });
    writeJson(path.join(paths.accounts, "a", "chats", "c4", "chat.json"), { folder: unknown });
    writeJson(paths.device, { token: TOKEN, account: "a@example.com", key: "c0".repeat(12), base: "https://consens.example" });
  };
  const gone = [];
  let there = true;
  const told = [];
  const request = async (url, { method, headers }) => {
    told.push([method, url, headers.authorization]);
    if (!there) throw new TypeError("fetch failed");
    return new Response(null, { status: 204 });
  };
  const parts = {
    paths, request, service: { ours: () => true, remove: async () => {} }, claude: { forget: (_dir, sessions) => sessions.forEach(({ id, origin }) => gone.push(`${id} ${origin}`)) },
    account: { record: () => ({ refresh_token: "r" }), signOut: async () => true },
  };
  seed();
  assert.equal(countChats(paths), 4);
  assert.deepEqual(await uninstall({ ...parts, chats: false }), { signedIn: true, revoked: true, listed: false, kept: [] });
  assert.deepEqual(told, [["DELETE", "https://consens.example/connect/device", `Bearer ${TOKEN}`]]);
  assert.deepEqual(fs.readdirSync(paths.home), ["accounts"]);
  assert.deepEqual(gone, []);
  seed();
  there = false;
  assert.equal((await uninstall({ ...parts, chats: true })).listed, true);
  assert.ok(!fs.existsSync(paths.home) && !fs.existsSync(empty) && !fs.existsSync(older) && fs.existsSync(unknown));
  assert.deepEqual(gone, ["s1 /u/shop", `s2 ${folder}`]);
  assert.ok(fs.existsSync(path.join(folder, "mine.txt")));
});

for (const platform of ["darwin", "win32"]) test("removing it never takes the backups along, whatever becomes of the chats, " + platform, async (t) => {
  const paths = place(t), started = [];
  const parts = {
    paths, platform, start: (_program, args) => { started.push(args.at(-1)); return { unref() {} }; }, request: async () => new Response(null, { status: 204 }),
    service: { ours: () => false }, claude: { forget() {} }, account: { record: () => null },
  };
  // One account with a backup, one with an emptied one, and one whose backups all lie with a project elsewhere.
  const [full, bare, far] = ["a", "b", "c"].map((name) => path.join(paths.accounts, name));
  const project = tempDir(t), area = path.join(project, ".git", "consens-saved-0123456789abcdef"), house = path.join(project, ".consens-backups-01234567");
  const seed = () => {
    for (const dir of [full, bare, far]) {
      writeJson(path.join(dir, "chats", "c1", "chat.json"), {});
      fs.mkdirSync(path.join(dir, "recovery"), { recursive: true });
      fs.writeFileSync(path.join(dir, "recovery", "Lies mich.txt"), "");
    }
    fs.writeFileSync(path.join(backupSlot(path.join(full, "recovery"), { project: "P", title: "Chat" }), "mine.txt"), "only here");
    for (const dir of [area, path.join(house, "P")]) fs.mkdirSync(dir, { recursive: true });
    writeJson(path.join(far, "backups", "places.json"), [{ dir: house, project }]);
    writeJson(path.join(far, "backups", `${path.basename(area)}.json`), { kind: "merge", folder: area, project });
    writeJson(paths.settings, {});
  };
  const places = [path.join(full, "recovery"), house, area];
  const all = () => fs.readdirSync(paths.accounts, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
  seed();
  assert.deepEqual((await uninstall({ ...parts, chats: false })).kept.sort(), places.toSorted());
  // A file another program holds, as on Windows.
  const { rmSync } = fs, mock = t.mock.method(fs, "rmSync", (file, ...more) => {
    if (platform === "win32" && path.basename(file) === "chats") throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return rmSync(file, ...more);
  });
  const { kept } = await uninstall({ ...parts, chats: true });
  mock.mock.restore();
  assert.deepEqual(kept.sort(), places.toSorted());
  assert.ok(all().includes("mine.txt") && fs.existsSync(area) && fs.existsSync(path.join(house, "P")));
  if (platform === "darwin") {
    assert.deepEqual(all().sort(), ["Lies mich.txt", "consens-saved-0123456789abcdef.json", "mine.txt", "places.json", "record.json"]);
    assert.deepEqual(started, []);
  } else {
    // What is left for the program that runs after this one names the chats and nothing above them.
    assert.equal(started.length, 1);
    for (const dir of [full, far]) assert.ok(started[0].includes(`'${path.join(dir, "chats")}'`));
    assert.ok(!["accounts", "a", "c", "recovery", "backups"].some((name) => started[0].includes(`${path.sep}${name}'`)), started[0]);
  }
});

test("removing it says where the backups are and who may delete them", async (t) => {
  const paths = place(t), slot = backupSlot(privateDir(path.join(paths.accounts, KEY, "recovery")), { project: "P" });
  fs.writeFileSync(path.join(slot, "mine.txt"), "only here");
  for (const [lang, text] of [["de", /Sicherungen sind noch da.*selbst löschen/s], ["en", /backups are still there.*delete them yourself/s]]) {
    const said = [];
    await main(["uninstall"], { env: { ...process.env, CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, LANG: lang, LC_ALL: lang }, ask: async () => (lang === "de" ? "j" : "y"), print: (line) => said.push(line) });
    assert.match(said.join("\n"), text);
    assert.ok(said.join("\n").includes(path.join(paths.accounts, KEY, "recovery")));
    assert.equal(fs.readFileSync(path.join(slot, "mine.txt"), "utf8"), "only here");
  }
});

test("the sleep setting is read as each system prints it", async () => {
  const print = (stdout) => ({ execute: async () => ({ code: 0, stdout }) });
  const text = "Battery Power:\n sleep                1\n displaysleep 2\nAC Power:\n Sleep On Power Button 1\n displaysleep         20\n sleep                15 (sleep prevented by x)\n";
  assert.equal(await sleepMinutes({ platform: "darwin", ...print(text) }), 15);
  assert.equal(await sleepMinutes({ platform: "win32", ...print("Min: 0x00000000\nMax: 0xffffffff\nNetz: 0x00000708\nAkku: 0x0000012c\n") }), 30);
  assert.equal(await sleepMinutes({ platform: "linux", execute: async (_program, args) => ({ code: 0, stdout: args.at(-1).endsWith("type") ? "'suspend'" : "uint32 1200" }) }), 20);
  assert.equal(await sleepMinutes({ platform: "linux", execute: async () => ({ code: -1, stdout: "" }) }), null);
});

test("doctor explains why a different folder was spared", async (t) => {
  const paths = place(t);
  connected(paths);
  const folder = path.join(readDevice(paths).dir, "recovery");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "saved"), "only here");
  const door = await listen(paths, { status: () => ({ online: true, keptOther: true }) });
  t.after(() => door.close());
  const driver = { look: async () => ({ state: "ready" }) };
  const lines = await examine({ paths, service: { installed: () => true }, drivers: { claude: driver, chatgpt: driver }, minutes: async () => null, sandbox: async () => true });
  const [, key] = lines.find(([, name]) => name === "doctor.copy_kept");
  const saved = lines.find(([, name]) => name === "doctor.recovery");
  assert.deepEqual(saved[2], { size: 1, folder: fs.realpathSync.native(folder) });
  for (const lang of ["de", "en"]) assert.ok(say(saved[1], lang, saved[2]).includes(fs.realpathSync.native(folder)));
  assert.match(say(key, "de"), /nicht sicher entfernen.*Prüfe die Kopie/);
  assert.match(say(key, "en"), /could not safely remove.*Check the copy/);
});

test("status names the installed Claude binary even before a new PATH takes effect", t => {
  const home = tempDir(t);
  t.mock.method(os, "homedir", () => home);
  const login = () => describe("claude", { state: "signed_out" })[1].login;
  assert.equal(login(), "claude auth login");
  const bin = path.join(home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const windows = process.platform === "win32";
  fs.writeFileSync(path.join(bin, windows ? "claude.exe" : "claude"), "");
  assert.equal(login(), windows ? '& "$HOME/.local/bin/claude.exe" auth login' : "~/.local/bin/claude auth login");
});

test("every state has words, and the doctor finishes without anything installed", async (t) => {
  for (const id of PROVIDERS) {
    for (const state of ["absent", "signed_out", "ready", "limited", "installing", "signing_in", "error"]) {
      for (const detail of ["", "update_required", "not_eligible", "provider_error"]) {
        const [key, values] = describe(id, { state, detail, account: "" });
        for (const lang of ["de", "en"]) assert.ok(!/undefined|\{|\}/.test(say(key, lang, { command: "x", ...values })));
      }
    }
  }
  const driver = { look: async () => { throw new Error("x"); } };
  const lines = await examine({
    paths: place(t), service: { installed: () => false }, base: "https://example.invalid", drivers: { claude: driver, chatgpt: driver },
    request: async () => { throw new Error("offline"); }, minutes: async () => 10, sandbox: async () => false,
  });
  assert.deepEqual(lines.map(([, key]) => key).slice(1, 6), ["unpaired", "doctor.no_reach", "state.error", "state.error", "doctor.no_sandbox"]);
});

test("doctor finds deferred project copies even while the service is stopped", async t => {
  const paths = place(t);
  connected(paths);
  const dir = path.join(readDevice(paths).dir, "copies", "a".repeat(16));
  fs.mkdirSync(dir, { recursive: true });
  const folder = path.join(paths.files, "Example-12345678");
  fs.mkdirSync(folder, { recursive: true });
  writeJson(path.join(dir, "copy.json"), { folder, made: identityOf(folder), going: true, pending: "changed" });
  for (const name of ["Example-12345678", ".Example-12345678.leaving"]) {
    if (name.startsWith(".")) {
      fs.renameSync(folder, path.join(paths.files, name));
      fs.mkdirSync(folder);
    }
    const lines = await examine({ paths, drivers: {}, request: async () => ({ status: 200 }), minutes: async () => null, sandbox: async () => true });
    const [, key, values] = lines.find(([, name]) => name === "doctor.copy_pending");
    assert.equal(values.folder, name);
    for (const lang of ["de", "en"]) {
      const text = say(key, lang, values);
      assert.ok(text.includes(name));
      assert.ok(!text.includes(paths.files));
    }
  }
});

test("repair in the terminal postpones a busy service without declaring success or suggesting another start", async t => {
  const { main } = await import("../../connect/cli.mjs");
  const paths = place(t);
  writeJson(paths.device, { id: "original", token: TOKEN, account: "first@example.com", key: KEY, base: "http://127.0.0.1:8080" });
  const door = await listen(paths, { status: () => ({ pid: 3, busy: true }) });
  t.after(() => door.close());
  t.mock.method(Service.prototype, "installed", () => false);
  t.mock.method(Service.prototype, "install", () => assert.fail("busy service"));
  for (const lang of ["de", "en"]) {
    const lines = [];
    const result = await main(["repair", "--home", paths.home], {
      env: { LANG: lang, CONSENS_FILES: paths.files }, print: text => lines.push(text),
    });
    assert.equal(result, 1);
    assert.deepEqual(lines, [say("doctor.busy", lang)]);
  }
});

test("an installer line keeps the same account and switches only after an explicit yes and saved access", async t => {
  const { main } = await import("../../connect/cli.mjs");
  const paths = place(t);
  const old = { id: "original", token: TOKEN, account: "first@example.com", key: KEY };
  const key = "d1".repeat(12);
  const next = { device_id: "new", token: "cns_dev_" + "b".repeat(43), account_key: key };
  const pages = { "/connect/pair/inspect": { account: old.account }, "/connect/device": () => [204, ""],
    "/connect/pair": () => [201, next] };
  const server = await FakeServer.open(t, { pages });
  writeJson(paths.device, { ...old, base: server.base });
  const original = fs.readFileSync(paths.device);
  const repairs = t.mock.method(Service.prototype, "repair", async () => ({ ok: true, reason: null }));
  const lines = [];
  const line = (...answers) => main(["repair", "K7QXM-3PRTA", "--home", paths.home, "--base", server.base, "--no-service"], {
    env: { LANG: "en", CONSENS_FILES: paths.files }, print: text => lines.push(text), ask: async prompt => {
      lines.push(prompt);
      assert.equal(readDevice(paths).id, old.id);
      assert.ok(!server.left.includes("Bearer " + old.token));
      return answers.shift() ?? null;
    },
  });
  const worker = await listen(paths, { status: () => ({ pid: 3, device: old.id, online: true }) });
  try {
    assert.equal(await line(), 0);
    assert.equal(repairs.mock.callCount(), 1);
  } finally { await worker.close(); }
  pages["/connect/pair/inspect"] = { account: "next@example.com" };
  for (const answer of ["", "no", null]) {
    lines.length = 0;
    assert.equal(await line(answer), 1);
    assert.match(lines.join(" "), /first@example.com.*next@example.com.*switch/is);
    assert.deepEqual(fs.readFileSync(paths.device), original);
  }
  assert.ok(!server.asked.includes("/connect/pair"));
  assert.equal(await line("yes", null), 1);
  const access = path.join(paths.accounts, key, "access.json");
  fs.mkdirSync(access, { recursive: true });
  assert.equal(await line("yes", ""), 1);
  assert.ok(!server.left.includes("Bearer " + old.token));
  assert.deepEqual(fs.readFileSync(paths.device), original);
  fs.rmdirSync(access);
  assert.equal(await line("yes", ""), 0);
  assert.equal(readDevice(paths).id, next.device_id);
  assert.equal(readJson(access).most, "own");
  assert.equal(server.left.at(-1), "Bearer " + old.token);
});

test("the installer explains a running answer before an account change, Enter leaves it alone", async t => {
  const { main } = await import("../../connect/cli.mjs");
  const paths = place(t);
  const server = await FakeServer.open(t, { pages: account("next@example.com", "d1".repeat(12)) });
  const old = { id: "original", token: "cns_dev_" + "b".repeat(43), account: "first@example.com", key: KEY, base: server.base };
  writeJson(paths.device, old);
  let stops = 0;
  const door = await listen(paths, {
    status: () => ({ online: true, busy: true }),
    stop: () => { stops++; setImmediate(() => door.close()); return {}; },
  });
  t.after(() => door.close());
  for (const confirm of ["", "yes"]) {
    const prompts = [], answers = [confirm, "3"];
    const result = await main(["repair", "K7QXM-3PRTA", "--home", paths.home, "--base", server.base, "--no-service"], {
      env: { LANG: "en", CONSENS_FILES: paths.files }, print() {}, ask: async prompt => { prompts.push(prompt); return answers.shift(); },
    });
    assert.equal(result, confirm ? 0 : 1);
    assert.equal(stops, confirm ? 1 : 0);
    assert.equal(readDevice(paths).id, confirm ? "d1" : old.id);
    assert.match(prompts[0], /interrupt.*answer.*Enter = no/i);
  }
});

test("after a switch a failed background start uses this terminal on every system", async () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    for (const install of [async () => false, async () => true, async () => { throw new Error("unavailable"); }]) {
      const start = status => startPaired({ service: { platform, install }, switching: true, wait: async () => {}, status });
      assert.equal(await start(() => null), "foreground");
      assert.equal(await start(() => ({ online: false })), "waiting");
    }
  }
});

async function switchInstaller(t, program, install) {
  const { main } = await import("../../connect/cli.mjs");
  const paths = place(t);
  const pages = account("next@example.com", "d1".repeat(12));
  const server = await FakeServer.open(t, { pages });
  writeJson(paths.device, { id: "original", token: "cns_dev_" + "b".repeat(43), account: "first@example.com", key: KEY, base: server.base });
  fs.mkdirSync(paths.app, { recursive: true });
  fs.writeFileSync(path.join(paths.app, "consens-connect.mjs"), program);
  t.mock.method(Service.prototype, "install", install);
  const lines = [], answers = ["yes", "3"];
  const run = () => main(["repair", "K7QXM-3PRTA", "--home", paths.home, "--base", server.base], {
    env: { LANG: "en", CONSENS_FILES: paths.files }, print: line => lines.push(line), ask: async () => answers.shift(),
  });
  return { paths, pages, lines, run };
}

test("a delayed sign-out after the stop timeout cannot confirm the new account", async t => {
  const { paths, pages, lines, run } = await switchInstaller(t, `
    import fs from "node:fs";
    const home = process.argv.at(-1);
    fs.writeFileSync(home + "/started", JSON.parse(fs.readFileSync(home + "/device.json")).id);
    process.send("welcome");
  `, async () => false);
  const old = await listen(paths, {
    status: () => ({ pid: 123, online: true }),
    stop: async () => { await sleep(5350); return {}; },
  });
  t.after(() => old.close());
  pages["/connect/device"] = () => { setTimeout(() => old.close(), 500); return [204, ""]; };
  assert.equal(await run(), 0);
  assert.ok(!lines.includes(say("pair.done", "en")), lines.join("\n"));
  assert.equal(lines.at(-1), say("pair.running", "en"));
  assert.equal(fs.readFileSync(path.join(paths.home, "started"), "utf8"), "d1");
});

test("a queued Windows task and a crashing replacement leave repair instructions", async t => {
  const { lines, run } = await switchInstaller(t, "process.exit(1)", async function () {
    this.platform = "win32";
    this.wait = async () => {};
    return true;
  });
  assert.equal(await run(), 1);
  assert.match(lines.at(-1), / repair\b/);
  assert.doesNotMatch(lines.join("\n"), /continue on consens.io/i);
});

test("only a fresh online worker of the paired device confirms the switch", async () => {
  const reports = [{ pid: 11, device: "next", online: true }, { pid: 12, device: "other", online: true },
    { pid: 13, device: "next", online: false }, { pid: 13, device: "next", online: true }];
  assert.equal(await startPaired({ service: { install: async () => true }, switching: true, previousPid: 11, device: "next",
    status: () => reports.shift(), wait: async () => {} }), "done");
  assert.equal(reports.length, 0);
});

test("a repaired installation can start its verified previous version for the new account", {
  skip: !fs.existsSync("static/connect/consens-connect-1.17.20.mjs"),
}, async t => {
  const { paths, lines, run } = await switchInstaller(t, "process.exit(1)", async function () {
    const home = path.dirname(paths.home);
    const child = spawn(process.execPath, ["static/connect/consens-connect-1.17.20.mjs", "work"], {
      env: { HOME: home, USERPROFILE: home, CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, PATH: "" },
      stdio: "ignore",
    });
    t.after(() => child.kill());
    await until(async () => (await tell(paths, "status"))?.online);
    this.wait = async () => {};
    return true;
  });
  assert.equal(await run(), 0, lines.join("\n"));
  assert.equal(lines.at(-1), say("pair.done", "en"));
});
