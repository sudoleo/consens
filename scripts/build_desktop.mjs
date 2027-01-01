/**
 * Puts the computer app together (desktop/, docs/connect.md): the Rust shell,
 * Node as the runtime of the program, and the program itself.
 *
 *   node scripts/build_desktop.mjs                 for this computer, into desktop/target/app
 *   node scripts/build_desktop.mjs --arch universal   for both Mac processors
 *   node scripts/build_desktop.mjs --pack          also what people download, into desktop/target/pack
 *
 * Without the variables under SIGNING the packages are for trying only. The last
 * line says whether they may be handed out.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";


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
  sign(app, arch);
  return app;
}

/**
 * SIGNING, by the environment alone; without it the packages are for trying.
 *   macOS    CONSENS_SIGN_IDENTITY   "Developer ID Application" of our team, in the keychain
 *            CONSENS_NOTARY_PROFILE  the keychain profile of `xcrun notarytool store-credentials`
 *   Windows  CONSENS_MSIX_NAME, CONSENS_MSIX_PUBLISHER, CONSENS_MSIX_PUBLISHER_NAME, CONSENS_MSIX_TITLE
 *            as the Partner Center names them. The Store signs; CONSENS_MSIX_CERT (.pfx) and
 *            CONSENS_MSIX_CERT_PASSWORD are only for trying a package.
 */
const TEAM = fs.readFileSync(path.join(DESKTOP, "mac", "team.txt"), "utf8").trim();
const processors = (arch) => arch === "universal" ? ["arm64", "x64"] : [arch];
const mach = { arm64: "arm64", x64: "x86_64" };
function combine(parts, file) {
  if (parts.length === 1) fs.copyFileSync(parts[0], file);
  else run("/usr/bin/lipo", ["-create", ...parts, "-output", file]);
}
const { CONSENS_SIGN_IDENTITY: IDENTITY = "", CONSENS_NOTARY_PROFILE: NOTARY = "" } = process.env;
/** What Node needs under the hardened runtime, measured by leaving each one out: V8 for Intel does not start without the second. */
const ENTITLED = { arm64: ["com.apple.security.cs.allow-jit"], x64: ["com.apple.security.cs.allow-jit", "com.apple.security.cs.allow-unsigned-executable-memory"] };

/** Both streams: codesign, spctl and stapler say what they found on the one for errors. */
function ask(program, args) {
  const { status, stdout, stderr } = spawnSync(program, args, { encoding: "utf8", maxBuffer: 64 * MB });
  return { good: status === 0, said: `${stdout}${stderr}`.trim() };
}

function must(program, args, ...parts) {
  const { good, said } = ask(program, args);
  const missing = parts.find((part) => !said.includes(part));
  if (!good || missing) throw new Error(`${path.basename(program)} ${args.join(" ")}${missing ? `: no "${missing}"` : ""}\n${said}`);
  return said;
}

/** Before the long build: Apple takes nothing signed with another kind of certificate. */
function ready() {
  if (NOTARY && !IDENTITY.startsWith("Developer ID Application")) throw new Error("CONSENS_NOTARY_PROFILE needs CONSENS_SIGN_IDENTITY=\"Developer ID Application\".");
  if (IDENTITY && !ask("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]).said.includes(IDENTITY)) throw new Error(`No certificate "${IDENTITY}" in the keychain.`);
}

const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
/** Everything the system would run as machine code, wherever it lies. */
function programs(app) {
  const starts = ["cffaedfe", "cefaedfe", "cafebabe", "cafebabf"];
  return files(app).filter((file) => {
    const handle = fs.openSync(file);
    const start = Buffer.alloc(4);
    fs.readSync(handle, start, 0, 4, 0);
    fs.closeSync(handle);
    return starts.includes(start.toString("hex"));
  }).map((file) => path.relative(path.join(app, "Contents"), file)).sort();
}

function sign(app, arch) {
  const one = (file, ...args) => run("/usr/bin/codesign", ["--force", "--options", "runtime", ...(IDENTITY ? ["--timestamp"] : []), "--sign", IDENTITY || "-", ...args, file], { stdio: ["ignore", "ignore", "inherit"] });
  // codesign applies one entitlement file to every slice. Sign before joining so
  // the extra Intel permission never reaches the Apple silicon runtime.
  const runtime = path.join(app, "Contents", "MacOS", "consens-connect");
  const parts = processors(arch).map((cpu) => {
    const part = path.join(OUT, `sign-${cpu}`);
    if (arch === "universal") run("/usr/bin/lipo", [runtime, "-thin", mach[cpu], "-output", part]);
    else fs.copyFileSync(runtime, part);
    one(part, "--identifier", "io.consens.desktop.connect", "--entitlements", path.join(DESKTOP, "mac", `node-${cpu}.entitlements`));
    return part;
  });
  combine(parts, runtime);
  one(app);
  signed(app, arch);
}

/** Nothing unsigned, nothing without the hardened runtime and nothing allowed that is not needed. */
function signed(app, arch) {
  must("/usr/bin/codesign", ["--verify", "--all-architectures", "--deep", "--strict", "--verbose=2", app]);
  const found = programs(app);
  if (found.join() !== "MacOS/consens,MacOS/consens-connect") throw new Error(`Other programs in the app than known: ${found.join(", ")}`);
  for (const name of found) {
    const file = path.join(app, "Contents", name);
    const cpus = processors(arch);
    const actual = must("/usr/bin/lipo", ["-archs", file]).split(/\s+/).sort();
    if (actual.join() !== cpus.map(cpu => mach[cpu]).sort().join()) throw new Error(`Wrong architectures for ${name}: ${actual}`);
    for (const cpu of cpus) {
      const slice = ["--architecture", mach[cpu]];
      const how = must("/usr/bin/codesign", ["-dvvv", ...slice, file], ...(IDENTITY ? ["Timestamp=", `TeamIdentifier=${TEAM}`, "Authority=Developer ID Application:"] : []));
      if (!/flags=\S*\bruntime\b/.test(how)) throw new Error(`${name} has no hardened runtime.`);
      const entitlements = must("/usr/bin/codesign", ["-d", ...slice, "--entitlements", "-", "--xml", file]);
      const allowed = [...entitlements.matchAll(/<key>([^<]+)<\/key>/g)].map(([, key]) => key).sort();
      const wanted = name.endsWith("consens-connect") ? ENTITLED[cpu] : [];
      if (allowed.join() !== wanted.join() || /<false\s*\/>/.test(entitlements)) throw new Error(`Unexpected rights for ${name} (${cpu}): ${allowed}`);
      console.log(`ok   ${name} ${cpu}: ${allowed.join(", ") || "no entitlements"}`);
    }
  }
}

/** A zero exit status alone is not acceptance. Keep the private submission log off the public runner log. */
function notarize(file) {
  const tool = (...args) => spawnSync("/usr/bin/xcrun", ["notarytool", ...args, "--keychain-profile", NOTARY, ...(process.env.CONSENS_KEYCHAIN ? ["--keychain", process.env.CONSENS_KEYCHAIN] : [])], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).stdout;
  const { id, status } = JSON.parse(tool("submit", file, "--wait", "--output-format", "json") || "{}");
  if (status !== "Accepted") throw new Error(`Apple says ${status || "nothing"}: ${path.basename(file)}\n${id || "no submission ID"}`);
  console.log(`ok   Apple has accepted ${path.basename(file)} (${id})`);
}

const staple = (file) => run("/usr/bin/xcrun", ["stapler", "staple", "-q", file]);

/** As a stranger's Mac looks at it, without asking Apple. `more` tells spctl what a disk image is. */
function trusted(file, ...more) {
  must("/usr/sbin/spctl", ["-a", "-vv", ...more, file], "accepted", "source=Notarized Developer ID", TEAM);
  must("/usr/bin/xcrun", ["stapler", "validate", file]);
}

function image(args) {
  // The Mac's own indexing may hold the image that was just mounted for this: "Resource busy", and gone a moment later.
  for (let tries = 3; ; tries -= 1) {
    try {
      return run("/usr/bin/hdiutil", args);
    } catch (error) {
      if (tries === 1) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
    }
  }
}

function mounted(dmg, readonly, work) {
  const volume = fs.mkdtempSync(path.join(os.tmpdir(), "consens-pack-"));
  image(["attach", "-nobrowse", readonly ? "-readonly" : "-readwrite", "-mountpoint", volume, dmg]);
  try {
    work(volume);
  } finally {
    run("/usr/bin/hdiutil", ["detach", "-quiet", "-force", volume]);
  }
}

/** What people get, taken out of the final image. */
function unpacked(dmg, arch) {
  mounted(dmg, true, (volume) => {
    const visible = fs.readdirSync(volume).filter(name => !name.startsWith("."));
    if (visible.join() !== "consens.app" || !fs.existsSync(path.join(volume, ".DS_Store")) || !fs.existsSync(path.join(volume, ".background.tiff"))) {
      throw new Error("Expected the Finder window and only consens.app.");
    }
    const app = path.join(volume, "consens.app");
    signed(app, arch);
    if (NOTARY) trusted(app);
    if (IDENTITY) must("/usr/bin/codesign", ["--verify", "--strict", "--verbose=2", dmg]);
    if (IDENTITY) must("/usr/bin/codesign", ["-dvvv", dmg], "Timestamp=", `TeamIdentifier=${TEAM}`);
    if (NOTARY) trusted(dmg, "-t", "open", "--context", "context:primary-signature");
  });
  console.log(NOTARY ? `ok   signed, notarized and stapled, to be handed out: ${arch}` : `ok   ${IDENTITY ? "signed, but not notarized" : "ad hoc, no Developer ID"}, for trying only: ${arch}`);
}

function packMac(app, arch) {
  const pack = path.join(OUT, "pack");
  fs.mkdirSync(pack, { recursive: true });
  if (NOTARY) {
    const zip = path.join(OUT, "notarize.zip");
    fs.rmSync(zip, { force: true });
    run("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, zip]);
    notarize(zip);
    fs.rmSync(zip);
    staple(app);
  }
  // The Finder alias needs the final volume's identity. Converting preserves it.
  const draft = path.join(OUT, "window.dmg");
  const dmg = path.join(pack, `consens-${VERSION}-mac-${arch}.dmg`);
  const background = path.join(OUT, "window.tiff");
  run("/usr/bin/xcrun", ["swift", path.join(DESKTOP, "mac", "window.swift"), background]);
  image(["create", "-ov", "-volname", "consens", "-size", "320m", "-fs", "HFS+", "-format", "UDRW", draft]);
  mounted(draft, false, (volume) => {
    run("/usr/bin/ditto", [app, path.join(volume, "consens.app")]);
    fs.copyFileSync(background, path.join(volume, ".background.tiff"));
    run("python3", [path.join(DESKTOP, "mac", "window.py"), volume]);
  });
  image(["convert", "-ov", draft, "-format", "ULMO", "-o", dmg]);
  fs.rmSync(draft);
  if (IDENTITY) run("/usr/bin/codesign", ["--sign", IDENTITY, "--timestamp", dmg]);
  if (NOTARY) {
    notarize(dmg);
    staple(dmg);
  }
  unpacked(dmg, arch);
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
if (macOS) ready();
let app;
if (args.includes("--from-dmg")) {
  if (!macOS || arch !== "universal" || !IDENTITY || !NOTARY) throw new Error("Signing a test image needs Developer ID and notarization.");
  app = path.join(OUT, "app", arch, "consens.app");
  fs.rmSync(app, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(app), { recursive: true });
  mounted(args[args.indexOf("--from-dmg") + 1], true, volume => run("/usr/bin/ditto", [path.join(volume, "consens.app"), app]));
  sign(app, arch);
} else {
  app = await build(arch);
}
const packs = args.includes("--pack") ? pack(app, arch) : [];
if (!budget(app, packs, arch === "universal")) process.exitCode = 1;
