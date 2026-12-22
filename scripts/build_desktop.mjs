/**
 * Puts the computer app together (desktop/, docs/connect.md): the Rust shell,
 * Node as the runtime of the program, and the program itself.
 *
 *   node scripts/build_desktop.mjs                 for this computer, into desktop/target/app
 *   node scripts/build_desktop.mjs --arch x64      for another processor
 *   node scripts/build_desktop.mjs --pack          also what people download, into desktop/target/pack
 *
 * Signing happens only when the environment names an identity; see SIGNING.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { bundle } from "./build_connect.mjs";
import { VERSION } from "../connect/version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP = path.join(ROOT, "desktop");
const TARGET = path.resolve(process.env.CARGO_TARGET_DIR || path.join(DESKTOP, "target"));
const OUT = path.join(DESKTOP, "target");
const run = (program, args, options = {}) => execFileSync(program, args, { stdio: ["ignore", "inherit", "inherit"], ...options });

/** The runtime is the one the terminal installation uses, with the same sums: static/connect/install.sh and install.ps1. */
function runtime(platform, arch) {
  const sh = fs.readFileSync(path.join(ROOT, "static", "connect", "install.sh"), "utf8");
  const ps = fs.readFileSync(path.join(ROOT, "static", "connect", "install.ps1"), "utf8");
  const version = /node_version=([\d.]+)/.exec(sh)[1];
  if (platform === "win32") return { name: `node-v${version}-win-${arch}`, version, sum: new RegExp(`'${arch}' = '([0-9a-f]{64})'`).exec(ps)[1], kind: "zip" };
  return { name: `node-v${version}-darwin-${arch}`, version, sum: new RegExp(`darwin-${arch}\\) node_sum=([0-9a-f]{64})`).exec(sh)[1], kind: "tar.gz" };
}

async function node(platform, arch) {
  const { name, version, sum, kind } = runtime(platform, arch);
  const store = path.join(OUT, "node");
  const program = path.join(store, name, platform === "win32" ? "node.exe" : "bin/node");
  const licence = path.join(store, name, "LICENSE");
  if (fs.existsSync(program) && fs.existsSync(licence)) return { program, licence };
  const response = await fetch(`https://nodejs.org/dist/v${version}/${name}.${kind}`);
  if (!response.ok) throw new Error(`Node ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sum) throw new Error("Node does not have the expected checksum.");
  fs.mkdirSync(store, { recursive: true });
  const file = path.join(store, `${name}.${kind}`);
  fs.writeFileSync(file, bytes);
  // Windows brings bsdtar, which reads zip as well; Git's own tar comes first in some shells.
  const tar = platform === "win32" ? path.join(process.env.SystemRoot, "System32", "tar.exe") : "/usr/bin/tar";
  run(tar, ["-xf", file, "-C", store, `${name}/${platform === "win32" ? "node.exe" : "bin/node"}`, `${name}/LICENSE`]);
  fs.rmSync(file);
  return { program, licence };
}

function shell(target) {
  run("cargo", ["build", "--release", "--locked", "--target", target, "--manifest-path", path.join(DESKTOP, "Cargo.toml")], { env: { ...process.env, CARGO_TARGET_DIR: TARGET } });
  return path.join(TARGET, target, "release");
}

function icns(png, to) {
  const set = path.join(OUT, "consens.iconset");
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set, { recursive: true });
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) run("/usr/bin/sips", ["-z", size * scale, size * scale, png, "--out", path.join(set, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`)].map(String), { stdio: "ignore" });
  }
  run("/usr/bin/iconutil", ["-c", "icns", set, "-o", to]);
  fs.rmSync(set, { recursive: true });
}

async function mac(arch) {
  const app = path.join(OUT, "app", arch, "consens.app");
  fs.rmSync(app, { recursive: true, force: true });
  const at = (...parts) => {
    const file = path.join(app, "Contents", ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return file;
  };
  const built = shell(arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin");
  const { program, licence } = await node("darwin", arch);
  fs.copyFileSync(path.join(built, "consens"), at("MacOS", "consens"));
  fs.copyFileSync(program, at("MacOS", "consens-connect"));
  // Symbols for debugging and for add-ons, which the program does not have: a sixth of the size.
  run("/usr/bin/strip", ["-x", at("MacOS", "consens-connect")], { stdio: "ignore" });
  fs.writeFileSync(at("Resources", "connect.mjs"), await bundle());
  fs.copyFileSync(licence, at("Resources", "node-license.txt"));
  icns(path.join(DESKTOP, "icons", "mac.png"), at("Resources", "consens.icns"));
  fs.writeFileSync(at("Info.plist"), fs.readFileSync(path.join(DESKTOP, "mac", "Info.plist"), "utf8").replaceAll("VERSION", VERSION));
  sign(app);
  return app;
}

/**
 * SIGNING. macOS: CONSENS_SIGN_IDENTITY is a "Developer ID Application: …" in
 * the keychain, without it the app is signed for this computer only.
 */
function sign(app) {
  const identity = process.env.CONSENS_SIGN_IDENTITY || "-";
  const more = identity === "-" ? [] : ["--timestamp"];
  const one = (file, ...args) => run("/usr/bin/codesign", ["--force", "--options", "runtime", ...more, "--sign", identity, ...args, file], { stdio: ["ignore", "ignore", "inherit"] });
  one(path.join(app, "Contents", "MacOS", "consens-connect"), "--identifier", "io.consens.desktop.connect", "--entitlements", path.join(DESKTOP, "mac", "node.entitlements"));
  one(app);
}

const args = process.argv.slice(2);
const arch = args.includes("--arch") ? args[args.indexOf("--arch") + 1] : process.arch;
if (!["arm64", "x64"].includes(arch)) throw new Error("--arch arm64 or x64");
console.log(await mac(arch));
