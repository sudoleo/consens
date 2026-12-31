import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { main } from "../../connect/cli.mjs";
import { listen } from "../../connect/control.mjs";
import { describe, examine, planChecks } from "../../connect/doctor.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { ChatGPTAccount, PLAN_SCOPE } from "../../connect/providers/siwc.mjs";
import { say } from "../../connect/text.mjs";
import { connected, tempDir } from "./helpers.mjs";

const roomy = { bsize: 1024 ** 2, blocks: 100 * 1024, bavail: 20 * 1024 };
const ready = { look: async () => ({ state: "ready" }) };
const check = (paths, more = {}) => examine({
  paths, drivers: { claude: ready }, request: async () => ({ status: 200 }),
  minutes: async () => 15, sandbox: async () => true, statfs: async () => roomy, ...more,
});
// Match realpath's expansion of short Windows names such as RUNNER~1.
const nativeTempDir = () => fs.realpathSync.native(tempDir());
const place = () => locate({ CONSENS_HOME: path.join(nativeTempDir(), "home"), CONSENS_FILES: path.join(nativeTempDir(), "files") });
const disks = (lines) => lines.filter(([, key]) => key.startsWith("doctor.disk"));
const link = (target, dir) => fs.symlinkSync(target, dir, process.platform === "win32" ? "junction" : "dir");

test("an unreachable download is not a busy account in status or diagnostics", () => {
  for (const id of ["claude", "gemini"]) {
    const status = { state: "absent", detail: "provider_busy" };
    assert.equal(describe(id, status)[0], "doctor.download");
    assert.equal(planChecks(id, status)[0].key, "doctor.download");
  }
});

test("doctor follows independent drives for Connect, chat history and working files without reading projects", async t => {
  const paths = place();
  const home = nativeTempDir(), chats = nativeTempDir(), files = nativeTempDir();
  link(home, paths.home);
  const device = connected(paths);
  fs.mkdirSync(device.dir, { recursive: true });
  link(chats, path.join(device.dir, "chats"));
  link(files, paths.files);
  fs.writeFileSync(path.join(files, "project.txt"), "private");
  writeJson(paths.settings, { commands: {} });
  const reads = [];
  for (const name of ["readFileSync", "readdirSync"]) {
    const original = fs[name];
    t.mock.method(fs, name, (file, ...args) => {
      reads.push(file);
      return original(file, ...args);
    });
  }
  const seen = [];
  const lines = await check(paths, { statfs: async dir => {
    seen.push(dir);
    return { ...roomy, bavail: dir === chats ? 0 : dir === files ? 512 : roomy.bavail };
  } });
  assert.deepEqual(seen.sort(), [home, chats, files].sort());
  assert.deepEqual(disks(lines), [
    [true, "doctor.disk", { place: "home", free: "20480 MiB" }],
    [false, "doctor.disk_full", { place: "chats" }],
    [false, "doctor.disk_low", { place: "files", free: "512 MiB" }],
  ]);
  assert.ok(reads.includes(paths.settings));
  assert.ok(reads.every(file => ![files, paths.files, chats].some(dir => file.startsWith(dir))));
  assert.ok(!JSON.stringify(lines).includes(home));
  assert.deepEqual(fs.readdirSync(chats), []);
  assert.deepEqual(fs.readdirSync(files), ["project.txt"]);
});

test("doctor distinguishes missing directories from broken links and failed measurements", async () => {
  const parent = nativeTempDir(), mount = path.join(nativeTempDir(), "mount");
  link(parent, mount);
  const paths = locate({ CONSENS_HOME: path.join(mount, "missing"), CONSENS_FILES: path.join(nativeTempDir(), "files") });
  link(path.join(nativeTempDir(), "gone"), paths.files);
  const seen = [];
  const lines = await check(paths, { statfs: async dir => {
    seen.push(dir);
    return roomy;
  } });
  assert.deepEqual(seen, [parent]);
  assert.deepEqual(disks(lines).map(([, key]) => key), ["doctor.disk", "doctor.disk_unknown"]);
  assert.deepEqual(fs.readdirSync(parent), []);
  assert.ok(!lines.some(([, key]) => key.startsWith("doctor.settings")));
  const other = place();
  const failed = await check(other, { statfs: async dir => {
    if (dir === path.dirname(other.home)) throw new Error("private");
    return roomy;
  } });
  assert.deepEqual(disks(failed).map(([ok, key]) => [ok, key]), [[false, "doctor.disk_unknown"], [true, "doctor.disk"]]);
});

test("unreadable settings and pairing are reported separately without changing files or aborting other checks", async t => {
  const paths = place();
  connected(paths);
  writeJson(paths.settings, {});
  const before = fs.readdirSync(paths.home).map(name => fs.readFileSync(path.join(paths.home, name)));
  const read = fs.readFileSync;
  const mock = t.mock.method(fs, "readFileSync", (file, ...args) => {
    if ([paths.settings, paths.device].includes(file)) throw Object.assign(new Error("private"), { code: "EACCES" });
    return read(file, ...args);
  });
  const lines = await check(paths);
  mock.mock.restore();
  assert.deepEqual(fs.readdirSync(paths.home).map(name => fs.readFileSync(path.join(paths.home, name))), before);
  const keys = lines.map(([, key]) => key);
  for (const key of ["doctor.settings_read", "doctor.pair_read", "doctor.reach", "state.ready", "doctor.sandbox", "doctor.sleep"]) assert.ok(keys.includes(key), key);
  assert.ok(!keys.includes("unpaired"));
  assert.ok(!JSON.stringify(lines).includes("private"));
  assert.equal(disks(lines).length, 2);
});

test("invalid settings and damaged pairing are never silently replaced or quoted", async () => {
  const paths = place();
  connected(paths);
  fs.writeFileSync(paths.device, "private!");
  for (const content of ["{private", "null", "[]", "false", '{"claude":true}']) {
    fs.writeFileSync(paths.settings, content);
    const lines = await check(paths);
    assert.ok(lines.some(([ok, key]) => ok === false && key === "doctor.settings_damaged"));
    assert.ok(lines.some(([ok, key]) => ok === false && key === "doctor.pair_damaged"));
    assert.ok(!JSON.stringify(lines).includes("private"));
    assert.equal(fs.readFileSync(paths.settings, "utf8"), content);
    assert.equal(fs.readFileSync(paths.device, "utf8"), "private!");
  }
});

test("the default provider check cannot refresh an expired ChatGPT login", async t => {
  const paths = place();
  const account = new ChatGPTAccount(paths.chatgpt);
  account.save({ client_id: "example", scopes: [PLAN_SCOPE], refresh_token: "test", expires_at: 1 });
  const access = t.mock.method(ChatGPTAccount.prototype, "accessToken", async () => { throw new Error("unexpected renewal"); });
  const marker = path.join(paths.home, "ran");
  const hint = path.join(paths.home, "claude");
  fs.writeFileSync(hint, '#!/bin/sh\ntouch "$(dirname "$0")/ran"\n', { mode: 0o700 });
  writeJson(paths.settings, { claude: hint });
  const lines = await check(paths, { drivers: undefined });
  assert.equal(access.mock.callCount(), 0);
  assert.ok(!fs.existsSync(marker));
  assert.ok(lines.some(([, key]) => key === "doctor.claude_found"));
  assert.ok(lines.some(([, key]) => key === "doctor.chatgpt_login"));
});

test("storage problems have actionable words in both languages", () => {
  for (const lang of ["de", "en"]) {
    for (const key of ["disk", "disk_low", "disk_full", "disk_unknown", "settings_read", "settings_damaged", "pair_read", "pair_damaged", "chatgpt_login"]) {
      const place = say("doctor.files", lang);
      const text = say(`doctor.${key}`, lang, { place, free: "5 MiB" });
      assert.doesNotMatch(text, /undefined|[{}]/);
      if (key.startsWith("disk")) assert.ok(text.includes(place));
      if (key.startsWith("settings")) assert.ok(text.includes("settings.json"));
    }
  }
});

test("the CLI labels the affected drive and returns a failure without mutating Connect data", async t => {
  const paths = place();
  connected(paths);
  fs.mkdirSync(paths.files);
  const providers = { claude: { state: "ready" }, chatgpt: { state: "ready" } };
  const door = await listen(paths, { status: () => ({ online: true, providers }) });
  t.after(() => door.close());
  t.mock.method(fs.promises, "statfs", async dir => dir === paths.files ? { ...roomy, bavail: 0 } : roomy);
  const before = fs.readdirSync(paths.home);
  for (const LANG of ["de", "en"]) {
    const output = [];
    const env = { CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, LANG };
    assert.equal(await main(["doctor"], { env, print: line => output.push(line) }), 1);
    assert.ok(output.some(line => line.startsWith(LANG === "de" ? "! Arbeitsdateien: Kein Speicherplatz" : "! Working files: No space")));
    assert.ok(output.some(line => line.startsWith("✓ Claude:")));
    assert.ok(output.some(line => line.startsWith("✓ ChatGPT:")));
    assert.ok(output.every(line => !line.includes(paths.files) && !line.includes(paths.home)));
    assert.deepEqual(fs.readdirSync(paths.home), before);
  }
});

test("doctor distinguishes incomplete records from an absent or revoked pairing", async () => {
  const paths = place();
  const keys = async () => (await check(paths)).map(([, key]) => key);
  assert.ok((await keys()).includes("unpaired"));
  writeJson(paths.device, { revoked: true });
  assert.ok((await keys()).includes("status.revoked"));
  for (const invalid of [null, {}, { token: "private", account: "private", key: "?" }]) {
    fs.writeFileSync(paths.device, JSON.stringify(invalid));
    assert.ok((await keys()).includes("doctor.pair_damaged"));
    assert.deepEqual(JSON.parse(fs.readFileSync(paths.device)), invalid);
  }
  connected(paths);
  writeJson(paths.left, { token: 17 });
  const result = await keys();
  assert.ok(result.includes("doctor.pair_damaged"));
  assert.equal(result.filter(key => key === "doctor.disk").length, 2);
});

test("doctor never reports free space from an unwritable ancestor of a missing drive", async t => {
  const paths = place();
  const parent = path.dirname(paths.files);
  const access = fs.promises.access;
  t.mock.method(fs.promises, "access", async (dir, mode) => {
    if (dir === parent && (mode & fs.constants.W_OK)) throw Object.assign(new Error("private"), { code: "EACCES" });
    return access(dir, mode);
  });
  const seen = [];
  const lines = await check(paths, { statfs: async dir => { seen.push(dir); return roomy; } });
  assert.deepEqual(disks(lines).map(([, key]) => key), ["doctor.disk", "doctor.disk_unknown"]);
  assert.deepEqual(seen, [path.dirname(paths.home)]);
  assert.deepEqual(fs.readdirSync(parent), []);
});

test("doctor follows a settings file link and reports a broken target", { skip: process.platform === "win32" }, async () => {
  const paths = place();
  const target = path.join(nativeTempDir(), "config.json");
  writeJson(target, {});
  fs.mkdirSync(paths.home);
  fs.symlinkSync(target, paths.settings);
  assert.ok(!(await check(paths)).some(([, key]) => key.startsWith("doctor.settings")));
  fs.unlinkSync(target);
  assert.ok((await check(paths)).some(([, key]) => key === "doctor.settings_read"));
  assert.ok(fs.lstatSync(paths.settings).isSymbolicLink());
});

test("doctor labels the last service report and a provider limit alone is informational", async t => {
  const paths = place();
  connected(paths);
  const providers = { claude: { state: "limited" }, chatgpt: { state: "ready" } };
  const door = await listen(paths, { status: () => ({ online: true, providers }) });
  t.after(() => door.close());
  const lines = await check(paths, { drivers: undefined, service: { installed: () => true } });
  assert.equal(lines.filter(([ok]) => ok === false).length, 0);
  assert.ok(lines.some(([ok, key]) => key === "state.limited" && ok === null));
  assert.ok(lines.some(([ok, key]) => key === "doctor.service_state" && ok === null));
});

test("signing out says which sign-ins stay, of Google's only where that plan is open", async t => {
  for (const [allowed, said] of [[["claude", "chatgpt"], ["logout.done", "logout.claude"]], [["claude", "chatgpt", "gemini"], ["logout.done", "logout.claude", "logout.gemini"]]]) {
    const paths = place();
    connected(paths);
    const door = await listen(paths, { status: () => ({ online: true, providers: {}, allowed }), logout: () => ({ revoked: true }) });
    t.after(() => door.close());
    const output = [], env = { CONSENS_HOME: paths.home, CONSENS_FILES: paths.files, LANG: "de" };
    assert.equal(await main(["logout"], { env, print: line => output.push(line) }), 0);
    assert.deepEqual(output, said.map(key => say(key, "de")));
  }
});

test("the offline service can have no provider list yet", async t => {
  const paths = place();
  connected(paths);
  const claude = path.join(paths.home, "test-claude");
  fs.writeFileSync(claude, "");
  writeJson(paths.settings, { claude });
  new ChatGPTAccount(paths.chatgpt).save({ client_id: "one", refresh_token: "r", scopes: [PLAN_SCOPE] });
  const result = await check(paths, { drivers: undefined, live: { online: false, allowed: [], providers: {} } });
  assert.ok(result.some(([, key]) => key === "doctor.claude_found"));
  assert.ok(result.some(([, key]) => key === "doctor.chatgpt_login"));
  assert.doesNotMatch(JSON.stringify(result), /gemini/i);
});

test("login reports the failed attempt even if the account is still ready", async t => {
  const paths = place();
  let attempt;
  const door = await listen(paths, {
    status: () => ({ allowed: ["chatgpt"], providers: { chatgpt: { state: "ready", attempt } } }),
    login: () => { attempt = { at: Date.now(), result: "failed", detail: "browser_failed" }; return { started: true }; },
  });
  t.after(() => door.close());
  const output = [];
  assert.equal(await main(["login"], { env: { CONSENS_HOME: paths.home, LANG: "de" }, print: line => output.push(line) }), 1);
  assert.match(output.join(" "), /Browser/);
});

test("browser launch failure is reported even when the process started", async () => {
  const { openPage } = await import("../../connect/work.mjs");
  const { spawn } = await import("node:child_process");
  await assert.rejects(openPage("unused", () => spawn(process.execPath, ["-e", "process.exit(1)"])), { code: "browser_failed" });
});

test("the system sleep query uses the system program", async () => {
  const { sleepMinutes } = await import("../../connect/doctor.mjs");
  await sleepMinutes({ platform: "linux", execute: async command => {
    assert.equal(command, "/usr/bin/gsettings");
    return { code: 0, stdout: "nothing" };
  } });
});

for (const [status, reason] of [[{ attempt: { detail: "browser_failed" } }, "browser_failed"], [{ models_stale: true }, "models_stale"]]) {
  test("one failed terminal check for " + reason, async () => {
    const paths = place();
    connected(paths);
    const lines = await check(paths, { drivers: { chatgpt: { look: async () => ({ state: "ready", models: [{ id: "model" }], ...status }) } } });
    assert.deepEqual(lines.filter(([, key]) => key === "doctor." + reason).map(([ok]) => ok), [false]);
  });
}
