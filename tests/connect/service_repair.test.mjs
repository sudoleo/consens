import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { locate } from "../../connect/paths.mjs";
import { Service, launchAgent } from "../../connect/service.mjs";
import { tempDir } from "./helpers.mjs";

function setup(platform, more = {}) {
  const home = tempDir(), paths = locate({ CONSENS_HOME: path.join(home, "profile") });
  fs.mkdirSync(paths.home);
  const calls = [];
  const service = new Service({
    home, paths, platform, uid: 501, command: ["node", "/entry", "run"], wait: async () => {},
    status: async () => ({ pid: 3 }), execute: async (_, args) => {
      calls.push(args);
      return { code: 0, stdout: "" };
    }, ...more,
  });
  return { service, calls, paths };
}

test("a repair never ends the program that is answering, or installs a second service for the app", async () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    const { service, calls } = setup(platform);
    assert.deepEqual(await service.inspect(), { ok: false, reason: "missing" });
    for (let i = 0; i < 2; i++) assert.deepEqual(await service.repair(), { ok: true, reason: null });
    assert.ok(service.ours());
    assert.ok(!calls.flat().some(arg => ["bootout", "/End", "/Run", "restart"].includes(arg)), JSON.stringify(calls));
    service.status = async () => ({ host: "desktop" });
    calls.length = 0;
    assert.deepEqual(await service.repair(), { ok: false, reason: "desktop" });
    assert.deepEqual(calls, []);
    service.status = async () => null;
    service.paths = { home: "other" };
    assert.deepEqual(await service.repair(), { ok: false, reason: "other_installation" });
    assert.deepEqual(calls, []);
  }
});

test("Windows distinguishes refusal, a disabled task and a queued task that never starts", async () => {
  for (const [command, reason] of [["/Create", "scheduler"], ["/Run", "scheduler"], ["", "not_running"]]) {
    const { service } = setup("win32", { status: async () => null, execute: async (_, args) => ({ code: args.includes(command) ? 1 : 0 }) });
    assert.deepEqual(await service.repair(), { ok: false, reason });
    if (command === "/Create") assert.equal(service.installed(), false);
  }
  const { service } = setup("win32");
  await service.install();
  service.execute = async () => ({ code: 0, stdout: "<Settings><Enabled>false</Enabled></Settings>" });
  assert.deepEqual(await service.inspect(), { ok: false, reason: "disabled" });
});

test("a disabled LaunchAgent is reported immediately and can be repaired after approval", async () => {
  const { service, calls } = setup("darwin");
  let disabled = true;
  service.execute = async (_, args) => {
    calls.push(args[0]);
    return { code: 0, stdout: disabled ? '"io.consens.connect" => disabled' : "" };
  };
  assert.equal(await service.install(), false);
  assert.equal(service.reason, "disabled");
  assert.ok(!calls.includes("bootout") && !calls.includes("enable"));
  assert.deepEqual(await service.repair(), { ok: false, reason: "disabled" });
  disabled = false;
  assert.ok((await service.repair()).ok);
});

test("a service file that cannot be written reports permissions or space", async t => {
  for (const [code, reason] of [["EACCES", "permission"], ["ENOSPC", "disk_full"]]) {
    const { service } = setup("darwin");
    const mock = t.mock.method(fs, "mkdirSync", () => { throw Object.assign(new Error(), { code }); });
    const result = await service.repair();
    mock.mock.restore();
    assert.deepEqual(result, { ok: false, reason });
  }
});

test("a Mac without confirmed login registration keeps its LaunchAgent, a handover keeps the file until the shell has heard from the app", async () => {
  const { service, paths, calls } = setup("darwin");
  fs.mkdirSync(path.dirname(service.file), { recursive: true });
  const original = launchAgent({ command: ["old", "run"], home: paths.home });
  fs.writeFileSync(service.file, original);
  assert.equal(await service.prepareAdoption(), false);
  assert.equal(fs.readFileSync(service.file, "utf8"), original);
  assert.equal(calls.length, 0);
  assert.equal(await service.prepareAdoption(service.file), true);
  await service.remove();
  assert.ok(calls.some(args => args[0] === "bootout"));
  assert.equal(fs.readFileSync(service.file, "utf8"), original);
});
