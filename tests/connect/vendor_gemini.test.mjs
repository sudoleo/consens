/**
 * Google's program: put on the computer, kept up to date and signed in to.
 * Nothing here reaches Google or this computer's own folders: the download is a
 * `curl` of the test, the home a folder that is thrown away, and the program
 * that opens Google's page is fake_agy.mjs, which opens none.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { locate } from "../../connect/paths.mjs";
import { run } from "../../connect/process.mjs";
import { Providers, RealGemini } from "../../connect/providers/index.mjs";
import { GEMINI_INSTALLER, GeminiInstaller, GeminiKeeper, GeminiSignIn, geminiTarget } from "../../connect/vendor.mjs";
import { granted, program, tempDir, until } from "./helpers.mjs";

const posix = process.platform === "win32" ? test.skip : test;
/** As Google's own does it: works in its home, copies the program to its place and then has it change the shell files of that home. */
const INSTALLS = `#!/bin/bash
set -e
[ "$1" = --dir ] && target="$2/agy"
mkdir -p "$HOME/.cache/antigravity/staging" "$2"
echo half > "$target"
printf '#!/bin/sh\\necho 1.6.4\\n' > "$target"
chmod +x "$target"
echo 'export PATH=x' >> "$HOME/.zshrc"
[ -z "$GEMINI_API_KEY" ]
`;

/** Looks where the installer puts it and nowhere else: this computer may have its own. */
async function find({ home }) {
  const command = geminiTarget(home);
  if (!fs.existsSync(command)) return null;
  const { code } = await run(command, ["--version"], { env: {} });
  return code === 0 ? { command } : null;
}

function place(t, script, { curl = `cp "$(dirname "$0")/script" "$out"`, ...more } = {}) {
  const home = tempDir(t), bin = path.join(home, "bin"), dir = path.join(home, "own", "gemini");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "script"), script);
  fs.writeFileSync(path.join(home, ".zshrc"), "alias agy=mine\n");
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho "$@" >> "${home}/asked"\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done\n${curl}\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, GEMINI_API_KEY: "secret" };
  const read = (name) => { try { return fs.readFileSync(path.join(home, name), "utf8"); } catch { return ""; } };
  return { home, dir, read, installer: new GeminiInstaller({ home, env, find, dir, ...more }) };
}

posix("Google's installer runs whole and once, and leaves the person's shell files as they are", async (t) => {
  const here = place(t, INSTALLS);
  // Where an earlier one was cut off by a crash.
  fs.mkdirSync(path.join(here.dir, "install"), { recursive: true });
  fs.writeFileSync(path.join(here.dir, "install", "rest"), "");
  await Promise.all([here.installer.install(), here.installer.install()]);
  assert.ok(await find(here));
  assert.equal(here.read("asked").trim().split("\n").length, 1);
  assert.ok(here.read("asked").includes("--proto =https --proto-redir =https") && here.read("asked").trim().endsWith(GEMINI_INSTALLER.posix));
  assert.equal(here.read(".zshrc"), "alias agy=mine\n");
  assert.deepEqual([fs.existsSync(path.join(here.home, ".cache")), fs.readdirSync(here.dir)], [false, []]);
});

posix("what is there already stays, and half a program does not", async (t) => {
  const here = place(t, "#!/bin/bash\necho half > \"$2/agy\"\nexit 1\n");
  const target = geminiTarget(here.home);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await assert.rejects(here.installer.install(), { code: "provider_error" });
  assert.equal(fs.existsSync(target), false, "the next try is free to begin");
  fs.writeFileSync(target, "the person's");
  await assert.rejects(here.installer.install(), { code: "provider_error" });
  assert.equal(fs.readFileSync(target, "utf8"), "the person's");
  assert.equal(here.read("asked").trim().split("\n").length, 1);

  const stopped = place(t, `#!/bin/bash\nmkdir -p "$2"\necho half > "$2/agy"\nsleep 60\n`);
  const going = stopped.installer.install();
  await until(() => fs.existsSync(geminiTarget(stopped.home)));
  stopped.installer.stop();
  await assert.rejects(going, { code: "cancelled" });
  assert.equal(fs.existsSync(geminiTarget(stopped.home)), false);
});

posix("why it did not work has a code the page has words for", async (t) => {
  const words = (said) => `#!/bin/bash\necho '${said}' >&2\nexit 1\n`;
  const cases = [
    ["nobody answers", place(t, INSTALLS, { curl: "exit 6" }), "provider_busy"],
    ["a page instead of the installer", place(t, "<!DOCTYPE html><p>Not here</p>"), "provider_busy"],
    ["the installer gets no program", place(t, words("Fatal: Failed to download release package from https://example.org.")), "provider_busy"],
    ["no space", place(t, words("curl: (23) No space left on device")), "disk_full"],
    ["a computer Google has nothing for", place(t, words("Fatal: Unsupported architecture: i686.")), "provider_error"],
  ];
  for (const [name, here, code] of cases) await assert.rejects(here.installer.install(), { code }, name);
  // Google's keeps that to itself: what is left on the disk says it.
  const { statfsSync } = fs;
  t.after(() => { fs.statfsSync = statfsSync; });
  fs.statfsSync = () => ({ bavail: 10, bsize: 4096 });
  await assert.rejects(place(t, words("Extraction Error: Failed to extract binary from archive.")).installer.install(), { code: "disk_full" });
});

/** As far as Windows can be walked anywhere else (vendor.test.mjs): its PowerShell is the test's and notes how it was called. */
function windows(t, script) {
  const home = tempDir(t), root = path.join(home, "Windows"), powershell = path.join(root, "System32", "WindowsPowerShell\\v1.0", "powershell.exe");
  fs.mkdirSync(path.dirname(powershell), { recursive: true });
  fs.writeFileSync(powershell, `#!/bin/bash\nprintf '%s\\n' "$@" "" >> "$USERPROFILE/asked"\n[ -z "$GEMINI_API_KEY" ] || exit 9\n${script}\n`, { mode: 0o755 });
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    Object.defineProperty(process, "platform", { value: "win32" });
    const fs = await import("node:fs");
    const { GeminiInstaller, geminiTarget } = await import(${JSON.stringify(new URL("../../connect/vendor.mjs", import.meta.url).href)});
    const home = process.env.USERPROFILE;
    const installer = new GeminiInstaller({ home, dir: home + "/own", find: async () => (fs.existsSync(geminiTarget(home)) ? { command: geminiTarget(home) } : null) });
    const code = await installer.install().then(() => "there", (error) => error.code);
    process.stdout.write(code, () => process.exit(0));
  `], { env: { PATH: process.env.PATH, SystemRoot: root, USERPROFILE: home, LOCALAPPDATA: path.join(home, "Local"), GEMINI_API_KEY: "secret" }, stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (chunk) => { said += chunk; });
  return { home, asked: () => fs.readFileSync(path.join(home, "asked"), "utf8").trim().split("\n"), result: new Promise((resolve) => { child.on("close", () => resolve(said)); }) };
}

posix("under Windows it is loaded first and then run with Google's own switches for the shell", async (t) => {
  const here = windows(t, `if [ -n "$CONSENS_INSTALLER" ]; then echo '$ErrorActionPreference = "Stop"' > "$CONSENS_INSTALLER"; else mkdir -p "$LOCALAPPDATA/agy/bin"; echo new > "$LOCALAPPDATA/agy/bin/agy.exe"; fi`);
  assert.equal(await here.result, "there");
  const asked = here.asked(), file = path.join(here.home, "own", "install", "install.ps1");
  assert.ok(asked[3].includes(`iwr -UseBasicParsing ${GEMINI_INSTALLER.win32} -OutFile`) && GEMINI_INSTALLER.win32.startsWith("https://antigravity.google/"));
  assert.deepEqual(asked.slice(5), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, "--skip-path", "--skip-aliases"]);
  const [offline, page] = [windows(t, "exit 1"), windows(t, `echo '<!DOCTYPE html>' > "$CONSENS_INSTALLER"`)];
  assert.deepEqual(await Promise.all([offline.result, page.result]), ["provider_busy", "provider_busy"]);
  assert.equal(page.asked().filter((word) => word === "-File").length, 0, "a page is never run");
});

posix("it is asked once a day to update itself, unless the person or another program sees to that", async (t) => {
  const home = tempDir(t), command = geminiTarget(home), asked = [], clock = { now: 1e12 };
  fs.mkdirSync(path.dirname(command), { recursive: true });
  fs.writeFileSync(command, "1.6.4");
  const keeper = (env = {}) => new GeminiKeeper({ home, env: { GEMINI_API_KEY: "secret", ...env }, now: () => clock.now, ask: async (file, { env: given }) => { asked.push([file, given.GEMINI_API_KEY]); fs.writeFileSync(command, "1.6.5 "); return { code: 0 }; } });
  const daily = keeper();
  assert.equal(await daily.keep({ command }), true);
  assert.equal(await daily.keep({ command }), false);
  assert.deepEqual(asked, [[command, undefined]]);
  assert.equal(await keeper({ AGY_CLI_DISABLE_AUTO_UPDATE: "1" }).keep({ command }), false);
  assert.equal(await keeper().keep({ command: path.join(home, "brew", "agy") }), false);
  fs.renameSync(command, path.join(home, "elsewhere"));
  fs.symlinkSync(path.join(home, "elsewhere"), command);
  assert.equal(await keeper().keep({ command }), false, "a link leads to what somebody else put there");
  assert.equal(asked.length, 1);
});

/** Gemini's real driver with the program of the test, and `states`, what the page got to see. */
function signing(t, behaviour, { limit } = {}) {
  const fake = program(t, "agy", behaviour), states = [], log = [];
  const paths = locate({ CONSENS_HOME: tempDir(t) }), note = (...entry) => log.push(entry);
  const driver = new RealGemini({ paths, log: note, find: async () => ({ command: fake.command }) });
  driver.signIn = new GeminiSignIn({ env: { ...process.env, DISPLAY: ":0", GEMINI_API_KEY: "secret" }, limit, log: note });
  const providers = new Providers({ drivers: { gemini: driver }, paths, onChange: () => states.push([providers.states.gemini.state, providers.states.gemini.detail]) });
  providers.allowed = ["gemini"];
  t.after(() => providers.stop());
  const started = () => (fs.existsSync(path.join(fake.bin, "seen.jsonl")) ? fake.seen().filter(({ args }) => args[0].startsWith("log")) : []);
  return { ...fake, driver, providers, states, log, started, press: () => driver.signIn.serve(providers) };
}

posix("a click opens Google's own sign-in, and nothing of what it prints is kept", async (t) => {
  const here = signing(t, { signedOut: true });
  await here.providers.look("gemini");
  await here.press();
  assert.deepEqual(here.states.map(([state]) => state), ["signed_out", "signing_in", "signed_out", "ready"]);
  const [{ args, env }] = here.started();
  assert.deepEqual(args, ["login"]);
  assert.ok(!("GEMINI_API_KEY" in env));
  assert.ok(!JSON.stringify([here.log, here.providers.states, here.states]).includes("accounts.google.com"));
});

posix("a sign-in that did not work says so until the next one, and one nobody finishes ends", async (t) => {
  const here = signing(t, { signedOut: true, login: "refused" });
  await here.providers.look("gemini");
  await here.press();
  assert.deepEqual(here.states.at(-1), ["signed_out", "provider_error"]);
  here.set({ signedOut: true });
  await here.press();
  assert.equal(here.providers.states.gemini.state, "ready");
  const late = signing(t, { signedOut: true, login: "open" }, { limit: 300 });
  await late.providers.look("gemini");
  await late.press();
  assert.deepEqual(late.states.at(-1), ["signed_out", "cancelled"]);
});

posix("asked again, the page opens anew, and closed plans leave nothing waiting", async (t) => {
  const here = signing(t, { signedOut: true, login: "open" });
  await here.providers.look("gemini");
  const first = here.press();
  await until(() => here.started().length);
  here.set({ signedOut: true });
  await Promise.all([first, here.press()]);
  assert.deepEqual([here.started().length, here.providers.states.gemini.state], [2, "ready"]);

  const closing = signing(t, { signedOut: true, login: "open" });
  await closing.providers.look("gemini");
  const waiting = closing.press();
  await until(() => closing.started().length);
  closing.providers.restrict([]);
  await waiting;
  assert.equal(closing.driver.signIn.ending, null);
});

posix("an account that cannot be used is let go of first", async (t) => {
  const here = signing(t, { status: "Signed in", then: { status: "Signed in as person@example.org." } });
  await here.providers.look("gemini");
  assert.equal(here.providers.states.gemini.detail, "account_unnamed");
  await here.press();
  assert.deepEqual(here.started().map(({ args }) => args[0]), ["logout", "login"]);
  assert.equal(here.providers.states.gemini.state, "ready");
});

test("only an approved browser puts it there or opens the sign-in, and the page sees how it goes", async (t) => {
  const { app, server, browser } = await granted(t);
  const served = [];
  app.providers.drivers.gemini = { installer: { serve: async () => served.push("install"), stop() {} }, signIn: { serve: () => served.push("login"), stop() {} } };
  for (const address of ["/providers/gemini/install", "/providers/gemini/login"]) {
    const refused = await server.ask("POST", address, {});
    assert.deepEqual([refused.status, refused.json.code], [403, "proof_required"]);
    assert.equal((await server.ask("POST", address, await browser.sign(`POST ${address}`, {}))).status, 202);
  }
  assert.deepEqual(served, ["install", "login"]);
  delete app.providers.drivers.gemini;
});
