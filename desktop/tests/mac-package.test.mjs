import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { contents, hash, mac, mounted, rights, run, source } from "../mac/package.mjs";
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
  rights({}, false, "arm64");
  rights({ [jit]: true }, true, "arm64");
  for (const value of ["true", 1, false, null]) assert.throws(() => rights({ [jit]: value }, true, "arm64"));
  assert.throws(() => rights({ [jit]: true }, false, "x64"));
  assert.throws(() => rights({ [jit]: true, extra: true }, true, "arm64"));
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
  finish(folder, dmg, record);
  if (process.arch === "x64") mounted(dmg, true, volume => {
    const node = path.join(folder, "jit-only");
    run("lipo", [path.join(volume, "consens.app/Contents/MacOS/consens-connect"), "-thin", "x86_64", "-output", node]);
    run("codesign", ["--force", "--options", "runtime", "--sign", "-", "--entitlements", path.join(mac, "node-arm64.entitlements"), node]);
    const probe = spawnSync(node, ["-p", "process.version"], { encoding: "utf8", timeout: 10000 });
    assert.ifError(probe.error);
    console.log("Intel Node with JIT alone", probe.status, probe.signal, probe.stdout, probe.stderr.slice(0, 360));
  });
});
