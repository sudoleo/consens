// Shared by the hosted test build and the local signer. Only Node built-ins and system tools.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const mac = import.meta.dirname;
export const root = path.resolve(mac, "../..");
export const hash = data => createHash("sha256").update(data).digest("hex");
export const digest = file => hash(fs.readFileSync(file));
export const team = () => fs.readFileSync(path.join(mac, "team.txt"), "utf8").trim();
const g2 = "f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a";
const mach = { arm64: "arm64", x64: "x86_64" };
export const processors = arch => arch === "universal" ? ["arm64", "x64"] : [arch];
const binaries = ["MacOS/consens", "MacOS/consens-connect"];
const resources = ["Info.plist", "Resources/consens.icns", "Resources/connect.mjs", "Resources/node-license.txt"];
const layout = [".DS_Store", ".background.tiff"];
const id = "io.consens.desktop";

export function run(tool, args, options = {}) {
  return execFileSync("/usr/bin/" + tool, args, { stdio: "pipe", encoding: "utf8", ...options }).trim();
}

export function combine(parts, file) {
  if (parts.length === 1) fs.copyFileSync(parts[0], file);
  else run("lipo", ["-create", ...parts, "-output", file]);
}

export function image(args) {
  for (let tries = 3; ; tries--) {
    try {
      return run("hdiutil", args);
    } catch (error) {
      if (tries === 1 || !/resource (busy|temporarily unavailable)/i.test(String(error.stderr))) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
    }
  }
}

/** The disk below this place, or nothing where none of its own is mounted. */
function diskAt(volume) {
  try {
    const { dev } = fs.statSync(volume);
    if (dev === fs.statSync(path.dirname(volume)).dev) return;
    return fs.readdirSync("/dev").filter(name => /^disk\d/.test(name)).map(name => "/dev/" + name).find(file => fs.statSync(file).rdev === dev);
  } catch { /* The place is gone. */ }
}
/**
 * macOS may still read a disk right after its last program ended, and then refuses even -force.
 * It can take the disk off its place all the same and keep the image open, so only the disk tells.
 */
export function eject(volume, detach = image, pause = 1000) {
  const disk = diskAt(volume);
  for (let left = 30; ; left--) {
    try {
      return detach(["detach", "-quiet", "-force", disk || volume]);
    } catch (error) {
      if (!disk || !fs.existsSync(disk)) return;
      if (!left) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
    }
  }
}

export function mounted(dmg, readonly, work, workspace) {
  const volume = workspace ? path.join(workspace, "volume") : fs.mkdtempSync(path.join(os.tmpdir(), "consens-pack-"));
  if (workspace) fs.mkdirSync(volume, { mode: 0o700 });
  image(["attach", "-nobrowse", "-noautoopen", readonly ? "-readonly" : "-readwrite", "-mountpoint", volume, dmg]);
  try {
    return work(volume);
  } finally {
    eject(volume);
    if (fs.existsSync(volume)) fs.rmdirSync(volume);
  }
}

// No links, devices, additional files, empty directories or aliases of a program.
export function contents(volume, version, stapled = false) {
  const files = {};
  const allowed = new Set([...layout, ...[...binaries, ...resources, "_CodeSignature/CodeResources", ...(stapled ? ["CodeResources"] : [])].map(f => "consens.app/Contents/" + f)]);
  function visit(folder) {
    for (const name of fs.readdirSync(path.join(volume, folder))) {
      const file = path.join(folder, name);
      const full = path.join(volume, file);
      const info = fs.lstatSync(full);
      if (info.isDirectory()) {
        // The filesystem manages these at mount time, independent of the app.
        if (!folder && [".fseventsd", ".Trashes", ".Spotlight-V100", ".TemporaryItems"].includes(name)) continue;
        assert([...allowed].some(p => p.startsWith(file + "/")), file);
        visit(file);
      } else {
        assert(allowed.has(file) && info.isFile() && info.nlink === 1 && info.size > 0, file);
        assert.equal(Boolean(info.mode & 0o111), binaries.some(p => file === "consens.app/Contents/" + p), file);
        files[file] = digest(full);
      }
    }
  }
  visit("");
  for (const file of allowed) if (!stapled || file !== "consens.app/Contents/CodeResources") assert(files[file], file);
  const plist = fs.readFileSync(path.join(mac, "Info.plist"), "utf8").replaceAll("VERSION", version);
  assert.equal(files["consens.app/Contents/Info.plist"], hash(plist));
  return files;
}

export function unchanged(files, original) {
  for (const key of [...layout, ...resources.map(f => "consens.app/Contents/" + f)]) assert.equal(files[key], original[key], key);
}

export function sign(app, arch, temp, identity = "-") {
  const one = (file, ...args) => run("codesign", ["--force", "--options", "runtime", ...(identity === "-" ? [] : ["--timestamp"]), "--sign", identity, ...args, file]);
  // codesign may need room for a second runtime while it writes. Keep that work off the mounted image.
  const runtime = path.join(app, "Contents", binaries[1]);
  const folder = fs.mkdtempSync(path.join(temp, "sign-"));
  try {
    const combined = path.join(folder, "consens-connect");
    fs.copyFileSync(runtime, combined, fs.constants.COPYFILE_EXCL);
    one(combined, "--identifier", id + ".connect", "--entitlements", path.join(mac, "node.entitlements"));
    fs.unlinkSync(runtime);
    fs.copyFileSync(combined, runtime, fs.constants.COPYFILE_EXCL);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  one(app);
  signed(app, arch, identity);
}

export function rights(value, runtime) {
  const expected = runtime ? { "com.apple.security.cs.allow-jit": true } : {};
  assert.deepEqual(value, expected);
}

// codesign prints its description on stderr, the plist alone on stdout.
export function describe(file, slice = [], identity = "-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "consens-chain-"));
  try {
    const prefix = path.join(dir, "cert");
    const result = spawnSync("/usr/bin/codesign", ["-dvvv", ...slice, ...(identity === "-" ? [] : ["--extract-certificates=" + prefix]), file], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const text = result.stdout + result.stderr;
    if (identity === "-") assert.match(text, /^Signature=adhoc$/m);
    else {
      assert.match(text, /^Timestamp=.+$/m);
      assert.match(text, /^Authority=Developer ID Application: /m);
      assert(text.split("\n").includes("TeamIdentifier=" + team()));
      assert.equal(createHash("sha1").update(fs.readFileSync(prefix + "0")).digest("hex"), identity.toLowerCase());
      assert.equal(digest(prefix + "1"), g2, "Developer ID G2");
    }
    return text;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function signed(app, arch, identity = "-") {
  run("codesign", ["--verify", "--all-architectures", "--deep", "--strict", app]);
  for (const [i, name] of binaries.entries()) {
    const file = path.join(app, "Contents", name);
    const cpus = processors(arch);
    assert.deepEqual(run("lipo", ["-archs", file]).split(/\s+/).sort(), cpus.map(cpu => mach[cpu]).sort());
    for (const cpu of cpus) {
      const slice = ["--architecture", mach[cpu]];
      const text = describe(file, slice, identity);
      assert.match(text, /flags=\S*\bruntime\b/);
      assert(text.split("\n").includes("Identifier=" + id + (i ? ".connect" : "")), name);
      const plist = run("codesign", ["-d", ...slice, "--entitlements", "-", "--xml", file]);
      rights(plist ? JSON.parse(run("plutil", ["-convert", "json", "-o", "-", "-"], { input: plist })) : {}, i === 1);
      console.log("ok   " + name + " " + cpu);
    }
  }
}

export function manifest(dmg, version, source, workspace) {
  const files = mounted(dmg, true, volume => {
    signed(path.join(volume, "consens.app"), "universal");
    return contents(volume, version);
  }, workspace);
  return { ...source, version, image: digest(dmg), files };
}

export function source(commit, runId, attempt, ref, candidate) {
  return { commit, runId, attempt, ref, candidate, release: digest(path.join(root, "static/connect/manifest.json")) };
}
