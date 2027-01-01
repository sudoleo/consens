/**
 * Builds the program users run on their own computers (connect/) into
 * static/connect/: one readable file and the manifest that vouches for it.
 *
 *   node scripts/build_connect.mjs              build and sign, once before a release
 *   node scripts/build_connect.mjs --check      fail when what lies in static/connect is not whole and signed
 *   node scripts/build_connect.mjs --check --release   also fail when connect/ has changed since: asked before a deploy
 *   node scripts/build_connect.mjs --out F      only the program as connect/ is now, unsigned, for a test
 *   node scripts/build_connect.mjs --new-key F  make the release key once, in a file outside this repository
 *
 * Only a build signs. Verification on a checkout or in CI needs no private key.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

import { bundleName, newer, signedText, trusted } from "../connect/update.mjs";
import { VERSION } from "../connect/version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "static", "connect");
const INSTALLERS = ["install.sh", "install.ps1"];
const RECORD = path.join(ROOT, "scripts", "connect-release.json");
const recorded = () => JSON.parse(fs.readFileSync(RECORD, "utf8"));

function checkVersion({ version, sha256 }, previous) {
  if (newer(version, previous.version) || (version === previous.version && sha256 === previous.sha256)) return;
  throw new Error("Changed Connect packages need a higher version than " + previous.version);
}

const publicPart = (key) => createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("base64");

export async function bundle(version = VERSION, { desktop = false } = {}) {
  const { outputFiles } = await build({
    entryPoints: [path.join(ROOT, "connect", "cli.mjs")], bundle: true, write: false, platform: "node", format: "esm", target: "node22",
    // The desktop process keeps the source in memory. The terminal download stays readable.
    legalComments: "none", charset: desktop ? "ascii" : "utf8", minify: desktop, absWorkingDir: ROOT, logLevel: "warning",
    plugins: [{
      name: "version",
      setup: ({ onLoad }) => onLoad({ filter: /connect[\\/]version\.mjs$/ }, ({ path: file }) => ({ contents: fs.readFileSync(file, "utf8").replace(VERSION, version), loader: "js" })),
    }, {
      // The program is one file, so the text of the helper it compiles on the computer stands in it.
      name: "simulator",
      setup: ({ onLoad }) => onLoad({ filter: /connect[\\/]simulator_source\.mjs$/ }, () => ({ contents: `export const SOURCE = ${JSON.stringify(fs.readFileSync(path.join(ROOT, "connect", "simulator.swift"), "utf8").replaceAll("\r\n", "\n"))};`, loader: "js" })),
    }, {
      // The same of what uses the computer itself.
      name: "computer",
      setup: ({ onLoad }) => onLoad({ filter: /connect[\\/]computer_source\.mjs$/ }, () => ({ contents: Object.entries({ MAC: "computer_mac.js", WINDOWS: "computer_windows.cs" }).map(([name, file]) => `export const ${name} = ${JSON.stringify(fs.readFileSync(path.join(ROOT, "connect", file), "utf8").replaceAll("\r\n", "\n"))};`).join("\n"), loader: "js" })),
    }],
  });
  return Buffer.from(outputFiles[0].contents);
}

export function describe(bytes, version = VERSION, keyFile = "") {
  const manifest = { version, file: bundleName(version), sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, signature: "" };
  if (keyFile) manifest.signature = sign(null, signedText(manifest), createPrivateKey(fs.readFileSync(keyFile))).toString("base64");
  return manifest;
}

function newKey(file) {
  const target = path.resolve(file);
  if (!path.relative(ROOT, target).startsWith("..")) throw new Error("The key must not lie inside the repository.");
  const { privateKey } = generateKeyPairSync("ed25519");
  fs.writeFileSync(target, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
  console.log(`Private key: ${target}\nPut this into connect/release-key.mjs as RELEASE_KEY:\n${publicPart(privateKey)}`);
}

/** Why computers would not take the program that lies in `out`, or "". Between two releases it is older than connect/. */
export function broken(out = OUT, trusts = trusted) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
    if (manifest.version !== VERSION) return `connect/version.mjs says ${VERSION}, the built program is ${manifest.version}. A new version is built when it is raised`;
    if (manifest.file !== bundleName(VERSION) || !trusts(manifest)) return "Its signature is missing or invalid";
    const bytes = fs.readFileSync(path.join(out, manifest.file));
    return bytes.length === manifest.size && createHash("sha256").update(bytes).digest("hex") === manifest.sha256 ? "" : "The file is not the one that was signed";
  } catch (error) {
    return `It cannot be read (${error.code || error.name})`;
  }
}

/** Check the installed bytes, including both installers' trust anchors, before publishing any new instructions. */
export function checkInstallation(out = OUT, trusts = trusted, previous = recorded()) {
  const why = broken(out, trusts);
  if (why) throw new Error(why);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json")));
  checkVersion(manifest, previous);
  const guards = INSTALLERS.map(file =>
    fs.readFileSync(path.join(out, file), "utf8").match(/\/\/ BEGIN signature[\s\S]+?\/\/ END signature/)?.[0].replaceAll("\r", ""));
  if (!guards[0] || guards[0] !== guards[1]) throw new Error("Installer signature checks differ");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "connect-release-"));
  try {
    const home = path.join(dir, "home");
    const entry = "consens-connect.mjs";
    fs.mkdirSync(path.join(home, "app"), { recursive: true });
    fs.copyFileSync(path.join(out, manifest.file), path.join(dir, entry));
    fs.copyFileSync(path.join(out, "manifest.json"), path.join(dir, "manifest.json"));
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, CONSENS_HOME: home, CONSENS_FILES: path.join(dir, "files"), CONSENS_SERVICE: "off" };
    const options = { cwd: dir, env, timeout: 30_000, encoding: "utf8", windowsHide: true, stdio: "pipe" };
    const mode = execFileSync(process.execPath, ["--input-type=commonjs", "-", dir, home], { ...options, input: guards[0] });
    const launcher = path.join(home, "app", entry);
    if (mode.trim() !== "pair" || !fs.readFileSync(launcher).equals(fs.readFileSync(path.join(dir, entry)))) throw new Error("Installer chose a different package");
    execFileSync(process.execPath, [path.join(ROOT, "scripts/check_connect_install.mjs"), launcher], options);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main(argv) {
  if (argv[0] === "--new-key") return newKey(argv[1]);
  if (argv[0] === "--out") return fs.writeFileSync(path.resolve(argv[1]), await bundle());
  if (argv.includes("--check") && !argv.includes("--release")) {
    const why = broken();
    if (why) {
      console.error(`static/connect: ${why}. Run npm run build:connect on the signing computer.`);
      process.exitCode = 1;
    }
    return undefined;
  }
  if (argv.includes("--check") && argv.includes("--release")) {
    try { checkInstallation(); }
    catch (error) {
      console.error("Connect installation check failed:", error.message);
      process.exitCode = 1;
      return;
    }
  }
  // The download must keep its matching installers while setup in connect/ moves ahead.
  const installers = INSTALLERS.map(name => ({
    target: path.join(OUT, name), bytes: fs.readFileSync(path.join(ROOT, "connect", name)),
  }));
  const bytes = await bundle();
  const manifestFile = path.join(OUT, "manifest.json");
  const old = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, "utf8")) : {};
  const check = argv.includes("--check");
  const defaultKey = path.join(os.homedir(), ".consens-release", "connect-signing-key.pem");
  const key = check ? "" : process.env.CONSENS_CONNECT_SIGNING_KEY || (fs.existsSync(defaultKey) ? defaultKey : "");
  const manifest = describe(bytes, VERSION, key);
  // The same program keeps the signature it was given on the machine that has the key.
  if (!manifest.signature && old.sha256 === manifest.sha256 && old.version === VERSION) manifest.signature = old.signature;
  const bundleFile = path.join(OUT, manifest.file);
  if (check && installers.some(file => !fs.readFileSync(file.target).equals(file.bytes))) {
    console.error("The installers in static/connect differ from connect/. Publish them with the next signed version.");
    process.exitCode = 1;
  }
  if (!trusted(manifest)) {
    console.error(check ? "The program in static/connect is not the one connect/ makes now, or not signed. Raise connect/version.mjs and run npm run build:connect on the signing computer."
      : "Connect needs its release key. Set CONSENS_CONNECT_SIGNING_KEY or place the matching key in ~/.consens-release/connect-signing-key.pem.");
    process.exitCode = 1;
    return;
  }
  if (check) {
    const same = JSON.stringify(old) === JSON.stringify(manifest) && fs.existsSync(bundleFile) && fs.readFileSync(bundleFile).equals(bytes);
    if (!same) {
      console.error("connect/ has changed since the program was built. Raise connect/version.mjs and run: npm run build:connect");
      process.exitCode = 1;
    }
    return undefined;
  }
  checkVersion(manifest, recorded());
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(bundleFile, bytes);
  for (const file of installers) fs.writeFileSync(file.target, file.bytes);
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(RECORD, JSON.stringify({ version: VERSION, sha256: manifest.sha256 }, null, 2) + "\n");
  // An updater can still be fetching the file named in the previous manifest.
  // Rebuilding the same version must not rotate that file away.
  if (old.file !== manifest.file) {
    for (const name of fs.readdirSync(OUT)) {
      if (/^consens-connect-\d+\.\d+\.\d+\.mjs$/.test(name) && name !== manifest.file && name !== old.file) fs.rmSync(path.join(OUT, name));
    }
  }
  console.log(`${manifest.file}, ${Math.round(bytes.length / 1024)} KB, signed`);
  return undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main(process.argv.slice(2));
