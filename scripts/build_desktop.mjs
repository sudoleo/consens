/**
 * Puts the computer app together (desktop/, docs/connect.md): the Rust shell,
 * Node as the runtime of the program, and the program itself.
 *
 *   node scripts/build_desktop.mjs                 for this computer, into desktop/target/app
 *   node scripts/build_desktop.mjs --arch universal   for both Mac processors
 *   node scripts/build_desktop.mjs --pack          also what people download, into desktop/target/pack
 *
 * Mac downloads from this build are always test copies.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";


import { combine, image, manifest, mounted, processors, sign, signed, source } from "../desktop/mac/package.mjs";
import { VERSION } from "../connect/version.mjs";

// A release signs the app from the tested image. It needs no compiler or npm packages.
async function desktopProgram() {
  const { bundle } = await import("./build_connect.mjs");
  return bundle(VERSION, { desktop: true });
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP = path.join(ROOT, "desktop");
const TARGET = path.resolve(process.env.CARGO_TARGET_DIR || path.join(DESKTOP, "target"));
const OUT = path.join(DESKTOP, "target");
const MB = 1024 * 1024;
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

function shell(target, more = {}) {
  run("cargo", ["build", "--release", "--locked", "--target", target, "--manifest-path", path.join(DESKTOP, "Cargo.toml")], { env: { ...process.env, CARGO_TARGET_DIR: TARGET, ...more } });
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
  const shells = [], runtimes = [];
  for (const cpu of processors(arch)) {
    const built = shell(cpu === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin");
    const { program, licence } = await node("darwin", cpu);
    const copy = path.join(OUT, `node-${cpu}`);
    fs.copyFileSync(program, copy);
    // Symbols for debugging and for add-ons, which the program does not have: a sixth of the size.
    run("/usr/bin/strip", ["-x", copy], { stdio: "ignore" });
    shells.push(path.join(built, "consens"));
    runtimes.push(copy);
    fs.copyFileSync(licence, at("Resources", "node-license.txt"));
  }
  combine(shells, at("MacOS", "consens"));
  combine(runtimes, at("MacOS", "consens-connect"));
  fs.writeFileSync(at("Resources", "connect.mjs"), await desktopProgram());
  icns(path.join(DESKTOP, "icons", "mac.png"), at("Resources", "consens.icns"));
  fs.writeFileSync(at("Info.plist"), fs.readFileSync(path.join(DESKTOP, "mac", "Info.plist"), "utf8").replaceAll("VERSION", VERSION));
  sign(app, arch, OUT);
  return app;
}

function packMac(app, arch) {
  const pack = path.join(OUT, "pack");
  fs.mkdirSync(pack, { recursive: true });
  // The Finder alias needs the final volume's identity. Converting preserves it.
  const draft = path.join(OUT, "window.dmg");
  const dmg = path.join(pack, `consens-${VERSION}-mac-${arch}.dmg`);
  const background = path.join(OUT, "window.tiff");
  run("/usr/bin/xcrun", ["swift", path.join(DESKTOP, "mac", "window.swift"), background]);
  image(["create", "-ov", "-volname", "consens", "-size", "320m", "-fs", "HFS+", "-type", "UDIF", draft]);
  mounted(draft, false, (volume) => {
    run("/usr/bin/ditto", [app, path.join(volume, "consens.app")]);
    fs.copyFileSync(background, path.join(volume, ".background.tiff"));
    run("python3", [path.join(DESKTOP, "mac", "window.py"), volume]);
  });
  image(["convert", "-ov", draft, "-format", "ULMO", "-o", dmg]);
  fs.rmSync(draft);
  if (arch === "universal") {
    const { GITHUB_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_REF, MAC_SOURCE } = process.env;
    const record = manifest(dmg, VERSION, source(GITHUB_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_REF, MAC_SOURCE || ""));
    fs.writeFileSync(path.join(pack, "build.json"), JSON.stringify(record, null, 2));
  } else mounted(dmg, true, volume => signed(path.join(volume, "consens.app"), arch));
  console.log("Test only. No Developer ID or notarization.");
  return [dmg];
}

const fill = (file, values) => fs.readFileSync(path.join(DESKTOP, "windows", file), "utf8").replace(/\{([A-Z_]+)\}/g, (whole, name) => values[name] ?? whole);
const xml = (value) => value.replace(/[<>&"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

/** rc, makeappx and signtool come with the Windows SDK, the newest one wins. */
function sdk(tool) {
  const kits = path.join(process.env["ProgramFiles(x86)"], "Windows Kits", "10", "bin");
  const found = fs.readdirSync(kits).filter((name) => /^10\./.test(name)).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map((name) => path.join(kits, name, process.arch, tool)).find((file) => fs.existsSync(file));
  if (!found) throw new Error(`${tool} is missing: install the Windows SDK.`);
  return found;
}

async function windows(arch) {
  const app = path.join(OUT, "app", arch, "consens");
  fs.rmSync(app, { recursive: true, force: true });
  fs.mkdirSync(app, { recursive: true });
  const resource = path.join(OUT, "consens.rc");
  const slashes = (file) => file.replaceAll("\\", "\\\\");
  fs.writeFileSync(resource, fill("consens.rc", {
    ICON: slashes(path.join(DESKTOP, "icons", "windows.ico")), MANIFEST: slashes(path.join(DESKTOP, "windows", "consens.exe.manifest")), VERSION, NUMBERS: `${VERSION.replaceAll(".", ",")},0`,
  }));
  run(sdk("rc.exe"), ["/nologo", "/fo", path.join(OUT, "consens.res"), resource]);
  const built = shell(arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc", { CONSENS_RESOURCE: path.join(OUT, "consens.res") });
  const { program, licence } = await node("win32", arch);
  fs.copyFileSync(path.join(built, "consens.exe"), path.join(app, "consens.exe"));
  fs.copyFileSync(program, path.join(app, "node.exe"));
  fs.writeFileSync(path.join(app, "connect.mjs"), await desktopProgram());
  fs.copyFileSync(licence, path.join(app, "node-license.txt"));
  return app;
}

function packWindows(app, arch) {
  const { env } = process;
  for (const name of ["store-44.png", "store-50.png", "store-150.png"]) fs.copyFileSync(path.join(DESKTOP, "icons", name), path.join(app, name));
  fs.writeFileSync(path.join(app, "AppxManifest.xml"), fill("AppxManifest.xml", {
    NAME: xml(env.CONSENS_MSIX_NAME || "consens.test"), PUBLISHER: xml(env.CONSENS_MSIX_PUBLISHER || "CN=consens test"), PUBLISHER_NAME: xml(env.CONSENS_MSIX_PUBLISHER_NAME || "consens test"),
    TITLE: xml(env.CONSENS_MSIX_TITLE || "consens"), VERSION, ARCH: arch,
  }));
  const pack = path.join(OUT, "pack");
  fs.mkdirSync(pack, { recursive: true });
  const file = path.join(pack, `consens-${VERSION}-windows-${arch}.msix`);
  run(sdk("makeappx.exe"), ["pack", "/o", "/d", app, "/p", file], { stdio: ["ignore", "ignore", "inherit"] });
  if (env.CONSENS_MSIX_CERT) run(sdk("signtool.exe"), ["sign", "/fd", "SHA256", "/f", env.CONSENS_MSIX_CERT, "/p", env.CONSENS_MSIX_CERT_PASSWORD || "", file]);
  return [file];
}

/** The budget of docs/connect.md. Whoever breaks it hears it here. */
const size = (file) => (fs.lstatSync(file).isDirectory() ? fs.readdirSync(file).reduce((sum, name) => sum + size(path.join(file, name)), 0) : fs.lstatSync(file).size);
function budget(app, packs, universal) {
  let good = true;
  for (const [file, limit] of [[app, universal ? 230 : 200], ...packs.map((pack) => [pack, universal ? 68 : 50])]) {
    const mb = size(file) / MB;
    good &&= mb <= limit;
    console.log(`${mb <= limit ? "ok  " : "OVER"} ${mb.toFixed(1)} of ${limit} MiB (${size(file)} bytes)  ${file}`);
  }
  return good;
}

const args = process.argv.slice(2);
const macOS = process.platform === "darwin";
const arch = args.includes("--arch") ? args[args.indexOf("--arch") + 1] : macOS && args.includes("--pack") ? "universal" : process.arch;
if (!["arm64", "x64"].includes(arch) && !(macOS && arch === "universal")) throw new Error("--arch arm64, x64 or universal (Mac)");
if (!["darwin", "win32"].includes(process.platform)) throw new Error("The app is built on macOS or Windows.");
const [build, pack] = macOS ? [mac, packMac] : [windows, packWindows];
const app = await build(arch);
const packs = args.includes("--pack") ? pack(app, arch) : [];
if (!budget(app, packs, arch === "universal")) process.exitCode = 1;
