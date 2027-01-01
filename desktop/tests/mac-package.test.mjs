import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { contents, hash, mac, rights, source } from "../mac/package.mjs";
import { evidence, finish, notarize, unpack, verify, versionForRelease } from "../../scripts/sign_mac.mjs";

const sha = "a".repeat(40);
const version = "1.18.0";
const id = 715;
const project = 934855738;

test("the receipt belongs to both processors of the selected run", () => {
  const repository = { id: project };
  const result = { id, repository, head_repository: repository, event: "workflow_dispatch", head_branch: "main", head_sha: sha, path: ".github/workflows/desktop.yml", conclusion: "success", run_attempt: 1 };
  const jobs = ["mac", "mac-other"].map((name, index) => ({
    name, run_id: id, head_sha: sha, labels: [index ? "macos-15-intel" : "macos-15"], conclusion: "success",
    steps: [{ name: index ? "Check the same package and Connect bundle" : "Check approved Connect", conclusion: "success" }, { name: "update", conclusion: "success" }],
  }));
  const artifact = { name: "mac-test-only", id: 21, digest: "sha256:" + sha.repeat(2).slice(0, 64), workflow_run: { id, head_sha: sha, head_branch: "main", repository_id: project, head_repository_id: project } };
  assert.equal(evidence(sha, id, result, jobs, [artifact]), artifact);
  for (const change of [{ run_attempt: 2 }, { event: "push" }, { head_branch: "other" }, { head_sha: "b" }, { path: "other" }, { conclusion: "failure" }])
    assert.throws(() => evidence(sha, id, { ...result, ...change }, jobs, [artifact]));
  for (const pair of [jobs.slice(1), jobs.concat(jobs), [{ ...jobs[0], steps: [] }, jobs[1]]])
    assert.throws(() => evidence(sha, id, result, pair, [artifact]));
  for (const items of [[artifact, artifact], [{ ...artifact, expired: true }], [{ ...artifact, workflow_run: { ...artifact.workflow_run, id: 1 } }]])
    assert.throws(() => evidence(sha, id, result, jobs, items));
  assert.throws(() => unpack("", Buffer.from("other"), artifact.digest, version));
  assert.equal(versionForRelease({ version, file: "consens-connect-1.18.0.mjs" }), version);
  for (const previous of ["1.17.17", "1.17.19"]) assert.throws(() => versionForRelease({ version: previous, file: "consens-connect-" + previous + ".mjs" }));
});

test("the notary tool and the receipt agree", () => {
  const receipt = { status: "Accepted", id: "8ced9704-fa95-4bfc-a0d8-c29dee23fbd1" };
  const fake = (status, data) => () => ({ status, stdout: JSON.stringify(data) });
  notarize("fixture", fake(0, receipt));
  for (const call of [fake(1, receipt), fake(null, receipt), fake(0, {}), fake(0, { status: "Accepted" }), fake(0, { ...receipt, id: "x" }), fake(0, { ...receipt, status: "Invalid" })])
    assert.throws(() => notarize("fixture", call));
});

test("the app has no extra rights and Node needs booleans", () => {
  const jit = "com.apple.security.cs.allow-jit";
  rights({}, false);
  rights({ [jit]: true }, true);
  for (const value of ["true", 1, false, null]) assert.throws(() => rights({ [jit]: value }, true));
  assert.throws(() => rights({ [jit]: true }, false));
  assert.throws(() => rights({ [jit]: true, extra: true }, true));
});

test("the file list includes Connect and rejects extra files and symbolic links", t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "contents-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const app = path.join(folder, "consens.app/Contents");
  for (const name of ["MacOS/consens", "MacOS/consens-connect", "Resources/consens.icns", "Resources/node-license.txt", "Resources/connect.mjs", "_CodeSignature/CodeResources"]) {
    const file = path.join(app, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "sample", { mode: name.startsWith("MacOS") ? 0o755 : 0o644 });
  }
  fs.writeFileSync(path.join(app, "Info.plist"), fs.readFileSync(path.join(mac, "Info.plist"), "utf8").replaceAll("VERSION", version));
  for (const name of [".DS_Store", ".background.tiff"]) fs.writeFileSync(path.join(folder, name), "sample");
  const original = contents(folder, version);
  assert.equal(original["consens.app/Contents/Resources/connect.mjs"], hash("sample"));
  assert.throws(() => contents(folder, "1.1.1"));
  const file = path.join(app, "Resources/connect.mjs");
  fs.writeFileSync(file, "changed");
  assert.notDeepEqual(contents(folder, version), original);
  fs.renameSync(file, file + ".other");
  fs.writeFileSync(file, "sample");
  assert.throws(() => contents(folder, version));
  fs.unlinkSync(file);
  fs.unlinkSync(file + ".other");
  fs.symlinkSync("node-license.txt", file);
  assert.throws(() => contents(folder, version));
});

if (process.env.MAC_REHEARSE === "1") test("the second Mac independently checks the identical image, then rehearses repacking", async t => {
  const { GITHUB_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_REF, MAC_SOURCE } = process.env;
  const { bundle } = await import("../../scripts/build_connect.mjs");
  const { VERSION } = await import("../../connect/version.mjs");
  const dmg = path.resolve("test-image/consens-" + VERSION + "-mac-universal.dmg");
  const record = JSON.parse(fs.readFileSync("test-image/build.json"));
  verify(dmg, record, VERSION, source(GITHUB_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_REF, MAC_SOURCE || ""));
  assert.equal(record.files["consens.app/Contents/Resources/connect.mjs"], hash(await bundle(VERSION, { desktop: true })));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "pack-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const first = hash(fs.readFileSync(finish(folder, dmg, record)));
  assert.equal(hash(fs.readFileSync(finish(folder, dmg, record))), first);
});

import { syncBuiltinESMExports } from "node:module";
import child from "node:child_process";
import { PassThrough } from "node:stream";
import { describe } from "../mac/package.mjs";
import * as signer from "../../scripts/sign_mac.mjs";

test("the certificate prefix is part of the codesign option for every slice and the DMG", t => {
  const calls = [];
  const stub = t.mock.method(child, "spawnSync", (exe, args) => {
    calls.push([exe, ...args]);
    return { status: 1, stderr: "fixture" };
  });
  syncBuiltinESMExports();
  try {
    for (const slice of [[], ["--architecture", "arm64"], ["--architecture", "x86_64"]]) {
      assert.throws(() => describe("sample", slice, sha), /fixture/);
      const call = calls.shift();
      assert.match(call.at(-2), /^--extract-certificates=.+\/cert$/);
      assert.deepEqual(call, ["/usr/bin/codesign", "-dvvv", ...slice, call.at(-2), "sample"]);
    }
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a network error reports the actual cause", () => {
  assert.throws(() => notarize("fixture", () => ({ status: 69, stderr: "network unreachable", stdout: "" })), /network unreachable/);
});

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sign-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a second signing session waits for the first to end", t => {
  const dir = scratch(t);
  const unlock = signer.exclusive(dir);
  assert.throws(() => signer.exclusive(dir), /bereits/);
  unlock();
  signer.exclusive(dir)();
});

test("end of input cancels a signing request", async () => {
  const input = new PassThrough();
  const reply = signer.confirm("fixture", input, new PassThrough());
  input.end();
  await assert.rejects(reply, /Abgebrochen/);
});

test("after interruption the notary receipt is reused for this file only", t => {
  const dir = scratch(t);
  const file = path.join(dir, "sample.dmg");
  fs.writeFileSync(file, "sample");
  const receipt = "8ced9704-fa95-4bfc-a0d8-c29dee23fbd1";
  const calls = [];
  const fake = (exe, args) => {
    calls.push(args[1]);
    if (args[1] === "submit") return { status: 0, stdout: JSON.stringify({ id: receipt }) };
    assert.equal(args[2], receipt);
    if (calls.length === 2) return { status: 69, stderr: "network unreachable" };
    return { status: 0, stdout: JSON.stringify({ id: receipt, status: "Accepted" }) };
  };
  assert.throws(() => notarize(file, fake, dir), /network unreachable/);
  notarize(file, fake, dir);
  assert.deepEqual(calls, ["submit", "wait", "wait"]);
  fs.writeFileSync(file, "changed");
  assert.throws(() => notarize(file, fake, dir));
  assert.equal(calls.length, 3);
});

import { createHash } from "node:crypto";
import { team } from "../mac/package.mjs";

test("the selected identity, the intermediate and the notarized origin are checked independently", t => {
  const key = createHash("sha1").update("fixture").digest("hex");
  let list = '1) ' + key + ' "Developer ID Application: Example (' + team() + ')"';
  let origin = "source=Notarized Developer ID";
  const checks = [];
  const exec = t.mock.method(child, "execFileSync", (exe, args) => {
    if (exe === "/usr/bin/security") {
      assert.deepEqual(args, ["find-identity", "-v", "-p", "codesigning"]);
      return list;
    }
    checks.push([exe, ...args]);
    return "";
  });
  const spawn = t.mock.method(child, "spawnSync", (exe, args) => {
    if (exe === "/usr/sbin/spctl") {
      checks.push([exe, ...args]);
      return { status: 0, stdout: "", stderr: origin };
    }
    assert.equal(exe, "/usr/bin/codesign");
    const prefix = args.at(-2).split("=")[1];
    fs.writeFileSync(prefix + "0", "fixture");
    fs.writeFileSync(prefix + "1", "other");
    return { status: 0, stdout: "", stderr: "Timestamp=now\nAuthority=Developer ID Application: Example\nTeamIdentifier=" + team() };
  });
  syncBuiltinESMExports();
  try {
    assert.equal(signer.identity(), key);
    list += "\n" + list;
    assert.throws(() => signer.identity());
    assert.throws(() => describe("sample", [], key), /Developer ID G2/);
    signer.trusted("sample", "-t", "execute");
    assert.deepEqual(checks, [["/usr/sbin/spctl", "--assess", "-vv", "-t", "execute", "sample"], ["/usr/bin/xcrun", "stapler", "validate", "sample"]]);
    origin = "source=Developer ID";
    assert.throws(() => signer.trusted("sample"));
  } finally {
    spawn.mock.restore();
    exec.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a lost response is resolved only by a unique matching receipt, never by re-submission", t => {
  const dir = scratch(t);
  const file = path.join(dir, "sample.zip");
  fs.writeFileSync(file, "sample");
  const item = { name: "sample.zip", id: "8ced9704-fa95-4bfc-a0d8-c29dee23fbd1" };
  let history = [];
  const calls = [];
  const fake = (exe, args) => {
    calls.push(args[1]);
    if (args[1] === "submit") return { status: 1, stderr: "offline" };
    const data = args[1] === "history" ? { history } : args[1] === "wait" ? { status: "Accepted" } : { id: item.id, status: "Accepted" };
    return { status: 0, stdout: JSON.stringify(data) };
  };
  assert.throws(() => notarize(file, fake, dir), /offline/);
  assert.throws(() => notarize(file, fake, dir), /unklar/);
  history = [item, item];
  assert.throws(() => notarize(file, fake, dir), /unklar/);
  history.pop();
  notarize(file, fake, dir);
  assert.deepEqual(calls, ["submit", "history", "history", "history", "wait", "info"]);
  for (const status of [0, 1]) {
    assert.throws(() => notarize(file, () => ({ status, stdout: JSON.stringify({ status: "Accepted", id: status ? item.id : item.id.replace("8", "a") }) }), dir));
  }
});

test("the verified image never overwrites an earlier delivery or its neighbour", t => {
  const dir = scratch(t);
  const source = path.join(dir, "from");
  const output = path.join(dir, "to");
  fs.writeFileSync(source, "first");
  fs.writeFileSync(output + ".new", "unrelated");
  signer.deliver(source, output);
  fs.writeFileSync(source, "second");
  assert.throws(() => signer.deliver(source, output));
  assert.equal(fs.readFileSync(output, "utf8"), "first");
  assert.equal(fs.readFileSync(output + ".new", "utf8"), "unrelated");
});
