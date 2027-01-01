/** On disposable GitHub machines only. This registers a real login service for the runner. */
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { tell } from "../../connect/control.mjs";
import { ownName } from "../../connect/listed.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { locate, readJson, writeJson } from "../../connect/paths.mjs";
import { RELEASE_KEY } from "../../connect/release-key.mjs";
import { Service } from "../../connect/service.mjs";
import { uninstall } from "../../connect/uninstall.mjs";
import { VERSION } from "../../connect/version.mjs";
import { bundle, describe } from "../../scripts/build_connect.mjs";
import { FakeServer, tempDir, until } from "../../tests/connect/helpers.mjs";

import { interactive } from "./pty/terminal.mjs";
import { checkExit } from "./installer-result.mjs";

const windows = process.platform === "win32";
assert.ok(process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted" && (windows || process.platform === "darwin"));
assert.equal(process.arch, process.argv[2]);

test("install from the checkout, interrupt, repeat, start at login, update and remove", { timeout: 420_000 }, async t => {
  const dir = fs.realpathSync.native(tempDir()), root = path.join(dir, "test profile", ".consens");
  const paths = locate({ CONSENS_HOME: root, CONSENS_FILES: path.join(dir, "files") });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  const pem = path.join(dir, "test.pem");
  fs.writeFileSync(pem, privateKey.export({ format: "pem", type: "pkcs8" }));
  const pages = { "/connect/profile": {}, "/connect/device": () => [204, ""],
    "/connect/pair/inspect": () => [404, { code: "invalid_code" }],
    "/connect/pair": () => [201, { device_id: "one", token: "cns_dev_" + "a".repeat(43), account_key: "c0".repeat(12), pending: true }],
    "/connect/device/pairing": () => [204, ""] };
  const server = await FakeServer.open(t, { providers: [], pages });
  const ship = async (version, broken = false) => {
    const bytes = broken ? Buffer.from("process.exit(1);") : Buffer.from(String(await bundle(version)).replace(RELEASE_KEY, key));
    const manifest = describe(bytes, version, pem);
    pages["/static/connect/manifest.json"] = manifest;
    pages["/static/connect/" + manifest.file] = bytes;
    return bytes;
  };
  const bytes = await ship(VERSION);
  const name = windows ? "install.ps1" : "install.sh";
  const installer = path.join(dir, name);
  // Only the trust anchor changes. No production key, no unsigned program, no real account.
  const source = fs.readFileSync("static/connect/" + name, "utf8");
  fs.writeFileSync(installer, source.replace(RELEASE_KEY, key));
  const env = { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", CONSENS_HOME: root, CONSENS_FILES: paths.files, CONSENS_BASE: server.base, CONSENS_TEST_INSTALLER: installer };
  const command = windows ? "powershell.exe" : "/bin/sh";
  const args = windows ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "& ([scriptblock]::Create([IO.File]::ReadAllText($env:CONSENS_TEST_INSTALLER))) K7QXM-3PRTA; exit $LASTEXITCODE"]
    : [installer, "K7QXM-3PRTA"];
  const install = (expected = "success") => new Promise((resolve, reject) => {
    let interrupted = false;
    const child = execFile(command, args, { env, timeout: 210_000 }, (error, out, err) => {
      console.log(out, err);
      try {
        assert.equal(interrupted, expected === "interrupt");
        checkExit(error, out + err, expected);
        resolve();
      } catch (failure) { reject(failure); }
    });
    child.stdin.end();
    if (expected === "interrupt") {
      // No finally/trap can help after a power loss. Kill the actual installer
      // when it asks for the program, with the old runtime still in use.
      const page = server.page.bind(server);
      server.page = async (request, response) => {
        if (request.url !== payload) return page(request, response);
        server.page = page;
        interrupted = child.kill("SIGKILL");
        response.destroy();
      };
    }
  });
  const entry = path.join(paths.app, "consens-connect.mjs");
  const start = path.join(root, "bin", windows ? "consens-connect.cmd" : "consens-connect");
  const runtime = () => {
    const folder = fs.readdirSync(path.join(root, "node")).find(file => file.startsWith("node-v") && file.endsWith("-" + process.arch));
    assert.ok(folder, "expected the pinned Node for " + process.arch);
    return path.join(root, "node", folder, windows ? "node.exe" : "bin/node");
  };
  const version = () => execFileSync(windows ? "cmd.exe" : start, windows ? ["/d", "/c", "consens-connect.cmd", "--version"] : ["--version"],
    { cwd: path.dirname(start), encoding: "utf8", env }).trim();
  await install("invalid_code");
  assert.ok(fs.readFileSync(entry).equals(bytes));
  assert.equal(version(), VERSION);
  assert.equal(execFileSync(runtime(), ["-p", "process.arch"], { encoding: "utf8" }).trim(), process.arch);
  assert.ok(server.asked.includes("/connect/pair/inspect"));
  console.log("Fresh install and signed bundle OK");

  // A locked executable, an interrupted payload and a process that died before cleanup.
  const running = spawn(runtime(), ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => running.kill());
  const payload = "/static/connect/consens-connect-" + VERSION + ".mjs";
  pages[payload] = bytes.subarray(0, 1000);
  await install("checksum");
  assert.equal(version(), VERSION);
  assert.equal(running.exitCode, null);
  pages[payload] = bytes;
  await install("interrupt");
  assert.ok(fs.readdirSync(path.join(root, "node")).some(file => file.startsWith("install.")));
  assert.equal(version(), VERSION);
  await install("invalid_code");
  assert.equal(version(), VERSION);
  assert.equal(server.asked.filter(url => url === "/connect/pair/inspect").length, 2);
  const released = once(running, "exit");
  assert.ok(running.kill());
  await released;
  assert.ok(!fs.readdirSync(path.join(root, "node")).some(file => file.startsWith("install.")));
  console.log("Interrupted download and second install OK");

  pages["/connect/pair/inspect"] = { account: "test@example.com" };
  const service = new Service({ paths, command: [ownName(runtime()), entry, "run"] });
  assert.ok(!service.installed(), "this must be a fresh runner");
  t.after(async () => { if (service.ours()) await service.remove(); });
  const status = () => tell(paths, "status", { timeout: 1500 });
  const transcript = await interactive(command, args, env, [[/test@example\.com[\s\S]*Connect\? \(y\/n\)/, "y"], [/Enter = 3/, ""]]);
  const device = readDevice(paths);
  assert.equal(device?.account, "test@example.com", transcript);
  assert.equal(readJson(path.join(device.dir, "access.json")).most, "own", transcript);
  assert.ok(server.asked.includes("/connect/device/pairing"));
  await until(async () => (await status())?.online, 30_000);
  assert.deepEqual(await service.inspect(), { ok: true, reason: null });
  console.log("Interactive installer paired, Enter stored New folder, service online");
  const chat = path.join(paths.accounts, device.key, "chats", "first", "chat.json");
  writeJson(chat, { title: "Kept" });
  writeJson(paths.settings, { own: true });
  assert.deepEqual(await service.repair(), { ok: true, reason: null });
  await until(async () => (await status())?.online, 30_000);
  const pid = (await status()).pid;
  await install();
  assert.equal((await status()).pid, pid);
  assert.equal(readDevice(paths).token, device.token);
  assert.equal(readJson(paths.settings).own, true);
  assert.equal(readJson(chat).title, "Kept");
  assert.equal(server.asked.filter(url => url === "/connect/pair").length, 1);
  assert.deepEqual(await service.repair(), { ok: true, reason: null });
  assert.equal((await status()).pid, pid);
  pages["/connect/pair/inspect"] = { account: "other@example.com" };
  await interactive(command, args, env, [[/test@example\.com[\s\S]*other@example\.com[\s\S]*Enter = no/, ""]], 1);
  assert.equal(server.asked.filter(url => url === "/connect/pair").length, 1);
  assert.equal(readDevice(paths).token, device.token);
  assert.equal((await status()).pid, pid);
  console.log("Real service, pairing, repeat repair and declining an account switch with Enter OK");

  await ship("99.0.1");
  server.welcome({ version: "99.0.1" });
  await until(async () => (await status())?.version === "99.0.1" && !readJson(path.join(paths.app, "current.json"))?.trial, 30_000);
  await ship("99.0.2", true);
  server.welcome({ version: "99.0.2" });
  // The supervisor can report the rollback before the replacement worker has finished starting.
  await until(async () => {
    const live = await status();
    return live?.online && live.update?.result === "rolled_back";
  }, 30_000);
  assert.equal((await status()).version, "99.0.1");
  assert.equal(version(), "99.0.1");
  console.log("Signed update and rollback OK");

  const removed = await uninstall({ paths, service, account: { record: () => null }, chats: false });
  assert.ok(!removed.serviceFailed, "could not remove the test service");
  assert.equal(await status(), null);
  assert.equal(service.installed(), false);
  assert.equal(readJson(chat).title, "Kept");
  const runtimeDir = path.join(root, "node");
  const remaining = () => [start, entry, runtimeDir].filter(file => fs.existsSync(file));
  try {
    await until(() => !remaining().length, 20_000);
  } catch (error) {
    const left = remaining().map(file => path.relative(root, file));
    if (fs.existsSync(runtimeDir)) left.push(...fs.readdirSync(runtimeDir, { recursive: true }));
    throw new Error("Still installed: " + left.join(", "), { cause: error });
  }
  console.log("Uninstalled, chat preserved");
});
