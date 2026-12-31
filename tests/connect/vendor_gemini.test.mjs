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
  const { code, stdout } = await run(command, ["--version"], { env: {} });
  return code === 0 && stdout.trim() ? { command } : null;
}

function place(t, script, { curl = `cp "$(dirname "$0")/script" "$out"`, ...more } = {}) {
  const home = tempDir(t), bin = path.join(home, "bin"), dir = path.join(home, "own", "gemini");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "script"), script);
  fs.writeFileSync(path.join(home, ".zshrc"), "alias agy=mine\n");
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho "$@" >> "${home}/asked"\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done\n${curl}\n`, { mode: 0o755 });
  const started = [];
  const start = (command, args, options) => {
    started.push(command);
    if (command === "/usr/bin/curl") return spawn(path.join(bin, "curl"), args, options);
    if (command === "/bin/bash") return spawn(command, args, options);
    throw new Error("unexpected program");
  };
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, GEMINI_API_KEY: "secret" };
  const read = (name) => { try { return fs.readFileSync(path.join(home, name), "utf8"); } catch { return ""; } };
  return { home, dir, read, started, installer: new GeminiInstaller({ home, env, find, start, dir, ...more }) };
}

posix("Google's installer runs whole and once, and leaves the person's shell files as they are", async (t) => {
  const here = place(t, INSTALLS);
  await Promise.all([here.installer.install(), here.installer.install()]);
  assert.deepEqual(here.started, ["/usr/bin/curl", "/bin/bash"]);
  assert.ok(await find(here));
  assert.equal(here.read("asked").trim().split("\n").length, 1);
  assert.ok(here.read("asked").includes("--proto =https --proto-redir =https") && here.read("asked").trim().endsWith(GEMINI_INSTALLER.posix));
  assert.equal(here.read(".zshrc"), "alias agy=mine\n");
  assert.deepEqual([fs.existsSync(path.join(here.home, ".cache")), fs.readdirSync(here.dir)], [false, []]);
});

posix("what is there already stays, and half a program does not", async (t) => {
  const here = place(t, "#!/bin/bash\n: > \"$2/agy\"\nchmod +x \"$2/agy\"\nexit 1\n");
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

posix("what a crash left is put away by the next try, and only half a program goes with it", async (t) => {
  const crashed = (here) => {
    fs.mkdirSync(path.join(here.dir, "install"), { recursive: true });
    fs.writeFileSync(path.join(here.dir, "install", "rest"), "");
    fs.mkdirSync(path.dirname(geminiTarget(here.home)), { recursive: true });
  };
  const half = place(t, INSTALLS), damaged = place(t, INSTALLS), whole = place(t, INSTALLS);
  crashed(half);
  fs.writeFileSync(geminiTarget(half.home), "half");
  await half.installer.install();
  assert.ok(await find(half));
  // Cut off in the middle, but already marked as a program: starting that throws.
  crashed(damaged);
  fs.writeFileSync(geminiTarget(damaged.home), fs.readFileSync(process.execPath).subarray(0, 64), { mode: 0o755 });
  assert.equal(await new GeminiSignIn({ env: { DISPLAY: ":0" } }).login(geminiTarget(damaged.home), { signal: new AbortController().signal }), "provider_error");
  await damaged.installer.install();
  assert.ok(await find(damaged));
  crashed(whole);
  fs.writeFileSync(geminiTarget(whole.home), "#!/bin/sh\necho 1.6.5\n", { mode: 0o755 });
  await whole.installer.install();
  assert.deepEqual([fs.readFileSync(geminiTarget(whole.home), "utf8"), whole.read("asked"), fs.readdirSync(whole.dir)], ["#!/bin/sh\necho 1.6.5\n", "", []]);
});

posix("a program that starts stays, however its installer ended", async (t) => {
  const here = place(t, INSTALLS.replace('[ -z "$GEMINI_API_KEY" ]', "exit 1"));
  await here.installer.install();
  assert.ok(await find(here));
});

posix("Connect ends only after half a program is gone, and not by itself meanwhile", async (t) => {
  const { app } = await granted(t);
  const here = place(t, `#!/bin/bash\nmkdir -p "$2"\necho half > "$2/agy"\nsleep 60\n`);
  app.providers.drivers.gemini = { installer: here.installer, signIn: { ending: null, stop() {} } };
  assert.equal(app.idle, true);
  app.providers.drivers.gemini.signIn.ending = {};
  assert.equal(app.idle, false);
  app.providers.drivers.gemini.signIn.ending = null;
  const going = assert.rejects(here.installer.install(), { code: "cancelled" });
  await until(() => fs.existsSync(geminiTarget(here.home)));
  assert.equal(app.idle, false);
  await app.stop();
  assert.equal(fs.existsSync(geminiTarget(here.home)), false);
  await going;
});

posix("why it did not work has a code the page has words for", async (t) => {
  const words = (said) => `#!/bin/bash\necho '${said}' >&2\nexit 1\n`;
  const cases = [
    ["nobody answers", place(t, INSTALLS, { curl: "exit 6" }), "network_unreachable"],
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
function signing(t, behaviour, { limit, openPage } = {}) {
  const fake = program(t, "agy", behaviour), states = [], log = [];
  const paths = locate({ CONSENS_HOME: tempDir(t) }), note = (...entry) => log.push(entry);
  const driver = new RealGemini({ paths, log: note, find: async () => ({ command: fake.command }) });
  driver.signIn = new GeminiSignIn({ env: { ...process.env, DISPLAY: ":0", GEMINI_API_KEY: "secret" }, limit, openPage, log: note });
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
  assert.deepEqual(here.states.map(([state]) => state), ["signed_out", "signing_in", "ready"]);
  assert.equal(here.providers.shown().gemini.path, here.command);
  const [{ args, env }] = here.started();
  assert.deepEqual(args, ["login"]);
  assert.ok(!("GEMINI_API_KEY" in env));
  assert.ok(!JSON.stringify([here.log, here.providers.states, here.states]).includes("accounts.google.com"));
});

const verification = "https://accounts.google.com/v3/signin/continue?plt=private&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn";

posix("verification stays on the computer and a second sign-in can finish it", async (t) => {
  const pages = [];
  const here = signing(t, { signedOut: true, verification }, { openPage: url => pages.push(url) });
  await here.providers.look("gemini");
  await here.press();
  assert.deepEqual(here.states.at(-1), ["signed_out", "verification_required"]);
  assert.deepEqual(pages, [verification]);
  await here.providers.look("gemini");
  assert.equal(here.providers.states.gemini.detail, "verification_required");
  await here.press();
  assert.deepEqual(here.states.at(-1), ["signed_out", "verification_pending"]);
  assert.equal(pages.length, 1, "no loop through verification while Google catches up");
  await here.driver.signIn.serve(here.providers, true);
  assert.deepEqual(pages, [verification, verification]);
  assert.equal(here.started().length, 2, "reopening the tab does not sign in again");
  assert.ok(!JSON.stringify([here.log, here.providers.states, here.states, here.driver.signIn]).includes("plt=private"));
  here.set({ signedOut: true });
  await here.press();
  assert.equal(here.providers.states.gemini.state, "ready");
  assert.equal(await here.driver.signIn.verify(), "verification_expired");
});

posix("a closed or expired verification page never signs in or signs out on its own", async (t) => {
  const here = signing(t, { signedOut: true, verification }, { openPage: () => { throw new Error(verification); } });
  await here.providers.look("gemini");
  await here.press();
  assert.deepEqual(here.states.at(-1), ["signed_out", "verification_closed"]);
  assert.ok(!JSON.stringify(here.log).includes("private"));
  here.driver.signIn.forgetPage();
  assert.equal((await here.driver.look()).detail, "verification_expired");
  await here.driver.signIn.serve(here.providers, true);
  assert.deepEqual(here.states.at(-1), ["signed_out", "verification_expired"]);
  await here.press();
  here.providers.restrict([]);
  assert.equal(await here.driver.signIn.verify(), "verification_expired");
  assert.deepEqual(here.started().map(({ args }) => args[0]), ["login", "login"]);
});

test("only Google's verification step with its expected return page may open", async () => {
  for (const address of [verification.replace("accounts.google.com", "example.org"), verification.replace("developers.google.com", "example.org"),
    verification.replace("https:", "http:"), verification.replace("plt=", "other="), verification + "&continue=https://example.org",
    verification.replace("continue?", "other?"), verification + "#fragment"]) {
    const pages = [];
    const signIn = new GeminiSignIn({ env: { DISPLAY: ":0" }, openPage: url => pages.push(url),
      run: async () => ({ code: 1, said: `Error: Account verification is required. (${address})` }) });
    assert.equal(await signIn.login("agy", { signal: new AbortController().signal }), "provider_error");
    assert.deepEqual(pages, []);
  }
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
  assert.deepEqual(late.states.at(-1), ["signed_out", "login_expired"]);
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

posix("pressed twice, that account is let go of all the same", async (t) => {
  const asked = [], first = { serve: null };
  const here = signing(t, { status: "Signed in" });
  await here.providers.look("gemini");
  here.driver.signIn = new GeminiSignIn({ env: { DISPLAY: ":0" }, run: (_command, [what], { signal }) => new Promise((resolve) => {
    asked.push(what);
    if (asked.length > 1) resolve({ code: 0 });
    signal.addEventListener("abort", () => resolve({ code: null }), { once: true });
  }) });
  first.serve = here.driver.signIn.serve(here.providers);
  await until(() => asked.length);
  await here.driver.signIn.serve(here.providers);
  await first.serve;
  assert.deepEqual(asked, ["logout", "logout", "login"]);
});

posix("the browser it opened stays open when the sign-in is ended", async (t) => {
  const home = tempDir(t), file = path.join(home, "agy"), page = path.join(home, "page");
  fs.writeFileSync(file, `#!/bin/sh\nsleep 20 &\necho $! > "${page}.new"\nmv "${page}.new" "${page}"\nwait\n`, { mode: 0o755 });
  const signIn = new GeminiSignIn({ env: { PATH: process.env.PATH, DISPLAY: ":0" } }), ending = new AbortController();
  const going = signIn.login(file, { signal: ending.signal });
  await until(() => fs.existsSync(page));
  const browser = Number(fs.readFileSync(page, "utf8"));
  t.after(() => { try { process.kill(browser, "SIGKILL"); } catch { /* the test failed */ } });
  ending.abort();
  assert.equal(await going, "cancelled");
  assert.ok(process.kill(browser, 0));
});

test("only an approved browser puts it there or opens the sign-in, and the page sees how it goes", async (t) => {
  const { app, server, browser } = await granted(t);
  const served = [];
  app.providers.allowed.push("gemini");
  app.providers.drivers.gemini = { installer: { serve: async () => served.push("install"), end() {} }, signIn: { serve: (_, verify) => served.push(verify ? "verify" : "login"), stop() {} } };
  for (const address of ["/providers/gemini/install", "/providers/gemini/login"]) {
    const refused = await server.ask("POST", address, {});
    assert.deepEqual([refused.status, refused.json.code], [403, "proof_required"]);
    assert.equal((await server.ask("POST", address, await browser.sign(`POST ${address}`, {}))).status, 202);
  }
  const address = "/providers/gemini/login";
  assert.equal((await server.ask("POST", address, { verify: true })).status, 403);
  assert.equal((await server.ask("POST", address, await browser.sign(`POST ${address}`, { verify: true }))).status, 202);
  assert.deepEqual(served, ["install", "login", "verify"]);
  delete app.providers.drivers.gemini;
});

posix("a sign-in completed outside consens is kept on retry", async t => {
  const here = signing(t, { status: "Signed in" });
  await here.providers.look("gemini");
  here.set({ status: "Signed in as person@example.org." });
  await here.press();
  assert.deepEqual(here.started(), []);
  assert.equal(here.providers.states.gemini.state, "ready");
});
