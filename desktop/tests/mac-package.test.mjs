import assert from "node:assert/strict";
import child from "node:child_process";
import crypto, { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { contents, describe, eject, hash, mac, rights, source, team } from "../mac/package.mjs";
import * as signer from "../../scripts/sign_mac.mjs";

const { evidence, finish, notarize, unpack, verify, versionForRelease } = signer;
const sha = "a".repeat(40);
const version = "1.18.0";
const id = 715;
const project = 934855738;

test("the receipt belongs to both processors of the selected run", () => {
  const repository = { id: project };
  const result = { id, repository, head_repository: repository, event: "workflow_dispatch", head_branch: "main", head_sha: sha, path: ".github/workflows/desktop.yml", conclusion: "success", run_attempt: 1 };
  const jobs = ["mac", "mac-other"].map((name, index) => ({
    name, run_id: id, head_sha: sha, labels: [index ? "macos-15-intel" : "macos-15"], conclusion: "success",
    steps: [{ name: index ? "Check the same package and Connect bundle" : "Check approved Connect", conclusion: "success" }, { name: "update", conclusion: "success" },
      { name: "Recover in Applications after hard interruptions", conclusion: "success" },
      { name: "Adopt the terminal service in personal Applications", conclusion: "success" }],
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
  assert.equal(versionForRelease({ version: "1.17.21", file: "consens-connect-1.17.21.mjs" }), "1.17.21");
  for (const previous of ["1.17.17", "1.17.20"]) assert.throws(() => versionForRelease({ version: previous, file: "consens-connect-" + previous + ".mjs" }));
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

function sample(folder) {
  const app = path.join(folder, "consens.app/Contents");
  for (const name of ["MacOS/consens", "MacOS/consens-connect", "Resources/consens.icns", "Resources/node-license.txt", "Resources/connect.mjs", "_CodeSignature/CodeResources"]) {
    const file = path.join(app, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "sample", { mode: name.startsWith("MacOS") ? 0o755 : 0o644 });
  }
  fs.writeFileSync(path.join(app, "Info.plist"), fs.readFileSync(path.join(mac, "Info.plist"), "utf8").replaceAll("VERSION", version));
  for (const name of [".DS_Store", ".background.tiff"]) fs.writeFileSync(path.join(folder, name), "sample");
  return app;
}

test("the file list includes Connect and rejects extra files and symbolic links", t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "contents-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const app = sample(folder);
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

test("an interrupted submit with an ID remembers it even when the command failed", t => {
  const dir = scratch(t);
  const file = path.join(dir, "upload.dmg");
  fs.writeFileSync(file, "sample");
  const reply = { id: "8ced9704-fa95-4bfc-a0d8-c29dee23fbd1", status: "Accepted" };
  const stdout = JSON.stringify(reply);
  assert.throws(() => notarize(file, () => ({ status: 1, stderr: "connection lost", stdout }), dir), /connection lost/);
  notarize(file, (tool, args) => {
    assert.equal(args[1], "wait");
    assert.equal(args[2], reply.id);
    return { status: 0, stdout };
  }, dir);
});

test("a disk macOS takes off its place but keeps open is ejected a moment later", { skip: process.platform !== "darwin" }, t => {
  const dir = scratch(t), volume = path.join(dir, "volume"), file = path.join(dir, "test.dmg");
  const hdiutil = args => child.execFileSync("/usr/bin/hdiutil", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const attached = () => hdiutil(["info"]).includes(file);
  fs.mkdirSync(volume);
  hdiutil(["create", "-quiet", "-size", "5m", "-fs", "APFS", "-volname", "consens-test", file]);
  const [disk] = hdiutil(["attach", "-nobrowse", "-noautoopen", "-mountpoint", volume, file]).match(/^\/dev\/disk\d+/);
  let calls = 0;
  try {
    eject(volume, args => {
      if (++calls > 1) return hdiutil(args);
      child.execFileSync("/usr/sbin/diskutil", ["unmount", "force", volume], { stdio: "ignore" });
      assert(attached());
      throw new Error("busy");
    }, 1);
    assert.equal(calls, 2);
    assert(!attached());
  } finally {
    if (attached()) hdiutil(["detach", "-quiet", "-force", disk]);
  }
});

test("a disk that never lets go is an error, a place without a disk is not", t => {
  let calls = 0;
  const refuse = () => { calls++; throw new Error("refused"); };
  const dir = scratch(t);
  eject(dir, refuse, 1);
  eject(path.join(dir, "missing"), refuse, 1);
  assert.equal(calls, 2);
});

test("only our mounted working copy is detached when resuming", t => {
  const dir = scratch(t);
  const volume = path.join(dir, "volume");
  const image = path.join(dir, "draft.dmg");
  fs.mkdirSync(volume);
  const exec = child.execFileSync;
  const calls = [];
  const stub = t.mock.method(child, "execFileSync", (exe, args, options) => {
    if (exe === "/usr/bin/plutil") return exec(exe, args, options);
    assert.equal(exe, "/usr/bin/hdiutil");
    calls.push(args);
    return `<?xml version="1.0"?><plist version="1.0"><dict>
      <key>images</key><array><dict>
      <key>image-path</key><string>${image}</string>
      <key>system-entities</key><array><dict><key>mount-point</key><string>${volume}</string></dict></array>
      <key>bytes</key><data>AA==</data></dict></array></dict></plist>`;
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => signer.recoverVolume(dir, []), /Unbekannt/);
    assert(fs.existsSync(volume));
    signer.recoverVolume(dir, [image]);
    assert.deepEqual(calls, [["info", "-plist"], ["info", "-plist"], ["detach", "-quiet", volume]]);
    assert(!fs.existsSync(volume));
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});

// No subprocess in this rehearsal can contact Apple or the keychain. Model
// the two notary transactions separately and interrupt the second one.
test("a local release resumes the DMG without signing or submitting the app again", t => {
  const dir = scratch(t);
  const volume = path.join(dir, "volume");
  const original = path.join(dir, "fixture");
  sample(original);
  const record = { version, image: hash("image"), files: contents(original, version) };
  const key = createHash("sha1").update("leaf").digest("hex");
  const keyG2 = "f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a";
  const realHash = crypto.createHash;
  const fingerprint = t.mock.method(crypto, "createHash", algorithm => ({
    update(data) {
      if (algorithm === "sha256" && String(data) === "test intermediate") return { digest: () => keyG2 };
      return realHash(algorithm).update(data);
    },
  }));
  const steps = [];
  let sealed = false;
  const exec = t.mock.method(child, "execFileSync", (exe, args) => {
    const target = args.at(-1);
    switch (path.basename(exe)) {
      case "hdiutil":
        if (args[0] === "attach") fs.cpSync(original, volume, { recursive: true });
        else if (args[0] === "detach") fs.rmSync(volume, { recursive: true });
        else if (args[0] === "convert") fs.writeFileSync(target, args.includes("ULMO") ? "DMG" : "working copy");
        else assert.fail(args.join(" "));
        break;
      case "codesign":
        if (args.includes("--sign")) {
          assert(args.includes("--timestamp"));
          assert.equal(args[args.indexOf("--sign") + 1], key);
          steps.push("sign " + path.extname(target));
          if (target.endsWith(".app")) sealed = true;
        } else if (args.includes("--entitlements")) {
          return target.endsWith("consens-connect") ? "runtime" : "";
        } else assert(args.includes("--verify") && args.includes("--strict"));
        break;
      case "lipo": return "arm64 x86_64";
      case "plutil": return '{"com.apple.security.cs.allow-jit":true}';
      case "ditto":
        assert.deepEqual(args.slice(0, 3), ["-c", "-k", "--keepParent"]);
        fs.writeFileSync(target, "zip");
        break;
      case "xcrun":
        assert.equal(args[0], "stapler");
        steps.push(args[1] + " " + path.extname(target));
        break;
      case "syspolicy_check":
        assert.equal(args[0], "distribution");
        steps.push("distribution");
        break;
      default: assert.fail(exe);
    }
    return "";
  });
  const appId = "8ced9704-fa95-4bfc-a0d8-c29dee23fbd1";
  const dmgId = "38a14cf2-719a-4b89-8f42-059ea21a32a0";
  let interrupted = false;
  const spawn = t.mock.method(child, "spawnSync", (exe, args) => {
    const ok = data => ({ status: 0, stdout: JSON.stringify(data), stderr: "" });
    if (exe === "/usr/bin/xcrun") {
      assert.deepEqual(args.slice(-4), ["--keychain-profile", "consens-mac", "--output-format", "json"]);
      assert.equal(args[0], "notarytool");
      if (args[1] === "submit") {
        assert(!fs.existsSync(volume));
        steps.push("submit " + path.extname(args[2]));
        return ok({ id: args[2].endsWith(".zip") ? appId : dmgId });
      }
      assert.equal(args[1], "wait");
      if (args[2] === dmgId && !interrupted) {
        interrupted = true;
        return { status: null, signal: "SIGINT" };
      }
      return ok({ id: args[2], status: "Accepted" });
    }
    if (exe === "/usr/sbin/spctl") {
      steps.push("assess " + path.extname(args.at(-1)));
      return { status: 0, stdout: "", stderr: "source=Notarized Developer ID" };
    }
    assert.equal(exe, "/usr/bin/codesign");
    const file = args.at(-1);
    const binary = "Identifier=io.consens.desktop" + (file.endsWith("consens-connect") ? ".connect" : "") + "\nflags=runtime\n";
    if (!sealed) return { status: 0, stdout: "", stderr: binary + "Signature=adhoc" };
    const prefix = args.at(-2).split("=")[1];
    fs.writeFileSync(prefix + "0", "leaf");
    fs.writeFileSync(prefix + "1", "test intermediate");
    return { status: 0, stdout: "", stderr: binary + "Timestamp=now\nAuthority=Developer ID Application: Example\nTeamIdentifier=" + team() };
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => finish(dir, "sample.dmg", record, key), /Abgebrochen/);
    const result = finish(dir, "sample.dmg", record, key);
    assert.equal(fs.readFileSync(result, "utf8"), "DMG");
    assert.deepEqual(steps, [
      "sign ", "sign .app", "submit .zip", "staple .app", "validate .app", "sign .dmg", "submit .dmg",
      "staple .dmg", "assess .dmg", "validate .dmg", "assess .app", "validate .app", "distribution",
    ]);
  } finally {
    spawn.mock.restore();
    exec.mock.restore();
    fingerprint.mock.restore();
    syncBuiltinESMExports();
  }
});

test("an empty Apple history permits a fresh attempt only with explicit confirmation", t => {
  const dir = scratch(t);
  const file = path.join(dir, "checked.zip");
  fs.writeFileSync(file, "checked");
  const calls = [];
  const id = "8ced9704-fa95-4bfc-a0d8-c29dee23fbd1";
  const fake = (exe, args) => {
    calls.push(args[1]);
    if (calls.length === 1) return { status: 69, stderr: "offline" };
    return { status: 0, stdout: JSON.stringify(args[1] === "history" ? { history: [] } : { id, status: "Accepted" }) };
  };
  assert.throws(() => notarize(file, fake, dir), /offline/);
  assert.throws(() => notarize(file, fake, dir, () => false), /Abgebrochen/);
  notarize(file, fake, dir, message => {
    assert.match(message, /checked\.zip/);
    return true;
  });
  assert.equal(calls.filter(s => s === "submit").length, 2);
  assert.equal(calls.at(-1), "wait");
});

test("a retry cannot change the image or submit on ambiguous history", t => {
  const dir = scratch(t);
  const file = path.join(dir, "checked.dmg");
  fs.writeFileSync(file, "checked");
  let reply = { status: 1, stderr: "offline" };
  let submissions = 0;
  const call = (exe, args) => {
    if (args[1] === "submit") submissions++;
    return reply;
  };
  assert.throws(() => notarize(file, call, dir), /offline/);
  assert.throws(() => notarize(file, call, dir, () => true), /offline/);
  for (const history of [{}, { history: [], truncated: true }, { history: [{ name: "checked.dmg" }, { name: "checked.dmg" }] }]) {
    reply = { status: 0, stdout: JSON.stringify(history) };
    assert.throws(() => notarize(file, call, dir, () => true), /unklar/);
  }
  reply = { status: 0, stdout: '{"history":[]}' };
  assert.throws(() => notarize(file, call, dir, () => {
    fs.writeFileSync(file, "different");
    return true;
  }), /verändert/);
  assert.equal(submissions, 1);
});

test("only the original signed build may resume after main moves forward", () => {
  const get = path => path.startsWith("compare/") ? { status: "ahead", merge_base_commit: { sha } } : { object: { sha: "b".repeat(40) } };
  signer.checkHead(sha, true, get);
  assert.throws(() => signer.checkHead(sha, false, get));
  assert.throws(() => signer.checkHead("other", true, get));
  assert.throws(() => signer.checkHead(sha, true, path => ({ ...get(path), status: "diverged" })));
});

test("the private final copy can restore a missing delivery without another submission", t => {
  const dir = scratch(t);
  const file = path.join(dir, "consens.dmg");
  const output = path.join(dir, "out", "copy.dmg");
  const done = { sum: hash("checked"), output };
  fs.writeFileSync(file, "checked");
  signer.redeliver(dir, output, done, candidate => assert.equal(candidate, file));
  assert.equal(fs.readFileSync(output, "utf8"), "checked");
  fs.unlinkSync(output);
  fs.writeFileSync(file, "different");
  assert.throws(() => signer.redeliver(dir, output, done, () => {}), /Sicherung/);
  fs.unlinkSync(file);
  assert.throws(() => signer.redeliver(dir, output, done), /Backup/);
});
