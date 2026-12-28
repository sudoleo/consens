import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { logger, survive } from "../../connect/log.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { Unknown } from "../../connect/unknown.mjs";
import { Updater } from "../../connect/update.mjs";
import { Xcode } from "../../connect/xcode.mjs";
import { tempDir } from "./helpers.mjs";

const privateText = String.raw`private-note C:\Users\Fictiona\Draft /home/Fictiona/Notes
fictiona@example.test https://example.test/a?search=hidden#fragment`;

function records(paths) {
  return fs.readFileSync(paths.log, "utf8").trim().split("\n").map(line => {
    const { at, ...record } = JSON.parse(line);
    assert.equal(new Date(at).toISOString(), at);
    return record;
  });
}

test("update failures keep only a diagnostic category in the actual log", async t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const expected = [];
  for (const [failure, category] of [
    [Object.assign(new Error(privateText), { code: "EACCES" }), "EACCES"],
    [new TypeError(privateText, { cause: { code: "ECONNRESET" } }), "ECONNRESET"],
    [Object.assign(new Error(privateText), { code: "EDQUOT" }), "EDQUOT"],
    [new TypeError(privateText, { cause: { code: "UND_ERR_SOCKET" } }), "UND_ERR_SOCKET"],
    [new TypeError(privateText), "TypeError"],
    [Object.assign(new Error("status 500 " + privateText), { code: privateText, name: privateText }), "Error"],
    [new Error("checksum"), "checksum"],
    [new Error("size"), "size"],
    [{ get message() { throw new Error(privateText); } }, "Error"],
    [null, "Error"],
  ]) {
    const request = async () => { throw failure; };
    const updater = new Updater({ paths, base: "https://example.test", request, log: logger(paths) });
    assert.equal(await updater.fetch(), false);
    expected.push({ event: "update_failed", error: category });
  }
  for (const [response, category] of [[new Response("", { status: 503 }), "status 503"], [new Response(privateText), "SyntaxError"]]) {
    const updater = new Updater({ paths, base: "https://example.test", request: async () => response, log: logger(paths) });
    assert.equal(await updater.fetch(), false);
    expected.push({ event: "update_failed", error: category });
  }
  assert.deepEqual(records(paths), expected);
});

test("external error fields cannot smuggle text or objects into the log", t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const log = logger(paths);
  log("save_failed", { error: privateText });
  log("pairing_failed", { code: { message: privateText } });
  log("run_ended", { code: "provider_busy" });
  const listeners = new Map();
  t.mock.method(process, "on", (event, listener) => listeners.set(event, listener));
  survive(log);
  listeners.get("unhandledRejection")({ name: "Fictiona", code: privateText });
  listeners.get("uncaughtException")(new RangeError(privateText));
  listeners.get("uncaughtException")({ code: "EPIPE", message: privateText });
  assert.deepEqual(records(paths), [
    { event: "save_failed", error: "Error" },
    { event: "pairing_failed", code: "Error" },
    { event: "run_ended", code: "provider_busy" },
    { event: "error", error: "Error" },
    { event: "error", error: "RangeError" },
    { event: "error", error: "EPIPE" },
  ]);
});

test("a failed simulator build reports the reason without compiler output", async t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const xcode = new Xcode({ dir: paths.tmp, find: () => "/synthetic", log: logger(paths) });
  xcode.tool = async args => ({ code: args.includes("--version") ? 0 : 1, stdout: "", stderr: privateText });
  await assert.rejects(xcode.devices(), { code: "unknown_xcode", detail: "" });
  await assert.rejects(xcode.boot("synthetic"), { code: "no_boot", detail: "" });
  await assert.rejects(xcode.make(), { code: "no_helper", detail: "" });
  assert.deepEqual(records(paths), [{ event: "simulator_build_failed", error: "no_helper", code: 1 }]);
});

test("an occupied update lock remains identifiable without logging the file name", t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const updater = new Updater({ paths, log: logger(paths) });
  writeJson(updater.stateFile, { version: updater.version, trial: true });
  const lock = updater.stateFile + ".lock";
  fs.writeFileSync(lock, process.ppid + " other");
  // Move past the lock timeout without making the test wait for a live parent.
  let now = Date.now();
  t.mock.method(Date, "now", () => now += 5000);
  assert.equal(updater.settle(), false);
  assert.deepEqual(records(paths), [{ event: "update_pending", error: "lock" }]);
  assert.equal(fs.readFileSync(lock, "utf8"), process.ppid + " other");
  assert.equal(updater.state.trial, true);
});

test("unknown provider events cannot log a drive path, URL or non-string name", t => {
  const paths = locate({ CONSENS_HOME: tempDir(t) });
  const unknown = new Unknown("chatgpt", logger(paths));
  for (const name of ["turn/telepathy", "turn/telepathy", "C:/Users/Fictiona/Notes",
    "file:///Users/Fictiona", "https://fictiona.test/user", "/home/Fictiona",
    "turn/../Fictiona", "turn/update?name=Fictiona", ["private"]]) unknown.heard("event", name);
  assert.deepEqual(records(paths).map(row => row.name), ["turn/telepathy", ""]);
});
