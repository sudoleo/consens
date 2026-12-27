/** Building, installing and updating the shipped file, with throwaway keys. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";

import { tell } from "../../connect/control.mjs";
import { locate, readJson, writeJson } from "../../connect/paths.mjs";
import { RESTART, Updater, newer, supervise, trusted } from "../../connect/update.mjs";
import { VERSION } from "../../connect/version.mjs";
import { bundle, describe } from "../../scripts/build_connect.mjs";
import { FakeServer, sleep, tempDir, until, tied } from "./helpers.mjs";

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

test("the files in static/connect match the sources", () => {
  const { status, stderr } = spawnSync(process.execPath, ["scripts/build_connect.mjs", "--check"], { encoding: "utf8" });
  assert.equal(status, 0, stderr);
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

function installed(t, base) {
  const dir = tempDir(t);
  const paths = locate({ CONSENS_HOME: path.join(dir, ".consens"), CONSENS_FILES: path.join(dir, "consens") });
  // Stands in for the pinned Node, which is too large to download in a test.
  fs.mkdirSync(path.join(paths.home, "node", "bin"), { recursive: true });
  const pinned = /node_version=(\S+)/.exec(fs.readFileSync("static/connect/install.sh", "utf8"))[1];
  fs.writeFileSync(path.join(paths.home, "node", "bin", "node"), `#!/bin/sh\n[ "$1" = --version ] && { echo v${pinned}; exit; }\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: dir, CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, LANG: "de_DE.UTF-8", CONSENS_BASE: base };
  const install = (...args) => new Promise((resolve) => {
    const child = spawn("/bin/sh", ["static/connect/install.sh", ...args], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { text += chunk; });
    child.on("close", (code) => resolve({ code, text }));
  });
  return { paths, env, install };
}

test("the install script checks the program and changes nothing when it is damaged", posix, async (t) => {
  const bytes = await bundle();
  const pages = shop(describe(bytes), bytes);
  const server = await FakeServer.open(t, { pages });
  const { paths, install } = installed(t, server.base);
  // Without a terminal nobody can say yes, so it ends at the question.
  const first = await install("K7QXM-3PRTA");
  assert.match(first.text, /consens connect wird installiert/);
  assert.equal(first.code, 1);
  assert.ok(fs.readFileSync(path.join(paths.app, "consens-connect.mjs")).equals(bytes));
  assert.ok(!fs.existsSync(paths.device));
  assert.equal(fs.statSync(paths.home).mode & 0o777, 0o700);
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
  const { paths, env, install } = installed(t, server.base);
  await install("K7QXM-3PRTA");
  writeJson(paths.device, { id: "d", token: TOKEN, account: "a@example.com", key: "c0".repeat(12), base: server.base, name: "Test" });
  const running = tied(t, path.join(paths.home, "bin", "consens-connect"), ["run"], { env });
  const ended = new Promise((resolve) => { running.once("exit", resolve); });
  const version = async () => { const live = await tell(paths, "status"); return live?.online && live.version; };
  await until(async () => await version() === VERSION, 15_000);

  Object.assign(pages, shop(describe(next, "99.0.1", own.file), next));
  server.welcome({ version: "99.0.1" });
  await until(async () => await version() === "99.0.1", 15_000);
  await until(() => !readJson(path.join(paths.app, "current.json")).trial);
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
