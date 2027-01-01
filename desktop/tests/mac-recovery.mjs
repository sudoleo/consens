/** Crash the installer in its test process, then run the packaged app, with no installer flags or download. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { tell } from "../../connect/control.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { connected, FakeServer, sleep, until } from "../../tests/connect/helpers.mjs";
import { run } from "./measure.mjs";
import { start, picture } from "./mac-alert.mjs";

assert(process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.GITHUB_ACTIONS === "true" && process.platform === "darwin");
const app = path.resolve(process.argv[2]);
const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/consens-restart-"));
const paths = locate({});
assert(!fs.existsSync(paths.home) && !fs.existsSync(path.join(os.homedir(), "Library/LaunchAgents/io.consens.connect.plist")));
const server = new FakeServer({ providers: [] });
await once(server.http, "listening");
const device = connected(paths, { base: server.base });
writeJson(path.join(device.dir, "access.json"), { version: 1, most: "own" });

// All interrupt switches are confined to cfg(test). Real launches below use the original universal shell.
const build = run("cargo", ["test", "--manifest-path", "desktop/Cargo.toml", "--locked", "--no-run", "--message-format=json"]);
const worker = build.split("\n").map(line => JSON.parse(line)).find(item => item.executable && item.profile.test && item.target.name === "consens").executable;
function interrupt(folder, phase) {
  const result = spawnSync(worker, ["--exact", "system::mac_move::tests::interruption_worker", "--nocapture"], {
    env: { ...process.env, CONSENS_TEST_FOLDER: folder, CONSENS_TEST_INTERRUPT: phase }, encoding: "utf8", timeout: 120_000,
  });
  assert.equal(result.signal, "SIGKILL", phase + " " + result.stdout + " " + result.stderr);
}

function copy(source, destination, version) {
  fs.cpSync(source, destination, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  if (!version) return;
  for (const field of ["CFBundleVersion", "CFBundleShortVersionString"])
    run("/usr/bin/plutil", ["-replace", field, "-string", version, path.join(destination, "Contents/Info.plist")]);
  run("/usr/bin/codesign", ["--force", "--options", "runtime", "--sign", "-", destination]);
}

async function launch(home, phase, confirm) {
  const app = path.join(home, "Applications", "consens.app");
  const count = server.hellos.length;
  const child = start(app, "de", { env: { ...process.env, HOME: home, CONSENS_HOME: paths.home } });
  try {
    if (confirm) await picture(child, "resume-" + phase, /wiederherstellen/i, /^Version wiederherstellen$/i);
    const live = await until(async () => {
      await sleep(250);
      const result = await tell(paths, "status", { timeout: 1500 });
      return result?.host === "desktop" && result.online && server.hellos.length > count && result;
    }, 75_000);
    assert(!live.busy);
    const version = run("/usr/bin/plutil", ["-extract", "CFBundleVersion", "raw", "-o", "-", path.join(app, "Contents/Info.plist")]);
    assert.equal(version, ["confirmed", "retired", "cleaned", "full"].includes(phase) ? "90.0.0" : "1.0.0");
    const stop = await tell(paths, "replace " + JSON.stringify({ pid: live.pid }));
    assert.equal(stop?.replacing, true);
    await until(async () => {
      await sleep(250);
      try { process.kill(live.parent, 0); } catch { return true; }
      return false;
    }, 30_000);
    console.log("ok   real launch from Applications, no download · " + phase + " · " + version);
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
}

function fill(folder) {
  const file = path.join(folder, "fill");
  const block = Buffer.alloc(1024 * 1024, 1);
  const fd = fs.openSync(file, "wx");
  try {
    assert(fs.statfsSync(folder).blocks * fs.statfsSync(folder).bsize < 800 * 1024 * 1024);
    for (const bytes of [block, block.subarray(0, 4096)]) {
      assert.throws(() => {
        for (let i = 0; i < 2048; i++) fs.writeSync(fd, bytes);
      }, { code: "ENOSPC" });
    }
  } finally {
    fs.closeSync(fd);
  }
  console.log("ok   test disk reached ENOSPC");
  return file;
}

async function probe(phase) {
  const home = path.join(root, phase);
  const folder = path.join(home, "Applications");
  const installed = path.join(folder, "consens.app");
  const source = path.join(folder, "from.app");
  const stage = path.join(folder, ".consens-install");
  fs.mkdirSync(folder, { recursive: true });
  const image = path.join(root, "full.dmg");
  const full = phase === "full";
  if (full) {
    run("/usr/bin/hdiutil", ["create", "-quiet", "-size", "770m", "-fs", "APFS", "-volname", "consens-test", "-type", "UDIF", image]);
    run("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", "-noautoopen", "-owners", "on", "-mountpoint", folder, image]);
  }
  try {
    copy(app, installed, "1.0.0");
    copy(app, source, "90.0.0");
    interrupt(folder, full ? "confirmed" : phase);
    fs.rmSync(source, { recursive: true });
    if (phase === "exchanged") interrupt(folder, "again");
    const denied = phase === "confirmed" || phase === "reverted";
    const filler = full && fill(folder);
    if (denied) fs.chmodSync(folder, 0o500);
    try {
      await launch(home, phase, phase === "launched");
      if (denied) assert(fs.existsSync(stage));
    } finally {
      if (denied) fs.chmodSync(folder, 0o700);
      if (filler) fs.unlinkSync(filler);
    }
    if (denied || full) await launch(home, phase, false);
    assert(!fs.existsSync(stage) && !fs.existsSync(path.join(folder, ".consens-retired")), phase);
  } finally {
    if (full) run("/usr/bin/hdiutil", ["detach", "-force", folder]);
    fs.rmSync(home, { recursive: true, force: true });
  }
}

try {
  for (const phase of ["begin", "copied", "prepared", "released", "exchanged", "launched", "confirmed", "reverting", "reverted", "retired", "cleaned", "full"]) {
    console.log("Start recovery rehearsal · " + phase);
    await probe(phase);
  }
} finally {
  server.close();
  fs.rmSync(paths.home, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
